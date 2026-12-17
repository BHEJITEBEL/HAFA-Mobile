import { Router } from 'express';
import mongoose from 'mongoose';
import User, { ROLES } from '../models/User.js';
import Product from '../models/Product.js';
import { requireRole } from '../middleware/auth.js';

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

export default router;
