/**
 * Everything the owner can customise beyond the store profile: invoice layout, billing rules,
 * who may do what, which modules are switched on, tag layout, message templates and the app theme.
 * Stored as plain objects on Settings and always merged over these defaults, so older installs
 * and partial updates keep working.
 */

import { CONTACT_CHANNELS, CONTACT_HOURS, SUPPORT_LANGUAGES } from '../support/protocol';

export const PAYMENT_MODE_IDS = ['cash', 'upi', 'card', 'bank_transfer', 'cheque'] as const;

export const INVOICE_COLUMNS = [
  'type', 'item_code', 'hsn', 'huid', 'purity', 'gross_wt', 'net_wt', 'pcs', 'va', 'rate', 'metal_value', 'stone_wt', 'making', 'stone',
] as const;

export const INVOICE_SECTIONS = [
  'logo', 'tagline', 'contact', 'tax_ids', 'bis', 'customer_address', 'customer_phone', 'place_of_supply', 'billed_by',
  'tax_breakup', 'amount_words', 'payments', 'old_gold', 'notes', 'bank', 'upi_qr', 'terms', 'customer_signature', 'footer',
  'hallmark_logo', 'payment_type', 'state_code', 'weight_totals', 'making_rate', 'watermark', 'eoe',
] as const;

export const DEFAULT_INVOICE_FORMAT = {
  template: 'classic' as 'classic' | 'modern' | 'minimal' | 'thermal',
  paper: 'A4' as 'A4' | 'A5' | 'thermal80',
  accent_color: '#6d430d',
  font: 'serif' as 'serif' | 'sans',
  header_align: 'left' as 'left' | 'center' | 'logo-left',
  paper_color: '#ffffff',
  making_style: 'percent' as 'percent' | 'per_gram', // how the making rate is printed under the amount
  header_note: '',
  title_sale: 'TAX INVOICE',
  title_approval: 'APPROVAL NOTE (NOT A TAX INVOICE)',
  weight_decimals: 3,
  copies: 1,
  copy_labels: ['Original for buyer', 'Duplicate for seller', 'Triplicate'],
  signature_label: 'Authorised signatory',
  customer_signature_label: "Customer's signature",
  declaration: '',
  // Item code prints under the description by default; its own column is optional
  columns: Object.fromEntries(INVOICE_COLUMNS.map(c => [c, !['stone_wt', 'item_code', 'type', 'pcs'].includes(c)])) as Record<string, boolean>,
  show: Object.fromEntries(INVOICE_SECTIONS.map(s => [s, !['upi_qr', 'customer_signature', 'watermark', 'eoe'].includes(s)])) as Record<string, boolean>,
};

export const DEFAULT_BILLING_RULES = {
  round_off: 'rupee' as 'none' | 'rupee' | 'ten',
  cash_limit: 200000,          // Sec 269ST: cash of this amount or more is refused (law: ₹2,00,000)
  pan_threshold: 200000,       // Rule 114B: PAN needed above this bill value (law: ₹2,00,000)
  require_huid: false,         // block (not just warn) gold without HUID
  payment_modes: [...PAYMENT_MODE_IDS] as string[],
  default_old_gold_purity: 91.6,
  default_old_gold_deduction: 2,
  walk_in_limit: 0,            // 0 = no limit; above this a registered customer is required
  separate_metal_bills: true,  // gold (incl. diamond/platinum) and silver on separate bills & series
};

export const DEFAULT_MODULES = {
  schemes: true, orders: true, purchases: true, tags: true, audit: true, messaging: true, reports: true, analytics: true, assistant: true, loyalty: true,
};

