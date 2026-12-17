// Ujian asap pada rantaian Besu SEBENAR.
//   npm run smoke:besu
//
// 1) Semak kontrak utama (HAFA_CONTRACT_ADDRESS) — baca sahaja: kod wujud, peranan betul.
// 2) Deploy SALINAN SEMENTARA kontrak dan jalankan aliran penuh padanya
//    (daftar -> lulus -> peringkat -> jual -> sahkan -> tampering), supaya kontrak utama
//    tidak dicemari data ujian. Salinan sementara kekal di rantaian tetapi tidak digunakan.
const hre = require('hardhat');
const { readEnv } = require('./env');

const line = (k, v) => console.log(`  ${k.padEnd(28)} ${v}`);

async function main() {
  const { ethers } = hre;
  const [signer] = await ethers.getSigners();
  const sha = (s) => ethers.sha256(ethers.toUtf8Bytes(s));

  // ---- 1) kontrak utama ----
  const address = readEnv().HAFA_CONTRACT_ADDRESS;
  if (!address) throw new Error('Tiada HAFA_CONTRACT_ADDRESS dalam .env. Jalankan dahulu: npm run deploy:besu');
  const main = await ethers.getContractAt('HAFARegistry', address);
  console.log('Kontrak utama (baca sahaja):');
  line('alamat', address);
  line('kod wujud', (await ethers.provider.getCode(address)) !== '0x');
  line('REGISTRAR = dompet backend', await main.hasRole(await main.REGISTRAR_ROLE(), signer.address));
  line('AUTHORITY = dompet backend', await main.hasRole(await main.AUTHORITY_ROLE(), signer.address));
  line('bilangan produk', (await main.productCount()).toString());

  // ---- 2) aliran penuh pada salinan sementara ----
  console.log('\nAliran penuh pada salinan sementara:');
  const tmp = await ethers.deployContract('HAFARegistry', [signer.address]);
  await tmp.waitForDeployment();
  line('salinan sementara', await tmp.getAddress());

  const ID = 'SMOKE-001';
  const HASH = sha('{"name":"Smoke Test Songket"}');
  const artisan = sha('hafa-user:smoke-artisan');
  const buyer = sha('hafa-user:smoke-buyer');

  const step = async (label, txPromise) => {
    const r = await (await txPromise).wait();
    line(label, `blok ${r.blockNumber}  gas ${r.gasUsed}  yuran ${ethers.formatEther(r.gasUsed * r.gasPrice)} ETH  ${r.hash.slice(0, 18)}...`);
    return r;
  };
  await step('registerProduct', tmp.registerProduct(ID, HASH, 'bafkreismoketest', artisan));
  await step('setStatus(Verified)', tmp.setStatus(ID, 2, 'Smoke test approval'));
  await step('addStage(Listed for Sale)', tmp.addStage(ID, 7, artisan, ethers.ZeroHash));
  const sale = await step('transferOwnership', tmp.transferOwnership(ID, buyer));

  const ok = await tmp.verify(ID, HASH);
  const bad = await tmp.verify(ID, sha('{"name":"Smoke Test Songket","price":"RM 1"}'));
  const p = await tmp.getProduct(ID);
  line('verify (data asal)', `registered=${ok.registered} hashMatches=${ok.hashMatches}`);
  line('verify (data diubah)', `registered=${bad.registered} hashMatches=${bad.hashMatches}  -> TAMPERED`);
  line('peringkat / pemilik', `${p.stage} (Sold) / ${p.ownerRef === buyer ? 'pembeli' : '??'}`);

  // Log event dibaca semula dari rantaian (ini yang akan dipaparkan oleh aplikasi)
  const events = await tmp.queryFilter('*', 0, sale.blockNumber);
  console.log(`\nEvent dari rantaian (${events.length}):`);
  for (const e of events) line(e.fragment?.name ?? 'Unknown', `blok ${e.blockNumber}`);

  const pass = ok.hashMatches && !bad.hashMatches && p.stage === 8n && p.ownerRef === buyer;
  console.log(pass ? '\nUJIAN ASAP LULUS' : '\nUJIAN ASAP GAGAL');
  if (!pass) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
