import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import User from '../models/User';
import { AuthRequest, authenticate, authorize, signToken, publicUser, forgetAccount } from '../middleware/auth';
import { EMAIL_RE, normalizePhone } from '../utils/validation';

const router = Router();
const ROLES = ['admin', 'manager', 'salesperson'];

/** Slow down password guessing: after 8 wrong tries for an account from one address, wait 15 minutes. */
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; first: number }>();
const attemptKey = (req: AuthRequest, email: string) => `${req.ip}|${email}`;
const lockedFor = (key: string) => {
  const f = failures.get(key);
  if (!f) return 0;
  if (Date.now() - f.first > LOCK_MS) { failures.delete(key); return 0; }
  return f.count >= MAX_FAILS ? LOCK_MS - (Date.now() - f.first) : 0;
};
const recordFailure = (key: string) => {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > LOCK_MS) failures.set(key, { count: 1, first: Date.now() });
  else f.count++;
  if (failures.size > 10000) failures.clear(); // bound memory
};

// POST /api/auth/login
router.post('/login', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const normalized = String(email).toLowerCase().trim();
    const key = attemptKey(req, normalized);
    const wait = lockedFor(key);
    if (wait > 0) {
      res.status(429).json({ error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60000)} minute(s), or ask the owner to reset it.` });
      return;
    }
    const user = await User.findOne({ email: normalized, is_active: true });
    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
      recordFailure(key);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    failures.delete(key);

    user.last_login = new Date();
    await user.save();

    res.json({ token: signToken(user), user: publicUser(user) });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/auth/register — admin creates a staff account
router.post('/register', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { employee_id, full_name, email, phone, password, role } = req.body;
    if (!employee_id?.trim() || !full_name?.trim() || !email || !password || !role) {
      res.status(400).json({ error: 'Employee ID, name, email, password and role are required.' });
      return;
    }
    if (!EMAIL_RE.test(email)) { res.status(400).json({ error: 'Email address is not valid.' }); return; }
    if (String(password).length < 6) { res.status(400).json({ error: 'Password must be at least 6 characters.' }); return; }
    if (!ROLES.includes(role)) { res.status(400).json({ error: 'Invalid role.' }); return; }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await User.findOne({ $or: [{ email: normalizedEmail }, { employee_id: employee_id.trim() }] });
    if (existing) {
      res.status(409).json({ error: 'A user with this email or employee ID already exists.' });
      return;
    }

    const user = await User.create({
      employee_id: employee_id.trim(),
      full_name: full_name.trim(),
      email: normalizedEmail,
      phone: normalizePhone(phone || ''),
      password_hash: await bcrypt.hash(String(password), 10),
      role,
    });

    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user!.id).select('-password_hash');
    if (!user || !user.is_active) {
      res.status(401).json({ error: 'Account not found or deactivated.' });
      return;
    }
    res.json({ user: publicUser(user) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/auth/password — change own password
router.put('/password', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      res.status(400).json({ error: 'Current and new password are required.' });
      return;
    }
    if (String(new_password).length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    const user = await User.findById(req.user!.id);
    if (!user || !(await bcrypt.compare(String(current_password), user.password_hash))) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }
    user.password_hash = await bcrypt.hash(String(new_password), 10);
    user.token_version = (user.token_version || 0) + 1; // sign out other devices
    await user.save();
    forgetAccount(String(user._id));
    res.json({ message: 'Password changed successfully.', token: signToken(user) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
