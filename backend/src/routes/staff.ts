import { Router, Response } from 'express';
import User from '../models/User';
import bcrypt from 'bcryptjs';
import { AuthRequest, authenticate, authorize, allow, forgetAccount } from '../middleware/auth';
import { EMAIL_RE, guardObjectIdParam, normalizePhone, pick } from '../utils/validation';

const router = Router();
guardObjectIdParam(router);

const ROLES = ['admin', 'manager', 'salesperson'];

/** Prevent the store from ending up with no active admin. */
const wouldRemoveLastAdmin = async (userId: string, nextRole?: string, nextActive?: boolean): Promise<boolean> => {
  const user = await User.findById(userId);
  if (!user || user.role !== 'admin' || !user.is_active) return false;
  const losingAdmin = (nextRole !== undefined && nextRole !== 'admin') || nextActive === false;
  if (!losingAdmin) return false;
  const admins = await User.countDocuments({ role: 'admin', is_active: true });
  return admins <= 1;
};

// GET /api/staff
router.get('/', authenticate, allow('staff_view'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const staff = await User.find().select('-password_hash').sort({ createdAt: 1 });
    res.json({ staff });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/staff/:id
router.get('/:id', authenticate, allow('staff_view'), async (req: AuthRequest, res: Response): Promise<void> => {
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
    const update: Record<string, any> = pick(req.body, ['full_name', 'email', 'phone', 'role', 'is_active'] as const);

    if (update.full_name !== undefined && !String(update.full_name).trim()) {
      res.status(400).json({ error: 'Name cannot be empty.' }); return;
    }
    if (update.email !== undefined) {
      update.email = String(update.email).toLowerCase().trim();
      if (!EMAIL_RE.test(update.email)) { res.status(400).json({ error: 'Email address is not valid.' }); return; }
      const clash = await User.findOne({ email: update.email, _id: { $ne: req.params.id } });
      if (clash) { res.status(409).json({ error: 'Another user already uses this email.' }); return; }
    }
    if (update.phone !== undefined) update.phone = normalizePhone(update.phone);
    if (update.role !== undefined && !ROLES.includes(update.role)) {
      res.status(400).json({ error: 'Invalid role.' }); return;
    }
    if (update.is_active !== undefined) update.is_active = Boolean(update.is_active);
    if (req.params.id === req.user!.id && (update.is_active === false || (update.role && update.role !== req.user!.role))) {
      res.status(400).json({ error: 'You cannot deactivate your own account or change your own role.' });
      return;
    }

    if (await wouldRemoveLastAdmin(req.params.id as string, update.role, update.is_active)) {
      res.status(400).json({ error: 'The store must keep at least one active admin.' });
      return;
    }

    if (update.is_active === false) update.$inc = { token_version: 1 };
    const user = await User.findByIdAndUpdate(req.params.id, update, { new: true }).select('-password_hash');
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    forgetAccount(String(user._id));
    res.json({ user });
  } catch (error) {
    console.error('Staff update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/staff/:id/password
router.put('/:id/password', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { password } = req.body;
    if (!password || String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    const password_hash = await bcrypt.hash(String(password), 10);
    const user = await User.findByIdAndUpdate(req.params.id, { password_hash, $inc: { token_version: 1 } });
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    forgetAccount(String(user._id)); // their old sessions end now
    res.json({ message: 'Password updated successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/staff/:id — deactivate
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.params.id === req.user!.id) {
      res.status(400).json({ error: 'You cannot deactivate your own account.' });
      return;
    }
    if (await wouldRemoveLastAdmin(req.params.id as string, undefined, false)) {
      res.status(400).json({ error: 'The store must keep at least one active admin.' });
      return;
    }
    const user = await User.findByIdAndUpdate(req.params.id, { is_active: false, $inc: { token_version: 1 } }, { new: true });
    if (!user) { res.status(404).json({ error: 'Staff not found.' }); return; }
    forgetAccount(String(user._id));
    res.json({ message: 'Staff deactivated.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
