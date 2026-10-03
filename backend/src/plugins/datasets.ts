import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import { PluginDataset } from '../support/protocol';

/**
 * Read-only data handed to add-ons. Each dataset is a fixed projection: contact details, IDs
 * (PAN, Aadhaar, GSTIN), addresses and purchase costs are never included.
 */

const MAX_ROWS = 20_000;
const DAY = 86_400_000;

export interface DataRange { from: Date; to: Date }

/** Bills are limited to a date range (default: last 30 days, at most 400 days). */
export const rangeFrom = (params: Record<string, unknown>): DataRange => {
  const to = params.to ? new Date(String(params.to)) : new Date();
  const from = params.from ? new Date(String(params.from)) : new Date(to.getTime() - 30 * DAY);
  if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime())) throw Object.assign(new Error('Dates must be YYYY-MM-DD.'), { status: 400 });
  to.setHours(23, 59, 59, 999);
  if (to.getTime() - from.getTime() > 400 * DAY) throw Object.assign(new Error('Choose a period of at most 400 days.'), { status: 400 });
  return { from, to };
};

const loaders: Record<PluginDataset, (range: DataRange) => Promise<unknown[]>> = {
  invoices: async ({ from, to }) => (await Invoice.find({ invoice_date: { $gte: from, $lte: to } })
    .sort({ invoice_date: 1 }).limit(MAX_ROWS).lean()).map((i: any) => ({
    invoice_number: i.invoice_number, date: i.invoice_date, type: i.billing_type, bill_metal: i.bill_metal, status: i.status,
    payment_status: i.payment_status, payment_mode: i.payment_mode, subtotal: i.subtotal, discount: i.discount,
    taxable_amount: i.taxable_amount, total_tax: i.total_tax, grand_total: i.grand_total, amount_paid: i.amount_paid,
    balance_due: i.balance_due, old_gold_value: i.old_gold_value, billed_by: i.created_by_name,
    customer_id: i.customer_id ? String(i.customer_id) : null, customer_city: i.customer_city || '',
    items: (i.items || []).map((x: any) => ({
      item_code: x.item_code, item_name: x.item_name, category: x.category, sub_category: x.sub_category, purity: x.purity,
      gross_weight: x.gross_weight, net_weight: x.net_weight, metal_rate: x.metal_rate, metal_value: x.metal_value,
      making_charge: x.making_charge, stone_value: x.stone_value, item_total: x.item_total,
    })),
    payments: (i.payments || []).map((p: any) => ({ mode: p.mode, amount: p.amount, date: p.date })),
  })),
  inventory: async () => (await Inventory.find({ is_active: true }).limit(MAX_ROWS).lean()).map((x: any) => ({
    item_code: x.item_code, item_name: x.item_name, category: x.category, sub_category: x.sub_category, purity: x.purity,
    gross_weight: x.gross_weight, net_weight: x.net_weight, stone_weight: x.stone_weight, making_charge_type: x.making_charge_type,
    making_charge: x.making_charge, wastage_pct: x.wastage_pct, quantity: x.quantity, location: x.location, supplier: x.supplier,
    is_sold: x.is_sold, on_approval: x.on_approval, added_at: x.createdAt,
  })),
  customers: async () => (await Customer.find({ is_active: { $ne: false } }).limit(MAX_ROWS).lean()).map((c: any) => ({
    customer_id: String(c._id), customer_code: c.customer_code, name: c.full_name, city: c.city, state: c.state,
    total_purchases: c.total_purchases, loyalty_points: c.loyalty_points, since: c.createdAt,
  })),
};

/** JSON-safe copies of the requested datasets (dates become ISO strings). */
export const loadDatasets = async (names: PluginDataset[], range: DataRange) => {
  const out: Record<string, unknown> = {};
  for (const name of names) out[name] = await loaders[name](range);
  return JSON.parse(JSON.stringify(out));
};

// ───────────── what an add-on may return ─────────────

const cell = (v: unknown) => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  return String(v).slice(0, 500);
};

/** A report is a table: { columns: [{ key, label }], rows: [{ key: value }], summary?: [{ label, value }] }. */
export const cleanReport = (out: any) => {
  if (!out || !Array.isArray(out.columns) || !Array.isArray(out.rows)) throw Object.assign(new Error('The add-on returned an invalid report.'), { status: 502 });
  const columns = out.columns.slice(0, 30).map((c: any) => ({ key: String(c?.key ?? '').slice(0, 40), label: String(c?.label ?? c?.key ?? '').slice(0, 60) }))
    .filter((c: any) => c.key);
  const rows = out.rows.slice(0, 5000).map((r: any) => Object.fromEntries(columns.map((c: any) => [c.key, cell(r?.[c.key])])));
  const summary = Array.isArray(out.summary) ? out.summary.slice(0, 8).map((s: any) => ({ label: String(s?.label ?? '').slice(0, 60), value: cell(s?.value) })) : [];
  return { columns, rows, summary, truncated: out.rows.length > 5000 };
};

/** A widget is one figure: { value, hint? }. */
export const cleanWidget = (out: any) => {
  if (!out || (typeof out.value !== 'number' && typeof out.value !== 'string')) throw Object.assign(new Error('The add-on returned an invalid figure.'), { status: 502 });
  return { value: cell(out.value), hint: out.hint ? String(out.hint).slice(0, 120) : '' };
};