/** Actions the owner can grant to managers and salespeople. The owner (admin) can always do everything. */
export const PERMISSIONS: Record<string, { label: string; group: string; defaults: ('manager' | 'salesperson')[] }> = {
  inventory_edit: { label: 'Add & edit stock', group: 'Stock', defaults: ['manager'] },
  inventory_delete: { label: 'Delete stock items', group: 'Stock', defaults: [] },
  view_cost: { label: 'See purchase cost & margin', group: 'Stock', defaults: ['manager'] },
  tags_manage: { label: 'Generate & delete tags', group: 'Stock', defaults: ['manager'] },
  stock_audit: { label: 'Start, finish & export stock counts (all staff can scan)', group: 'Stock', defaults: ['manager'] },
  update_rates: { label: "Change today's metal rates", group: 'Billing', defaults: ['manager'] },
  sell_below_rate: { label: "Bill below today's rate", group: 'Billing', defaults: ['manager'] },
  invoice_cancel: { label: 'Cancel invoices (issue credit note)', group: 'Billing', defaults: [] },
  customer_import: { label: 'Import customers from a file', group: 'Customers', defaults: ['manager'] },
  customer_delete: { label: 'Remove customers', group: 'Customers', defaults: [] },
  messaging: { label: 'Send customer messages', group: 'Customers', defaults: ['manager'] },
  scheme_manage: { label: 'Create scheme plans & close schemes', group: 'Schemes & orders', defaults: ['manager'] },
  order_manage: { label: 'Cancel orders & move made pieces to stock', group: 'Schemes & orders', defaults: ['manager'] },
  purchases: { label: 'Purchases, suppliers & old gold', group: 'Money', defaults: ['manager'] },
  accounts: { label: 'Cash, bank & GST books; expenses', group: 'Money', defaults: ['manager'] },
  view_profit: { label: 'See profit & loss', group: 'Money', defaults: [] },
  reports: { label: 'Reports & analytics', group: 'Money', defaults: ['manager'] },
  staff_view: { label: 'See the staff list', group: 'Team', defaults: ['manager'] },
};

export const DEFAULT_ROLE_PERMISSIONS = {
  manager: Object.keys(PERMISSIONS).filter(k => PERMISSIONS[k].defaults.includes('manager')),
  salesperson: Object.keys(PERMISSIONS).filter(k => PERMISSIONS[k].defaults.includes('salesperson')),
};

export const TAG_FIELDS = ['item', 'code', 'purity', 'gross_wt', 'net_wt', 'stone_wt', 'huid', 'price', 'barcode', 'phone'] as const;

export const DEFAULT_TAG_FORMAT = {
  size: 'standard' as 'small' | 'standard' | 'large',
  per_row: 3,
  brand: 'initials' as 'initials' | 'name' | 'logo',
  fields: Object.fromEntries(TAG_FIELDS.map(f => [f, !['code', 'stone_wt'].includes(f)])) as Record<string, boolean>,
  footer: '',
};

export const PALETTES = ['gold', 'rose', 'emerald', 'sapphire', 'ruby', 'silver'] as const;

export const DEFAULT_APPEARANCE = {
  palette: 'gold' as (typeof PALETTES)[number],
  compact: false,
};

export const MESSAGE_TEMPLATE_DEFAULTS = [
  { id: 'festive', name: 'Festive Offer', body: '🪔 Namaste {name}! Celebrate the festive season with exclusive offers at {store}. Special discount on making charges — visit us today! Call {phone}.' },
  { id: 'wedding', name: 'Wedding Season', body: '💍 Dear {name}, wedding season is here! Explore our bridal collection at {store} — necklaces, bangles, mangalsutra & more. Book your visit: {phone}.' },
  { id: 'birthday', name: 'Birthday Wishes', body: '🎂 Happy Birthday {name}! Wishing you a sparkling year ahead. Enjoy a special birthday offer at {store}, valid for 7 days.' },
  { id: 'anniversary', name: 'Anniversary Wishes', body: '💕 Happy Anniversary {name}! Celebrate your special day with a gift that lasts forever. Special offers await you at {store}.' },
  { id: 'new_arrival', name: 'New Arrivals', body: '✨ Hi {name}! Fresh designs have just arrived at {store}, {city}. Visit us to see the latest collection.' },
  { id: 'payment_reminder', name: 'Payment Reminder', body: '🙏 Dear {name}, a gentle reminder that a balance is pending on your purchase at {store}. Kindly visit us or pay by UPI. For details call {phone}. Thank you!' },
  { id: 'scheme_reminder', name: 'Scheme Instalment', body: '🪙 Dear {name}, your gold savings scheme instalment is due this month at {store}. Pay at the counter or by UPI to keep your bonus. Call {phone}.' },
  { id: 'order_ready', name: 'Ready for Pickup', body: '✅ Dear {name}, your jewellery order / repair is ready for pickup at {store}. Please bring your receipt. Call {phone} for timings.' },
  { id: 'rate_update', name: 'Gold Rate Update', body: "📊 Today's rates at {store} — 22K Gold: ₹{gold_rate}/g | 24K Gold: ₹{gold24_rate}/g | Silver: ₹{silver_rate}/g. Call {phone}." },
];

