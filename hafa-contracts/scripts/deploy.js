// Deploy HAFARegistry ke rangkaian Besu persendirian.
//   npm run deploy:besu
//
// Hasil:
//   .env (utama)                         HAFA_CONTRACT_ADDRESS=0x...
//   deployments/besu.json                maklumat deploy (alamat, blok, tx) — tidak di-commit
//   ../hafa-backend/contracts/HAFARegistry.json   ABI untuk backend (Langkah 5)
//
// Selamat dijalankan semula: jika kontrak sudah wujud di alamat dalam .env, ia TIDAK deploy semula
// (data produk sedia ada akan "hilang" jika anda bertukar ke kontrak baharu).
// Paksa deploy baharu:  $env:FORCE_REDEPLOY=1; npm run deploy:besu
const fs = require('node:fs');
const path = require('node:path');
const hre = require('hardhat');
const { readEnv, setEnvVar } = require('./env');

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error('Tiada CHAIN_PRIVATE_KEY dalam .env. Jalankan dahulu: npm run wallet');

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  console.log(`Rangkaian : ${network.name} (chainId ${chainId})`);
  console.log(`Deployer  : ${deployer.address}`);

  const existing = readEnv().HAFA_CONTRACT_ADDRESS;
  if (existing && !process.env.FORCE_REDEPLOY) {
    const code = await ethers.provider.getCode(existing);
    if (code && code !== '0x') {
      console.log(`Kontrak sudah wujud di ${existing} — tidak deploy semula. (FORCE_REDEPLOY=1 untuk paksa)`);
      return;
    }
    console.log(`Alamat ${existing} dalam .env tiada kontrak pada rantaian ini — deploy baharu.`);
  }

  const registry = await ethers.deployContract('HAFARegistry', [deployer.address]);
  const tx = registry.deploymentTransaction();
  const receipt = await tx.wait();
  const address = await registry.getAddress();

  console.log(`Kontrak   : ${address}`);
  console.log(`Tx hash   : ${receipt.hash}`);
  console.log(`Blok      : ${receipt.blockNumber}   gas: ${receipt.gasUsed}   yuran: ${ethers.formatEther(receipt.gasUsed * receipt.gasPrice)} ETH`);

  // 1) .env
  setEnvVar('HAFA_CONTRACT_ADDRESS', address, 'Alamat kontrak HAFARegistry pada Besu (dijana oleh npm run deploy:besu)');

  // 2) deployments/besu.json
  const outDir = path.join(__dirname, '..', 'deployments');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, `${network.name}.json`),
    JSON.stringify(
      {
        contract: 'HAFARegistry',
        address,
        chainId,
        deployer: deployer.address,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
        deployedAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n'
  );

  // 3) ABI untuk backend
  const artifact = await hre.artifacts.readArtifact('HAFARegistry');
  const abiDir = path.join(__dirname, '..', '..', 'hafa-backend', 'contracts');
  fs.mkdirSync(abiDir, { recursive: true });
  fs.writeFileSync(
    path.join(abiDir, 'HAFARegistry.json'),
    JSON.stringify({ contractName: artifact.contractName, abi: artifact.abi }, null, 2) + '\n'
  );
  console.log('Disimpan: .env (HAFA_CONTRACT_ADDRESS), deployments/, hafa-backend/contracts/HAFARegistry.json');
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
