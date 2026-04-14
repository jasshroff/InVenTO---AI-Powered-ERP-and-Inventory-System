import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import { AuthRequest, authenticate } from '../middleware/auth';

const router = Router();

// POST /api/auth/login
router.post('/login', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    console.log(`🔐 Login attempt: ${email}`);
    const user = await User.findOne({ email: email.toLowerCase(), is_active: true });
    
    if (!user) {
      console.log('❌ Login failed: User not found in database.');
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    console.log(`✅ User found: ${user.full_name} (${user.role})`);
    const isValid = await bcrypt.compare(password, user.password_hash);
    
    if (!isValid) {
      console.log('❌ Login failed: Password mismatch.');
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    console.log('✨ Login successful!');

    user.last_login = new Date();
    await user.save();

    const token = jwt.sign(
      { id: user._id, email: user.email, role: user.role, full_name: user.full_name, employee_id: user.employee_id },
      process.env.JWT_SECRET || 'invento_jwt_secret',
      { expiresIn: (process.env.JWT_EXPIRES_IN || '24h') as any }
    );

    res.json({
      token,
      user: {
        id: user._id,
        employee_id: user.employee_id,
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        avatar_url: user.avatar_url,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/auth/register (admin only)
router.post('/register', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { employee_id, full_name, email, phone, password, role } = req.body;
    if (!employee_id || !full_name || !email || !password || !role) {
      res.status(400).json({ error: 'All fields are required.' });
      return;
    }

    const existing = await User.findOne({ $or: [{ email }, { employee_id }] });
    if (existing) {
      res.status(409).json({ error: 'User with this email or employee ID already exists.' });
      return;
    }

    const password_hash = await bcrypt.hash(password, 10);
    const user = await User.create({ employee_id, full_name, email, phone, password_hash, role });

    res.status(201).json({
      user: { id: user._id, employee_id: user.employee_id, full_name: user.full_name, email: user.email, role: user.role },
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user!.id).select('-password_hash');
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json({ user });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