/** How the owner wants InvyoX support to reach them. Changeable remotely in an approved support session. */
export const DEFAULT_SUPPORT_PREFERENCES = {
  contact_channel: 'in_app' as (typeof CONTACT_CHANNELS)[number],
  contact_hours: 'business_hours' as (typeof CONTACT_HOURS)[number],
  language: 'en' as (typeof SUPPORT_LANGUAGES)[number],
};

/**
 * What the owner agreed to in setup. cloud_connection and licence_terms are required to use InVenTO;
 * diagnostics and addons are the owner's choice and are enforced on every InvyoX command.
 * Device permissions (camera, microphone) are granted per device by the browser; setup records the result.
 */
export const DEFAULT_CONSENTS = {
  cloud_connection: false,
  licence_terms: false,
  diagnostics: true,
  addons: true,
  camera: 'skipped' as 'granted' | 'denied' | 'unavailable' | 'skipped',
  microphone: 'skipped' as 'granted' | 'denied' | 'unavailable' | 'skipped',
  accepted_at: null as string | null,
  accepted_by: '',
};
const DEVICE_STATES = ['granted', 'denied', 'unavailable', 'skipped'] as const;

/**
 * Item types the owner can add, rename, reorder and delete (Settings → Item types). Items store the
 * type's `id`, so renaming relabels existing stock. Each type carries the GST HSN code used on invoices.
 */
export const HSN_CHOICES: Record<string, string> = {
  '7113': 'Jewellery of precious metal',
  '7114': "Goldsmiths' / silversmiths' wares (idols, utensils, articles)",
  '7116': 'Articles of pearls / precious stones',
  '7117': 'Imitation jewellery',
  '7118': 'Coins',
};
const typeDefaults: [string, string, string][] = [
  ['necklace', 'Necklace', '7113'], ['ring', 'Ring', '7113'], ['bangle', 'Bangle', '7113'], ['bracelet', 'Bracelet', '7113'],
  ['earring', 'Earring', '7113'], ['pendant', 'Pendant', '7113'], ['chain', 'Chain', '7113'], ['mangalsutra', 'Mangalsutra', '7113'],
  ['anklet', 'Anklet', '7113'], ['nose pin', 'Nose pin', '7113'], ['gold coin', 'Gold coin', '7118'], ['idol / article', 'Idol / article', '7114'],
  ['other', 'Other', '7113'],
];
export const DEFAULT_ITEM_TYPES = typeDefaults.map(([id, name, hsn]) => ({ id, name, hsn }));
export type ItemType = (typeof DEFAULT_ITEM_TYPES)[number];

// ───────────────────────────── merging ─────────────────────────────

const plain = (v: any) => (v && typeof v === 'object' && typeof v.toObject === 'function' ? v.toObject() : v) || {};

export const invoiceFormatOf = (s: any) => {
  const f = plain(s?.invoice_format);
  return {
    ...DEFAULT_INVOICE_FORMAT, ...f,
    columns: { ...DEFAULT_INVOICE_FORMAT.columns, ...(f.columns || {}) },
    show: { ...DEFAULT_INVOICE_FORMAT.show, ...(f.show || {}) },
    copy_labels: Array.isArray(f.copy_labels) && f.copy_labels.length ? f.copy_labels : DEFAULT_INVOICE_FORMAT.copy_labels,
  };
};
export const billingRulesOf = (s: any): typeof DEFAULT_BILLING_RULES => ({ ...DEFAULT_BILLING_RULES, ...plain(s?.billing_rules) });
export const modulesOf = (s: any): typeof DEFAULT_MODULES => ({ ...DEFAULT_MODULES, ...plain(s?.modules) });
export const tagFormatOf = (s: any) => {
  const f = plain(s?.tag_format);
  return { ...DEFAULT_TAG_FORMAT, ...f, fields: { ...DEFAULT_TAG_FORMAT.fields, ...(f.fields || {}) } };
};
/** Older installs (set up before consents existed) keep diagnostics and add-ons allowed. */
export const consentsOf = (s: any): typeof DEFAULT_CONSENTS => ({ ...DEFAULT_CONSENTS, ...plain(s?.consents) });
export const itemTypesOf = (s: any): ItemType[] => {
  const saved = Array.isArray(s?.item_types) ? s.item_types.map(plain) : [];
  return saved.length ? saved : DEFAULT_ITEM_TYPES;
};

