// Jana dompet backend HAFA (sekali sahaja) dan simpan kunci peribadi dalam .env utama.
//   npm run wallet
//
// Dompet ini menandatangani semua transaksi blockchain bagi pihak pengguna dan memegang
// peranan REGISTRAR + AUTHORITY dalam kontrak. Kunci TIDAK dipaparkan dan TIDAK di-commit.
// Rangkaian Besu kita bergas percuma, jadi dompet ini tidak memerlukan baki.
const { Wallet } = require('ethers');
const { ENV_FILE, readEnv, setEnvVar } = require('./env');

const env = readEnv();
if (env.CHAIN_PRIVATE_KEY) {
  const addr = new Wallet(env.CHAIN_PRIVATE_KEY).address;
  console.log(`CHAIN_PRIVATE_KEY sudah wujud dalam ${ENV_FILE}`);
  console.log(`Alamat dompet backend: ${addr}`);
  console.log('Tiada perubahan. (Padam baris itu secara manual jika benar-benar mahu dompet baharu.)');
  process.exit(0);
}

const w = Wallet.createRandom();
setEnvVar('CHAIN_PRIVATE_KEY', w.privateKey, 'Dompet backend HAFA untuk blockchain Besu (RAHSIA - jangan kongsi / commit)');
console.log(`Dompet baharu disimpan dalam ${ENV_FILE}`);
console.log(`Alamat dompet backend: ${w.address}`);
