// Langkah 7: MIGRASI SEKALI SAHAJA — letak produk lama (dicipta sebelum blockchain, cth. HP001–HP004)
// di rantaian Besu supaya ia boleh disahkan dan disemak tampering seperti produk baharu.
//
// Docker  :  docker compose exec api node seed/migrate-chain.js            (semak sahaja — tiada tulisan)
//            docker compose exec api node seed/migrate-chain.js --apply    (tulis ke blockchain + MongoDB)
// Tempatan:  npm run migrate:chain                /  npm run migrate:chain -- --apply
// Pilihan :  --only=HP001,HP003                   hanya produk ini
//
// Bagi setiap produk dengan onChain != true, keadaan SEMASA dalam MongoDB disalin ke kontrak:
//   1. pin metadata teras ke IPFS -> CID sebenar; SHA-256 -> dataHash
//   2. registerProduct   (artisan tanpa akaun HAFA -> legacyRef(id), hash tetap berdasarkan ID produk)
//   3. addStage          ke peringkat semasa (jika bukan "Registered")
//   4. setStatus         Verified / Rejected (jika sudah diluluskan / ditolak)
//   5. transferOwnership jika pemilik semasa bukan artisan (produk telah dijual)
//   6. MongoDB: onChain = true, blockchainHash / blockNumber / contractAddress / ipfsCid SEBENAR
//      (nilai palsu data contoh diganti), chainTxs (dibaca dari event di rantaian) dan peristiwa
//      timeline "Recorded on Blockchain".
// Rancangan setiap produk disemak SEPENUHNYA sebelum apa-apa ditulis. Jika gagal separuh jalan,
// jalankan semula: skrip menyambung dari keadaan di rantaian. Akhir sekali semakan tampering
// (Langkah 6) dijalankan bagi setiap produk yang dimigrasi.
import 'dotenv/config';
import mongoose from 'mongoose';
import Product from '../models/Product.js';
import { SUPPLY_STAGES, stageIndex } from '../models/supplyStages.js';
import { ACTION_OF_EVENT, artisanRefOf, chain, chainEnabled, chainRead, ownerRefOf } from '../services/chain.js';
import { addJson, ipfsEnabled } from '../services/ipfs.js';
import { fingerprint } from '../services/metadata.js';
import { chainReport, chainStatusOf, MIGRATED_EVENT } from '../services/tamperCheck.js';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const only = args
  .find((a) => a.startsWith('--only='))
  ?.slice('--only='.length)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const SOLD = stageIndex('Sold');
const REASON = {
  Verified: 'Migrated: approved by the Heritage Authority before blockchain launch',
  Rejected: 'Migrated: rejected before blockchain launch',
};
const short = (h) => (h && h.length > 18 ? `${h.slice(0, 12)}…${h.slice(-4)}` : h || '-');

const klNow = () => {
  const d = new Date();
  return {
    date: d.toISOString().slice(0, 10),
    timestamp: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' }),
  };
};

