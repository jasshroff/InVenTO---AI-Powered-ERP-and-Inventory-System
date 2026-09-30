import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import { getSettings } from '../utils/settings';
import { modulesOf, roleCan } from '../utils/storeConfig';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: string;
    full_name: string;
    employee_id: string;
  };
}

/**
 * The token proves who is calling; their current role and whether they are still active come
 * from the database (cached briefly), so deactivating or demoting staff takes effect at once.
 */
const accountCache = new Map<string, { at: number; user: AuthRequest['user'] | null; tv: number }>();
const ACCOUNT_TTL_MS = 5000;

export const forgetAccount = (id?: string): void => {
  if (id) accountCache.delete(String(id)); else accountCache.clear();
};

const currentAccount = async (id: string) => {
  const hit = accountCache.get(id);
  if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit;
  const doc = await User.findById(id).select('email role full_name employee_id is_active token_version').lean();
  const user = doc && doc.is_active
    ? { id: String(doc._id), email: doc.email, role: doc.role, full_name: doc.full_name, employee_id: doc.employee_id }
    : null;
  const entry = { at: Date.now(), user, tv: doc?.token_version || 0 };
  accountCache.set(id, entry);
  return entry;
};

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Access denied. No token provided.' });
    return;
  }

  let decoded: any;
  try {
    decoded = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
  } catch {
    res.status(401).json({ error: 'Invalid or expired token.' });
    return;
  }
  try {
    const account = decoded?.id ? await currentAccount(String(decoded.id)) : null;
    if (!account?.user) {
      res.status(401).json({ error: 'Your account is no longer active. Please ask the owner.' });
      return;
    }
    if ((decoded.tv || 0) !== account.tv) {
      res.status(401).json({ error: 'Your password was changed. Please sign in again.' });
      return;
    }
    req.user = account.user;
    next();
  } catch (error) {
    console.error('Auth lookup error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
};

/** Allow the request if the owner has granted this action to the caller's role (admin always may). */
export const allow = (perm: string) => async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user || !roleCan(await getSettings(), req.user.role, perm)) {
      res.status(403).json({ error: 'You do not have permission for this. Ask the owner to allow it in Settings → Roles.' });
      return;
    }
    next();
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
};

export const can = async (req: AuthRequest, perm: string): Promise<boolean> => roleCan(await getSettings(), req.user?.role, perm);

/** Refuse requests to a module the owner has switched off. */
export const moduleOn = (name: string) => async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!(modulesOf(await getSettings()) as any)[name]) {
      res.status(403).json({ error: 'This feature is switched off in Settings → Features.' });
      return;
    }
    next();
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
};

export const authorize = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions.' });
      return;
    }
    next();
  };
};

export const JWT_SECRET = process.env.JWT_SECRET || 'invento_jwt_secret';

export const signToken = (user: { _id: any; email: string; role: string; full_name: string; employee_id: string; token_version?: number }): string =>
  jwt.sign(
    { id: user._id, email: user.email, role: user.role, full_name: user.full_name, employee_id: user.employee_id, tv: user.token_version || 0 },
    JWT_SECRET,
    { expiresIn: (process.env.JWT_EXPIRES_IN || '24h') as any },
  );

export const publicUser = (user: any) => ({
  id: user._id,
  employee_id: user.employee_id,
  full_name: user.full_name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  avatar_url: user.avatar_url,
});
