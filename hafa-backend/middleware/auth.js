import jwt from 'jsonwebtoken';
import User from '../models/User.js';

export const TOKEN_TTL = '30d';

export const jwtSecret = () => {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new Error('JWT_SECRET is missing or too short (min 16 characters)');
  return s;
};

export const signToken = (user) =>
  jwt.sign({ sub: String(user._id), role: user.role }, jwtSecret(), { expiresIn: TOKEN_TTL });

// Header: Authorization: Bearer <token>  ->  req.auth = { sub, role }
export const requireAuth = (req, res, next) => {
  const [scheme, token] = String(req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) return res.status(401).json({ error: 'Login required' });
  try {
    req.auth = jwt.verify(token, jwtSecret());
    return next();
  } catch {
    return res.status(401).json({ error: 'Session expired, please log in again' });
  }
};

// Muat pengguna dari DB (bukan dari token) supaya perubahan peranan / akaun dinyahaktifkan
// oleh admin berkuat kuasa serta-merta.  ->  req.user
export const loadUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.auth.sub);
    if (!user) return res.status(401).json({ error: 'Account no longer exists' });
    if (user.active === false) return res.status(403).json({ error: 'This account has been deactivated' });
    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
};

// requireRole('artisan', 'administrator')  ->  [requireAuth, loadUser, semak peranan]
export const requireRole = (...roles) => [
  requireAuth,
  loadUser,
  (req, res, next) =>
    roles.includes(req.user.role)
      ? next()
      : res.status(403).json({ error: `Only ${roles.join(' or ')} accounts can do this` }),
];

export const requireUser = [requireAuth, loadUser];
