import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { Supplier, Purchase, OldMetal } from '../models/Purchase';
import Customer from '../models/Customer';
import Activity from '../models/Activity';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { round2 } from '../utils/pricing';
import {
  EMAIL_RE, GSTIN_RE, INDIAN_STATES, PAN_RE, escapeRegex, guardObjectIdParam, normalizePhone, stateCodeFor, toNumber,
} from '../utils/validation';
import { billingRulesOf, cashLimitOf, rupees } from '../utils/storeConfig';
import { broadcast } from '../utils/realtime';
import { nextVoucherNo, postOldGoldPurchase, postSupplierPayment, postSupplierPurchase } from '../services/ledger';

const router = Router();
guardObjectIdParam(router);

const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
const CASH_40A3_WARNING = 'Cash payment above ₹10,000 to one party in a day is not allowed as a business expense under Income-tax Sec 40A(3). Prefer bank/UPI.';
const actorOf = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name });
const staff = allow('purchases');

class PurchaseError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = (res: Response, error: any, label: string) => {
  if (error instanceof PurchaseError) { res.status(error.status).json({ error: error.message }); return; }
  console.error(`${label} error:`, error);
  res.status(500).json({ error: 'Internal server error.' });
};

// ─── Suppliers ─────────────────────────────────────────────────────────────

router.get('/suppliers', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filter: any = { is_active: true };
    if (req.query.search) filter.name = { $regex: escapeRegex(String(req.query.search)), $options: 'i' };
    const suppliers = await Supplier.find(filter).sort({ name: 1 });
    // Outstanding per supplier
    const dues = await Purchase.aggregate([
      { $match: { balance_due: { $gt: 0 } } },
      { $group: { _id: '$supplier_id', due: { $sum: '$balance_due' } } },
    ]);
    const dueMap = new Map(dues.map(d => [String(d._id), d.due]));
    res.json({ suppliers: suppliers.map(s => ({ ...s.toJSON(), balance_due: round2(dueMap.get(String(s._id)) || 0) })) });
  } catch (error) { fail(res, error, 'Supplier list'); }
});

const sanitizeSupplier = (body: any) => {
  const data: any = {};
  for (const k of ['name', 'contact_person', 'phone', 'email', 'gstin', 'state', 'address']) {
    if (body?.[k] !== undefined) data[k] = String(body[k]).trim();
  }
  if (data.gstin !== undefined) data.gstin = data.gstin.toUpperCase();
  if (data.phone) data.phone = normalizePhone(data.phone);
  if (data.name === '') throw new PurchaseError(400, 'Supplier name is required.');
  if (data.email && !EMAIL_RE.test(data.email)) throw new PurchaseError(400, 'Supplier email is not valid.');
  if (data.gstin) {
    if (!GSTIN_RE.test(data.gstin)) throw new PurchaseError(400, 'Supplier GSTIN is not valid.');
    data.state = INDIAN_STATES[data.gstin.slice(0, 2)] || data.state;
  }
  if (data.state && !stateCodeFor(data.state)) throw new PurchaseError(400, 'Choose a valid state for the supplier.');
  return data;
};

router.post('/suppliers', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = sanitizeSupplier(req.body);
    if (!data.name) throw new PurchaseError(400, 'Supplier name is required.');
    const supplier = await Supplier.create(data);
    res.status(201).json({ supplier });
  } catch (error) { fail(res, error, 'Supplier create'); }
});

router.put('/suppliers/:id', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const supplier = await Supplier.findByIdAndUpdate(req.params.id, sanitizeSupplier(req.body), { new: true });
    if (!supplier) throw new PurchaseError(404, 'Supplier not found.');
    res.json({ supplier });
  } catch (error) { fail(res, error, 'Supplier update'); }
});

// ─── Supplier bills ────────────────────────────────────────────────────────