/** Rancang migrasi satu produk (BACA sahaja). Melempar Error jika keadaan tidak boleh diwakili di kontrak. */
async function plan(p) {
  if (!p.id || p.id.length > 64) throw new Error('invalid product id');
  const { json, hash } = fingerprint(p);
  const artisan = artisanRefOf(p);
  const owner = ownerRefOf(p);
  const stage = stageIndex(p.supplyStage);
  const status = chainStatusOf(p.status);
  if (stage < 0) throw new Error(`unknown supply chain stage "${p.supplyStage}"`);
  if (!['Pending', 'Verified', 'Rejected'].includes(status)) throw new Error(`unknown status "${p.status}"`);

  // Kontrak: pindah milik hanya bagi produk Verified, dan pindahan pertama = "Sold"
  const sold = owner !== artisan;
  if (sold && status !== 'Verified') throw new Error('owner changed but the product is not Verified');
  if (sold && stage !== SOLD) throw new Error(`owner changed but the stage is "${p.supplyStage}", not "Sold"`);
  if (!sold && stage === SOLD) throw new Error('stage is "Sold" but the owner is still the artisan');

  const at = (await chainRead.network()).latestBlock;
  const rec = await chainRead.record(p.id, hash, at); // null = belum didaftar
  if (rec && !rec.hashMatches) {
    throw new Error(`already registered with DIFFERENT data (chain hash ${short(rec.dataHash)}) — check manually`);
  }
  if (rec && rec.artisanRef !== artisan) throw new Error('already registered to a different artisan — check manually');
  const cur = rec ? { stage: rec.stage, status: rec.status, owner: rec.ownerRef } : { stage: 0, status: 'Pending', owner: artisan };

  const steps = [];
  if (!rec) {
    steps.push({ kind: 'register', text: `register (SHA-256 ${short(hash)}, artisan: ${p.artisanUserId ? 'HAFA account' : 'legacy ref, no account'})` });
  }
  const stageTo = sold ? cur.stage : stage; // "Sold" direkod oleh transferOwnership
  if (stageTo > cur.stage) {
    if (cur.status === 'Rejected') throw new Error('chain record is Rejected; stages cannot be added');
    steps.push({ kind: 'stage', stage: stageTo, text: `stage -> ${SUPPLY_STAGES[stageTo]}` });
  } else if (stageTo < cur.stage) {
    throw new Error(`chain stage (${SUPPLY_STAGES[cur.stage]}) is ahead of the database (${p.supplyStage || 'Registered'})`);
  }
  if (status !== cur.status) {
    const ok = (cur.status === 'Pending' && status !== 'Pending') || (cur.status === 'Verified' && status === 'Rejected');
    if (!ok) throw new Error(`chain status ${cur.status} cannot become ${status}`);
    steps.push({ kind: 'status', status, text: `status -> ${status}` });
  }
  if (owner !== cur.owner) steps.push({ kind: 'transfer', text: `transfer to current owner (${p.currentOwnerName || 'account'})` });
  return { p, json, hash, rec, steps };
}

/** Laksanakan rancangan: tulis ke rantaian, kemudian kemas kini MongoDB dari event SEBENAR di rantaian. */
async function apply({ p, json, hash, rec, steps }) {
  let cid = rec ? rec.metadataCid : '';
  if (!rec && ipfsEnabled()) {
    cid = await addJson(json, `${p.id}.json`);
    console.log(`    IPFS     pinned ${cid}`);
  }
  for (const s of steps) {
    let tx;
    if (s.kind === 'register') tx = await chain.registerProduct(p.id, hash, cid, artisanRefOf(p));
    if (s.kind === 'stage') tx = await chain.addStage(p.id, s.stage, artisanRefOf(p), '');
    if (s.kind === 'status') tx = await chain.setStatus(p.id, s.status, REASON[s.status]);
    if (s.kind === 'transfer') tx = await chain.transferOwnership(p.id, ownerRefOf(p));
    console.log(`    ${tx.action.padEnd(22)} block ${tx.blockNumber}  tx ${tx.txHash}`);
  }

  // Semua transaksi produk ini di rantaian (termasuk dari larian sebelumnya yang gagal separuh jalan)
  const at = (await chainRead.network()).latestBlock;
  const events = await chainRead.events(p.id, 0, at);
  const reg = events.find((e) => e.name === 'ProductRegistered');
  if (!reg) throw new Error('registration event not found on chain');
  const chainTxs = events.map((e) => ({
    action: ACTION_OF_EVENT[e.name]?.(e.args) ?? e.name,
    txHash: e.txHash,
    blockNumber: e.blockNumber,
    at: e.timestamp,
  }));

  const res = await Product.updateOne(
    { _id: p._id, onChain: { $ne: true } },
    {
      $set: {
        onChain: true,
        blockchainHash: reg.txHash,
        blockNumber: reg.blockNumber,
        contractAddress: chain.contractAddress(),
        ipfsCid: cid,
        metadataHash: hash,
        chainTxs,
        supplyStage: SUPPLY_STAGES[stageIndex(p.supplyStage)], // data contoh lama tiada medan ini
      },
      $push: {
        provenanceTimeline: {
          event: MIGRATED_EVENT,
          ...klNow(),
          responsible: 'HAFA System',
          verified: true,
          note: 'Existing record copied to the HAFA blockchain',
          txHash: reg.txHash,
        },
      },
    }
  );
  if (res.modifiedCount !== 1) throw new Error('database record changed during migration — run the script again');
}

