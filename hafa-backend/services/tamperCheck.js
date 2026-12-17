// Langkah 6: rekod blockchain + semakan tampering bagi satu produk.
//
// Blockchain ialah sumber kebenaran. Data dalam MongoDB SEKARANG dibandingkan dengan
// rekod dalam kontrak HAFARegistry (dibaca pada SATU blok supaya konsisten):
//   1. SHA-256 metadata teras, dikira semula dari Mongo == dataHash di rantaian (verify())
//   2. Salinan IPFS (CID di rantaian) masih sepadan dengan dataHash -> medan mana yang diubah
//   3. Status kelulusan, peringkat rantaian bekalan & pemilik dalam Mongo == keadaan kontrak
//   4. Setiap txHash yang Mongo dakwa wujud sebagai event produk ini di rantaian (dan sebaliknya)
// Mana-mana semakan yang GAGAL -> keputusan "TAMPERED".
import { ZeroHash } from 'ethers';
import Product from '../models/Product.js';
import { SUPPLY_STAGES, stageIndex } from '../models/supplyStages.js';
import { chain, chainEnabled, chainRead, ownerRefOf, STATUS_NAMES, textHash } from './chain.js';
import { canonicalJson, coreMetadata, fingerprint, sha256Hex } from './metadata.js';
import { fetchFromGateway, isCid } from './ipfs.js';

const NETWORK = { name: 'Hyperledger Besu', consensus: 'QBFT' };
/** Peristiwa timeline yang ditambah oleh migrasi (seed/migrate-chain.js) bagi produk lama. */
export const MIGRATED_EVENT = 'Recorded on Blockchain';
const short = (h, n = 10) => (h && h.length > n + 6 ? `${h.slice(0, n)}…${h.slice(-4)}` : h || '(none)');
const lower = (s) => String(s || '').toLowerCase();
const check = (id, label, ok, detail) => ({ id, label, ok, detail }); // ok: true | false | null (tidak dapat disemak)

/** Status Mongo -> nama enum kontrak. */
export const chainStatusOf = (s) =>
  s === 'Verified' ? 'Verified' : s === 'Rejected' ? 'Rejected' : !s || s === 'Pending' || s === 'Pending Verification' ? 'Pending' : String(s);

const findProduct = (key) => Product.findOne({ $or: [{ id: key }, { verificationId: key }] });

/**
 * Terjemah event kontrak kepada bentuk yang boleh dibaca + apa yang sepatutnya ada dalam Mongo
 * (timeline: provenanceTimeline[].event, ownership: ownershipHistory[].type, note: semak nota).
 */
function describe(name, a) {
  switch (name) {
    case 'ProductRegistered':
      return {
        label: 'Product Registered',
        timeline: ['Product Registered', MIGRATED_EVENT], // produk baharu / produk lama yang dimigrasi
        details: { artisanRef: a.artisanRef, dataHash: a.dataHash, metadataCid: a.metadataCid },
      };
    case 'MetadataUpdated':
      return { label: 'Metadata Updated', details: { oldHash: a.oldHash, newHash: a.newHash, metadataCid: a.metadataCid } };
    case 'StatusChanged': {
      const from = STATUS_NAMES[Number(a.oldStatus)];
      const to = STATUS_NAMES[Number(a.newStatus)];
      const approved = to === 'Verified';
      const revoked = from === 'Verified';
      return {
        label: approved ? 'Heritage Authority Approval' : revoked ? 'Approval Revoked' : 'Rejected by Heritage Authority',
        timeline: approved
          ? 'Heritage Authority Approval'
          : revoked
            ? 'Approval Revoked by Heritage Authority'
            : 'Rejected by Heritage Authority',
        ownership: approved ? 'Authority Approval' : revoked ? 'Approval Revoked' : 'Authority Rejection',
        noteOk: (note) => (note || '') === a.reason, // sebab disimpan sebagai teks di rantaian
        details: { from, to, reason: a.reason },
      };
    }
    case 'StageRecorded': {
      const stage = Number(a.stage);
      const stageName = SUPPLY_STAGES[stage] ?? `Stage ${stage}`;
      return {
        label: stageName,
        timeline: stageName,
        noteOk: (note) => textHash(note || '') === a.noteHash, // nota disimpan sebagai SHA-256
        details: { stage, stageName, actorRef: a.actorRef, noteHash: a.noteHash },
      };
    }
    case 'OwnershipTransferred':
      return {
        label: a.isSale ? 'Sold' : 'Ownership Transferred',
        timeline: a.isSale ? 'Sold' : 'Ownership Transferred',
        ownership: a.isSale ? 'Sold' : 'Transferred',
        details: { fromRef: a.fromRef, toRef: a.toRef, isSale: a.isSale },
      };
    default:
      return { label: name, details: {} };
  }
}