router.get('/bills', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filter: any = {};
    if (req.query.supplier_id && mongoose.isValidObjectId(req.query.supplier_id)) filter.supplier_id = req.query.supplier_id;
    if (req.query.status === 'due') filter.balance_due = { $gt: 0 };
    const bills = await Purchase.find(filter).sort({ bill_date: -1, createdAt: -1 }).limit(500);
    res.json({ bills });
  } catch (error) { fail(res, error, 'Purchase list'); }
});

/**
 * Record a supplier bill. GST is split as CGST+SGST when the supplier is in the store's
 * state, IGST otherwise — the tax becomes input credit (ITC) in the books.
 */
router.post('/bills', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { supplier_id, bill_no = '', notes = '' } = req.body;
    if (!mongoose.isValidObjectId(supplier_id)) throw new PurchaseError(400, 'Choose the supplier.');
    const supplier = await Supplier.findOne({ _id: supplier_id, is_active: true });
    if (!supplier) throw new PurchaseError(404, 'Supplier not found.');

    const billDate = req.body.bill_date ? new Date(req.body.bill_date) : new Date();
    if (Number.isNaN(billDate.getTime())) throw new PurchaseError(400, 'Invalid bill date.');
    if (billDate.getTime() > Date.now() + 86400000) throw new PurchaseError(400, 'Bill date cannot be in the future.');

    const lines = (Array.isArray(req.body.lines) ? req.body.lines : []).map((l: any) => {
      const amount = round2(toNumber(l.amount, NaN));
      if (!(amount > 0)) throw new PurchaseError(400, 'Each line needs a taxable amount.');
      return {
        description: String(l.description || 'Jewellery / bullion').slice(0, 100),
        metal: ['gold', 'silver', 'diamond', 'platinum', 'other'].includes(l.metal) ? l.metal : 'gold',
        purity: String(l.purity || ''),
        weight: Math.max(0, toNumber(l.weight, 0)),
        pieces: Math.max(0, Math.round(toNumber(l.pieces, 0))),
        hsn: String(l.hsn || '7113').slice(0, 8),
        amount,
      };
    });
    if (!lines.length) throw new PurchaseError(400, 'Add at least one line to the bill.');

    const settings = await getSettings();
    const gstRate = req.body.gst_rate !== undefined ? toNumber(req.body.gst_rate, NaN) : (settings.gst_rate ?? 3);
    if (!(gstRate >= 0 && gstRate <= 28)) throw new PurchaseError(400, 'GST rate must be between 0 and 28%.');
    const taxable = round2(lines.reduce((s: number, l: any) => s + l.amount, 0));
    const supplierCode = supplier.gstin ? supplier.gstin.slice(0, 2) : stateCodeFor(supplier.state);
    const inter = Boolean(supplierCode && settings.state_code && supplierCode !== settings.state_code);
    const registered = Boolean(supplier.gstin);
    const tax = registered ? round2(taxable * gstRate / 100) : 0; // no ITC from unregistered suppliers
    const cgst = inter || !registered ? 0 : round2(tax / 2);
    const sgst = inter || !registered ? 0 : round2(tax - cgst);
    const igst = inter && registered ? tax : 0;
    const total = round2(taxable + cgst + sgst + igst);

    const paidNow = round2(toNumber(req.body.paid_amount, 0));
    const payMode = req.body.payment_mode || 'bank_transfer';
    if (paidNow < 0 || paidNow > total) throw new PurchaseError(400, 'Amount paid must be between 0 and the bill total.');
    if (paidNow > 0 && !PAYMENT_MODES.includes(payMode)) throw new PurchaseError(400, 'Invalid payment mode.');
    const warnings: string[] = [];
    // Income-tax s.40A(3): business cash payments above ₹10,000 to one person in a day are disallowed
    if (paidNow > 10000 && payMode === 'cash') warnings.push(CASH_40A3_WARNING);

    const voucher_no = await nextVoucherNo('PUR', billDate);
    const purchase = await Purchase.create({
      voucher_no, supplier_id: supplier._id, supplier_name: supplier.name, supplier_gstin: supplier.gstin,
      bill_no: String(bill_no).trim(), bill_date: billDate, lines,
      taxable_amount: taxable, cgst_amount: cgst, sgst_amount: sgst, igst_amount: igst, total_tax: round2(cgst + sgst + igst),
      total, paid: 0, balance_due: total, payments: [], notes: String(notes).slice(0, 300),
      created_by: req.user!.id, created_by_name: req.user!.full_name,
    });
    await postSupplierPurchase(purchase, actorOf(req));

    if (paidNow > 0) {
      await postSupplierPayment(purchase, paidNow, payMode, billDate, actorOf(req));
      purchase.payments.push({ date: billDate, mode: payMode, amount: paidNow, reference: '' });
      purchase.paid = paidNow;
      purchase.balance_due = round2(total - paidNow);
      await purchase.save();
    }

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'purchase_create', entity_type: 'purchase',
      entity_id: purchase._id, description: `Purchase ${voucher_no} from ${supplier.name} — ₹${total.toLocaleString('en-IN')}`,
    });
    broadcast(req, 'accounts_changed', { action: 'purchase', voucher_no });
    res.status(201).json({ purchase, warnings });
  } catch (error) { fail(res, error, 'Purchase create'); }
});

