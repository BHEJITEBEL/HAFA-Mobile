// Sambungan backend ke kontrak HAFARegistry pada Hyperledger Besu (ethers v6).
//
//   BESU_RPC_URL           cth. http://besu:8545 (Docker) / http://127.0.0.1:8545 (tempatan)
//   CHAIN_PRIVATE_KEY      dompet backend (peranan REGISTRAR + AUTHORITY) — RAHSIA
//   HAFA_CONTRACT_ADDRESS  alamat kontrak (dari npm run deploy:besu)
//
// Jika mana-mana tidak ditetapkan, blockchain dimatikan dan backend berfungsi seperti dahulu
// (MongoDB sahaja) — cth. untuk hosting Render.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Contract, FetchRequest, JsonRpcProvider, Wallet, ZeroHash, id as keccakText, isError } from 'ethers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { abi } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'contracts', 'HAFARegistry.json'), 'utf8'));

// Mesti sama dengan enum Status dalam kontrak
export const ChainStatus = { None: 0, Pending: 1, Verified: 2, Rejected: 3 };

export class ChainError extends Error {
  constructor(message, { reason, unavailable = false } = {}) {
    super(message);
    this.reason = reason; // nama ralat kontrak, cth. "InvalidStage"
    this.unavailable = unavailable; // true = Besu tidak dapat dicapai
  }
}

export const chainEnabled = () =>
  Boolean(process.env.BESU_RPC_URL && process.env.CHAIN_PRIVATE_KEY && process.env.HAFA_CONTRACT_ADDRESS);

/** Rujukan identiti pengguna di rantaian: SHA-256, bukan ID / nama / emel sebenar (privasi). */
export const userRef = (userId) => `0x${crypto.createHash('sha256').update(`hafa-user:${userId}`).digest('hex')}`;
export const textHash = (text) => (text ? `0x${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}` : ZeroHash);

/** Produk contoh lama (tiada akaun artisan): rujukan tetap berdasarkan ID produk (Langkah 7). */
export const legacyRef = (productId) => `0x${crypto.createHash('sha256').update(`hafa-legacy:${productId}`).digest('hex')}`;
/** Rujukan artisan / pemilik semasa sesuatu produk Mongo, seperti yang sepatutnya ada di rantaian. */
export const artisanRefOf = (p) => (p.artisanUserId ? userRef(p.artisanUserId) : legacyRef(p.id));
export const ownerRefOf = (p) => (p.currentOwnerId ? userRef(p.currentOwnerId) : artisanRefOf(p));

// Terima ID pengguna Mongo ATAU rujukan bytes32 sedia ada (0x + 64 hex), cth. legacyRef()
const toRef = (userIdOrRef) => (/^0x[0-9a-fA-F]{64}$/.test(String(userIdOrRef)) ? userIdOrRef : userRef(userIdOrRef));

/** chainId rangkaian Besu (besu/network/genesis.json). */
export const CHAIN_ID = Number(process.env.CHAIN_ID) || 13370;