/** HSN for an item type id (or legacy free-text type), falling back to the name-based rule. */
export const hsnForType = (s: any, sub?: string): string => {
  const key = String(sub || '').toLowerCase();
  const t = itemTypesOf(s).find(x => x.id === key || x.name.toLowerCase() === key);
  if (t && HSN_CHOICES[t.hsn]) return t.hsn;
  if (key.includes('coin')) return '7118';
  if (key.includes('idol') || key.includes('article')) return '7114';
  return '7113';
};

export const supportPreferencesOf = (s: any): typeof DEFAULT_SUPPORT_PREFERENCES => ({ ...DEFAULT_SUPPORT_PREFERENCES, ...plain(s?.support_preferences) });
export const appearanceOf = (s: any): typeof DEFAULT_APPEARANCE => ({ ...DEFAULT_APPEARANCE, ...plain(s?.appearance) });
/** Permissions that existed before `known` was recorded with a saved role table. */
const FIRST_RELEASE_PERMS = Object.keys(PERMISSIONS).filter(k => k !== 'stock_audit');

export const rolePermissionsOf = (s: any): { manager: string[]; salesperson: string[] } => {
  const p = plain(s?.role_permissions);
  // Permissions added after the owner last saved the table start at their defaults
  const known: string[] = Array.isArray(p.known) ? p.known : FIRST_RELEASE_PERMS;
  const withNew = (role: 'manager' | 'salesperson', saved: any) => (Array.isArray(saved)
    ? [...saved, ...Object.keys(PERMISSIONS).filter(k => !known.includes(k) && PERMISSIONS[k].defaults.includes(role) && !saved.includes(k))]
    : DEFAULT_ROLE_PERMISSIONS[role]);
  return { manager: withNew('manager', p.manager), salesperson: withNew('salesperson', p.salesperson) };
};
export const messageTemplatesOf = (s: any) => {
  const saved = Array.isArray(s?.message_templates) ? s.message_templates.map(plain) : [];
  return saved.length ? saved : MESSAGE_TEMPLATE_DEFAULTS;
};

/** Can this role do this? The owner always can. */
export const roleCan = (s: any, role: string | undefined, perm: string): boolean => {
  if (role === 'admin') return true;
  if (role !== 'manager' && role !== 'salesperson') return false;
  return rolePermissionsOf(s)[role].includes(perm);
};

/** Grand total after the store's rounding rule. */
export const roundTotal = (s: any, exact: number): number => {
  const mode = billingRulesOf(s).round_off;
  if (mode === 'none') return Math.round(exact * 100) / 100;
  if (mode === 'ten') return Math.round(exact / 10) * 10;
  return Math.round(exact);
};

// ───────────────────────────── validation ─────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/;
const str = (v: any, max: number) => String(v ?? '').trim().slice(0, max);
const bool = (v: any) => v === true || v === 'true';
const oneOf = <T extends string>(v: any, list: readonly T[], fallback: T): T => (list.includes(v) ? v : fallback);
const isPlain = (v: any) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const boolMap = (input: any, keys: readonly string[], base: Record<string, boolean>) =>
  Object.fromEntries(keys.map(k => [k, isPlain(input) && k in input ? bool(input[k]) : base[k]]));

