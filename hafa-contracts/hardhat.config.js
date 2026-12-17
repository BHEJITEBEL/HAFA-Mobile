require('@nomicfoundation/hardhat-toolbox');

// Kunci deployer untuk rangkaian Besu (Langkah 3). Disimpan dalam hafa-contracts/.env (tidak di-commit).
const fs = require('node:fs');
const path = require('node:path');
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}
const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: '0.8.28',
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // Genesis Besu kita mengaktifkan sehingga Shanghai (bukan Cancun)
      evmVersion: 'shanghai',
    },
  },
  networks: {
    // Rantaian Besu persendirian (docker compose, hanya localhost)
    besu: {
      url: process.env.BESU_RPC_URL || 'http://127.0.0.1:8545',
      chainId: 13370,
      gasPrice: 0, // rangkaian gas percuma
      accounts: deployerKey ? [deployerKey] : [],
    },
  },
};
