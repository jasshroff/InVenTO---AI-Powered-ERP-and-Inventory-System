import { roleCan } from '../utils/storeConfig';
/**
 * Store data the voice assistant can answer from. Every tool is read-only except
 * `update_rate`, which only proposes a change for the user to confirm on screen.
 * Each tool declares which roles may use it; the check is enforced here, not in the model.
 */
import Journal from '../models/Journal';
import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import { OldMetal, Purchase } from '../models/Purchase';
import { SchemeEnrollment } from '../models/Scheme';
import Order from '../models/Order';
import { getSettings } from '../utils/settings';
import { priceItem, rateFor } from '../utils/pricing';
import { escapeRegex, normalizePhone, financialYear } from '../utils/validation';
import { nextDue, redemptionValue } from '../services/schemes';
import { buildGstr1 } from '../routes/accounting';

export type Role = 'admin' | 'manager' | 'salesperson';
export interface ToolContext { role: Role; name: string; userId: string }

export interface ToolData {
  kind: 'kpis' | 'table';
  title?: string;
  items?: { label: string; value: string }[];
  columns?: string[];
  rows?: (string | number)[][];
}

export interface ToolAction {
  type: 'navigate' | 'confirm_rate';
  path?: string;
  rates?: Record<string, number>;
  label?: string;
}

export interface ToolResult { text: string; data?: ToolData; action?: ToolAction }

interface ToolDef {
  name: string;
  description: string;
  roles: Role[];
  perm?: string; // owner-configurable permission (Settings → Roles); overrides roles when set
  input_schema: Record<string, any>;
  run: (args: any, ctx: ToolContext) => Promise<ToolResult>;
}

// ─── formatting ────────────────────────────────────────────────────────────

const r2 = (n: number) => Math.round((n || 0) * 100) / 100;

/** ₹12,95,767 — full Indian grouping. */
export const inr = (n: number) => `₹${Math.round(n || 0).toLocaleString('en-IN')}`;

/** Amounts on screen are always shown in full (₹5,31,000), never shortened. */
export const inrShort = (n: number) => inr(Math.round(n || 0));
/** Spoken replies: "5.31 lakh" reads naturally out loud. */
export const inrWords = (n: number) => {
  const v = Math.round(n || 0);
  const abs = Math.abs(v);
  if (abs >= 1e7) return `₹${(v / 1e7).toFixed(2).replace(/\.?0+$/, '')} crore`;
  if (abs >= 1e5) return `₹${(v / 1e5).toFixed(2).replace(/\.?0+$/, '')} lakh`;
  return inr(v);
};
const grams = (g: number) => `${(Math.round((g || 0) * 1000) / 1000).toLocaleString('en-IN')} g`;
const dateStr = (d: any) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—');

// ─── periods ───────────────────────────────────────────────────────────────

export const PERIODS = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'this_year', 'all_time'] as const;
export type Period = typeof PERIODS[number];

export const periodRange = (period: Period = 'today') => {
  const now = new Date();
  const sod = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const today = sod(now);
  const add = (d: Date, days: number) => { const x = new Date(d); x.setDate(x.getDate() + days); return x; };
  switch (period) {
    case 'yesterday': return { start: add(today, -1), end: today, label: 'yesterday' };
    case 'this_week': { const s = add(today, -((today.getDay() + 6) % 7)); return { start: s, end: add(today, 1), label: 'this week' }; }
    case 'last_week': { const s = add(today, -((today.getDay() + 6) % 7) - 7); return { start: s, end: add(s, 7), label: 'last week' }; }
    case 'this_month': return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: add(today, 1), label: 'this month' };
    case 'last_month': return { start: new Date(now.getFullYear(), now.getMonth() - 1, 1), end: new Date(now.getFullYear(), now.getMonth(), 1), label: 'last month' };
    case 'this_year': {
      const fyStart = now.getMonth() >= 3 ? new Date(now.getFullYear(), 3, 1) : new Date(now.getFullYear() - 1, 3, 1);
      return { start: fyStart, end: add(today, 1), label: `this financial year (${financialYear()})` };
    }
    case 'all_time': return { start: new Date(2000, 0, 1), end: add(today, 1), label: 'all time' };
    default: return { start: today, end: add(today, 1), label: 'today' };
  }
};

const periodSchema = { type: 'string', enum: [...PERIODS], description: 'Time period; default today' };

const accountBalance = async (account: string, until?: Date) => {
  const match: any = { 'lines.account': account };
  const rows = await Journal.aggregate([
    ...(until ? [{ $match: { date: { $lt: until } } }] : []),
    { $unwind: '$lines' }, { $match: match },
    { $group: { _id: null, dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } },
  ]);
  return { dr: rows[0]?.dr || 0, cr: rows[0]?.cr || 0 };
};

const findCustomer = async (q: string) => {
  const text = String(q || '').trim();
  if (!text) return null;
  const phone = normalizePhone(text);
  if (/^\d{10}$/.test(phone)) return Customer.findOne({ phone, is_active: true });
  const re = { $regex: escapeRegex(text), $options: 'i' };
  return Customer.findOne({ is_active: true, $or: [{ full_name: re }, { customer_code: re }] }).sort({ total_purchases: -1 });
};