export const sanitizeInvoiceFormat = (input: any, current: any, errors: string[]) => {
  const base = invoiceFormatOf({ invoice_format: current });
  const f = isPlain(input) ? input : {};
  const out: any = { ...base };
  if (f.template !== undefined) out.template = oneOf(f.template, ['classic', 'modern', 'minimal', 'thermal'] as const, base.template);
  if (f.paper !== undefined) out.paper = oneOf(f.paper, ['A4', 'A5', 'thermal80'] as const, base.paper);
  if (f.font !== undefined) out.font = oneOf(f.font, ['serif', 'sans'] as const, base.font);
  if (f.header_align !== undefined) out.header_align = oneOf(f.header_align, ['left', 'center', 'logo-left'] as const, base.header_align);
  if (f.making_style !== undefined) out.making_style = oneOf(f.making_style, ['percent', 'per_gram'] as const, base.making_style);
  if (f.paper_color !== undefined) {
    if (!HEX.test(String(f.paper_color))) errors.push('Paper colour must be a hex colour like #ffffff.');
    else out.paper_color = String(f.paper_color);
  }
  if (f.accent_color !== undefined) {
    if (!HEX.test(String(f.accent_color))) errors.push('Invoice colour must be a hex colour like #6d430d.');
    else out.accent_color = String(f.accent_color);
  }
  for (const [k, max] of [['header_note', 120], ['title_sale', 60], ['title_approval', 60], ['signature_label', 60], ['customer_signature_label', 60], ['declaration', 600]] as const) {
    if (f[k] !== undefined) out[k] = str(f[k], max);
  }
  if (!out.title_sale) out.title_sale = DEFAULT_INVOICE_FORMAT.title_sale;
  if (!out.title_approval) out.title_approval = DEFAULT_INVOICE_FORMAT.title_approval;
  if (f.weight_decimals !== undefined) {
    const n = Number(f.weight_decimals);
    if (![2, 3].includes(n)) errors.push('Weights can be shown with 2 or 3 decimals.');
    else out.weight_decimals = n;
  }
  if (f.copies !== undefined) {
    const n = Number(f.copies);
    if (![1, 2, 3].includes(n)) errors.push('Copies must be 1, 2 or 3.');
    else out.copies = n;
  }
  if (f.copy_labels !== undefined) {
    const labels = (Array.isArray(f.copy_labels) ? f.copy_labels : []).map((l: any) => str(l, 40));
    out.copy_labels = [0, 1, 2].map(i => labels[i] || DEFAULT_INVOICE_FORMAT.copy_labels[i]);
  }
  if (f.columns !== undefined) out.columns = boolMap(f.columns, INVOICE_COLUMNS, base.columns);
  if (f.show !== undefined) out.show = boolMap(f.show, INVOICE_SECTIONS, base.show);
  return out;
};

export const sanitizeBillingRules = (input: any, current: any, errors: string[]) => {
  const base = billingRulesOf({ billing_rules: current });
  const r = isPlain(input) ? input : {};
  const out: any = { ...base };
  if (r.round_off !== undefined) out.round_off = oneOf(r.round_off, ['none', 'rupee', 'ten'] as const, base.round_off);
  for (const [k, label] of [['cash_limit', 'Cash limit'], ['pan_threshold', 'PAN threshold']] as const) {
    if (r[k] === undefined) continue;
    const n = Number(r[k]);
    // The law sets ₹2,00,000; a store may be stricter, never looser.
    if (!Number.isFinite(n) || n < 1000 || n > 200000) errors.push(`${label} must be between ₹1,000 and ₹2,00,000 (the legal limit).`);
    else out[k] = Math.round(n);
  }
  if (r.walk_in_limit !== undefined) {
    const n = Number(r.walk_in_limit);
    if (!Number.isFinite(n) || n < 0) errors.push('Walk-in bill limit must be 0 (no limit) or more.');
    else out.walk_in_limit = Math.round(n);
  }
  if (r.require_huid !== undefined) out.require_huid = bool(r.require_huid);
  if (r.separate_metal_bills !== undefined) out.separate_metal_bills = bool(r.separate_metal_bills);
  if (r.payment_modes !== undefined) {
    const modes = (Array.isArray(r.payment_modes) ? r.payment_modes : []).filter((m: string) => (PAYMENT_MODE_IDS as readonly string[]).includes(m));
    if (!modes.length) errors.push('Keep at least one payment mode switched on.');
    else out.payment_modes = PAYMENT_MODE_IDS.filter(m => modes.includes(m));
  }
  if (r.default_old_gold_purity !== undefined) {
    const n = Number(r.default_old_gold_purity);
    if (!(n > 0 && n <= 100)) errors.push('Default old gold purity must be between 1 and 100%.');
    else out.default_old_gold_purity = n;
  }
  if (r.default_old_gold_deduction !== undefined) {
    const n = Number(r.default_old_gold_deduction);
    if (!(n >= 0 && n < 100)) errors.push('Default old gold deduction must be between 0 and 99%.');
    else out.default_old_gold_deduction = n;
  }
  return out;
};