/** Semua txHash yang didakwa oleh dokumen Mongo, dengan tempat ia disimpan. */
function databaseTxs(product) {
  const map = new Map();
  const add = (txHash, where, entry) => {
    if (typeof txHash !== 'string' || !txHash) return;
    const k = lower(txHash);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ where, entry });
  };
  add(product.blockchainHash, 'registration');
  for (const t of product.chainTxs || []) add(t?.txHash, 'chainTxs', t);
  for (const e of product.provenanceTimeline || []) add(e?.txHash, 'timeline', e);
  for (const r of product.ownershipHistory || []) add(r?.txHash, 'ownership', r);
  return map;
}

/** Bandingkan sejarah transaksi Mongo dengan event di rantaian. Pulangkan senarai masalah. */
function historyProblems(product, events, contractAddress) {
  const problems = [];
  const byTx = new Map(events.map((e) => [lower(e.txHash), e]));
  const reg = events.find((e) => e.name === 'ProductRegistered');

  for (const [tx, refs] of databaseTxs(product)) {
    const ev = byTx.get(tx);
    if (!ev) {
      problems.push(`Database lists transaction ${short(tx)} that is not a blockchain record of this product`);
      continue;
    }
    for (const { where, entry } of refs) {
      if (where === 'registration' && ev.name !== 'ProductRegistered') {
        problems.push(`Registration hash ${short(tx)} points to a "${ev.label}" transaction`);
      }
      if (where === 'chainTxs' && entry.blockNumber != null && Number(entry.blockNumber) !== ev.blockNumber) {
        problems.push(`Transaction ${short(tx)} is in block ${ev.blockNumber}, database says ${entry.blockNumber}`);
      }
      if (where === 'timeline') {
        const allowed = [].concat(ev.expect.timeline ?? []);
        if (allowed.length && !allowed.includes(entry.event)) {
          problems.push(`Timeline says "${entry.event}" but transaction ${short(tx)} recorded "${allowed[0]}"`);
        }
        if (ev.expect.noteOk && !ev.expect.noteOk(entry.note)) {
          problems.push(`The note on "${entry.event}" was changed after it was recorded on the blockchain`);
        }
      }
      if (where === 'ownership' && ev.expect.ownership && entry.type !== ev.expect.ownership) {
        problems.push(`Ownership record says "${entry.type}" but transaction ${short(tx)} recorded "${ev.expect.ownership}"`);
      }
    }
  }

  const missing = events.filter((e) => !e.inDatabase);
  if (missing.length) {
    problems.push(`${missing.length} blockchain action(s) are missing from the database: ${missing.map((e) => e.label).join(', ')}`);
  }
  if (reg && product.blockNumber != null && Number(product.blockNumber) !== reg.blockNumber) {
    problems.push(`Registration block is ${reg.blockNumber}, database says ${product.blockNumber}`);
  }
  if (product.contractAddress && lower(product.contractAddress) !== lower(contractAddress)) {
    problems.push(`Database says contract ${short(product.contractAddress)}, but the record is on ${short(contractAddress)}`);
  }
  return problems;
}

const preview = (v) => {
  const text = Array.isArray(v) ? v.join(', ') : v == null ? '' : typeof v === 'object' ? canonicalJson(v) : String(v);
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
};

/** Medan metadata teras yang berbeza: asal (IPFS, disahkan oleh hash di rantaian) vs MongoDB sekarang. */
function diffFields(original, current, prefix = '') {
  const out = [];
  const keys = new Set([...Object.keys(original || {}), ...Object.keys(current || {})]);
  for (const k of keys) {
    const a = original?.[k];
    const b = current?.[k];
    const field = `${prefix}${k}`;
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (isObj(a) && isObj(b)) out.push(...diffFields(a, b, `${field}.`));
    else if (canonicalJson(a ?? null) !== canonicalJson(b ?? null)) {
      out.push({ field, blockchain: preview(a), database: preview(b) });
    }
  }
  return out;
}

