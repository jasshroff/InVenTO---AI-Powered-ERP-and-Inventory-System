import { Router, Response } from 'express';
import User from '../models/User';
import bcrypt from 'bcryptjs';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';

const router = Router();

// GET /api/staff
router.get('/', authenticate, authorize('admin', 'manager'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const staff = await User.find().select('-password_hash').sort({ createdAt: -1 });
    res.json({ staff });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/staff/:id
router.get('/:id', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.params.id).select('-password_hash');
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    res.json({ user });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/staff/:id
router.put('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { full_name, email, phone, role, is_active } = req.body;
    if (!full_name || !email || !role) {
      res.status(400).json({ error: 'Full name, email, and role are mandatory.' });
      return;
    }
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { full_name, email, phone, role, is_active },
      { new: true }
    ).select('-password_hash');
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    res.json({ user });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/staff/:id/password
router.put('/:id/password', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { password } = req.body;
    if (!password || password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    const password_hash = await bcrypt.hash(password, 10);
    await User.findByIdAndUpdate(req.params.id, { password_hash });
    res.json({ message: 'Password updated successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/staff/:id
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await User.findByIdAndUpdate(req.params.id, { is_active: false }, { new: true });
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    res.json({ message: 'Staff deactivated.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