export const sanitizeModules = (input: any, current: any) => {
  const base = modulesOf({ modules: current });
  return Object.fromEntries(Object.keys(DEFAULT_MODULES).map(k => [k, isPlain(input) && k in input ? bool(input[k]) : (base as any)[k]]));
};

export const sanitizeRolePermissions = (input: any, current: any) => {
  const base = rolePermissionsOf({ role_permissions: current });
  const valid = (list: any) => (Array.isArray(list) ? [...new Set(list.filter((p: string) => p in PERMISSIONS))] : null);
  return {
    manager: valid(input?.manager) ?? base.manager,
    salesperson: valid(input?.salesperson) ?? base.salesperson,
    known: Object.keys(PERMISSIONS),
  };
};

export const sanitizeTagFormat = (input: any, current: any, errors: string[]) => {
  const base = tagFormatOf({ tag_format: current });
  const t = isPlain(input) ? input : {};
  const out: any = { ...base };
  if (t.size !== undefined) out.size = oneOf(t.size, ['small', 'standard', 'large'] as const, base.size);
  if (t.brand !== undefined) out.brand = oneOf(t.brand, ['initials', 'name', 'logo'] as const, base.brand);
  if (t.per_row !== undefined) {
    const n = Number(t.per_row);
    if (!(Number.isInteger(n) && n >= 1 && n <= 6)) errors.push('Tags per row must be between 1 and 6.');
    else out.per_row = n;
  }
  if (t.footer !== undefined) out.footer = str(t.footer, 80);
  if (t.fields !== undefined) out.fields = boolMap(t.fields, TAG_FIELDS, base.fields);
  return out;
};

export const sanitizeAppearance = (input: any, current: any) => {
  const base = appearanceOf({ appearance: current });
  return {
    palette: oneOf(input?.palette, PALETTES, base.palette),
    compact: isPlain(input) && 'compact' in input ? bool(input.compact) : base.compact,
  };
};

export const sanitizeSupportPreferences = (input: any, current: any, errors: string[]) => {
  const base = supportPreferencesOf({ support_preferences: current });
  const p = isPlain(input) ? input : {};
  const out = { ...base };
  if (!isPlain(input)) errors.push('Support preferences must be an object.');
  for (const key of Object.keys(p)) if (!(key in DEFAULT_SUPPORT_PREFERENCES)) errors.push(`Unknown support preference "${key}".`);
  if (p.contact_channel !== undefined) {
    if (!(CONTACT_CHANNELS as readonly string[]).includes(p.contact_channel)) errors.push(`Contact channel must be one of ${CONTACT_CHANNELS.join(', ')}.`);
    else out.contact_channel = p.contact_channel;
  }
  if (p.contact_hours !== undefined) {
    if (!(CONTACT_HOURS as readonly string[]).includes(p.contact_hours)) errors.push(`Contact hours must be one of ${CONTACT_HOURS.join(', ')}.`);
    else out.contact_hours = p.contact_hours;
  }
  if (p.language !== undefined) {
    if (!(SUPPORT_LANGUAGES as readonly string[]).includes(p.language)) errors.push(`Language must be one of ${SUPPORT_LANGUAGES.join(', ')}.`);
    else out.language = p.language;
  }
  return out;
};