/** Semak salinan IPFS: CID sama dengan rantaian, dan kandungannya masih sepadan dengan dataHash. */
async function ipfsCheck(record, product) {
  const label = 'IPFS metadata matches the blockchain';
  const cid = record.metadataCid;
  if ((product.ipfsCid || '') !== (cid || '')) {
    return { check: check('ipfs', label, false, `Database CID ${short(product.ipfsCid, 14)} ≠ blockchain CID ${short(cid, 14)}`) };
  }
  if (!cid) return { check: check('ipfs', label, null, 'No IPFS metadata was recorded for this product') };
  if (!isCid(cid)) return { check: check('ipfs', label, false, 'The blockchain holds an invalid CID') };
  let text;
  try {
    const res = await fetchFromGateway(cid, 5000);
    if (!res.ok) return { check: check('ipfs', label, null, `IPFS copy not available on this node (HTTP ${res.status})`) };
    text = await res.text();
  } catch (err) {
    return { check: check('ipfs', label, null, `IPFS node unavailable: ${err.message}`) };
  }
  const ok = sha256Hex(text) === record.dataHash;
  let original = null;
  if (ok) {
    try {
      original = JSON.parse(text);
    } catch {
      original = null;
    }
  }
  return {
    check: check(
      'ipfs',
      label,
      ok,
      ok ? `CID ${short(cid, 14)}: its SHA-256 equals the blockchain hash` : 'The IPFS file does not match the blockchain hash'
    ),
    original,
  };
}

const networkView = (net) => ({ ...NETWORK, chainId: net.chainId, client: net.client, latestBlock: net.latestBlock });

function eventView(e, latestBlock, dbTxs) {
  const d = describe(e.name, e.args);
  return {
    name: e.name,
    label: d.label,
    txHash: e.txHash,
    blockNumber: e.blockNumber,
    logIndex: e.logIndex,
    timestamp: e.timestamp,
    confirmations: latestBlock - e.blockNumber + 1,
    details: d.details,
    inDatabase: dbTxs.has(lower(e.txHash)),
    expect: d, // dalaman sahaja (dibuang sebelum respons)
  };
}

const registrationView = (events) => {
  const r = events.find((e) => e.name === 'ProductRegistered');
  return r ? { txHash: r.txHash, blockNumber: r.blockNumber, timestamp: r.timestamp, confirmations: r.confirmations } : null;
};

const publicEvents = (events) => events.map(({ expect, ...rest }) => rest);

// Ringkasan bagi setiap semakan yang gagal (untuk mesej keputusan)
const FAIL_TEXT = {
  registered: 'blockchain record missing',
  database: 'database record deleted',
  dataHash: 'product details were changed',
  ipfs: 'IPFS metadata does not match',
  status: 'approval status differs',
  stage: 'supply chain stage differs',
  owner: 'owner differs',
  history: 'transaction history differs',
};

function finish(base, checks, extra) {
  const failed = checks.filter((c) => c.ok === false);
  const verdict = failed.length ? 'TAMPERED' : 'PASSED';
  const message = failed.length
    ? `TAMPERED: ${failed.map((c) => FAIL_TEXT[c.id] || c.label).join(', ')}`
    : 'Tamper check passed: the database matches the blockchain record';
  return { ...base, verdict, message, ...extra, integrity: { ...extra.integrity, checks } };
}