async function main() {
  if (!chainEnabled()) throw new Error('Blockchain is not configured (BESU_RPC_URL, CHAIN_PRIVATE_KEY, HAFA_CONTRACT_ADDRESS)');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  await mongoose.connect(process.env.MONGO_URI);

  const net = await chainRead.network();
  console.log(`Blockchain: chainId ${net.chainId}, block ${net.latestBlock}, contract ${chain.contractAddress()}`);
  console.log(`IPFS: ${ipfsEnabled() ? 'enabled' : 'DISABLED (metadata CID will be empty)'}`);
  console.log(APPLY ? 'Mode: APPLY (writing to the blockchain)\n' : 'Mode: DRY RUN (nothing is written)\n');

  const filter = { onChain: { $ne: true }, ...(only ? { id: { $in: only } } : {}) };
  const products = await Product.find(filter).sort({ id: 1 });
  if (only) {
    const found = new Set(products.map((p) => p.id));
    for (const id of only.filter((i) => !found.has(i))) console.log(`${id}: not found or already on the blockchain — skipped`);
  }
  if (!products.length) {
    console.log('Nothing to migrate: every product is already on the blockchain.');
    return 0;
  }

  // 1) Rancang SEMUA dahulu (tiada tulisan)
  const plans = [];
  let failures = 0;
  for (const p of products) {
    try {
      const pl = await plan(p);
      plans.push(pl);
      console.log(`${p.id}  ${p.name}  [${p.status}, ${p.supplyStage || 'Registered'}]`);
      for (const s of pl.steps) console.log(`    - ${s.text}`);
      if (!pl.steps.length) console.log('    - chain already up to date; only the database record will be updated');
    } catch (err) {
      failures += 1;
      console.log(`${p.id}  ${p.name}\n    ! cannot migrate: ${err.message}`);
    }
  }
  if (!APPLY) {
    console.log(`\n${plans.length} product(s) ready${failures ? `, ${failures} cannot be migrated` : ''}. Run again with --apply to write them to the blockchain.`);
    return failures ? 1 : 0;
  }

  // 2) Laksana satu demi satu, kemudian semakan tampering
  console.log('');
  let verified = 0;
  for (const pl of plans) {
    console.log(`${pl.p.id}: migrating...`);
    try {
      await apply(pl);
      const report = await chainReport(pl.p.id);
      console.log(`    Tamper check: ${report.verdict} — ${report.message}`);
      for (const c of report.integrity?.checks || []) if (c.ok === false) console.log(`      FAIL ${c.label}: ${c.detail}`);
      if (report.verdict === 'PASSED') verified += 1;
      else failures += 1;
    } catch (err) {
      failures += 1;
      console.log(`    ! FAILED: ${err.message}\n      Fix the cause and run the script again; it resumes from the chain state.`);
    }
  }
  console.log(`\nDone: ${verified} product(s) migrated and verified, ${failures} problem(s).`);
  return failures ? 1 : 0;
}

// exitCode (bukan process.exit) — process.exit semasa sambungan fetch ditutup boleh menyebabkan
// "Assertion failed ... async.c" pada Node untuk Windows.
process.exitCode = 1;
try {
  process.exitCode = await main();
} catch (err) {
  console.error(`Migration failed: ${err.message}`);
} finally {
  await mongoose.disconnect();
}
