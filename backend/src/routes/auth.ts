import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import User from '../models/User';
import { AuthRequest, authenticate, authorize, signToken, publicUser } from '../middleware/auth';
import { EMAIL_RE, normalizePhone } from '../utils/validation';

const router = Router();
const ROLES = ['admin', 'manager', 'salesperson'];

// POST /api/auth/login
router.post('/login', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim(), is_active: true });
    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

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
    await user.save();
    res.json({ message: 'Password changed successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