/** Semakan penuh bagi produk yang ADA dalam MongoDB. */
async function evaluate(product) {
  const productId = product.id;
  const { hash: databaseHash } = fingerprint(product);
  const net = await chainRead.network();
  const at = net.latestBlock; // semua bacaan pada blok yang sama
  const contractAddress = chain.contractAddress();
  const base = {
    productId,
    enabled: true,
    checkedAt: new Date().toISOString(),
    checkedAtBlock: at,
    network: networkView(net),
    contractAddress,
  };

  const record = await chainRead.record(productId, databaseHash, at);
  if (!record) {
    const empty = { record: null, registration: null, events: [] };
    if (!product.onChain) {
      return {
        ...base,
        verdict: 'NOT_ON_CHAIN',
        message: 'This product was created before the blockchain was enabled and has not been migrated yet',
        ...empty,
        integrity: { databaseHash, chainHash: null, hashMatches: false, changedFields: null, checks: [] },
      };
    }
    return finish(base, [
      check(
        'registered',
        'Product is registered on the blockchain',
        false,
        product.contractAddress && lower(product.contractAddress) !== lower(contractAddress)
          ? `The database says it was registered on contract ${short(product.contractAddress)}, not the current contract`
          : `The database claims transaction ${short(product.blockchainHash)}, but the contract has no record of this product`
      ),
    ], { ...empty, integrity: { databaseHash, chainHash: null, hashMatches: false, changedFields: null } });
  }

  // Event log: imbas dari blok pendaftaran (jika hash dalam Mongo disahkan oleh rantaian), jika tidak dari 0
  const fromBlock = (await chainRead.registrationBlock(productId, product.blockchainHash)) ?? 0;
  const dbTxs = databaseTxs(product);
  const events = (await chainRead.events(productId, fromBlock, at)).map((e) => eventView(e, at, dbTxs));
  const registration = registrationView(events);

  const { check: ipfs, original } = await ipfsCheck(record, product);
  const changedFields = !record.hashMatches && original ? diffFields(original, coreMetadata(product)) : null;

  const dbStage = stageIndex(product.supplyStage);
  const ownerRef = ownerRefOf(product); // produk contoh tanpa akaun -> legacyRef(id)
  const problems = historyProblems(product, events, contractAddress);

  const checks = [
    check(
      'registered',
      'Product is registered on the blockchain',
      true,
      registration ? `Block ${registration.blockNumber}, transaction ${short(registration.txHash)}` : 'Registered'
    ),
    check(
      'dataHash',
      'Product details match the on-chain fingerprint',
      record.hashMatches,
      record.hashMatches
        ? `SHA-256 of the database record equals the blockchain hash ${short(record.dataHash)}`
        : `Database SHA-256 ${short(databaseHash)} ≠ blockchain ${short(record.dataHash)}` +
            (changedFields?.length ? ` (changed: ${changedFields.map((f) => f.field).join(', ')})` : '')
    ),
    ipfs,
    check(
      'status',
      'Approval status matches the blockchain',
      chainStatusOf(product.status) === record.status,
      `Database: ${product.status || '(none)'} · Blockchain: ${record.status}`
    ),
    check(
      'stage',
      'Supply chain stage matches the blockchain',
      dbStage === record.stage,
      `Database: ${product.supplyStage || 'Registered'} · Blockchain: ${SUPPLY_STAGES[record.stage] ?? record.stage}`
    ),
    check(
      'owner',
      'Current owner matches the blockchain',
      ownerRef === record.ownerRef,
      ownerRef === record.ownerRef
        ? `${product.currentOwnerId ? 'Owner account' : 'Original artisan (no HAFA account)'} hash ${short(record.ownerRef)}`
        : `Database owner hash ${short(ownerRef)} ≠ blockchain ${short(record.ownerRef)}`
    ),
    check(
      'history',
      'Transaction history matches the blockchain',
      problems.length === 0,
      problems.length ? problems.join('; ') : `${events.length} blockchain transaction(s), all recorded in the database`
    ),
  ];

  return finish(base, checks, {
    record,
    registration,
    events: publicEvents(events),
    integrity: { databaseHash, chainHash: record.dataHash, hashMatches: record.hashMatches, changedFields },
  });
}

/** Produk TIADA dalam MongoDB tetapi wujud di rantaian -> rekod dipadam (tampering). Null jika tiada di mana-mana. */
async function missingFromDatabase(key) {
  if (!/^[\w-]{1,64}$/.test(key)) return null;
  const net = await chainRead.network();
  const at = net.latestBlock;
  const record = await chainRead.record(key, ZeroHash, at);
  if (!record) return null;
  const events = (await chainRead.events(key, 0, at)).map((e) => eventView(e, at, new Map()));
  const base = {
    productId: key,
    enabled: true,
    checkedAt: new Date().toISOString(),
    checkedAtBlock: at,
    network: networkView(net),
    contractAddress: chain.contractAddress(),
  };
  return finish(
    base,
    [check('database', 'Product record exists in the HAFA database', false, 'The blockchain has this product, but its database record was deleted')],
    {
      record: { ...record, hashMatches: false },
      registration: registrationView(events),
      events: publicEvents(events),
      integrity: { databaseHash: null, chainHash: record.dataHash, hashMatches: false, changedFields: null },
    }
  );
}

/**
 * Laporan blockchain + semakan tampering untuk GET /api/products/:id/chain.
 * Pulangkan null jika produk tidak dijumpai (Mongo dan rantaian). Melempar ChainError jika Besu tidak dapat dicapai.
 */
export async function chainReport(key) {
  const product = await findProduct(key);
  if (!chainEnabled()) {
    if (!product) return null;
    return {
      productId: product.id,
      enabled: false,
      verdict: 'DISABLED',
      message: 'Blockchain verification is not enabled on this server',
      checkedAt: new Date().toISOString(),
    };
  }
  if (!product) return missingFromDatabase(key);

  let report = await evaluate(product);
  if (report.verdict === 'TAMPERED') {
    // Transaksi mungkin baru disahkan sebelum Mongo sempat dikemas kini -> semak semula sekali
    const again = await Product.findById(product._id);
    if (!again) return missingFromDatabase(product.id);
    if (again.updatedAt?.getTime() !== product.updatedAt?.getTime()) report = await evaluate(again);
  }
  if (report.verdict === 'TAMPERED') console.warn(`Tamper check FAILED for ${report.productId}: ${report.message}`);
  return report;
}
