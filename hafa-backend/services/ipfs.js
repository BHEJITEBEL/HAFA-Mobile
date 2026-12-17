// Klien ringkas untuk nod IPFS tempatan (Kubo HTTP API).
//
//   IPFS_API_URL      cth. http://ipfs:5001  (API admin — HANYA dalam rangkaian Docker / localhost)
//   IPFS_GATEWAY_URL  cth. http://ipfs:8080  (gateway baca sahaja, Gateway.NoFetch = true)
//
// Jika IPFS_API_URL tidak ditetapkan (cth. hosting Render), IPFS dimatikan dan backend
// kembali menyimpan gambar pada cakera (/uploads) seperti dahulu.

const apiUrl = () => (process.env.IPFS_API_URL || '').replace(/\/+$/, '');
const gatewayUrl = () => (process.env.IPFS_GATEWAY_URL || '').replace(/\/+$/, '');

export const ipfsEnabled = () => Boolean(apiUrl());

// CIDv0 (Qm..., base58) atau CIDv1 base32 (b...). Tiada laluan / aksara lain dibenarkan.
const CID_RE = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,100})$/;
export const isCid = (s) => typeof s === 'string' && CID_RE.test(s);

export class IpfsError extends Error {}

async function call(path, init = {}, timeoutMs = 20000) {
  if (!ipfsEnabled()) throw new IpfsError('IPFS is not configured');
  let res;
  try {
    res = await fetch(`${apiUrl()}/api/v0/${path}`, { method: 'POST', ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new IpfsError(`IPFS node unreachable: ${err.message}`);
  }
  if (!res.ok) throw new IpfsError(`IPFS error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

/** Tambah & pin bait ke IPFS. Pulangkan CIDv1 (bafy...). */
export async function addBytes(bytes, filename = 'file', contentType = 'application/octet-stream') {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: contentType }), filename);
  const res = await call('add?cid-version=1&pin=true&quieter=true', { body: form });
  const data = await res.json();
  if (!isCid(data?.Hash)) throw new IpfsError('IPFS returned an invalid CID');
  return data.Hash;
}

/** Tambah & pin teks JSON (rentetan yang sudah dikanonikkan). */
export const addJson = (jsonText, filename = 'metadata.json') =>
  addBytes(Buffer.from(jsonText, 'utf8'), filename, 'application/json');

/** Adakah nod IPFS hidup? (untuk /api/health) */
export async function ipfsHealthy() {
  if (!ipfsEnabled()) return null;
  try {
    const res = await call('id', {}, 3000);
    return Boolean((await res.json())?.ID);
  } catch {
    return false;
  }
}

/** Ambil kandungan dari gateway tempatan (hanya kandungan yang dipin pada nod ini). */
export async function fetchFromGateway(cid, timeoutMs = 20000) {
  if (!isCid(cid)) throw new IpfsError('Invalid CID');
  const base = gatewayUrl();
  if (!base) throw new IpfsError('IPFS gateway is not configured');
  return fetch(`${base}/ipfs/${cid}`, { signal: AbortSignal.timeout(timeoutMs) });
}