const PAGES: Record<string, string> = {
  dashboard: '/', inventory: '/inventory', stock: '/inventory', customers: '/customers', billing: '/billing', invoices: '/billing',
  tags: '/tags', schemes: '/schemes', orders: '/orders', repairs: '/orders', purchases: '/purchases', 'old gold': '/purchases',
  accounts: '/accounting', accounting: '/accounting', gst: '/accounting', reports: '/reports', analytics: '/analytics',
  messaging: '/messaging', staff: '/staff', settings: '/settings',
};

// ─── tools ─────────────────────────────────────────────────────────────────

export const TOOLS: ToolDef[] = [
  {
    name: 'cash_position',
    perm: 'accounts',
    description: "Cash in hand, bank/UPI balance, today's money in and out, and totals owed to and by the store.",
    roles: ['admin', 'manager'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const { start } = periodRange('today');
      const [cash, bank, debt, cred, cashToday, bankToday] = await Promise.all([
        accountBalance('CASH'), accountBalance('BANK'), accountBalance('DEBTORS'), accountBalance('CREDITORS'),
        Journal.aggregate([{ $match: { date: { $gte: start } } }, { $unwind: '$lines' }, { $match: { 'lines.account': 'CASH' } }, { $group: { _id: null, dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } }]),
        Journal.aggregate([{ $match: { date: { $gte: start } } }, { $unwind: '$lines' }, { $match: { 'lines.account': 'BANK' } }, { $group: { _id: null, dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } }]),
      ]);
      const c = cash.dr - cash.cr; const b = bank.dr - bank.cr;
      const ci = cashToday[0]?.dr || 0; const co = cashToday[0]?.cr || 0;
      return {
        text: `Cash in hand is ${inrShort(c)} and bank/UPI balance is ${inrShort(b)}. Today ${inrShort(ci)} cash came in and ${inrShort(co)} went out.`,
        data: { kind: 'kpis', title: 'Money position', items: [
          { label: 'Cash in hand', value: inr(c) }, { label: 'Bank / UPI / card', value: inr(b) },
          { label: 'Cash in today', value: inr(ci) }, { label: 'Cash out today', value: inr(co) },
          { label: 'Bank in today', value: inr(bankToday[0]?.dr || 0) },
          { label: 'Customers owe', value: inr(debt.dr - debt.cr) }, { label: 'We owe suppliers', value: inr(cred.cr - cred.dr) },
        ] },
      };
    },
  },
  {
    name: 'sales_summary',
    description: 'Sales for a period: number of bills, total incl. GST, taxable value, GST, average bill, payment modes and staff split.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { period: periodSchema }, additionalProperties: false },
    run: async ({ period }) => {
      const { start, end, label } = periodRange(period);
      const invoices = await Invoice.find({ billing_type: 'sale', status: { $ne: 'cancelled' }, invoice_date: { $gte: start, $lt: end } });
      if (!invoices.length) return { text: `No sales ${label}${['today', 'this_week', 'this_month', 'this_year'].includes(period || 'today') ? ' yet' : ''}.` };
      const total = invoices.reduce((s, i) => s + i.grand_total, 0);
      const taxable = invoices.reduce((s, i) => s + i.taxable_amount, 0);
      const tax = invoices.reduce((s, i) => s + i.total_tax, 0);
      const pieces = invoices.reduce((s, i) => s + i.items.length, 0);
      const weight = invoices.reduce((s, i) => s + i.items.reduce((w, it) => w + (it.net_weight || 0), 0), 0);
      const byStaff = new Map<string, number>();
      invoices.forEach(i => byStaff.set(i.created_by_name, (byStaff.get(i.created_by_name) || 0) + i.grand_total));
      const modes = new Map<string, number>();
      invoices.forEach(i => (i.payments || []).forEach(p => modes.set(p.mode, (modes.get(p.mode) || 0) + p.amount)));
      const top = [...byStaff.entries()].sort((a, b) => b[1] - a[1])[0];
      return {
        text: `${label[0].toUpperCase()}${label.slice(1)} you made ${invoices.length} sale${invoices.length === 1 ? '' : 's'} worth ${inrShort(total)} including GST, ${pieces} piece${pieces === 1 ? '' : 's'}, ${grams(weight)}.${top && byStaff.size > 1 ? ` Top seller: ${top[0]} with ${inrShort(top[1])}.` : ''}`,
        data: { kind: 'kpis', title: `Sales — ${label}`, items: [
          { label: 'Bills', value: String(invoices.length) }, { label: 'Total (incl. GST)', value: inr(total) },
          { label: 'Taxable value', value: inr(taxable) }, { label: 'GST collected', value: inr(tax) },
          { label: 'Average bill', value: inr(total / invoices.length) }, { label: 'Pieces · weight', value: `${pieces} · ${grams(weight)}` },
          ...[...modes.entries()].map(([m, v]) => ({ label: `Paid by ${m.replace('_', ' ')}`, value: inr(v) })),
          ...[...byStaff.entries()].map(([n, v]) => ({ label: `Billed by ${n}`, value: inr(v) })),
        ] },
      };
    },
  },
  {
    name: 'stock_summary',
    description: 'Unsold stock by metal and purity: pieces, weight and value at today\'s rate. Optionally one category.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { category: { type: 'string', enum: ['gold', 'silver', 'diamond', 'platinum'] } }, additionalProperties: false },
    run: async ({ category }) => {
      const settings = await getSettings();
      const filter: any = { is_active: true, is_sold: false };
      if (category) filter.category = category;
      const items = await Inventory.find(filter);
      if (!items.length) return { text: `There is no ${category || ''} stock right now.`.replace('  ', ' ') };
      const groups = new Map<string, { pieces: number; weight: number; value: number; approval: number }>();
      let total = 0;
      for (const it of items) {
        const k = `${it.category} ${it.purity}`;
        const rate = rateFor(settings.metal_rates, it.category, it.purity);
        const v = rate ? priceItem(it, rate).item_total * (it.quantity || 1) : 0;
        const g = groups.get(k) || { pieces: 0, weight: 0, value: 0, approval: 0 };
        g.pieces += it.quantity || 1; g.weight += it.net_weight * (it.quantity || 1); g.value += v;
        if (it.on_approval) g.approval += 1;
        groups.set(k, g); total += v;
      }
      const pieces = [...groups.values()].reduce((s, g) => s + g.pieces, 0);
      const gold = [...groups.entries()].filter(([k]) => k.startsWith('gold') || k.startsWith('diamond')).reduce((s, [, g]) => s + g.weight, 0);
      return {
        text: `You have ${pieces} ${category || ''} piece${pieces === 1 ? '' : 's'} in stock worth about ${inrShort(total)} at today's rate${!category && gold ? `, including ${grams(gold)} of gold and diamond jewellery` : ''}.`.replace('  ', ' '),
        data: { kind: 'table', title: 'Stock in hand', columns: ['Metal · purity', 'Pieces', 'Net weight', 'Value today', 'On approval'],
          rows: [...groups.entries()].map(([k, g]) => [k, g.pieces, grams(g.weight), inr(g.value), g.approval || '—']) },
      };
    },
  },
  {
    name: 'search_items',
    description: 'Find available pieces by words (name, type like ring/chain/necklace, HUID, item code), category, purity, price range or weight range.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Words to match, e.g. "bangle", "temple necklace", an item code or HUID' },
        category: { type: 'string', enum: ['gold', 'silver', 'diamond', 'platinum'] },
        purity: { type: 'string', description: 'e.g. 22K, 18K, 925' },
        min_price: { type: 'number' }, max_price: { type: 'number' },
        min_weight: { type: 'number', description: 'grams' }, max_weight: { type: 'number', description: 'grams' },
      },
      additionalProperties: false,
    },
    run: async (a) => {
      const settings = await getSettings();
      const filter: any = { is_active: true, is_sold: false, on_approval: { $ne: true } };
      if (a.category) filter.category = a.category;
      if (a.purity) filter.purity = { $regex: `^${escapeRegex(String(a.purity))}$`, $options: 'i' };
      if (a.min_weight || a.max_weight) filter.net_weight = { ...(a.min_weight ? { $gte: a.min_weight } : {}), ...(a.max_weight ? { $lte: a.max_weight } : {}) };
      if (a.text) {
        const words = String(a.text).split(/\s+/).filter(w => w.length > 1);
        filter.$and = words.map(w => {
          const re = { $regex: escapeRegex(w.replace(/s$/, '')), $options: 'i' };
          return { $or: [{ item_name: re }, { sub_category: re }, { item_code: re }, { huid: re }, { description: re }] };
        });
      }
      const items = (await Inventory.find(filter).sort({ createdAt: -1 }).limit(200)).map(it => {
        const rate = rateFor(settings.metal_rates, it.category, it.purity);
        return { it, price: rate ? Math.round(priceItem(it, rate).item_total * (1 + (settings.gst_rate ?? 3) / 100)) : 0 };
      }).filter(x => (!a.min_price || x.price >= a.min_price) && (!a.max_price || x.price <= a.max_price))
        .sort((x, y) => x.price - y.price);
      if (!items.length) return { text: 'No available pieces match that.' };
      const shown = items.slice(0, 8);
      const cheapest = items[0];
      return {
        text: `Found ${items.length} piece${items.length === 1 ? '' : 's'}. ${items.length > 1 ? `Prices from ${inrShort(cheapest.price)} to ${inrShort(items[items.length - 1].price)} including GST.` : `${cheapest.it.item_name}, ${grams(cheapest.it.net_weight)} ${cheapest.it.purity}, about ${inrShort(cheapest.price)} with GST.`}`,
        data: { kind: 'table', title: 'Available pieces', columns: ['Code', 'Item', 'Purity', 'Net wt', 'Price incl. GST', 'Location'],
          rows: shown.map(x => [x.it.item_code, x.it.item_name, x.it.purity, grams(x.it.net_weight), x.price ? inr(x.price) : 'set rate', x.it.location || '—']) },
        action: { type: 'navigate', path: `/inventory`, label: 'Open inventory' },
      };
    },
  },
  {
    name: 'low_stock',
    description: 'Pieces below their minimum stock level.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const items = await Inventory.find({ is_active: true, is_sold: false, $expr: { $lt: ['$quantity', '$min_stock_level'] } }).limit(20);
      if (!items.length) return { text: 'Nothing is below its minimum stock level.' };
      return {
        text: `${items.length} item${items.length === 1 ? ' is' : 's are'} below minimum stock, starting with ${items.slice(0, 3).map(i => i.item_name).join(', ')}.`,
        data: { kind: 'table', title: 'Low stock', columns: ['Code', 'Item', 'Qty', 'Minimum'], rows: items.map(i => [i.item_code, i.item_name, i.quantity, i.min_stock_level]) },
      };
    },
  },
  {
    name: 'metal_rates',
    description: "Today's gold, silver and platinum rates per gram set in the store.",
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const { metal_rates: r, categories } = await getSettings();
      if (!r?.gold_22k && !r?.gold_24k && !r?.silver) return { text: "Today's rates are not set yet. Update them on the dashboard." };
      const items = [
        ['24K gold', r.gold_24k], ['22K gold', r.gold_22k], ['18K gold', r.gold_18k || rateFor(r, 'gold', '18K')],
        ['Silver', categories.includes('silver') ? r.silver : 0], ['Platinum', categories.includes('platinum') ? r.platinum : 0],
      ].filter(([, v]) => v) as [string, number][];
      return {
        text: `Today's rates: ${items.map(([k, v]) => `${k} ${inr(v)} per gram`).join(', ')}.`,
        data: { kind: 'kpis', title: `Rates${r.updated_at ? ` · updated ${new Date(r.updated_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`,
          items: items.map(([k, v]) => ({ label: k, value: `${inr(v)}/g` })) },
      };
    },
  },
  {
    name: 'update_rate',
    perm: 'update_rates',
    description: "Propose new per-gram rates. Does NOT save — the user must confirm on screen. Keys: gold_24k, gold_22k, gold_18k, gold_14k, silver, platinum.",
    roles: ['admin', 'manager'],
    input_schema: {
      type: 'object',
      properties: { rates: { type: 'object', additionalProperties: { type: 'number' }, description: 'e.g. {"gold_22k": 7100}' } },
      required: ['rates'], additionalProperties: false,
    },
    run: async ({ rates }) => {
      const allowed = ['gold_24k', 'gold_22k', 'gold_18k', 'gold_14k', 'silver', 'platinum'];
      const clean = Object.fromEntries(Object.entries(rates || {}).filter(([k, v]) => allowed.includes(k) && Number(v) > 0).map(([k, v]) => [k, Math.round(Number(v) * 100) / 100]));
      if (!Object.keys(clean).length) return { text: 'Tell me which rate and the new amount, for example "set 22 carat rate to 7100".' };
      const current = (await getSettings()).metal_rates as any;
      const desc = Object.entries(clean).map(([k, v]) => `${k.replace('gold_', '').replace('_', ' ').toUpperCase()} from ${inr(current?.[k] || 0)} to ${inr(v)}`).join(', ');
      return { text: `Please confirm: change ${desc} per gram.`, action: { type: 'confirm_rate', rates: clean, label: 'Confirm new rates' } };
    },
  },
  {
    name: 'customer_info',
    description: 'Look up a customer by name, code or phone: contact, lifetime purchases, balance due, schemes and open orders.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    run: async ({ query }) => {
      const c = await findCustomer(query);
      if (!c) return { text: `I couldn't find a customer matching "${query}".` };
      const [dueAgg, schemes, orders, last] = await Promise.all([
        Invoice.aggregate([{ $match: { customer_id: c._id, billing_type: 'sale', status: { $ne: 'cancelled' } } }, { $group: { _id: null, due: { $sum: '$balance_due' }, n: { $sum: 1 } } }]),
        SchemeEnrollment.find({ customer_id: c._id, status: { $in: ['active', 'matured'] } }),
        Order.find({ customer_id: c._id, status: { $nin: ['delivered', 'cancelled'] } }),
        Invoice.findOne({ customer_id: c._id, billing_type: 'sale' }).sort({ invoice_date: -1 }),
      ]);
      const due = dueAgg[0]?.due || 0;
      const parts = [`${c.full_name}, ${c.phone}. Lifetime purchases ${inrShort(c.total_purchases)} over ${dueAgg[0]?.n || 0} bill${dueAgg[0]?.n === 1 ? '' : 's'}.`];
      if (due > 0) parts.push(`Balance due ${inrShort(due)}.`);
      if (schemes.length) parts.push(`${schemes.length} gold scheme${schemes.length === 1 ? '' : 's'} with ${inrShort(schemes.reduce((s, e) => s + e.total_paid, 0))} deposited.`);
      if (orders.length) parts.push(`${orders.length} open order${orders.length === 1 ? '' : 's'}${orders.some(o => o.status === 'ready') ? ', ready for pickup' : ''}.`);
      return {
        text: parts.join(' '),
        data: { kind: 'kpis', title: `${c.full_name} · ${c.customer_code}`, items: [
          { label: 'Phone', value: c.phone }, { label: 'City', value: c.city || '—' },
          { label: 'Lifetime purchases', value: inr(c.total_purchases) }, { label: 'Balance due', value: inr(due) },
          { label: 'Loyalty points', value: String(c.loyalty_points || 0) }, { label: 'Last bill', value: last ? `${last.invoice_number} · ${dateStr(last.invoice_date)}` : '—' },
          ...schemes.map(e => ({ label: `Scheme ${e.enrollment_no}`, value: `${e.installments.length}/${e.duration_months} paid · ${inr(e.total_paid)}` })),
          ...orders.map(o => ({ label: `${o.order_type === 'repair' ? 'Repair' : 'Order'} ${o.order_no}`, value: `${o.status.replace('_', ' ')} · ${o.item_description}` })),
        ] },
      };
    },
  },
  {
    name: 'receivables',
    description: 'Money customers owe the store (credit / udhaar): total and the biggest dues with age.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const rows = await Invoice.aggregate([
        { $match: { billing_type: 'sale', status: { $ne: 'cancelled' }, balance_due: { $gt: 0.009 } } },
        { $group: { _id: '$customer_name', due: { $sum: '$balance_due' }, oldest: { $min: '$invoice_date' }, bills: { $sum: 1 } } },
        { $sort: { due: -1 } },
      ]);
      if (!rows.length) return { text: 'No customer owes you anything right now.' };
      const total = rows.reduce((s, r) => s + r.due, 0);
      const days = (d: Date) => Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
      return {
        text: `Customers owe you ${inrShort(total)} across ${rows.length} customer${rows.length === 1 ? '' : 's'}. Biggest: ${rows.slice(0, 2).map(r => `${r._id} ${inrShort(r.due)}`).join(', ')}.`,
        data: { kind: 'table', title: 'Payment due from customers', columns: ['Customer', 'Due', 'Bills', 'Oldest'], rows: rows.slice(0, 15).map(r => [r._id, inr(r.due), r.bills, `${days(r.oldest)} days`]) },
        action: { type: 'navigate', path: '/billing?filter=due', label: 'Open dues' },
      };
    },
  },
  {
    name: 'payables',
    perm: 'purchases',
    description: 'Money the store owes suppliers from unpaid purchase bills.',
    roles: ['admin', 'manager'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const rows = await Purchase.aggregate([{ $match: { balance_due: { $gt: 0.009 } } }, { $group: { _id: '$supplier_name', due: { $sum: '$balance_due' }, bills: { $sum: 1 } } }, { $sort: { due: -1 } }]);
      if (!rows.length) return { text: 'All supplier bills are paid.' };
      const total = rows.reduce((s, r) => s + r.due, 0);
      return {
        text: `You owe suppliers ${inrShort(total)}, the largest to ${rows[0]._id} (${inrShort(rows[0].due)}).`,
        data: { kind: 'table', title: 'Supplier dues', columns: ['Supplier', 'Due', 'Bills'], rows: rows.map(r => [r._id, inr(r.due), r.bills]) },
      };
    },
  },
  {
    name: 'scheme_status',
    description: 'Gold savings schemes: active and matured members, deposits held, instalments due or overdue. Optionally for one customer.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { customer: { type: 'string', description: 'Customer name or phone (optional)' } }, additionalProperties: false },
    run: async ({ customer }) => {
      const settings = await getSettings();
      const filter: any = { status: { $in: ['active', 'matured'] } };
      let who = '';
      if (customer) {
        const c = await findCustomer(customer);
        if (!c) return { text: `I couldn't find a customer matching "${customer}".` };
        filter.customer_id = c._id;
        who = c.full_name;
      }
      const list = await SchemeEnrollment.find(filter).sort({ createdAt: -1 });
      if (!list.length) return { text: who ? `${who} has no running gold scheme.` : 'There are no running gold schemes.' };
      const overdue = list.filter(e => nextDue(e).overdue);
      const matured = list.filter(e => e.status === 'matured');
      const deposits = list.reduce((s, e) => s + e.total_paid, 0);
      if (customer && list.length === 1) {
        const e = list[0]; const v = redemptionValue(e, settings.metal_rates); const nd = nextDue(e);
        return {
          text: `${e.customer_name}'s ${e.plan_name}: ${e.installments.length} of ${e.duration_months} instalments paid, ${inrShort(e.total_paid)} deposited${e.scheme_type === 'weight' ? `, ${grams(e.total_grams)} gold` : ''}. ${e.status === 'matured' ? `Matured — redeemable for ${inrShort(v.value)}.` : `Next instalment ${nd.overdue ? 'is overdue since' : 'due'} ${dateStr(nd.date)}.`}`,
          data: { kind: 'kpis', title: e.enrollment_no, items: [
            { label: 'Plan', value: e.plan_name }, { label: 'Paid', value: `${e.installments.length}/${e.duration_months}` },
            { label: 'Deposited', value: inr(e.total_paid) }, { label: 'Redeemable now', value: inr(v.value) },
            { label: 'Next due', value: nd.date ? dateStr(nd.date) : '—' }, { label: 'Status', value: e.status },
          ] },
        };
      }
      return {
        text: `${list.length} scheme${list.length === 1 ? '' : 's'} running with ${inrShort(deposits)} of customer deposits. ${matured.length} matured and ready to redeem, ${overdue.length} with an overdue instalment.`,
        data: { kind: 'table', title: 'Gold schemes', columns: ['No.', 'Customer', 'Plan', 'Paid', 'Deposited', 'Next due'],
          rows: list.slice(0, 15).map(e => { const nd = nextDue(e); return [e.enrollment_no, e.customer_name, e.plan_name, `${e.installments.length}/${e.duration_months}`, inr(e.total_paid), e.status === 'matured' ? 'matured' : `${dateStr(nd.date)}${nd.overdue ? ' (overdue)' : ''}`]; }) },
        action: { type: 'navigate', path: '/schemes', label: 'Open schemes' },
      };
    },
  },
  {
    name: 'order_status',
    description: 'Repairs and custom orders: open, at karigar, ready for pickup, overdue. Filter by type, customer or order number.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: {
      type: 'object',
      properties: {
        order_type: { type: 'string', enum: ['repair', 'custom'] },
        customer: { type: 'string' }, order_no: { type: 'string' },
        only: { type: 'string', enum: ['open', 'ready', 'overdue'] },
      },
      additionalProperties: false,
    },
    run: async (a) => {
      const filter: any = { status: { $nin: ['delivered', 'cancelled'] } };
      if (a.order_type) filter.order_type = a.order_type;
      if (a.order_no) { delete filter.status; filter.order_no = { $regex: escapeRegex(String(a.order_no)), $options: 'i' }; }
      let who = '';
      if (a.customer) {
        const c = await findCustomer(a.customer);
        if (!c) return { text: `I couldn't find a customer matching "${a.customer}".` };
        filter.customer_id = c._id;
        who = c.full_name;
      }
      if (a.only === 'ready') filter.status = 'ready';
      if (a.only === 'overdue') filter.promised_date = { $lt: new Date(new Date().setHours(0, 0, 0, 0)) };
      const list = await Order.find(filter).sort({ promised_date: 1 }).limit(30);
      const kind = a.order_type === 'repair' ? 'repair' : a.order_type === 'custom' ? 'custom order' : 'order';
      if (!list.length) return { text: `No ${a.only || 'open'} ${kind}s${who ? ` for ${who}` : ''}.` };
      const ready = list.filter(o => o.status === 'ready');
      const today = new Date(new Date().setHours(0, 0, 0, 0));
      const late = list.filter(o => o.promised_date && o.promised_date < today && o.status !== 'delivered');
      return {
        text: list.length === 1
          ? `${list[0].order_no} for ${list[0].customer_name}: ${list[0].item_description}, ${list[0].status.replace('_', ' ')}${list[0].promised_date ? `, promised ${dateStr(list[0].promised_date)}` : ''}.`
          : `${list.length} ${kind}s. ${ready.length} ready for pickup${late.length ? `, ${late.length} past the promised date` : ''}.`,
        data: { kind: 'table', title: 'Orders & repairs', columns: ['No.', 'Customer', 'Item', 'Status', 'Karigar', 'Promised'],
          rows: list.map(o => [o.order_no, o.customer_name, o.item_description, o.status.replace('_', ' '), o.karigar_name || '—', o.promised_date ? `${dateStr(o.promised_date)}${o.promised_date < today ? ' ⚠' : ''}` : '—']) },
        action: { type: 'navigate', path: '/orders', label: 'Open orders' },
      };
    },
  },
  {
    name: 'gst_summary',
    perm: 'accounts',
    description: 'GST for a month: output tax on sales and repairs, input credit from purchases, and net payable.',
    roles: ['admin', 'manager'],
    input_schema: { type: 'object', properties: { month: { type: 'string', description: 'YYYY-MM; default current month' } }, additionalProperties: false },
    run: async ({ month }) => {
      const g = await buildGstr1(month);
      const [y, m] = g.month.split('-').map(Number);
      const itc = await Purchase.aggregate([
        { $match: { bill_date: { $gte: new Date(y, m - 1, 1), $lt: new Date(y, m, 1) } } },
        { $group: { _id: null, tax: { $sum: '$total_tax' } } },
      ]);
      const out = g.totals.igst + g.totals.cgst + g.totals.sgst - g.totals.credit_note_tax;
      const input = itc[0]?.tax || 0;
      const label = new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
      return {
        text: `For ${label}, GST on sales is ${inrShort(out)} on taxable sales of ${inrShort(g.totals.taxable - g.totals.credit_note_taxable)}. Input credit is ${inrShort(input)}, so about ${inrShort(Math.max(0, out - input))} is payable.`,
        data: { kind: 'kpis', title: `GST · ${label}`, items: [
          { label: 'Taxable sales', value: inr(g.totals.taxable - g.totals.credit_note_taxable) }, { label: 'Output GST', value: inr(out) },
          { label: 'Input credit', value: inr(input) }, { label: 'Net payable (approx.)', value: inr(Math.max(0, out - input)) },
          { label: 'Invoices', value: String(g.totals.invoices) }, { label: 'B2B invoices', value: String(g.b2b.length) },
        ] },
        action: { type: 'navigate', path: '/accounting', label: 'Open GST returns' },
      };
    },
  },
  {
    name: 'profit_loss',
    perm: 'view_profit',
    description: 'Profit for a period from the books: sales income, purchases, expenses and net profit.',
    roles: ['admin'],
    input_schema: { type: 'object', properties: { period: periodSchema }, additionalProperties: false },
    run: async ({ period }) => {
      const { start, end, label } = periodRange(period || 'this_month');
      const rows = await Journal.aggregate([
        { $match: { date: { $gte: start, $lt: end } } }, { $unwind: '$lines' },
        { $group: { _id: '$lines.account', dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } },
      ]);
      const bal = (codes: string[], credit: boolean) => rows.filter(r => codes.includes(r._id)).reduce((s, r) => s + (credit ? r.cr - r.dr : r.dr - r.cr), 0);
      const income = bal(['SALES', 'REPAIR_INCOME', 'ROUND_OFF'], true);
      const purchases = bal(['PURCHASES', 'OLD_GOLD_PURCHASE'], false);
      const expenses = rows.filter(r => r._id.startsWith('EXP_') || r._id === 'SCHEME_BONUS').reduce((s, r) => s + r.dr - r.cr, 0);
      const net = income - purchases - expenses;
      return {
        text: `${label[0].toUpperCase()}${label.slice(1)}: income ${inrShort(income)}, purchases ${inrShort(purchases)}, expenses ${inrShort(expenses)}. Net ${net >= 0 ? 'profit' : 'loss'} ${inrShort(Math.abs(net))} on a cash basis.`,
        data: { kind: 'kpis', title: `Profit & loss — ${label}`, items: [
          { label: 'Income (net of GST)', value: inr(income) }, { label: 'Purchases', value: inr(purchases) },
          { label: 'Expenses', value: inr(expenses) }, { label: net >= 0 ? 'Net profit' : 'Net loss', value: inr(Math.abs(net)) },
        ] },
      };
    },
  },
  {
    name: 'expenses_summary',
    perm: 'accounts',
    description: 'Shop expenses for a period by head (rent, salary, electricity...).',
    roles: ['admin', 'manager'],
    input_schema: { type: 'object', properties: { period: periodSchema }, additionalProperties: false },
    run: async ({ period }) => {
      const { start, end, label } = periodRange(period || 'this_month');
      const vouchers = await Journal.find({ voucher_type: 'expense', date: { $gte: start, $lt: end } });
      if (!vouchers.length) return { text: `No expenses recorded ${label}.` };
      const total = vouchers.reduce((s, v) => s + v.total, 0);
      return {
        text: `Expenses ${label} total ${inrShort(total)} across ${vouchers.length} entr${vouchers.length === 1 ? 'y' : 'ies'}.`,
        data: { kind: 'table', title: `Expenses — ${label}`, columns: ['Date', 'Voucher', 'Details', 'Amount'], rows: vouchers.map(v => [dateStr(v.date), v.voucher_no, v.narration, inr(v.total)]) },
      };
    },
  },
  {
    name: 'old_gold_stock',
    description: 'Old gold and silver bought or taken in exchange that is still in stock (not melted), in fine grams and value.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const settings = await getSettings();
      const rows = await OldMetal.aggregate([{ $match: { status: 'in_stock' } }, { $group: { _id: '$metal', fine: { $sum: '$fine_weight' }, gross: { $sum: '$gross_weight' }, paid: { $sum: '$amount' }, lots: { $sum: 1 } } }]);
      if (!rows.length) return { text: 'There is no old gold or silver in stock.' };
      const val = (r: any) => r.fine * ((r._id === 'gold' ? settings.metal_rates?.gold_24k : settings.metal_rates?.silver) || 0);
      return {
        text: rows.map(r => `Old ${r._id}: ${grams(r.fine)} fine in ${r.lots} lot${r.lots === 1 ? '' : 's'}, worth about ${inrShort(val(r))} today`).join('. ') + '.',
        data: { kind: 'table', title: 'Old metal in stock', columns: ['Metal', 'Gross', 'Fine', 'Paid', 'Value today'], rows: rows.map(r => [r._id, grams(r.gross), grams(r.fine), inr(r.paid), inr(val(r))]) },
      };
    },
  },
  {
    name: 'top_selling',
    perm: 'reports',
    description: 'Best-selling item types for a period by value and pieces.',
    roles: ['admin', 'manager'],
    input_schema: { type: 'object', properties: { period: periodSchema }, additionalProperties: false },
    run: async ({ period }) => {
      const { start, end, label } = periodRange(period || 'this_month');
      const rows = await Invoice.aggregate([
        { $match: { billing_type: 'sale', status: { $ne: 'cancelled' }, invoice_date: { $gte: start, $lt: end } } },
        { $unwind: '$items' },
        { $group: { _id: { c: '$items.category', s: '$items.sub_category' }, value: { $sum: '$items.item_total' }, pieces: { $sum: 1 }, weight: { $sum: '$items.net_weight' } } },
        { $sort: { value: -1 } }, { $limit: 8 },
      ]);
      if (!rows.length) return { text: `No sales ${label}.` };
      const name = (r: any) => `${r._id.c} ${r._id.s || ''}`.trim();
      return {
        text: `Best seller ${label}: ${name(rows[0])} with ${rows[0].pieces} piece${rows[0].pieces === 1 ? '' : 's'} worth ${inrShort(rows[0].value)}.`,
        data: { kind: 'table', title: `Top sellers — ${label}`, columns: ['Type', 'Pieces', 'Weight', 'Value'], rows: rows.map(r => [name(r), r.pieces, grams(r.weight), inr(r.value)]) },
      };
    },
  },
  {
    name: 'invoice_lookup',
    description: 'Find a bill by its number (full or last digits) and read its total, customer and payment status.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { number: { type: 'string' } }, required: ['number'], additionalProperties: false },
    run: async ({ number }) => {
      const n = String(number).trim();
      const re = /^\d+$/.test(n) ? { $regex: `/${n.padStart(4, '0')}$` } : { $regex: escapeRegex(n), $options: 'i' };
      const inv = await Invoice.findOne({ invoice_number: re }).sort({ createdAt: -1 });
      if (!inv) return { text: `No bill found for ${n}.` };
      return {
        text: `${inv.invoice_number} for ${inv.customer_name} on ${dateStr(inv.invoice_date)}: ${inrShort(inv.grand_total)}, ${inv.items.length} piece${inv.items.length === 1 ? '' : 's'}. ${inv.status === 'cancelled' ? 'This bill is cancelled.' : inv.balance_due > 0 ? `${inrShort(inv.balance_due)} still due.` : 'Fully paid.'}`,
        action: { type: 'navigate', path: `/invoice/${inv._id}`, label: 'Open bill' },
      };
    },
  },
  {
    name: 'approvals_pending',
    description: 'Pieces out with customers on approval notes that are not yet converted or returned.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const list = await Invoice.find({ billing_type: 'approval', approval_status: 'pending' }).sort({ createdAt: 1 });
      if (!list.length) return { text: 'No pieces are out on approval.' };
      return {
        text: `${list.length} approval note${list.length === 1 ? '' : 's'} pending worth ${inrShort(list.reduce((s, i) => s + i.grand_total, 0))}, oldest with ${list[0].customer_name} since ${dateStr(list[0].approval_date || list[0].invoice_date)}.`,
        data: { kind: 'table', title: 'On approval', columns: ['Note', 'Customer', 'Pieces', 'Value', 'Since'], rows: list.map(i => [i.invoice_number, i.customer_name, i.items.length, inr(i.grand_total), dateStr(i.approval_date)]) },
        action: { type: 'navigate', path: '/billing?filter=pending', label: 'Open approvals' },
      };
    },
  },
  {
    name: 'navigate',
    description: 'Open a screen of the app for the user.',
    roles: ['admin', 'manager', 'salesperson'],
    input_schema: { type: 'object', properties: { page: { type: 'string', enum: Object.keys(PAGES) } }, required: ['page'], additionalProperties: false },
    run: async ({ page }) => {
      const path = PAGES[page];
      if (!path) return { text: `I can't open ${page}.` };
      return { text: `Opening ${page}.`, action: { type: 'navigate', path } };
    },
  },
];

