// Baca / kemas kini .env di folder utama HAFA-Mobile tanpa mengubah baris lain.
const fs = require('node:fs');
const path = require('node:path');

const ENV_FILE = path.join(__dirname, '..', '..', '.env');

function readEnv() {
  const out = {};
  if (!fs.existsSync(ENV_FILE)) return out;
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Tetapkan NAME=value: ganti baris sedia ada, atau tambah di hujung fail. */
function setEnvVar(name, value, comment) {
  const text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  const i = lines.findIndex((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
  if (i >= 0) {
    lines[i] = `${name}=${value}`;
  } else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (comment) lines.push(`# ${comment}`);
    lines.push(`${name}=${value}`);
  }
  fs.writeFileSync(ENV_FILE, lines.join(eol) + eol);
}

module.exports = { ENV_FILE, readEnv, setEnvVar };
