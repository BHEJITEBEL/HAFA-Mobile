import { Router } from 'express';
import mongoose from 'mongoose';
import User, { ROLES } from '../models/User.js';
import Product from '../models/Product.js';
import { requireRole } from '../middleware/auth.js';
import { chain } from '../services/chain.js';
import { withTx, writeChain } from '../services/chainWrite.js';

const router = Router();

// Semua laluan di sini hanya untuk Administrator
router.use(...requireRole('administrator'));

// GET /api/admin/users?role=artisan&q=ali
router.get('/users', async (req, res, next) => {
  try {
    const filter = {};
    if (typeof req.query.role === 'string' && ROLES.includes(req.query.role)) filter.role = req.query.role;
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const rx = { $regex: req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      filter.$or = [{ name: rx }, { email: rx }];
    }
    const users = await User.find(filter).sort({ createdAt: -1 }).limit(500);

    // Bilangan produk setiap artisan (untuk paparan)
    const counts = await Product.aggregate([
      { $match: { artisanUserId: { $in: users.map((u) => String(u._id)) } } },
      { $group: { _id: '$artisanUserId', n: { $sum: 1 } } },
    ]);
    const byId = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    res.json(users.map((u) => ({ ...u.toJSON(), productCount: byId[String(u._id)] || 0 })));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/users/:id  { artisanVerified?, active?, role? }
router.patch('/users/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ error: 'User not found' });
    const user = await User.findById(id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const self = String(req.user._id) === id;
    const b = req.body ?? {};

    if (typeof b.role === 'string') {
      if (!ROLES.includes(b.role)) return res.status(400).json({ error: 'Unknown role' });
      if (self && b.role !== 'administrator') {
        return res.status(400).json({ error: 'You cannot remove your own administrator role' });
      }
      user.role = b.role;
    }
    if (typeof b.active === 'boolean') {
      if (self && !b.active) return res.status(400).json({ error: 'You cannot deactivate your own account' });
      user.active = b.active;
    }
    let verifyChanged = false;
    if (typeof b.artisanVerified === 'boolean' && b.artisanVerified !== user.artisanVerified) {
      if (b.artisanVerified && user.role !== 'artisan') {
        return res.status(400).json({ error: 'Only artisan accounts can be verified as artisans' });
      }
      user.artisanVerified = b.artisanVerified;
      user.verifiedAt = b.artisanVerified ? new Date() : undefined;
      verifyChanged = true;
    }
    await user.save();

    // Kemas kini lencana "Verified Artisan" pada semua produk artisan ini
    if (verifyChanged) {
      await Product.updateMany({ artisanUserId: id }, { $set: { 'artisan.verified': user.artisanVerified } });
    }
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

const isPending = (s) => s === 'Pending' || s === 'Pending Verification' || !s;

const klTime = () =>
  new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' });

// PATCH /api/admin/products/:id/status  { status: "Verified" | "Rejected", reason }
// Pihak Berkuasa Warisan meluluskan / menolak produk. Peraturan sama seperti kontrak:
//   Pending -> Verified | Rejected,   Verified -> Rejected (batal kelulusan).   Rejected = muktamad.
router.patch('/products/:id/status', async (req, res, next) => {
  try {
    const key = String(req.params.id);
    const product = await Product.findOne({ $or: [{ id: key }, { verificationId: key }] });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const status = req.body?.status;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (status !== 'Verified' && status !== 'Rejected') {
      return res.status(400).json({ error: 'status must be "Verified" or "Rejected"' });
    }
    if (status === 'Rejected' && reason.length < 3) {
      return res.status(400).json({ error: 'Please give a reason for rejecting' });
    }
    const pending = isPending(product.status);
    const allowed = (pending && (status === 'Verified' || status === 'Rejected')) || (product.status === 'Verified' && status === 'Rejected');
    if (!allowed) {
      return res.status(409).json({ error: `Cannot change status from "${product.status}" to "${status}"` });
    }

    // Blockchain dahulu (kontrak menguatkuasakan peralihan yang sama)
    const { tx, sent } = await writeChain(res, product, () => chain.setStatus(product.id, status, reason));
    if (sent) return;

    const date = new Date().toISOString().slice(0, 10);
    const approved = status === 'Verified';
    const revoked = !pending && !approved;
    const record = {
      owner: 'Heritage Authority',
      date,
      type: approved ? 'Authority Approval' : revoked ? 'Approval Revoked' : 'Authority Rejection',
      verificationBadge: approved,
      ...(tx ? { txHash: tx.txHash } : {}),
    };
    const event = {
      event: approved ? 'Heritage Authority Approval' : revoked ? 'Approval Revoked by Heritage Authority' : 'Rejected by Heritage Authority',
      date,
      timestamp: klTime(),
      responsible: req.user.name,
      verified: true,
      ...(reason ? { note: reason } : {}),
      ...(tx ? { txHash: tx.txHash } : {}),
    };

    const updated = await Product.findOneAndUpdate(
      { _id: product._id, status: product.status },
      withTx({ $set: { status }, $push: { ownershipHistory: record, provenanceTimeline: event } }, tx),
      { new: true }
    );
    if (!updated) {
      if (tx) console.error(`Mongo/chain mismatch: status ${status} for ${product.id} recorded on chain (${tx.txHash}) but not saved`);
      return res.status(409).json({ error: 'Product changed, please refresh and try again' });
    }
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

export default router;
