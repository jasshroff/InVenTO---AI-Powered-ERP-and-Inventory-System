import { Router, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import Settings from '../models/Settings';
import User from '../models/User';
import { AuthRequest, authenticate, authorize, signToken, publicUser } from '../middleware/auth';
import { getSettings, invalidateSettings, publicSettings } from '../utils/settings';
import {
  INDIAN_STATES, stateCodeFor, GSTIN_RE, PAN_RE, PHONE_RE, PINCODE_RE, EMAIL_RE, IFSC_RE,
  normalizePhone, toNumber,
} from '../utils/validation';

const router = Router();

const TEXT_FIELDS = [
  'business_name', 'legal_name', 'tagline', 'logo', 'owner_name',
  'phone', 'alt_phone', 'email', 'website',
  'address_line1', 'address_line2', 'city', 'state', 'pincode',
  'gstin', 'pan', 'bis_license',
  'invoice_prefix', 'approval_prefix', 'item_code_prefix', 'customer_code_prefix', 'tag_prefix',
  'bank_name', 'bank_account_name', 'bank_account_number', 'bank_ifsc', 'bank_branch', 'upi_id',
  'jurisdiction', 'invoice_footer',
] as const;

const RATE_FIELDS = ['gold_24k', 'gold_22k', 'gold_18k', 'gold_14k', 'silver', 'platinum'] as const;
const CATEGORIES = ['gold', 'silver', 'diamond', 'platinum'];
const MAX_LOGO_BYTES = 400 * 1024;

/** Initials of the business name, e.g. "Shree Gopaldas Vallabhdas Jewellers" → "SGVJ". */
export const initialsOf = (name: string): string => {
  const letters = name.split(/\s+/).filter(Boolean).map(w => w[0]).join('').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (letters || 'INV').slice(0, 5);
};

const defaultTerms = (city: string): string[] => [
  'Goods once sold will not be taken back or exchanged without the original invoice.',
  'Gold / silver rates applicable are as on the date of purchase.',
  'Hallmarked jewellery is certified by BIS; HUID is printed against each item.',
  'Making charges and GST are non-refundable.',
  `Subject to ${city || 'local'} jurisdiction only.`,
];

const sanitizeRates = (input: any, errors: string[]) => {
  const rates: Record<string, number> = {};
  for (const key of RATE_FIELDS) {
    if (input?.[key] === undefined || input[key] === '') continue;
    const n = toNumber(input[key], NaN);
    if (!Number.isFinite(n) || n < 0) errors.push(`Rate "${key}" must be a positive number.`);
    else rates[key] = Math.round(n * 100) / 100;
  }
  return rates;
};

/**
 * Validate and normalise a settings payload. With `requireCore`, the fields needed to
 * print a valid tax invoice must be present (used by first-run setup).
 */
const sanitizeSettings = (body: any, requireCore: boolean) => {
  const errors: string[] = [];
  const data: Record<string, any> = {};

  for (const key of TEXT_FIELDS) {
    if (body?.[key] !== undefined) data[key] = String(body[key] ?? '').trim();
  }

  if (data.gstin !== undefined) data.gstin = data.gstin.toUpperCase();
  if (data.pan !== undefined) data.pan = data.pan.toUpperCase();
  if (data.bank_ifsc !== undefined) data.bank_ifsc = data.bank_ifsc.toUpperCase();
  for (const key of ['invoice_prefix', 'approval_prefix', 'item_code_prefix', 'customer_code_prefix', 'tag_prefix'] as const) {
    if (data[key] !== undefined) data[key] = data[key].toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 8);
  }
  for (const key of ['phone', 'alt_phone'] as const) {
    if (data[key]) data[key] = normalizePhone(data[key]);
  }

  if (requireCore) {
    const required: [string, string][] = [
      ['business_name', 'Business name'], ['phone', 'Store phone number'], ['address_line1', 'Address'],
      ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'],
    ];
    for (const [key, label] of required) if (!data[key]) errors.push(`${label} is required.`);
  }

  if (data.phone && !PHONE_RE.test(data.phone)) errors.push('Store phone must be a valid 10-digit mobile number.');
  if (data.alt_phone && !/^\d{6,12}$/.test(data.alt_phone)) errors.push('Alternate phone is not valid.');
  if (data.email && !EMAIL_RE.test(data.email)) errors.push('Store email is not valid.');
  if (data.pincode && !PINCODE_RE.test(data.pincode)) errors.push('Pincode must be 6 digits.');
  if (data.pan && !PAN_RE.test(data.pan)) errors.push('PAN must look like ABCDE1234F.');
  if (data.bank_ifsc && !IFSC_RE.test(data.bank_ifsc)) errors.push('IFSC code must look like SBIN0001234.');
  if (data.logo && data.logo.length > MAX_LOGO_BYTES) errors.push('Logo image is too large (max ~300 KB).');
  if (data.logo && !data.logo.startsWith('data:image/')) errors.push('Logo must be an image.');

  if (data.state !== undefined && data.state) {
    const code = stateCodeFor(data.state);
    if (!code) errors.push('Please choose a valid Indian state.');
    else data.state_code = code;
  }

  if (data.gstin) {
    if (!GSTIN_RE.test(data.gstin)) {
      errors.push('GSTIN must be 15 characters, e.g. 24ABCDE1234F1Z5.');
    } else {
      const gstState = data.gstin.slice(0, 2);
      if (INDIAN_STATES[gstState]) {
        // A GSTIN is tied to one state; keep the address state consistent with it.
        if (data.state && data.state_code && data.state_code !== gstState) {
          errors.push(`GSTIN belongs to ${INDIAN_STATES[gstState]} but the store state is ${data.state}.`);
        }
        data.state = data.state || INDIAN_STATES[gstState];
        data.state_code = gstState;
      }
      // PAN is embedded in the GSTIN (characters 3–12)
      if (!data.pan) data.pan = data.gstin.slice(2, 12);
    }
  }

  if (body?.gst_rate !== undefined) {
    const rate = toNumber(body.gst_rate, NaN);
    if (!Number.isFinite(rate) || rate < 0 || rate > 28) errors.push('GST rate must be between 0 and 28%.');
    else data.gst_rate = rate;
  }

  if (body?.loyalty_amount_per_point !== undefined) {
    const n = toNumber(body.loyalty_amount_per_point, NaN);
    if (!Number.isFinite(n) || n < 0) errors.push('Loyalty amount must be zero or positive.');
    else data.loyalty_amount_per_point = n;
  }

  if (body?.categories !== undefined) {
    const cats = Array.isArray(body.categories) ? body.categories.filter((c: string) => CATEGORIES.includes(c)) : [];
    if (cats.length === 0) errors.push('Select at least one product category.');
    else data.categories = cats;
  }

  if (body?.invoice_terms !== undefined) {
    const terms = Array.isArray(body.invoice_terms) ? body.invoice_terms : String(body.invoice_terms).split('\n');
    data.invoice_terms = terms.map((t: string) => String(t).trim()).filter(Boolean).slice(0, 12);
  }

  if (body?.metal_rates !== undefined) {
    const rates = sanitizeRates(body.metal_rates, errors);
    for (const [k, v] of Object.entries(rates)) data[`metal_rates.${k}`] = v;
    data['metal_rates.updated_at'] = new Date();
  }

  return { data, errors };
};