router.post('/bills/:id/payments', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const amount = round2(toNumber(req.body.amount, NaN));
    const mode = req.body.mode || 'bank_transfer';
    if (!(amount > 0)) throw new PurchaseError(400, 'Enter the amount paid.');
    if (!PAYMENT_MODES.includes(mode)) throw new PurchaseError(400, 'Invalid payment mode.');

    const payment = { date: new Date(), mode, amount, reference: String(req.body.reference || '').slice(0, 60) };
    const purchase = await Purchase.findOneAndUpdate(
      { _id: req.params.id, balance_due: { $gte: amount - 0.009 } },
      { $push: { payments: payment }, $inc: { paid: amount, balance_due: -amount } },
      { new: true },
    );
    if (!purchase) throw new PurchaseError(400, 'Amount is more than the balance due on this bill.');
    const voucher = await postSupplierPayment(purchase, amount, mode, payment.date, actorOf(req));
    broadcast(req, 'accounts_changed', { action: 'supplier_payment', voucher_no: voucher });
    res.status(201).json({ purchase, voucher_no: voucher, warnings: mode === 'cash' && amount > 10000 ? [CASH_40A3_WARNING] : [] });
  } catch (error) { fail(res, error, 'Supplier payment'); }
});

// ─── Old gold / silver (URD purchases) ─────────────────────────────────────

