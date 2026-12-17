import { Router } from 'express';
import { Readable } from 'node:stream';
import { fetchFromGateway, ipfsEnabled, isCid } from '../services/ipfs.js';

const router = Router();

// Jenis kandungan yang dibenarkan disajikan (gambar produk + metadata JSON)
const ALLOWED = /^(image\/(jpeg|png|webp)|application\/json|text\/plain)/;

// GET /ipfs/<CID>  -> kandungan dari nod IPFS tempatan (hanya yang dipin pada nod ini).
// Port IPFS tidak didedahkan; aplikasi mengambil gambar melalui API ini sahaja.
router.get('/:cid', async (req, res, next) => {
  try {
    const { cid } = req.params;
    if (!ipfsEnabled()) return res.status(404).json({ error: 'IPFS is not enabled on this server' });
    if (!isCid(cid)) return res.status(400).json({ error: 'Invalid CID' });

    let upstream;
    try {
      upstream = await fetchFromGateway(cid);
    } catch {
      return res.status(503).json({ error: 'IPFS node unavailable' });
    }
    if (!upstream.ok || !upstream.body) {
      // Gateway.NoFetch: CID yang tiada pada nod ini -> tidak dijumpai
      return res.status(upstream.status === 500 || upstream.status === 404 ? 404 : 502).json({ error: 'Content not found' });
    }
    const type = upstream.headers.get('content-type') || 'application/octet-stream';
    if (!ALLOWED.test(type)) {
      await upstream.body.cancel();
      return res.status(415).json({ error: 'Unsupported content type' });
    }
    res.setHeader('Content-Type', type);
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    // Beralamat kandungan: CID yang sama sentiasa kandungan yang sama -> cache selama-lamanya
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', `"${cid}"`);
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (err) {
    next(err);
  }
});

export default router;