let cached; // { key, provider, wallet, contract }
function conn() {
  const key = `${process.env.BESU_RPC_URL}|${process.env.HAFA_CONTRACT_ADDRESS}|${process.env.CHAIN_PRIVATE_KEY}`;
  if (cached?.key === key) return cached;
  // Rangkaian STATIK dengan chainId diberi: ethers tidak perlu "mengesan rangkaian".
  // (Tanpa chainId, jika Besu mati semasa permintaan pertama, ethers mencuba semula
  // selama-lamanya dan permintaan tergantung.) Had masa 15 s bagi setiap panggilan RPC.
  const rpc = new FetchRequest(process.env.BESU_RPC_URL);
  rpc.timeout = 15_000;
  const provider = new JsonRpcProvider(rpc, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
  const wallet = new Wallet(process.env.CHAIN_PRIVATE_KEY, provider);
  const contract = new Contract(process.env.HAFA_CONTRACT_ADDRESS, abi, wallet);
  cached = { key, provider, wallet, contract };
  return cached;
}

// Hanya ralat SAMBUNGAN sebenar dianggap "tidak tersedia" (bukan ralat transaksi)
const isUnavailable = (err) => {
  if (isError(err, 'NETWORK_ERROR') || isError(err, 'TIMEOUT')) return true;
  for (let e = err; e; e = e.cause) {
    if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH'].includes(e.code)) return true;
  }
  return /ECONNREFUSED|fetch failed|failed to detect network/i.test(String(err?.shortMessage || err?.message));
};

function wrap(err) {
  if (err instanceof ChainError) return err;
  if (isUnavailable(err)) return new ChainError('Blockchain node is unavailable', { unavailable: true });
  const reason = err?.revert?.name; // ralat tersuai kontrak yang dinyahkod oleh ethers
  if (reason) return new ChainError(`Blockchain rejected the action (${reason})`, { reason });
  console.error('Blockchain error detail:', err?.info?.error?.message || err?.shortMessage || err?.message);
  return new ChainError(`Blockchain error: ${err?.shortMessage || err?.message || err}`);
}

// Hantar transaksi satu demi satu (elak pertembungan nonce apabila dua permintaan serentak).
//
// Nonce diurus SENDIRI: Besu tidak mengira transaksi yang masih dalam txpool bagi
// eth_getTransactionCount("pending"), jadi dua transaksi berturut-turut akan mendapat nonce
// yang sama. Kita simpan nonce seterusnya dan selaraskan semula dengan rantaian jika ada ralat.
let nextNonce = null;
let queue = Promise.resolve();
const serial = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

/**
 * Jalankan fungsi kontrak yang menulis:
 *  1) staticCall — semak peraturan kontrak dahulu (tiada transaksi jika akan gagal)
 *  2) hantar transaksi (gas percuma, jenis legacy, gasPrice 0)
 *  3) tunggu 1 pengesahan (blok QBFT ~5 s)
 * Pulangkan { txHash, blockNumber }.
 */
async function write(method, args, action) {
  if (!chainEnabled()) throw new ChainError('Blockchain is not configured', { unavailable: true });
  const { contract, wallet } = conn();
  try {
    const tx = await serial(async () => {
      await contract[method].staticCall(...args);
      const onChain = await wallet.provider.getTransactionCount(wallet.address, 'pending');
      const nonce = nextNonce == null ? onChain : Math.max(nextNonce, onChain);
      try {
        const sent = await contract[method](...args, { type: 0, gasPrice: 0n, nonce });
        nextNonce = nonce + 1;
        return sent;
      } catch (err) {
        nextNonce = null; // selaraskan semula pada transaksi seterusnya
        throw err;
      }
    });
    let receipt;
    try {
      receipt = await tx.wait(1, 60_000);
    } catch (err) {
      if (isError(err, 'TIMEOUT')) nextNonce = null; // transaksi mungkin tercicir dari txpool
      throw err;
    }
    if (!receipt || receipt.status !== 1) throw new ChainError(`Transaction ${tx.hash} failed`);
    return { action, txHash: receipt.hash, blockNumber: receipt.blockNumber, at: new Date().toISOString() };
  } catch (err) {
    throw wrap(err);
  }
}

// Nama tindakan bagi chainTxs (sama seperti yang dipulangkan oleh write() di bawah)
export const ACTION_OF_EVENT = {
  ProductRegistered: () => 'Registered',
  MetadataUpdated: () => 'Metadata Updated',
  StatusChanged: (args) => (STATUS_NAMES[Number(args.newStatus)] === 'Verified' ? 'Approved' : 'Rejected'),
  StageRecorded: () => 'Stage Recorded',
  OwnershipTransferred: () => 'Ownership Transferred',
};

// Pengguna dikenal pasti dengan ID akaun Mongo (di-hash oleh userRef) atau rujukan bytes32 (cth. legacyRef)
export const chain = {
  registerProduct: (productId, metadataHash, cid, artisan) =>
    write('registerProduct', [productId, metadataHash, cid, toRef(artisan)], 'Registered'),

  setStatus: (productId, status, reason) =>
    write('setStatus', [productId, ChainStatus[status], reason], status === 'Verified' ? 'Approved' : 'Rejected'),

  addStage: (productId, stageIndex, actor, note) =>
    write('addStage', [productId, stageIndex, toRef(actor), textHash(note)], 'Stage Recorded'),

  transferOwnership: (productId, to) => write('transferOwnership', [productId, toRef(to)], 'Ownership Transferred'),

  async isRegistered(productId) {
    try {
      return await conn().contract.isRegistered(productId);
    } catch (err) {
      throw wrap(err);
    }
  },

  contractAddress: () => process.env.HAFA_CONTRACT_ADDRESS,
};

// ---------------- Baca (Langkah 6: rekod blockchain + semakan tampering) ----------------

/** Nama enum Status kontrak mengikut indeks. */
export const STATUS_NAMES = ['None', 'Pending', 'Verified', 'Rejected'];

/** Kunci produk di rantaian = keccak256(productId) — sama seperti _key() dalam kontrak, topik pertama setiap event. */
export const productKey = (productId) => keccakText(productId);

// Besu menghadkan eth_getLogs kepada 5000 blok setiap panggilan (--rpc-max-logs-range)
const LOG_RANGE = Number(process.env.CHAIN_LOG_RANGE) || 5000;
const PRODUCT_EVENTS = new Set(['ProductRegistered', 'MetadataUpdated', 'StatusChanged', 'StageRecorded', 'OwnershipTransferred']);

async function read(fn) {
  if (!chainEnabled()) throw new ChainError('Blockchain is not configured', { unavailable: true });
  try {
    return await fn(conn());
  } catch (err) {
    throw wrap(err);
  }
}

const parseLog = (contract, log) => {
  try {
    return contract.interface.parseLog(log);
  } catch {
    return null;
  }
};

let netInfo; // Promise<[chainIdHex, clientVersion]> — tidak berubah, disimpan sekali

export const chainRead = {
  /** Blok terkini, chainId dan versi klien Besu. */
  network: () =>
    read(async ({ provider }) => {
      netInfo ??= Promise.all([
        provider.send('eth_chainId', []),
        provider.send('web3_clientVersion', []).catch(() => ''),
      ]).catch((err) => {
        netInfo = undefined;
        throw err;
      });
      const [latestBlock, [chainIdHex, client]] = await Promise.all([provider.getBlockNumber(), netInfo]);
      return { latestBlock, chainId: Number(chainIdHex), client };
    }),

  /**
   * Keadaan produk dalam kontrak pada blok `blockTag` + keputusan verify(dataHash).
   * Pulangkan null jika produk tidak didaftar.
   */
  record: (productId, dataHash, blockTag) =>
    read(async ({ contract }) => {
      const v = await contract.verify(productId, dataHash, { blockTag });
      if (!v.registered) return null;
      const p = await contract.getProduct(productId, { blockTag });
      return {
        hashMatches: v.hashMatches,
        status: STATUS_NAMES[Number(p.status)],
        stage: Number(p.stage),
        dataHash: p.dataHash,
        metadataCid: p.metadataCid,
        artisanRef: p.artisanRef,
        ownerRef: p.ownerRef,
        transferCount: Number(p.transferCount),
        registeredAt: new Date(Number(p.registeredAt) * 1000).toISOString(),
        updatedAt: new Date(Number(p.updatedAt) * 1000).toISOString(),
      };
    }),

  /**
   * Nombor blok pendaftaran, HANYA jika txHash (petunjuk dari MongoDB) benar-benar
   * mendaftar produk ini dalam kontrak ini. Jika tidak, null (imbas dari blok 0).
   */
  registrationBlock: (productId, txHash) =>
    read(async ({ provider, contract }) => {
      if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || '')) return null;
      const receipt = await provider.getTransactionReceipt(txHash);
      if (!receipt || receipt.status !== 1) return null;
      const key = productKey(productId);
      const target = String(contract.target).toLowerCase();
      const found = receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== target) return false;
        const parsed = parseLog(contract, log);
        return parsed?.name === 'ProductRegistered' && parsed.args.key === key;
      });
      return found ? receipt.blockNumber : null;
    }),

  /**
   * Semua event produk ini (topik pertama = key) dari fromBlock hingga toBlock, mengikut
   * urutan, berserta masa blok. Diimbas dalam julat LOG_RANGE blok.
   */
  events: (productId, fromBlock, toBlock) =>
    read(async ({ provider, contract }) => {
      const filter = { address: contract.target, topics: [null, productKey(productId)] };
      const ranges = [];
      for (let b = fromBlock; b <= toBlock; b += LOG_RANGE) ranges.push([b, Math.min(b + LOG_RANGE - 1, toBlock)]);
      const logs = [];
      for (let i = 0; i < ranges.length; i += 4) {
        const parts = await Promise.all(
          ranges.slice(i, i + 4).map(([f, t]) => provider.getLogs({ ...filter, fromBlock: f, toBlock: t }))
        );
        for (const part of parts) logs.push(...part);
      }
      const blocks = [...new Set(logs.map((l) => l.blockNumber))];
      const times = new Map(
        await Promise.all(blocks.map(async (n) => [n, (await provider.getBlock(n))?.timestamp ?? null]))
      );
      return logs.flatMap((log) => {
        const parsed = parseLog(contract, log);
        if (!parsed || !PRODUCT_EVENTS.has(parsed.name)) return [];
        const ts = times.get(log.blockNumber);
        return [
          {
            name: parsed.name,
            args: parsed.args,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
            logIndex: log.index,
            timestamp: ts == null ? null : new Date(ts * 1000).toISOString(),
          },
        ];
      });
    }),
};

