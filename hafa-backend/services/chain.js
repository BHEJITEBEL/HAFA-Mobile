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
import { Contract, JsonRpcProvider, Wallet, ZeroHash, isError } from 'ethers';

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

let cached; // { key, provider, wallet, contract }
function conn() {
  const key = `${process.env.BESU_RPC_URL}|${process.env.HAFA_CONTRACT_ADDRESS}|${process.env.CHAIN_PRIVATE_KEY}`;
  if (cached?.key === key) return cached;
  // staticNetwork: elak ethers bertanya chainId berulang kali (dan ralat semasa Besu belum hidup)
  const provider = new JsonRpcProvider(process.env.BESU_RPC_URL, undefined, { staticNetwork: true, batchMaxCount: 1 });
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

export const chain = {
  registerProduct: (productId, metadataHash, cid, artisanUserId) =>
    write('registerProduct', [productId, metadataHash, cid, userRef(artisanUserId)], 'Registered'),

  setStatus: (productId, status, reason) =>
    write('setStatus', [productId, ChainStatus[status], reason], status === 'Verified' ? 'Approved' : 'Rejected'),

  addStage: (productId, stageIndex, actorUserId, note) =>
    write('addStage', [productId, stageIndex, userRef(actorUserId), textHash(note)], 'Stage Recorded'),

  transferOwnership: (productId, toUserId) =>
    write('transferOwnership', [productId, userRef(toUserId)], 'Ownership Transferred'),

  async isRegistered(productId) {
    try {
      return await conn().contract.isRegistered(productId);
    } catch (err) {
      throw wrap(err);
    }
  },

  contractAddress: () => process.env.HAFA_CONTRACT_ADDRESS,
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
