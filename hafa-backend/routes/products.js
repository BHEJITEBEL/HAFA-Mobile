import { Router } from 'express';
import Product from '../models/Product.js';
import User from '../models/User.js';
import { requireRole, requireUser } from '../middleware/auth.js';
import { MANUAL_STAGES, SUPPLY_STAGES, stageIndex } from '../models/supplyStages.js';
import { addJson, ipfsEnabled, isCid, IpfsError } from '../services/ipfs.js';
import { fingerprint } from '../services/metadata.js';
import { chain, chainEnabled, ChainError } from '../services/chain.js';
import { chainFail, withTx, writeChain } from '../services/chainWrite.js';
import { chainReport } from '../services/tamperCheck.js';

const router = Router();

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const keyFilter = (key) => ({ $or: [{ id: key }, { verificationId: key }] });

// GET /api/products?category=Songket&status=Verified&q=batik
router.get('/', async (req, res, next) => {
  try {
    const { category, status, q } = req.query;
    const filter = {};
    if (typeof category === 'string') filter.category = category;
    if (typeof status === 'string') filter.status = status;
    if (typeof q === 'string' && q.trim()) {
      filter.name = { $regex: escapeRegex(q.trim()), $options: 'i' };
    }
    const products = await Product.find(filter).sort({ id: 1 });
    res.json(products);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/mine  -> produk yang saya daftar (artisan) atau saya miliki sekarang
router.get('/mine', ...requireUser, async (req, res, next) => {
  try {
    const me = String(req.user._id);
    const products = await Product.find({ $or: [{ artisanUserId: me }, { currentOwnerId: me }] }).sort({ id: 1 });
    res.json(products);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/meta/stages  -> senarai peringkat rantaian bekalan
router.get('/meta/stages', (_req, res) => res.json({ stages: SUPPLY_STAGES, manual: MANUAL_STAGES }));

// GET /api/products/:id  (terima "HP001" atau verificationId)
router.get('/:id', async (req, res, next) => {
  try {
    const product = await Product.findOne(keyFilter(String(req.params.id)));
    if (!product) return res.status(404).json({ error: 'Product not found' });
    res.json(product);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/chain  -> rekod blockchain sebenar + semakan tampering (awam: pelancong mengimbas)
// verdict: PASSED | TAMPERED | NOT_ON_CHAIN (produk lama belum dimigrasi) | DISABLED (tiada blockchain)
router.get('/:id/chain', async (req, res, next) => {
  try {
    const report = await chainReport(String(req.params.id));
    if (!report) return res.status(404).json({ error: 'Product not found' });
    res.set('Cache-Control', 'no-store'); // sentiasa semakan langsung
    res.json(report);
  } catch (err) {
    if (err instanceof ChainError) return chainFail(res, err);
    next(err);
  }
});

// POST /api/products/:id/scan  { method: "qr" | "nfc" | "manual" }
// Merekod bilangan imbasan / permintaan pengesahan untuk statistik artisan
router.post('/:id/scan', async (req, res, next) => {
  try {
    const method = str(req.body?.method, 10);
    const inc = { verificationRequests: 1 };
    if (method === 'qr' || method === 'nfc') inc.touristScans = 1;
    const product = await Product.findOneAndUpdate(
      keyFilter(String(req.params.id)),
      { $inc: inc },
      { new: true }
    );
    if (!product) return res.status(404).json({ error: 'Product not found' });
    res.json({ ok: true, touristScans: product.touristScans, verificationRequests: product.verificationRequests });
  } catch (err) {
    next(err);
  }
});

const kualaLumpurTime = () => {
  try {
    return new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Kuala_Lumpur',
    });
  } catch {
    return new Date().toISOString().slice(11, 16);
  }
};

const nextNumber = async () => {
  const rows = await Product.find({}, 'id').lean();
  const nums = rows.map((r) => Number(String(r.id).replace(/\D/g, ''))).filter(Number.isFinite);
  return Math.max(0, ...nums) + 1;
};

// POST /api/products  -> daftar produk baharu (status: Pending Verification)
// Hanya akaun artisan / admin yang log masuk. Produk dipautkan kepada akaun pendaftar.
// Metadata teras dipin ke IPFS (ipfsCid sebenar) + cap jari SHA-256 (metadataHash),
// kemudian didaftar di kontrak HAFARegistry (blockchainHash = hash transaksi sebenar).
router.post('/', ...requireRole('artisan', 'administrator'), async (req, res, next) => {
  try {
    const me = req.user;
    const meId = String(me._id);
    const b = req.body ?? {};
    const a = b.artisan ?? {};
    const name = str(b.name, 200);
    const artisanName = str(a.name, 200);
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (!artisanName) return res.status(400).json({ error: 'artisan.name is required' });

    const images = (Array.isArray(b.images) ? b.images : [])
      .filter(
        (u) =>
          typeof u === 'string' &&
          (u.startsWith('/uploads/') || (u.startsWith('/ipfs/') && isCid(u.slice(6))) || /^https?:\/\//.test(u))
      )
      .slice(0, 6);
    const materials = (Array.isArray(b.materials) ? b.materials : [])
      .map((m) => str(m, 100))
      .filter(Boolean)
      .slice(0, 20);

    const today = new Date().toISOString().slice(0, 10);
    const year = new Date().getFullYear();
    const time = kualaLumpurTime();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const num = String((await nextNumber()) + attempt).padStart(3, '0');
      const doc = {
        id: `HP${num}`,
        name,
        category: str(b.category, 100),
        description: str(b.description),
        culturalSignificance: str(b.culturalSignificance),
        artisan: {
          name: artisanName,
          location: str(a.location, 200),
          experience: str(a.experience, 100),
          verified: me.artisanVerified === true,
          bio: str(a.bio),
        },
        materials,
        productionDate: str(b.productionDate, 20) || today,
        productionMethod: str(b.productionMethod),
        price: str(b.price, 50),
        images,
        verificationId: `HAFA-${year}-NEW-${num}`,
        blockchainHash: '',
        heritagePassportNumber: `MY-HRTG-${year}-NEW-${num}`,
        status: 'Pending Verification',
        ownershipHistory: [
          { owner: artisanName, date: today, type: 'Created', verificationBadge: false },
        ],
        provenanceTimeline: [
          { event: 'Product Registered', date: today, timestamp: time, responsible: artisanName, verified: true },
        ],
        artisanUserId: meId,
        currentOwnerId: meId,
        currentOwnerName: artisanName,
        supplyStage: 'Registered',
        touristScans: 0,
        verificationRequests: 0,
      };
      // Cap jari SHA-256 metadata teras (disimpan di blockchain)
      const { json, hash } = fingerprint(doc);
      doc.metadataHash = hash;

      // 1) Simpan dahulu untuk menempah ID unik
      let product;
      try {
        product = await Product.create(doc);
      } catch (err) {
        if (err?.code === 11000) continue; // ID sudah diguna -> cuba nombor seterusnya
        throw err;
      }

      try {
        // 2) Pin metadata ke IPFS -> CID sebenar
        if (ipfsEnabled()) product.ipfsCid = await addJson(json, `${doc.id}.json`);
        // 3) Daftar di blockchain -> hash transaksi & nombor blok sebenar
        if (chainEnabled()) {
          const tx = await chain.registerProduct(doc.id, hash, product.ipfsCid || '', meId);
          product.blockchainHash = tx.txHash;
          product.blockNumber = tx.blockNumber;
          product.contractAddress = chain.contractAddress();
          product.onChain = true;
          product.chainTxs = [tx];
          product.provenanceTimeline[0] = { ...product.provenanceTimeline[0], txHash: tx.txHash };
          product.markModified('provenanceTimeline');
        }
        await product.save();
        return res.status(201).json(product);
      } catch (err) {
        await Product.deleteOne({ _id: product._id }); // batalkan tempahan
        // ID sudah wujud di rantaian (cth. selepas pangkalan data ditetapkan semula) -> nombor seterusnya
        if (err instanceof ChainError && err.reason === 'ProductAlreadyRegistered') continue;
        if (err instanceof IpfsError) {
          console.error(err.message);
          return res.status(503).json({ error: 'Metadata storage (IPFS) is unavailable. Please try again later.' });
        }
        if (err instanceof ChainError) return chainFail(res, err);
        throw err;
      }
    }
    return res.status(409).json({ error: 'Could not allocate a product id, please retry' });
  } catch (err) {
    next(err);
  }
});

const canManage = (user, product) =>
  user.role === 'administrator' || (product.artisanUserId && product.artisanUserId === String(user._id));

// POST /api/products/:id/stages  { stage, note }
// Artisan pendaftar (atau admin) merekod peringkat rantaian bekalan seterusnya.
// Peringkat hanya boleh bergerak ke hadapan; "Sold" direkod oleh pindah milik.
router.post('/:id/stages', ...requireUser, async (req, res, next) => {
  try {
    const product = await Product.findOne(keyFilter(String(req.params.id)));
    if (!product) return res.status(404).json({ error: 'Product not found' });
    if (!canManage(req.user, product)) {
      return res.status(403).json({ error: 'Only the artisan who registered this product can add stages' });
    }
    if (product.status === 'Rejected') return res.status(409).json({ error: 'This product was rejected' });

    const stage = str(req.body?.stage, 60);
    const note = str(req.body?.note, 300);
    if (!MANUAL_STAGES.includes(stage)) return res.status(400).json({ error: 'Unknown supply chain stage' });
    const current = product.supplyStage || 'Registered';
    if (stageIndex(stage) <= stageIndex(current)) {
      return res.status(409).json({ error: `Stage must come after "${current}"` });
    }

    const event = {
      event: stage,
      date: new Date().toISOString().slice(0, 10),
      timestamp: kualaLumpurTime(),
      responsible: req.user.name,
      // Disahkan jika direkod oleh admin atau artisan yang telah disahkan
      verified: req.user.role === 'administrator' || req.user.artisanVerified === true,
      ...(note ? { note } : {}),
    };

    // Blockchain dahulu: kontrak juga menguatkuasakan peringkat ke hadapan sahaja
    const { tx, sent } = await writeChain(res, product, () =>
      chain.addStage(product.id, stageIndex(stage), String(req.user._id), note)
    );
    if (sent) return;
    if (tx) event.txHash = tx.txHash;

    // Syarat supplyStage = current mengelak dua kemas kini serentak.
    // Dokumen contoh lama tiada medan supplyStage (Mongoose memaparkan lalai "Registered").
    const sameStage = current === 'Registered' ? { $in: ['Registered', null] } : current;
    const updated = await Product.findOneAndUpdate(
      { _id: product._id, supplyStage: sameStage },
      withTx({ $set: { supplyStage: stage }, $push: { provenanceTimeline: event } }, tx),
      { new: true }
    );
    if (!updated) {
      if (tx) console.error(`Mongo/chain mismatch: stage ${stage} for ${product.id} recorded on chain (${tx.txHash}) but not saved`);
      return res.status(409).json({ error: 'Product changed, please refresh and try again' });
    }
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// POST /api/products/:id/transfer  { toEmail }
// Pemilik semasa (atau admin) memindahkan pemilikan kepada akaun lain (cth. pembeli).
router.post('/:id/transfer', ...requireUser, async (req, res, next) => {
  try {
    const product = await Product.findOne(keyFilter(String(req.params.id)));
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const meId = String(req.user._id);
    const isAdmin = req.user.role === 'administrator';
    if (!isAdmin && product.currentOwnerId !== meId) {
      return res.status(403).json({ error: 'Only the current owner can transfer this product' });
    }
    if (product.status !== 'Verified') {
      return res.status(409).json({ error: 'Only products verified by the Heritage Authority can change owner' });
    }

    const toEmail = str(req.body?.toEmail, 200).toLowerCase();
    if (!toEmail) return res.status(400).json({ error: 'Enter the new owner\'s email' });
    const to = await User.findOne({ email: toEmail });
    if (!to || to.active === false) return res.status(404).json({ error: 'No active HAFA account uses that email' });
    const toId = String(to._id);
    if (toId === product.currentOwnerId) return res.status(400).json({ error: 'That account already owns this product' });

    const date = new Date().toISOString().slice(0, 10);
    const fromName = product.currentOwnerName || product.artisan?.name || 'Unknown';
    // Jualan pertama dari artisan = jualan akhir rantaian bekalan
    const firstSale = stageIndex(product.supplyStage) < stageIndex('Sold');
    const record = { owner: to.name, date, type: firstSale ? 'Sold' : 'Transferred', from: fromName, verificationBadge: true };
    const event = {
      event: firstSale ? 'Sold' : 'Ownership Transferred',
      date,
      timestamp: kualaLumpurTime(),
      responsible: `${fromName} → ${to.name}`,
      verified: true,
    };
    const set = { currentOwnerId: toId, currentOwnerName: to.name };
    if (firstSale) set.supplyStage = 'Sold';

    // Blockchain dahulu: kontrak menyemak status Verified & pemilik baharu
    const { tx, sent } = await writeChain(res, product, () => chain.transferOwnership(product.id, toId));
    if (sent) return;
    if (tx) {
      record.txHash = tx.txHash;
      event.txHash = tx.txHash;
    }

    const updated = await Product.findOneAndUpdate(
      { _id: product._id, currentOwnerId: product.currentOwnerId ?? null },
      withTx({ $set: set, $push: { ownershipHistory: record, provenanceTimeline: event } }, tx),
      { new: true }
    );
    if (!updated) {
      if (tx) console.error(`Mongo/chain mismatch: transfer of ${product.id} recorded on chain (${tx.txHash}) but not saved`);
      return res.status(409).json({ error: 'Ownership changed, please refresh and try again' });
    }
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

export default router;