/** Status untuk /api/health: null = dimatikan, false = tidak dapat dicapai, atau { block }. */
export async function chainHealth() {
  if (!chainEnabled()) return null;
  try {
    const block = await Promise.race([
      conn().provider.getBlockNumber(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
    ]);
    return { block };
  } catch {
    return false;
  }
}

/** Semakan semasa server bermula: kontrak wujud & dompet mempunyai peranan. Hanya log amaran. */
export async function checkChainSetup() {
  if (!chainEnabled()) {
    console.log('Blockchain: disabled (set BESU_RPC_URL, CHAIN_PRIVATE_KEY, HAFA_CONTRACT_ADDRESS to enable)');
    return;
  }
  try {
    const { provider, wallet, contract } = conn();
    const actualChainId = Number(await provider.send('eth_chainId', []));
    if (actualChainId !== CHAIN_ID) {
      console.warn(`Blockchain WARNING: node chainId is ${actualChainId}, backend expects ${CHAIN_ID}. Set CHAIN_ID=${actualChainId}`);
      return;
    }
    const code = await provider.getCode(process.env.HAFA_CONTRACT_ADDRESS);
    if (code === '0x') {
      console.warn(`Blockchain WARNING: no contract at ${process.env.HAFA_CONTRACT_ADDRESS}. Run: npm run deploy:besu`);
      return;
    }
    const [reg, auth] = await Promise.all([
      contract.hasRole(await contract.REGISTRAR_ROLE(), wallet.address),
      contract.hasRole(await contract.AUTHORITY_ROLE(), wallet.address),
    ]);
    console.log(`Blockchain: contract ${process.env.HAFA_CONTRACT_ADDRESS}, signer ${wallet.address} (REGISTRAR=${reg}, AUTHORITY=${auth})`);
  } catch (err) {
    console.warn(`Blockchain WARNING: ${wrap(err).message}`);
  }
}