// GET /api/settings/public — branding + setup state, available before login
router.get('/public', async (_req, res: Response): Promise<void> => {
  try {
    const settings = await getSettings();
    const hasUsers = (await User.countDocuments({ is_active: true })) > 0;
    res.json({ settings: publicSettings(settings), has_users: hasUsers, states: INDIAN_STATES });
  } catch (error) {
    console.error('Public settings error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/settings — full store profile for signed-in users
router.get('/', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ settings: await getSettings() });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/**
 * Setup may run unauthenticated only on a brand-new install (no users yet).
 * Once any user exists, only a signed-in admin can complete it.
 */
const setupGuard = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const hasUsers = (await User.countDocuments({ is_active: true })) > 0;
  if (!hasUsers) { next(); return; }
  authenticate(req, res, () => authorize('admin')(req, res, next));
};

// POST /api/settings/setup — first-run business setup
router.post('/setup', setupGuard, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const current = await getSettings();
    if (current.setup_completed) {
      res.status(409).json({ error: 'Store setup has already been completed. Use Settings to make changes.' });
      return;
    }

    if (req.body?.business_type !== 'jewellery') {
      res.status(400).json({ error: 'Please choose "InVenTO for Jewellery Store".' });
      return;
    }

    const { data, errors } = sanitizeSettings(req.body, true);

    // Brand-new install: the first admin account is created as part of setup.
    const needsAdmin = !req.user;
    const admin = req.body?.admin || {};
    if (needsAdmin) {
      if (!admin.full_name?.trim()) errors.push('Admin name is required.');
      if (!admin.email || !EMAIL_RE.test(admin.email)) errors.push('A valid admin email is required.');
      if (!admin.password || String(admin.password).length < 8) errors.push('Admin password must be at least 8 characters.');
    }

    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    const initials = initialsOf(data.business_name);
    const defaults = {
      invoice_prefix: initials,
      approval_prefix: `${initials}A`.slice(0, 8),
      item_code_prefix: initials,
      customer_code_prefix: 'CUST',
      tag_prefix: initials,
      jurisdiction: data.city,
      legal_name: data.business_name,
    };
    for (const [k, v] of Object.entries(defaults)) if (!data[k]) data[k] = v;
    if (!data.invoice_terms || data.invoice_terms.length === 0) data.invoice_terms = defaultTerms(data.jurisdiction || data.city);

    let token: string | undefined;
    let user: any;
    if (needsAdmin) {
      const created = await User.create({
        employee_id: 'EMP-001',
        full_name: admin.full_name.trim(),
        email: String(admin.email).toLowerCase().trim(),
        phone: normalizePhone(admin.phone || data.phone),
        password_hash: await bcrypt.hash(String(admin.password), 10),
        role: 'admin',
      });
      token = signToken(created);
      user = publicUser(created);
    }

    const settings = await Settings.findOneAndUpdate(
      { key: 'store' },
      { $set: { ...data, business_type: 'jewellery', setup_completed: true } },
      { new: true, upsert: true },
    );
    invalidateSettings();

    const io = req.app.get('io');
    if (io) io.emit('settings_changed');

    res.status(201).json({ settings, token, user });
  } catch (error: any) {
    if (error.code === 11000) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    console.error('Setup error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/settings — admin edits the store profile
router.put('/', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { data, errors } = sanitizeSettings(req.body, false);
    for (const key of ['business_name', 'phone', 'address_line1', 'city', 'state', 'pincode'] as const) {
      if (data[key] === '') errors.push(`${key.replace('_', ' ')} cannot be empty.`);
    }
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    const settings = await Settings.findOneAndUpdate({ key: 'store' }, { $set: data }, { new: true, upsert: true });
    invalidateSettings();

    const io = req.app.get('io');
    if (io) io.emit('settings_changed');

    res.json({ settings });
  } catch (error) {
    console.error('Settings update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/settings/rates — today's metal rates (admin or manager)
router.put('/rates', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const errors: string[] = [];
    const rates = sanitizeRates(req.body, errors);
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }
    if (Object.keys(rates).length === 0) { res.status(400).json({ error: 'No rates provided.' }); return; }

    const update: Record<string, any> = { 'metal_rates.updated_at': new Date() };
    for (const [k, v] of Object.entries(rates)) update[`metal_rates.${k}`] = v;

    const settings = await Settings.findOneAndUpdate({ key: 'store' }, { $set: update }, { new: true, upsert: true });
    invalidateSettings();

    const io = req.app.get('io');
    if (io) io.emit('settings_changed');

    res.json({ metal_rates: settings!.metal_rates });
  } catch (error) {
    console.error('Rates update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
