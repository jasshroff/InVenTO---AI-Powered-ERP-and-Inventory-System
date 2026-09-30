import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import { OldMetal } from '../models/Purchase';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { priceItem, rateFor, round2 } from '../utils/pricing';
import { toCsv } from '../utils/gst';

const router = Router();
const managers = allow('reports');

const dateFilter = (from?: any, to?: any) => {
  if (!from && !to) return undefined;
  const f: any = {};
  if (from) f.$gte = new Date(from);
  if (to) { const d = new Date(to); d.setHours(23, 59, 59, 999); f.$lte = d; }
  return f;
};

// GET /api/reports/sales-register?from&to&format=csv
router.get('/sales-register', authenticate, managers, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filter: any = { billing_type: 'sale' };
    if (req.query.metal === 'gold' || req.query.metal === 'silver') filter.bill_metal = req.query.metal;
    const d = dateFilter(req.query.from, req.query.to);
    if (d) filter.invoice_date = d;
    const invoices = await Invoice.find(filter).sort({ invoice_date: 1 });
    const rows = invoices.map(i => ({
      invoice_number: i.invoice_number, metal: i.bill_metal || 'gold', date: i.invoice_date, customer: i.customer_name, phone: i.customer_phone, gstin: i.customer_gst,
      pieces: i.items.length, net_weight: round2(i.items.reduce((s, it) => s + (it.net_weight || 0), 0)),
      taxable: i.taxable_amount, cgst: i.cgst_amount, sgst: i.sgst_amount, igst: i.igst_amount || 0,
      total: i.grand_total, old_gold: i.old_gold_value || 0, received: i.amount_paid, due: i.balance_due || 0,
      mode: i.payment_mode, status: i.status || 'active', billed_by: i.created_by_name,
    }));
    const active = rows.filter(r => r.status !== 'cancelled');
    const totals = {
      invoices: active.length,
      taxable: round2(active.reduce((s, r) => s + r.taxable, 0)),
      tax: round2(active.reduce((s, r) => s + r.cgst + r.sgst + r.igst, 0)),
      total: round2(active.reduce((s, r) => s + r.total, 0)),
      due: round2(active.reduce((s, r) => s + r.due, 0)),
      cancelled: rows.length - active.length,
      by_metal: (['gold', 'silver'] as const).map(m => {
        const list = active.filter(r => r.metal === m);
        return { metal: m, invoices: list.length, taxable: round2(list.reduce((s, r) => s + r.taxable, 0)), total: round2(list.reduce((s, r) => s + r.total, 0)) };
      }),
    };

    if (req.query.format === 'csv') {
      const csv = toCsv(
        ['Invoice', 'Bill', 'Date', 'Customer', 'Phone', 'GSTIN', 'Pieces', 'Net wt (g)', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Old gold', 'Received', 'Due', 'Mode', 'Status', 'Billed by'],
        rows.map(r => [r.invoice_number, r.metal === 'silver' ? 'Silver' : r.metal === 'mixed' ? 'Gold+Silver' : 'Gold', new Date(r.date).toLocaleDateString('en-GB'), r.customer, r.phone, r.gstin, r.pieces, r.net_weight,
          r.taxable, r.cgst, r.sgst, r.igst, r.total, r.old_gold, r.received, r.due, r.mode, r.status, r.billed_by]),
      );
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename=sales_register.csv' });
      res.send(csv);
      return;
    }
    res.json({ rows, totals });
  } catch (error) {
    console.error('Sales register error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/reports/stock-valuation — unsold stock by metal & purity at today's rates
router.get('/stock-valuation', authenticate, managers, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const settings = await getSettings();
    const items = await Inventory.find({ is_active: true, is_sold: false });
    const groups = new Map<string, any>();
    let costTotal = 0;
    for (const it of items) {
      const key = `${it.category}|${it.purity}`;
      const rate = rateFor(settings.metal_rates, it.category, it.purity);
      const qty = it.quantity || 1;
      const priced = rate ? priceItem(it, rate) : null;
      const g = groups.get(key) || { category: it.category, purity: it.purity, rate, pieces: 0, gross_weight: 0, net_weight: 0, metal_value: 0, retail_value: 0, on_approval: 0 };
      g.pieces += qty;
      g.gross_weight = round2(g.gross_weight + it.gross_weight * qty);
      g.net_weight = round2(g.net_weight + it.net_weight * qty);
      g.metal_value = round2(g.metal_value + (rate ? it.net_weight * rate * qty : 0));
      g.retail_value = round2(g.retail_value + (priced ? priced.item_total * qty : 0));
      if (it.on_approval) g.on_approval += qty;
      groups.set(key, g);
      costTotal += (it.cost_price || 0) * qty;
    }
    const rows = [...groups.values()].sort((a, b) => a.category.localeCompare(b.category) || b.purity.localeCompare(a.purity));

    const old = await OldMetal.aggregate([
      { $match: { status: 'in_stock' } },
      { $group: { _id: '$metal', fine: { $sum: '$fine_weight' }, gross: { $sum: '$gross_weight' }, paid: { $sum: '$amount' } } },
    ]);
    const oldMetal = old.map(o => {
      const rate = o._id === 'gold' ? settings.metal_rates?.gold_24k : settings.metal_rates?.silver;
      return { metal: o._id, gross_weight: round2(o.gross), fine_weight: Math.round(o.fine * 1000) / 1000, paid: round2(o.paid), value_today: round2((rate || 0) * o.fine) };
    });

    res.json({
      rows,
      old_metal: oldMetal,
      totals: {
        pieces: rows.reduce((s, r) => s + r.pieces, 0),
        metal_value: round2(rows.reduce((s, r) => s + r.metal_value, 0)),
        retail_value: round2(rows.reduce((s, r) => s + r.retail_value, 0)),
        cost_value: round2(costTotal),
        old_metal_value: round2(oldMetal.reduce((s, o) => s + o.value_today, 0)),
      },
      rates_updated_at: settings.metal_rates?.updated_at,
    });
  } catch (error) {
    console.error('Stock valuation error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/reports/staff-performance?from&to
router.get('/staff-performance', authenticate, managers, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const match: any = { billing_type: 'sale', status: { $ne: 'cancelled' } };
    const d = dateFilter(req.query.from, req.query.to);
    if (d) match.invoice_date = d;
    const rows = await Invoice.aggregate([
      { $match: match },
      { $group: {
        _id: '$created_by_name', invoices: { $sum: 1 }, sales: { $sum: '$grand_total' }, discount: { $sum: '$discount' },
        pieces: { $sum: { $size: '$items' } }, due: { $sum: '$balance_due' },
      } },
      { $sort: { sales: -1 } },
    ]);
    res.json({
      staff: rows.map(r => ({
        name: r._id || 'Unknown', invoices: r.invoices, pieces: r.pieces, sales: round2(r.sales), discount: round2(r.discount),
        average_bill: round2(r.sales / r.invoices), credit_given: round2(r.due),
      })),
    });
  } catch (error) {
    console.error('Staff performance error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/reports/customer-statement/:id — bills and payments for one customer
router.get('/customer-statement/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Invalid id.' }); return; }
    const customer = await Customer.findById(req.params.id);
    if (!customer) { res.status(404).json({ error: 'Customer not found.' }); return; }
    const invoices = await Invoice.find({ customer_id: customer._id }).sort({ invoice_date: -1 });
    const active = invoices.filter(i => i.billing_type === 'sale' && i.status !== 'cancelled');
    res.json({
      customer,
      invoices: invoices.map(i => ({
        id: i._id, invoice_number: i.invoice_number, date: i.invoice_date, billing_type: i.billing_type, status: i.status,
        approval_status: i.approval_status, total: i.grand_total, paid: i.amount_paid, old_gold: i.old_gold_value || 0,
        due: i.balance_due || 0, payments: i.payments,
      })),
      summary: {
        purchases: round2(active.reduce((s, i) => s + i.grand_total, 0)),
        due: round2(active.reduce((s, i) => s + (i.balance_due || 0), 0)),
        visits: active.length,
      },
    });
  } catch (error) {
    console.error('Customer statement error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
