import { Router, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import Settings from '../models/Settings';
import User from '../models/User';
import { AuthRequest, authenticate, authorize, signToken, publicUser, allow } from '../middleware/auth';
import { fullSettings, getSettings, invalidateSettings, publicSettings } from '../utils/settings';
import {
  sanitizeAppearance, sanitizeBillingRules, sanitizeInvoiceFormat, sanitizeMessageTemplates, sanitizeModules,
  sanitizeRolePermissions, sanitizeTagFormat, sanitizeSupportPreferences, sanitizeConsents, sanitizeItemTypes, billPrefix,
} from '../utils/storeConfig';
import { broadcast } from '../utils/realtime';
import { CloudError, checkInNow, claimSoftwareId, kickConnector } from '../support/connector';
import { licenceRequiredByConfig, licenceStatus } from '../support/licence';
import { ConnectorState } from '../support/models';
import {
  INDIAN_STATES, stateCodeFor, GSTIN_RE, PAN_RE, PHONE_RE, PINCODE_RE, EMAIL_RE, IFSC_RE,
  normalizePhone, toNumber, normalizeIfsc, phoneList,
} from '../utils/validation';

const router = Router();

const TEXT_FIELDS = [
  'business_name', 'legal_name', 'tagline', 'logo', 'owner_name',
  'phone', 'alt_phone', 'landline', 'email', 'website', 'hallmark_logo',
  'address_line1', 'address_line2', 'city', 'state', 'pincode',
  'gstin', 'pan', 'bis_license',
  'invoice_prefix', 'approval_prefix', 'silver_invoice_prefix', 'silver_approval_prefix', 'item_code_prefix', 'customer_code_prefix', 'tag_prefix',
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
const sanitizeSettings = (body: any, requireCore: boolean, current?: any) => {
  const errors: string[] = [];
  const data: Record<string, any> = {};

  for (const key of TEXT_FIELDS) {
    if (body?.[key] !== undefined) data[key] = String(body[key] ?? '').trim();
  }

  if (data.gstin !== undefined) data.gstin = data.gstin.toUpperCase();
  if (data.pan !== undefined) data.pan = data.pan.toUpperCase();
  if (data.bank_ifsc !== undefined) data.bank_ifsc = normalizeIfsc(data.bank_ifsc);
  for (const key of ['invoice_prefix', 'approval_prefix', 'silver_invoice_prefix', 'silver_approval_prefix', 'item_code_prefix', 'customer_code_prefix', 'tag_prefix'] as const) {
    if (data[key] !== undefined) data[key] = data[key].toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 8);
  }
  if (data.phone) data.phone = normalizePhone(data.phone);
  // More mobiles / landline: a comma-separated list, e.g. "94259 50004, 99777 20099"
  for (const key of ['alt_phone', 'landline'] as const) {
    if (!data[key]) continue;
    const list = phoneList(data[key]);
    if (!list.ok) errors.push(`${key === 'landline' ? 'Landline' : 'Other mobile numbers'}: enter numbers separated by commas, e.g. 94259 50004, 99777 20099.`);
    else data[key] = list.value;
  }

  if (requireCore) {
    const required: [string, string][] = [
      ['business_name', 'Business name'], ['phone', 'Store phone number'], ['address_line1', 'Address'],
      ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'],
    ];
    for (const [key, label] of required) if (!data[key]) errors.push(`${label} is required.`);
  }

  if (data.phone && !PHONE_RE.test(data.phone)) errors.push('Store phone must be a valid 10-digit mobile number.');
  if (data.email && !EMAIL_RE.test(data.email)) errors.push('Store email is not valid.');
  if (data.pincode && !PINCODE_RE.test(data.pincode)) errors.push('Pincode must be 6 digits.');
  if (data.pan && !PAN_RE.test(data.pan)) errors.push('PAN must look like ABCDE1234F.');
  if (data.bank_ifsc && !IFSC_RE.test(data.bank_ifsc)) errors.push('IFSC is 11 characters: 4 letters, a zero, then 6 letters or digits (e.g. BARB0BURHAN).');
  if (data.logo && data.logo.length > MAX_LOGO_BYTES) errors.push('Logo image is too large (max ~300 KB).');
  if (data.logo && !data.logo.startsWith('data:image/')) errors.push('Logo must be an image.');
  if (data.hallmark_logo && data.hallmark_logo.length > MAX_LOGO_BYTES) errors.push('Hallmark logo is too large (max ~300 KB).');
  if (data.hallmark_logo && !data.hallmark_logo.startsWith('data:image/')) errors.push('Hallmark logo must be an image.');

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

  if (body?.repair_gst_rate !== undefined) {
    const rate = toNumber(body.repair_gst_rate, NaN);
    if (!Number.isFinite(rate) || rate < 0 || rate > 28) errors.push('Repair GST rate must be between 0 and 28%.');
    else data.repair_gst_rate = rate;
  }

  if (body?.loyalty_amount_per_point !== undefined) {
    const n = toNumber(body.loyalty_amount_per_point, NaN);
    if (!Number.isFinite(n) || n < 0) errors.push('Loyalty amount must be zero or positive.');
    else data.loyalty_amount_per_point = n;
  }

  for (const key of ['max_discount_pct_salesperson', 'max_discount_pct_manager'] as const) {
    if (body?.[key] === undefined) continue;
    const n = toNumber(body[key], NaN);
    if (!Number.isFinite(n) || n < 0 || n > 100) errors.push('Discount limits must be between 0 and 100%.');
    else data[key] = n;
  }
  for (const key of ['enforce_cash_limit', 'allow_credit_sales'] as const) {
    if (body?.[key] !== undefined) data[key] = Boolean(body[key]);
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

  // Owner customisation blocks — each merged over what is saved now
  if (body?.invoice_format !== undefined) data.invoice_format = sanitizeInvoiceFormat(body.invoice_format, current?.invoice_format, errors);
  if (body?.billing_rules !== undefined) data.billing_rules = sanitizeBillingRules(body.billing_rules, current?.billing_rules, errors);
  if (body?.modules !== undefined) data.modules = sanitizeModules(body.modules, current?.modules);
  if (body?.role_permissions !== undefined) data.role_permissions = sanitizeRolePermissions(body.role_permissions, current?.role_permissions);
  if (body?.tag_format !== undefined) data.tag_format = sanitizeTagFormat(body.tag_format, current?.tag_format, errors);
  if (body?.appearance !== undefined) data.appearance = sanitizeAppearance(body.appearance, current?.appearance);
  if (body?.message_templates !== undefined) data.message_templates = sanitizeMessageTemplates(body.message_templates, errors);
  if (body?.item_types !== undefined) data.item_types = sanitizeItemTypes(body.item_types, errors);
  if (body?.support_preferences !== undefined) data.support_preferences = sanitizeSupportPreferences(body.support_preferences, current?.support_preferences, errors);

  return { data, errors };
};

// GET /api/settings/public — branding + setup state, available before login
router.get('/public', async (_req, res: Response): Promise<void> => {
  try {
    const settings = await getSettings();
    const hasUsers = (await User.countDocuments({ is_active: true })) > 0;
    const licence = await licenceStatus();
    const connector = await ConnectorState.findOne({ key: 'connector' }).select('software_id').lean();
    res.json({
      settings: publicSettings(settings), has_users: hasUsers, states: INDIAN_STATES,
      // Shown on the sign-in and lock screens so staff can quote it to InvyoX support
      software_id: connector?.software_id || '',
      // Shown before sign-in so every screen can explain a suspension
      suspension: { suspended: licence.suspended, reason: licence.reason, message: licence.message },
    });
  } catch (error) {
    console.error('Public settings error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/**
 * POST /api/settings/public/recheck — the lock screen's "Check again": check in with InvyoX now
 * (e.g. right after InvyoX re-enabled the store) instead of waiting for the next scheduled check.
 * Open before sign-in like the lock screen itself; throttled so it cannot be used to flood InvyoX.
 */
let lastRecheck = 0;
router.post('/public/recheck', async (_req, res: Response): Promise<void> => {
  try {
    if (Date.now() - lastRecheck > 15_000) {
      lastRecheck = Date.now();
      await checkInNow();
    }
    const licence = await licenceStatus();
    res.json({ suspension: { suspended: licence.suspended, reason: licence.reason, message: licence.message } });
  } catch (error) {
    console.error('Recheck error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/settings — full store profile for signed-in users
router.get('/', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ settings: fullSettings(await getSettings()) });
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

/**
 * POST /api/settings/setup/software-id — first step of setup: claim the Software ID InvyoX issued.
 * Nothing else in setup can be completed until this succeeds.
 */
router.post('/setup/software-id', setupGuard, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if ((await getSettings()).setup_completed) { res.status(409).json({ error: 'Store setup has already been completed.' }); return; }
    res.json(await claimSoftwareId(req.body?.software_id, req.body?.pin));
  } catch (err: any) {
    if (err instanceof CloudError) {
      const status = err.status === 0 ? 503 : err.status >= 400 && err.status < 500 && err.status !== 401 ? err.status : 503;
      res.status(status).json({
        code: err.code,
        error: err.status === 0 && err.code === 'offline' ? "Can't reach InvyoX. Connect this computer to the internet and try again." : err.message,
      });
      return;
    }
    console.error('Software ID claim error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/settings/setup — first-run business setup
router.post('/setup', setupGuard, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const current = await getSettings();
    if (current.setup_completed) {
      res.status(409).json({ error: 'Store setup has already been completed. Use Settings to make changes.' });
      return;
    }

    // Strict: setup completes only for an installation that claimed an InvyoX Software ID
    // and whose owner accepted the required permissions (development: INVYOX_LICENCE_REQUIRED=false)
    const strict = licenceRequiredByConfig();
    const connector = await ConnectorState.findOne({ key: 'connector' }).lean();
    if (strict && !(connector?.store_id && connector?.software_id)) {
      res.status(400).json({ code: 'software_id_required', error: 'Enter the Software ID from InvyoX first (step 1 of setup).' });
      return;
    }
    const consents = sanitizeConsents(req.body?.consents, {});
    if (strict && !(consents.cloud_connection && consents.licence_terms)) {
      res.status(400).json({ code: 'consent_required', error: 'Please accept the required permissions (InvyoX connection and licence terms) to continue.' });
      return;
    }

    if (req.body?.business_type !== 'jewellery') {
      res.status(400).json({ error: 'Please choose "InVenTO for Jewellery Store".' });
      return;
    }

    const { data, errors } = sanitizeSettings(req.body, true, current);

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

    consents.accepted_at = new Date().toISOString();
    consents.accepted_by = String(req.user?.email || admin.email || '').toLowerCase().trim();
    const settings = await Settings.findOneAndUpdate(
      { key: 'store' },
      { $set: { ...data, consents, business_type: 'jewellery', setup_completed: true } },
      { new: true, upsert: true },
    );
    invalidateSettings();

    const io = req.app.get('io');
    if (io) io.emit('settings_changed');
    kickConnector(); // setup done → register with InvyoX Cloud (if this install is configured for it)

    res.status(201).json({ settings: fullSettings(settings!), token, user });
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
    const current = await getSettings();
    const { data, errors } = sanitizeSettings(req.body, false, current);
    // Every bill series needs its own prefix, or two bills would get the same number
    const merged: any = { ...current.toObject(), ...data };
    const series = [billPrefix(merged, 'sale', 'gold'), billPrefix(merged, 'sale', 'silver'), billPrefix(merged, 'approval', 'gold'), billPrefix(merged, 'approval', 'silver')];
    if (new Set(series).size < series.length) errors.push('Gold, silver and approval-note prefixes must all be different.');
    for (const key of ['business_name', 'phone', 'address_line1', 'city', 'state', 'pincode'] as const) {
      if (data[key] === '') errors.push(`${key.replace('_', ' ')} cannot be empty.`);
    }
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    const settings = await Settings.findOneAndUpdate({ key: 'store' }, { $set: data }, { new: true, upsert: true });
    invalidateSettings();

    broadcast(req, 'settings_changed', { action: 'profile' });

    res.json({ settings: fullSettings(settings!) });
  } catch (error) {
    console.error('Settings update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/settings/rates — today's metal rates (admin or manager)
router.put('/rates', authenticate, allow('update_rates'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const errors: string[] = [];
    const rates = sanitizeRates(req.body, errors);
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }
    if (Object.keys(rates).length === 0) { res.status(400).json({ error: 'No rates provided.' }); return; }

    const update: Record<string, any> = { 'metal_rates.updated_at': new Date() };
    for (const [k, v] of Object.entries(rates)) update[`metal_rates.${k}`] = v;

    const settings = await Settings.findOneAndUpdate({ key: 'store' }, { $set: update }, { new: true, upsert: true });
    invalidateSettings();

    broadcast(req, 'settings_changed', { action: 'rates', metal_rates: settings!.metal_rates });

    res.json({ metal_rates: settings!.metal_rates });
  } catch (error) {
    console.error('Rates update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