router.get('/old-metal', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filter: any = {};
    if (req.query.status) filter.status = req.query.status;
    const [records, stock] = await Promise.all([
      OldMetal.find(filter).sort({ date: -1 }).limit(500),
      OldMetal.aggregate([
        { $match: { status: 'in_stock' } },
        { $group: { _id: '$metal', gross: { $sum: '$gross_weight' }, fine: { $sum: '$fine_weight' }, value: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
    ]);
    res.json({
      records,
      stock: Object.fromEntries(stock.map(s => [s._id, { gross: round2(s.gross), fine: Math.round(s.fine * 1000) / 1000, value: round2(s.value), count: s.count }])),
    });
  } catch (error) { fail(res, error, 'Old metal list'); }
});

/** Buy old gold/silver from a customer for cash/bank (not against a new bill). */
router.post('/old-metal', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const settings = await getSettings();
    const metal = req.body.metal === 'silver' ? 'silver' : 'gold';
    const gross = toNumber(req.body.gross_weight, NaN);
    const purity = toNumber(req.body.purity_pct, NaN);
    const deduction = toNumber(req.body.deduction_pct, 0);
    const rate = req.body.rate !== undefined && req.body.rate !== ''
      ? toNumber(req.body.rate, NaN)
      : (metal === 'gold' ? settings.metal_rates?.gold_24k : settings.metal_rates?.silver);
    const mode = req.body.payment_mode || 'cash';

    if (!(gross > 0)) throw new PurchaseError(400, 'Enter the gross weight.');
    if (!(purity > 0 && purity <= 100)) throw new PurchaseError(400, 'Purity (touch) must be between 1 and 100%.');
    if (!(deduction >= 0 && deduction < 100)) throw new PurchaseError(400, 'Deduction must be between 0 and 100%.');
    if (!(rate > 0)) throw new PurchaseError(400, `Set today's ${metal === 'gold' ? '24K gold' : 'silver'} rate first.`);
    if (!PAYMENT_MODES.includes(mode)) throw new PurchaseError(400, 'Invalid payment mode.');

    // Seller identity is required for URD purchases (stolen-goods safeguard and Rule 114B above ₹2 lakh)
    let customer: any = null;
    if (req.body.customer_id) {
      if (!mongoose.isValidObjectId(req.body.customer_id)) throw new PurchaseError(400, 'Invalid customer.');
      customer = await Customer.findOne({ _id: req.body.customer_id, is_active: true });
    }
    const sellerName = customer?.full_name || String(req.body.customer_name || '').trim();
    const sellerPhone = customer?.phone || normalizePhone(req.body.customer_phone || '');
    if (!sellerName || !sellerPhone) throw new PurchaseError(400, "Record the seller's name and phone number.");

    const fine = Math.round(gross * purity / 100 * 1000) / 1000;
    const amount = Math.round(fine * rate * (1 - deduction / 100));
    if (mode === 'cash' && amount >= cashLimitOf(settings)) {
      throw new PurchaseError(400, `Pay ${rupees(cashLimitOf(settings))} or more by bank transfer — large cash payments should be avoided (Sec 269ST/40A(3)).`);
    }
    const pan = String(req.body.seller_pan || customer?.pan_number || '').toUpperCase();
    const panAbove = billingRulesOf(settings).pan_threshold;
    if (amount > panAbove && !PAN_RE.test(pan)) throw new PurchaseError(400, `Seller's PAN is required for purchases above ${rupees(panAbove)} (Rule 114B).`);

    const voucher_no = await nextVoucherNo('OG');
    const record = await OldMetal.create({
      voucher_no, date: new Date(), source: 'purchase', customer_id: customer?._id, customer_name: sellerName, customer_phone: sellerPhone,
      metal, description: String(req.body.description || `Old ${metal} ornaments`).slice(0, 100),
      gross_weight: gross, purity_pct: purity, deduction_pct: deduction, fine_weight: fine, rate, amount, payment_mode: mode,
      created_by: req.user!.id, created_by_name: req.user!.full_name,
    });
    await postOldGoldPurchase(record, actorOf(req));

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'old_gold_purchase', entity_type: 'old_metal',
      entity_id: record._id, description: `Bought old ${metal} ${fine}g fine from ${sellerName} — ₹${amount.toLocaleString('en-IN')} (${voucher_no})`,
    });
    broadcast(req, 'accounts_changed', { action: 'old_gold', voucher_no });
    res.status(201).json({ record, warnings: mode === 'cash' && amount > 10000 ? [CASH_40A3_WARNING] : [] });
  } catch (error) { fail(res, error, 'Old metal purchase'); }
});

/** Move old metal out of stock when it is melted or sent to the refinery. */
router.put('/old-metal/:id/status', authenticate, staff, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!['in_stock', 'melted', 'sent_to_refinery'].includes(req.body.status)) throw new PurchaseError(400, 'Invalid status.');
    const record = await OldMetal.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true });
    if (!record) throw new PurchaseError(404, 'Record not found.');
    broadcast(req, 'accounts_changed', { action: 'old_metal_status' });
    res.json({ record });
  } catch (error) { fail(res, error, 'Old metal status'); }
});

export default router;