/** Pages that need a permission (mirrors the app's route guards). */
const PATH_PERMS: [string, string][] = [['/accounting', 'accounts'], ['/reports', 'reports'], ['/staff', 'staff_view'], ['/messaging', 'messaging'], ['/purchases', 'purchases']];

const allowedTo = (tool: ToolDef, role: Role, settings: any) => (tool.perm ? roleCan(settings, role, tool.perm) : tool.roles.includes(role));

export const toolsFor = async (role: Role) => {
  const settings = await getSettings();
  return TOOLS.filter(t => allowedTo(t, role, settings));
};

export const runTool = async (name: string, args: any, ctx: ToolContext): Promise<ToolResult> => {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return { text: `Unknown request.` };
  const settings = await getSettings();
  if (!allowedTo(tool, ctx.role, settings)) {
    const first = ctx.name.split(' ')[0];
    return { text: tool.name === 'update_rate'
      ? `Sorry ${first}, you're not allowed to change today's rates. The owner can allow it in Settings → Roles.`
      : `Sorry ${first}, that information isn't available to your role. The owner can allow it in Settings → Roles.` };
  }
  const result = await tool.run(args || {}, ctx);
  const path = result.action?.type === 'navigate' ? result.action.path || '' : '';
  const needed = PATH_PERMS.find(([p]) => path.startsWith(p));
  if (needed && !roleCan(settings, ctx.role, needed[1])) delete result.action;
  return result;
};

export { PAGES };