export const sanitizeConsents = (input: any, current: any) => {
  const base = consentsOf({ consents: current });
  const c = isPlain(input) ? input : {};
  const out = { ...base };
  for (const k of ['cloud_connection', 'licence_terms', 'diagnostics', 'addons'] as const) if (k in c) out[k] = bool(c[k]);
  for (const k of ['camera', 'microphone'] as const) if (k in c) out[k] = oneOf(c[k], DEVICE_STATES, base[k]);
  return out;
};

const typeId = (v: string) => v.toLowerCase().replace(/[^a-z0-9 /&-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);

export const sanitizeItemTypes = (input: any, errors: string[]) => {
  if (!Array.isArray(input)) { errors.push('Item types must be a list.'); return []; }
  if (!input.length) { errors.push('Keep at least one item type.'); return []; }
  if (input.length > 60) errors.push('At most 60 item types.');
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  return input.slice(0, 60).map((t: any, i: number) => {
    const name = str(t?.name, 40);
    // Existing types keep their id when renamed (so stock keeps its type); new ones get one from the name
    let id = typeId(String(t?.id || '')) || typeId(name) || `type ${i + 1}`;
    while (seenIds.has(id)) id = `${id} ${i}`.slice(0, 40);
    seenIds.add(id);
    if (!name) errors.push(`Item type ${i + 1} needs a name.`);
    else if (seenNames.has(name.toLowerCase())) errors.push(`"${name}" is listed twice.`);
    seenNames.add(name.toLowerCase());
    const hsn = String(t?.hsn || '7113');
    if (!HSN_CHOICES[hsn]) errors.push(`"${name}": HSN must be one of ${Object.keys(HSN_CHOICES).join(', ')}.`);
    return { id, name, hsn: HSN_CHOICES[hsn] ? hsn : '7113' };
  });
};

export const sanitizeMessageTemplates = (input: any, errors: string[]) => {
  if (!Array.isArray(input)) { errors.push('Message templates must be a list.'); return []; }
  const seen = new Set<string>();
  const out = input.slice(0, 30).map((t: any, i: number) => {
    const name = str(t?.name, 40);
    const body = str(t?.body, 1000);
    let id = str(t?.id, 40).replace(/[^a-z0-9_]/gi, '_').toLowerCase() || `custom_${i + 1}`;
    while (seen.has(id)) id = `${id}_${i}`;
    seen.add(id);
    if (!name || !body) errors.push(`Template ${i + 1} needs a name and a message.`);
    return { id, name, body };
  });
  return out;
};

/** The resolved configuration sent to the app. */
export const storeConfig = (s: any) => ({
  invoice_format: invoiceFormatOf(s),
  billing_rules: billingRulesOf(s),
  modules: modulesOf(s),
  role_permissions: rolePermissionsOf(s),
  tag_format: tagFormatOf(s),
  appearance: appearanceOf(s),
  message_templates: messageTemplatesOf(s),
  support_preferences: supportPreferencesOf(s),
  consents: consentsOf(s),
  item_types: itemTypesOf(s),
});

export const permissionCatalog = () => Object.entries(PERMISSIONS).map(([id, p]) => ({ id, label: p.label, group: p.group }));

/** Cash of this amount or more is refused for one transaction (Infinity when the owner turned the guard off). */
export const cashLimitOf = (s: any): number => (s?.enforce_cash_limit === false ? Infinity : billingRulesOf(s).cash_limit);
export const rupees = (n: number): string => `₹${Number(n).toLocaleString('en-IN')}`;

// ─────────────────────────── gold & silver bills ───────────────────────────

export type BillMetal = 'gold' | 'silver';
/** Diamond and platinum jewellery go on the gold bill; silver has its own. */
export const billMetalOf = (category: string): BillMetal => (category === 'silver' ? 'silver' : 'gold');

/** Invoice / approval-note prefix for a bill's metal. Silver defaults to "<gold prefix>-S". */
export const billPrefix = (s: any, type: 'sale' | 'approval', metal: BillMetal | 'mixed'): string => {
  const gold = type === 'approval' ? (s.approval_prefix || 'APR') : (s.invoice_prefix || 'INV');
  if (metal !== 'silver') return gold;
  const own = type === 'approval' ? s.silver_approval_prefix : s.silver_invoice_prefix;
  return own || `${gold.slice(0, 6)}-S`;
};
