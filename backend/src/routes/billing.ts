import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Invoice, { IInvoice, IInvoicePayment } from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import Activity from '../models/Activity';
import { OldMetal } from '../models/Purchase';
import { SchemeEnrollment } from '../models/Scheme';
import Order from '../models/Order';
import { redemptionValue } from '../services/schemes';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate, authorize, allow, can } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { billingRulesOf, billMetalOf, billPrefix, cashLimitOf, hsnForType, modulesOf, roleCan, roundTotal, rupees } from '../utils/storeConfig';
import type { BillMetal } from '../utils/storeConfig';
import { rateFor, priceItem, round2 } from '../utils/pricing';
import { escapeRegex, financialYear, guardObjectIdParam, PAN_RE, stateCodeFor, toNumber } from '../utils/validation';
import { broadcast } from '../utils/realtime';
import { nextVoucherNo, postInvoiceReceipt, postSaleInvoice, postSalesReturn } from '../services/ledger';

const router = Router();
guardObjectIdParam(router);

const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];

const actorOf = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name });

/** GST invoice number, unique per financial year and bill book: SGV/2026-27/0001, SGV-S/2026-27/0001 */
const generateInvoiceNumber = async (type: 'sale' | 'approval', metal: BillMetal | 'mixed' = 'gold'): Promise<string> => {
  const settings = await getSettings();
  const prefix = billPrefix(settings, type, metal);
  const fy = financialYear();
  const seq = await nextSequence(`invoice:${prefix}:${fy}`);
  return `${prefix}/${fy}/${String(seq).padStart(4, '0')}`;
};

/**
 * Split GST: intra-state supply → CGST + SGST (half each); inter-state → IGST.
 * Place of supply is the customer's state (GSTIN state code wins), else the store's own state.
 */
const computeTax = (taxable: number, gstRate: number, storeStateCode: string, customerStateCode: string) => {
  const placeCode = customerStateCode || storeStateCode;
  const interState = Boolean(storeStateCode && placeCode && placeCode !== storeStateCode);
  if (interState) {
    const igst = round2(taxable * gstRate / 100);
    return { interState, cgst_rate: 0, sgst_rate: 0, igst_rate: gstRate, cgst_amount: 0, sgst_amount: 0, igst_amount: igst, total_tax: igst };
  }
  const half = gstRate / 2;
  const cgst = round2(taxable * half / 100);
  const sgst = round2(taxable * half / 100);
  return { interState, cgst_rate: half, sgst_rate: half, igst_rate: 0, cgst_amount: cgst, sgst_amount: sgst, igst_amount: 0, total_tax: round2(cgst + sgst) };
};

class BillError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Validate a list of payments; returns normalised entries. */
const parsePayments = (raw: any, receivedBy: string, settings?: any): IInvoicePayment[] => {
  const enabled = settings ? billingRulesOf(settings).payment_modes : PAYMENT_MODES;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(p => p && toNumber(p.amount, 0) !== 0)
    .map(p => {
      const amount = round2(toNumber(p.amount, NaN));
      if (!Number.isFinite(amount) || amount < 0) throw new BillError(400, 'Payment amounts must be positive.');
      if (!PAYMENT_MODES.includes(p.mode)) throw new BillError(400, `Invalid payment mode "${p.mode}".`);
      if (!enabled.includes(p.mode)) throw new BillError(400, `${p.mode === 'bank_transfer' ? 'Bank transfer' : p.mode.toUpperCase()} payments are switched off in Settings.`);
      return { date: new Date(), mode: p.mode, amount, reference: String(p.reference || '').slice(0, 60), received_by: receivedBy };
    });
};

/** Old gold / silver brought in by the customer, valued on fine weight at today's pure-metal rate. */
const parseOldGold = (raw: any, rates: any) => {
  if (!Array.isArray(raw)) return [];
  return raw.filter(Boolean).map((o: any) => {
    const metal = o.metal === 'silver' ? 'silver' : 'gold';
    const gross = toNumber(o.gross_weight, NaN);
    const purity = toNumber(o.purity_pct, NaN);
    const deduction = toNumber(o.deduction_pct, 0);
    const rate = o.rate !== undefined && o.rate !== '' ? toNumber(o.rate, NaN) : (metal === 'gold' ? rates?.gold_24k : rates?.silver);
    if (!(gross > 0)) throw new BillError(400, 'Old gold weight must be greater than 0.');
    if (!(purity > 0 && purity <= 100)) throw new BillError(400, 'Old gold purity (touch) must be between 1 and 100%.');
    if (!(deduction >= 0 && deduction < 100)) throw new BillError(400, 'Deduction must be between 0 and 100%.');
    if (!(rate > 0)) throw new BillError(400, `Set today's ${metal === 'gold' ? '24K gold' : 'silver'} rate to value old ${metal}.`);
    const fine = Math.round(gross * purity / 100 * 1000) / 1000;
    const amount = Math.round(fine * rate * (1 - deduction / 100));
    return {
      metal, description: String(o.description || `Old ${metal}`).slice(0, 80),
      gross_weight: gross, purity_pct: purity, deduction_pct: deduction, fine_weight: fine, rate, amount,
    };
  });
};

const paymentSummary = (payments: IInvoicePayment[]) => {
  const modes = [...new Set(payments.map(p => p.mode))];
  return modes.length === 1 ? modes[0] : 'mixed';
};

const statusFor = (due: number, received: number) => (due <= 0.009 ? 'paid' : received > 0 ? 'partial' : 'unpaid');

/** Enforce role discount limits set by the owner. */
const checkDiscount = (req: AuthRequest, settings: any, discount: number, subtotal: number) => {
  if (discount <= 0 || subtotal <= 0 || req.user!.role === 'admin') return;
  const pct = discount / subtotal * 100;
  const limit = req.user!.role === 'manager' ? settings.max_discount_pct_manager : settings.max_discount_pct_salesperson;
  if (pct > (limit ?? 0) + 1e-9) {
    throw new BillError(403, `Discount of ${pct.toFixed(2)}% is above your limit of ${limit}%. Ask ${req.user!.role === 'manager' ? 'the owner' : 'a manager'} to bill it.`);
  }
};

/** Hide purchase cost from staff the owner hasn't allowed to see it. */
const forRole = (req: AuthRequest, invoice: any, showCost: boolean) => {
  const obj = typeof invoice.toJSON === 'function' ? invoice.toJSON() : invoice;
  if (!showCost) obj.items = (obj.items || []).map(({ cost_price, ...rest }: any) => rest);
  return obj;
};

/** Undo stock reservations if the bill could not be completed. */
const releaseStock = async (ids: string[], type: 'sale' | 'approval') => {
  for (const id of ids) {
    if (type === 'sale') {
      await Inventory.updateOne({ _id: id }, { $inc: { quantity: 1 }, $set: { is_sold: false }, $unset: { sold_date: 1, sold_invoice: 1 } });
    } else {
      await Inventory.updateOne({ _id: id }, { on_approval: false });
    }
  }
};

/**
 * Atomically take a piece out of saleable stock. Two counters billing the same piece
 * at once cannot both succeed — the second gets a clear "just sold" error.
 */
const reserveForSale = async (id: string, fromApproval = false) => {
  const filter: any = { _id: id, is_active: true, is_sold: false, quantity: { $gt: 0 } };
  filter.on_approval = fromApproval ? true : { $ne: true };
  const item = await Inventory.findOneAndUpdate(filter, { $inc: { quantity: -1 }, $set: { on_approval: false } }, { new: true });
  if (item && item.quantity <= 0) {
    item.is_sold = true;
    item.sold_date = new Date();
    await item.save();
  }
  return item;
};

const updateCustomerTotals = async (invoice: IInvoice, direction: 1 | -1) => {
  if (!invoice.customer_id) return;
  const settings = await getSettings();
  const perPoint = modulesOf(settings).loyalty ? settings.loyalty_amount_per_point || 0 : 0;
  await Customer.findByIdAndUpdate(invoice.customer_id, {
    $inc: {
      total_purchases: direction * invoice.grand_total,
      loyalty_points: direction * (perPoint > 0 ? Math.floor(invoice.grand_total / perPoint) : 0),
    },
  });
};

const complianceChecks = (settings: any, grandTotal: number, cashTotal: number, customer: any, pan: string) => {
  const cashLimit = cashLimitOf(settings);
  if (cashTotal >= cashLimit) {
    throw new BillError(400, `Cash of ${rupees(cashTotal)} is not allowed: the store limit is below ${rupees(cashLimit)} per bill (Income-tax Sec 269ST). Take the balance by UPI, card, cheque or bank transfer.`);
  }
  const panAbove = billingRulesOf(settings).pan_threshold;
  if (grandTotal > panAbove) {
    if (!customer) throw new BillError(400, `Bills above ${rupees(panAbove)} need a registered customer with PAN (Income-tax Rule 114B). Select or add the customer.`);
    if (!pan && !customer.pan_number && !customer.aadhar_number) {
      throw new BillError(400, `PAN (or Aadhaar) of ${customer.full_name} is required for bills above ${rupees(panAbove)} (Income-tax Rule 114B).`);
    }
  }
};

interface SourceClaim { kind: 'scheme' | 'advance'; id: string; amount: number; prevStatus?: string }

/**
 * Scheme redemptions and order advances used as payment. Values come from the server
 * (never the client) and must belong to the billed customer.
 */
const parseSourcePayments = async (raw: any, customer: any, settings: any, who: string) => {
  const list = (Array.isArray(raw) ? raw : []).filter((p: any) => p && ['scheme', 'advance'].includes(p.mode));
  const payments: IInvoicePayment[] = [];
  const seen = new Set<string>();
  for (const p of list) {
    const id = String(p.source_id || '');
    if (!mongoose.isValidObjectId(id)) throw new BillError(400, 'Choose which scheme or order advance to use.');
    if (seen.has(id)) throw new BillError(400, 'The same scheme / advance was used twice.');
    seen.add(id);
    if (!customer) throw new BillError(400, 'Select the customer whose scheme or advance is being used.');
    if (p.mode === 'scheme') {
      const e = await SchemeEnrollment.findById(id);
      if (!e || String(e.customer_id) !== String(customer._id)) throw new BillError(404, 'Scheme not found for this customer.');
      if (!['active', 'matured'].includes(e.status)) throw new BillError(400, `Scheme ${e.enrollment_no} is already ${e.status}.`);
      if (e.total_paid <= 0) throw new BillError(400, `Scheme ${e.enrollment_no} has no instalments yet.`);
      const v = redemptionValue(e, settings.metal_rates);
      payments.push({
        date: new Date(), mode: 'scheme', amount: v.value, reference: v.matured ? 'matured' : 'pre-closure (no bonus)',
        received_by: who, source_id: e._id as any, source_no: e.enrollment_no, deposit_amount: v.deposits,
      });
    } else {
      const o = await Order.findById(id);
      if (!o || String(o.customer_id) !== String(customer._id)) throw new BillError(404, 'Order not found for this customer.');
      const avail = round2(o.advance_total - o.advance_used - o.advance_refunded);
      const amount = round2(p.amount === undefined || p.amount === '' ? avail : toNumber(p.amount, NaN));
      if (!(amount > 0) || amount > avail + 0.009) throw new BillError(400, `Only ₹${avail.toLocaleString('en-IN')} advance is available on ${o.order_no}.`);
      payments.push({ date: new Date(), mode: 'advance', amount, reference: o.item_description.slice(0, 40), received_by: who, source_id: o._id as any, source_no: o.order_no });
    }
  }
  return payments;
};

/** Atomically consume schemes / advances; returns claims for rollback. */
const claimSources = async (payments: IInvoicePayment[]) => {
  const claims: SourceClaim[] = [];
  try {
    for (const p of payments) {
      if (p.mode === 'scheme') {
        const prev = await SchemeEnrollment.findOneAndUpdate({ _id: p.source_id, status: { $in: ['active', 'matured'] } }, { status: 'redeemed', redeemed_at: new Date(), redeemed_value: p.amount }, { new: false });
        if (!prev) throw new BillError(409, `Scheme ${p.source_no} was just redeemed at another counter.`);
        claims.push({ kind: 'scheme', id: String(p.source_id), amount: p.amount, prevStatus: prev.status });
      } else if (p.mode === 'advance') {
        const ok = await Order.findOneAndUpdate(
          { _id: p.source_id, $expr: { $gte: [{ $subtract: [{ $subtract: ['$advance_total', '$advance_used'] }, '$advance_refunded'] }, p.amount - 0.009] } },
          { $inc: { advance_used: p.amount } },
        );
        if (!ok) throw new BillError(409, `Advance on ${p.source_no} was just used at another counter.`);
        claims.push({ kind: 'advance', id: String(p.source_id), amount: p.amount });
      }
    }
  } catch (err) {
    await releaseSources(claims);
    throw err;
  }
  return claims;
};

const releaseSources = async (claims: SourceClaim[]) => {
  for (const c of claims) {
    if (c.kind === 'scheme') await SchemeEnrollment.updateOne({ _id: c.id }, { status: c.prevStatus, redeemed_value: 0, $unset: { redeemed_at: 1 } });
    else await Order.updateOne({ _id: c.id }, { $inc: { advance_used: -c.amount } });
  }
};

// GET /api/billing — List invoices
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, billing_type, payment_status, approval_status, status, customer_id, from, to, page = '1', limit = '50' } = req.query;
    const filter: any = {};

    if (billing_type) filter.billing_type = billing_type;
    if (req.query.metal === 'gold' || req.query.metal === 'silver') filter.bill_metal = req.query.metal;
    if (payment_status) filter.payment_status = payment_status;
    if (approval_status) filter.approval_status = approval_status;
    if (status === 'due') { filter.balance_due = { $gt: 0.009 }; filter.status = { $ne: 'cancelled' }; }
    else if (status === 'cancelled') filter.status = 'cancelled';
    if (customer_id && mongoose.isValidObjectId(customer_id)) filter.customer_id = customer_id;
    if (from || to) {
      filter.invoice_date = {};
      if (from) filter.invoice_date.$gte = new Date(from as string);
      if (to) { const d = new Date(to as string); d.setHours(23, 59, 59, 999); filter.invoice_date.$lte = d; }
    }
    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ invoice_number: re }, { customer_name: re }, { customer_phone: re }, { 'items.huid': re }];
    }

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit as string) || 50));
    const [invoices, total] = await Promise.all([
      Invoice.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum),
      Invoice.countDocuments(filter),
    ]);

    const showCost = await can(req, 'view_cost');
    res.json({ invoices: invoices.map(i => forRole(req, i, showCost)), total });
  } catch (error) {
    console.error('Billing list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/billing/:id — Get single invoice
router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found.' }); return; }
    const out = forRole(req, invoice, await can(req, 'view_cost'));
    res.json({ invoice: out, items: out.items });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/billing — Create sale invoice or approval note
router.post('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const reserved: string[] = [];
  let claims: SourceClaim[] = [];
  let billingType: 'sale' | 'approval' = 'sale';
  try {
    const { customer_id, items, notes = '' } = req.body;
    billingType = req.body.billing_type === 'approval' ? 'approval' : 'sale';
    const isSale = billingType === 'sale';
    const discount = round2(toNumber(req.body.discount, 0));
    const pan = String(req.body.customer_pan || '').toUpperCase().trim();

    if (!Array.isArray(items) || items.length === 0) throw new BillError(400, 'At least one item is required.');
    if (pan && !PAN_RE.test(pan)) throw new BillError(400, 'PAN must look like ABCDE1234F.');

    const settings = await getSettings();

    let customer: any = null;
    if (customer_id) {
      if (!mongoose.isValidObjectId(customer_id)) throw new BillError(400, 'Invalid customer.');
      customer = await Customer.findOne({ _id: customer_id, is_active: true });
      if (!customer) throw new BillError(404, 'Customer not found.');
    }
    if (!isSale && !customer) throw new BillError(400, 'Select a customer for an approval note.');

    // Price every line from the stock record — never trust client totals.
    const seen = new Set<string>();
    const lines: any[] = [];
    const warnings: string[] = [];
    for (const line of items) {
      const id = String(line?.inventory_id || '');
      if (!mongoose.isValidObjectId(id)) throw new BillError(400, 'Invalid item in bill.');
      if (seen.has(id)) throw new BillError(400, 'The same item was added twice.');
      seen.add(id);

      const stock = await Inventory.findOne({ _id: id, is_active: true });
      if (!stock) throw new BillError(404, 'An item in the bill no longer exists.');
      if (stock.is_sold || stock.quantity <= 0) throw new BillError(409, `${stock.item_name} (${stock.item_code}) is already sold.`);
      if (stock.on_approval) throw new BillError(409, `${stock.item_name} (${stock.item_code}) is out on approval.`);

      const defaultRate = rateFor(settings.metal_rates, stock.category, stock.purity);
      const rate = line.metal_rate !== undefined && line.metal_rate !== '' ? toNumber(line.metal_rate, -1) : defaultRate;
      if (!(rate > 0)) throw new BillError(400, `Set today's ${stock.category} rate (Dashboard → Today's rates) or enter a rate for ${stock.item_name}.`);
      // Counter staff may not sell below today's rate — unless it's a made-to-order piece booked at a locked rate
      const lockedOrder = await Order.findOne({ inventory_id: stock._id, status: { $nin: ['delivered', 'cancelled'] }, rate_locked: { $gt: 0 } });
      const floor = lockedOrder ? Math.min(defaultRate || lockedOrder.rate_locked, lockedOrder.rate_locked) : defaultRate;
      if (lockedOrder && customer && String(lockedOrder.customer_id) !== String(customer._id)) {
        warnings.push(`${stock.item_name} was made to order ${lockedOrder.order_no} for ${lockedOrder.customer_name}.`);
      }
      if (!roleCan(settings, req.user!.role, 'sell_below_rate') && floor > 0 && rate < floor - 0.001) {
        throw new BillError(403, `Rate for ${stock.item_name} is below today's rate of ₹${defaultRate}/g. Ask a manager.`);
      }

      const priced = priceItem(stock, rate);
      let making = priced.making_charge;
      if (line.making_charge !== undefined && line.making_charge !== '') {
        making = round2(toNumber(line.making_charge, -1));
        if (making < 0) throw new BillError(400, 'Making charge cannot be negative.');
      }
      const itemTotal = round2(priced.metal_value + making + priced.stone_value);

      if (['gold', 'diamond'].includes(stock.category) && !stock.huid) {
        if (billingRulesOf(settings).require_huid) throw new BillError(400, `${stock.item_name} (${stock.item_code}) has no HUID. Hallmark it (or add its HUID in stock) before selling.`);
        warnings.push(`${stock.item_name} (${stock.item_code}) has no HUID — hallmarking is mandatory for most gold jewellery.`);
      }

      lines.push({
        inventory_id: stock._id,
        item_code: stock.item_code,
        item_name: stock.item_name,
        category: stock.category,
        sub_category: stock.sub_category,
        hsn: hsnForType(settings, stock.sub_category),   // frozen on the bill
        huid: stock.huid,
        purity: stock.purity,
        gross_weight: stock.gross_weight,
        net_weight: stock.net_weight,
        stone_weight: stock.stone_weight || 0,
        stone_value: priced.stone_value,
        metal_rate: rate,
        metal_value: priced.metal_value,
        wastage_pct: stock.wastage_pct || 0,
        making_charge_pct: priced.metal_value > 0 ? round2(making / priced.metal_value * 100) : 0,
        making_charge: making,
        cost_price: stock.cost_price || 0,
        selling_price: itemTotal,
        item_total: itemTotal,
      });
    }

    // Gold (with diamond & platinum) and silver are billed separately, each in its own series
    const metals = [...new Set(lines.map(l => billMetalOf(l.category)))];
    const separate = billingRulesOf(settings).separate_metal_bills !== false;
    if (separate && metals.length > 1) {
      throw new BillError(400, 'Gold and silver go on separate bills. Bill the silver pieces on a silver bill.');
    }
    const billMetal: BillMetal | 'mixed' = metals.length === 1 ? metals[0] : 'mixed';
    if (separate && req.body.bill_metal && ['gold', 'silver'].includes(req.body.bill_metal) && req.body.bill_metal !== billMetal) {
      throw new BillError(400, `This is a ${req.body.bill_metal} bill but the pieces are ${billMetal}.`);
    }

    const subtotal = round2(lines.reduce((sum, l) => sum + l.item_total, 0));
    if (discount < 0 || discount > subtotal) throw new BillError(400, 'Discount must be between 0 and the subtotal.');
    checkDiscount(req, settings, discount, subtotal);

    const goldSubtotal = round2(lines.filter(l => l.category === 'gold' || l.category === 'diamond').reduce((s, l) => s + l.item_total, 0));
    const silverSubtotal = round2(lines.filter(l => l.category === 'silver').reduce((s, l) => s + l.item_total, 0));

    const taxable = round2(subtotal - discount);
    const customerStateCode = customer ? (customer.gst_number ? customer.gst_number.slice(0, 2) : stateCodeFor(customer.state)) : '';
    const tax = computeTax(taxable, settings.gst_rate ?? 3, settings.state_code, customerStateCode);
    const exactTotal = taxable + tax.total_tax;
    const grandTotal = roundTotal(settings, exactTotal);
    const walkInLimit = billingRulesOf(settings).walk_in_limit;
    if (!customer && walkInLimit > 0 && grandTotal > walkInLimit) {
      throw new BillError(400, `Bills above ${rupees(walkInLimit)} need the customer's details. Select or add the customer.`);
    }
    const roundOff = round2(grandTotal - exactTotal);

    // Settlement: payments + old gold exchange + balance due (credit)
    let payments: IInvoicePayment[] = [];
    let oldGold: any[] = [];
    let oldGoldValue = 0;
    let balanceDue = 0;
    if (isSale) {
      oldGold = parseOldGold(req.body.old_gold, settings.metal_rates);
      oldGoldValue = oldGold.reduce((s, o) => s + o.amount, 0);
      if (oldGoldValue > grandTotal) throw new BillError(400, 'Old gold value is more than the bill. Record it as an old gold purchase instead.');

      const rawPayments = Array.isArray(req.body.payments) ? req.body.payments : undefined;
      payments = [
        ...parsePayments(rawPayments?.filter((p: any) => !['scheme', 'advance'].includes(p?.mode)), req.user!.full_name, settings),
        ...await parseSourcePayments(rawPayments, customer, settings, req.user!.full_name),
      ];
      if (!Array.isArray(req.body.payments)) {
        // Single payment mode (older clients): customer pays the whole remainder
        const mode = req.body.payment_mode || 'cash';
        if (!PAYMENT_MODES.includes(mode)) throw new BillError(400, 'Invalid payment mode.');
        const remainder = round2(grandTotal - oldGoldValue);
        if (remainder > 0) payments = [{ date: new Date(), mode, amount: remainder, reference: '', received_by: req.user!.full_name }];
      }
      const received = round2(payments.reduce((s, p) => s + p.amount, 0));
      balanceDue = round2(grandTotal - received - oldGoldValue);
      if (balanceDue < -0.009) throw new BillError(400, `Payments exceed the bill by ₹${(-balanceDue).toLocaleString('en-IN')}. Enter the exact amount received.`);
      if (Math.abs(balanceDue) < 0.01) balanceDue = 0;
      if (balanceDue > 0) {
        if (!customer) throw new BillError(400, 'Walk-in bills must be fully paid. Select a customer to give credit.');
        if (settings.allow_credit_sales === false) throw new BillError(400, 'Credit (part payment) is turned off in Settings.');
      }

      const cash = payments.filter(p => p.mode === 'cash').reduce((s, p) => s + p.amount, 0);
      complianceChecks(settings, grandTotal, cash, customer, pan);
    }

    // Reserve stock atomically (prevents two counters selling the same piece)
    for (const line of lines) {
      const id = String(line.inventory_id);
      const ok = isSale
        ? await reserveForSale(id)
        : await Inventory.findOneAndUpdate({ _id: id, is_active: true, is_sold: false, on_approval: { $ne: true }, quantity: { $gt: 0 } }, { on_approval: true }, { new: true });
      if (!ok) throw new BillError(409, `${line.item_name} (${line.item_code}) was just sold or taken on approval at another counter.`);
      reserved.push(id);
    }

    if (isSale) claims = await claimSources(payments);

    if (pan && customer && customer.pan_number !== pan) {
      customer.pan_number = pan;
      await customer.save();
    }

    const invoiceNumber = await generateInvoiceNumber(billingType, billMetal);
    const invoice = await Invoice.create({
      invoice_number: invoiceNumber,
      billing_type: billingType,
      bill_metal: billMetal,
      customer_id: customer?._id,
      customer_name: customer?.full_name || 'Walk-in Customer',
      customer_phone: customer?.phone || '',
      customer_address: customer?.address || '',
      customer_city: customer?.city || '',
      customer_state: customer?.state || '',
      customer_pincode: customer?.pincode || '',
      customer_gst: customer?.gst_number || '',
      customer_pan: pan || customer?.pan_number || '',
      place_of_supply: tax.interState ? (customer?.state || '') : settings.state,
      items: lines,
      gold_subtotal: goldSubtotal,
      silver_subtotal: silverSubtotal,
      subtotal,
      discount,
      taxable_amount: taxable,
      cgst_rate: tax.cgst_rate,
      cgst_amount: tax.cgst_amount,
      sgst_rate: tax.sgst_rate,
      sgst_amount: tax.sgst_amount,
      igst_rate: tax.igst_rate,
      igst_amount: tax.igst_amount,
      total_tax: tax.total_tax,
      round_off: roundOff,
      grand_total: grandTotal,
      payments,
      old_gold: oldGold,
      old_gold_value: oldGoldValue,
      amount_paid: round2(payments.reduce((s, p) => s + p.amount, 0)),
      balance_due: balanceDue,
      payment_mode: isSale ? paymentSummary(payments) : 'cash',
      payment_status: isSale ? statusFor(balanceDue, payments.length + oldGold.length) : 'approval',
      approval_status: isSale ? 'converted' : 'pending',
      approval_date: isSale ? undefined : new Date(),
      status: 'active',
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
      notes: String(notes || '').slice(0, 500),
    });
    reserved.length = 0; // invoice exists — stock and scheme/advance claims are now final
    claims = [];

    if (isSale) {
      await Inventory.updateMany({ _id: { $in: lines.map(l => l.inventory_id) }, is_sold: true }, { sold_invoice: invoice._id });

      // Old metal received in exchange goes into old-gold stock
      if (oldGold.length) {
        const docs = await OldMetal.insertMany(oldGold.map(o => ({
          ...o, voucher_no: invoiceNumber, source: 'exchange', invoice_id: invoice._id, invoice_number: invoiceNumber,
          customer_id: customer?._id, customer_name: invoice.customer_name, customer_phone: invoice.customer_phone,
          payment_mode: 'exchange', created_by: req.user!.id, created_by_name: req.user!.full_name,
        })));
        invoice.old_gold.forEach((o, i) => { o.old_metal_id = docs[i]._id as mongoose.Types.ObjectId; });
        invoice.markModified('old_gold');
        await invoice.save();
      }

      await postSaleInvoice(invoice, actorOf(req));
      await updateCustomerTotals(invoice, 1);

      // Link redeemed schemes and close custom orders delivered with this bill
      for (const p of payments.filter(x => x.mode === 'scheme')) {
        await SchemeEnrollment.updateOne({ _id: p.source_id }, { redeemed_invoice_id: invoice._id, redeemed_invoice_number: invoiceNumber });
      }
      const orderIds = payments.filter(x => x.mode === 'advance').map(x => x.source_id);
      await Order.updateMany(
        { order_type: 'custom', status: { $nin: ['delivered', 'cancelled'] }, $or: [{ _id: { $in: orderIds } }, { inventory_id: { $in: lines.map(l => l.inventory_id) } }] },
        { status: 'delivered', delivered_at: new Date(), sale_invoice_id: invoice._id, sale_invoice_number: invoiceNumber,
          $push: { status_history: { status: 'delivered', at: new Date(), by: req.user!.full_name, note: invoiceNumber } } },
      );
    }

    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: isSale ? 'invoice_create' : 'approval_create',
      entity_type: 'invoice',
      entity_id: invoice._id,
      description: `${isSale ? 'Sale' : 'Approval'} ${invoiceNumber} — ₹${grandTotal.toLocaleString('en-IN')}${balanceDue > 0 ? ` (₹${balanceDue.toLocaleString('en-IN')} due)` : ''}`,
    });

    broadcast(req, 'invoice_created', { id: invoice._id, invoice_number: invoiceNumber, billing_type: billingType, grand_total: grandTotal, customer_name: invoice.customer_name });
    broadcast(req, 'inventory_changed', { action: 'billed', ids: lines.map(l => l.inventory_id) });

    res.status(201).json({ invoice: forRole(req, invoice, await can(req, 'view_cost')), warnings });
  } catch (error: any) {
    if (reserved.length) await releaseStock(reserved, billingType);
    if (claims.length) await releaseSources(claims);
    if (error instanceof BillError) { res.status(error.status).json({ error: error.message }); return; }
    console.error('Billing create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/billing/:id/payments — Receive (part) payment of a balance due
router.post('/:id/payments', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) throw new BillError(404, 'Invoice not found.');
    if (invoice.billing_type !== 'sale' || invoice.status === 'cancelled') throw new BillError(400, 'Payments can only be received on active sale invoices.');
    if (!(invoice.balance_due > 0)) throw new BillError(400, 'This invoice has no balance due.');

    const settings = await getSettings();
    const [payment] = parsePayments([req.body], req.user!.full_name, settings);
    if (!payment) throw new BillError(400, 'Enter the amount received.');
    if (payment.amount > invoice.balance_due + 0.009) {
      throw new BillError(400, `Only ₹${invoice.balance_due.toLocaleString('en-IN')} is due on this invoice.`);
    }
    const cashSoFar = invoice.payments.filter(p => p.mode === 'cash').reduce((s, p) => s + p.amount, 0);
    if (payment.mode === 'cash' && cashSoFar + payment.amount >= cashLimitOf(settings)) {
      throw new BillError(400, `Total cash for this bill would reach ${rupees(cashLimitOf(settings))}, above the store's cash limit (Sec 269ST). Take this payment by UPI, card or bank.`);
    }

    // Atomic update guards against two counters receiving the same due twice
    const updated = await Invoice.findOneAndUpdate(
      { _id: invoice._id, balance_due: { $gte: payment.amount - 0.009 } },
      { $push: { payments: payment }, $inc: { amount_paid: payment.amount, balance_due: -payment.amount } },
      { new: true },
    );
    if (!updated) throw new BillError(409, 'The balance changed at another counter. Refresh and try again.');
    if (updated.balance_due < 0.01) updated.balance_due = 0;
    updated.payment_status = statusFor(updated.balance_due, 1);
    updated.payment_mode = paymentSummary(updated.payments);
    await updated.save();

    const receiptNo = await postInvoiceReceipt(updated, payment, actorOf(req));

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'payment_received', entity_type: 'invoice',
      entity_id: updated._id, description: `Received ₹${payment.amount.toLocaleString('en-IN')} (${payment.mode}) on ${updated.invoice_number} — receipt ${receiptNo}`,
    });
    broadcast(req, 'invoice_updated', { id: updated._id, invoice_number: updated.invoice_number, action: 'payment' });

    res.status(201).json({ invoice: forRole(req, updated, await can(req, 'view_cost')), receipt_no: receiptNo });
  } catch (error: any) {
    if (error instanceof BillError) { res.status(error.status).json({ error: error.message }); return; }
    console.error('Receive payment error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/convert — Convert approval to sale
router.put('/:id/convert', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const reserved: string[] = [];
  try {
    const invoice = await Invoice.findOne({ _id: req.params.id, billing_type: 'approval', approval_status: 'pending' });
    if (!invoice) throw new BillError(400, 'Only pending approval notes can be converted.');
    const settings = await getSettings();
    const customer = invoice.customer_id ? await Customer.findById(invoice.customer_id) : null;

    let payments = parsePayments(req.body?.payments, req.user!.full_name, settings);
    if (!Array.isArray(req.body?.payments)) {
      const mode = req.body?.payment_mode || 'cash';
      if (!PAYMENT_MODES.includes(mode)) throw new BillError(400, 'Invalid payment mode.');
      payments = [{ date: new Date(), mode, amount: invoice.grand_total, reference: '', received_by: req.user!.full_name }];
    }
    const received = round2(payments.reduce((s, p) => s + p.amount, 0));
    const due = round2(invoice.grand_total - received);
    if (due < -0.009) throw new BillError(400, 'Payments exceed the bill.');
    if (due > 0 && settings.allow_credit_sales === false) throw new BillError(400, 'Credit (part payment) is turned off in Settings.');
    const cash = payments.filter(p => p.mode === 'cash').reduce((s, p) => s + p.amount, 0);
    complianceChecks(settings, invoice.grand_total, cash, customer, '');

    for (const line of invoice.items) {
      const ok = await reserveForSale(String(line.inventory_id), true);
      if (!ok) throw new BillError(409, `${line.item_name} is no longer available to sell.`);
      reserved.push(String(line.inventory_id));
    }

    // The approval note becomes a proper tax invoice with its own number
    const saleNumber = await generateInvoiceNumber('sale', invoice.bill_metal || 'gold');
    const approvalNumber = invoice.invoice_number;
    invoice.notes = [invoice.notes, `Converted from approval ${approvalNumber}`].filter(Boolean).join(' · ');
    invoice.invoice_number = saleNumber;
    invoice.invoice_date = new Date();
    invoice.billing_type = 'sale';
    invoice.approval_status = 'converted';
    invoice.payments = payments;
    invoice.amount_paid = received;
    invoice.balance_due = Math.max(0, due);
    invoice.payment_status = statusFor(invoice.balance_due, payments.length);
    invoice.payment_mode = paymentSummary(payments);
    await invoice.save();
    reserved.length = 0;

    await Inventory.updateMany({ _id: { $in: invoice.items.map(i => i.inventory_id) }, is_sold: true }, { sold_invoice: invoice._id });
    await postSaleInvoice(invoice, actorOf(req));
    await updateCustomerTotals(invoice, 1);

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'approval_convert', entity_type: 'invoice',
      entity_id: invoice._id, description: `Approval ${approvalNumber} converted to sale ${saleNumber}`,
    });
    broadcast(req, 'invoice_updated', { id: invoice._id, invoice_number: saleNumber, action: 'converted' });
    broadcast(req, 'inventory_changed', { action: 'billed' });

    res.json({ invoice: forRole(req, invoice, await can(req, 'view_cost')), message: 'Approval converted to sale successfully.' });
  } catch (error: any) {
    if (reserved.length) {
      for (const id of reserved) await Inventory.updateOne({ _id: id }, { $inc: { quantity: 1 }, $set: { is_sold: false, on_approval: true } });
    }
    if (error instanceof BillError) { res.status(error.status).json({ error: error.message }); return; }
    console.error('Convert error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/return — Customer returned the approval items
router.put('/:id/return', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findOneAndUpdate(
      { _id: req.params.id, billing_type: 'approval', approval_status: 'pending' },
      { approval_status: 'returned', approval_return_date: new Date(), payment_status: 'unpaid' },
      { new: true },
    );
    if (!invoice) { res.status(400).json({ error: 'Only pending approval notes can be returned.' }); return; }

    await Inventory.updateMany({ _id: { $in: invoice.items.map(i => i.inventory_id) } }, { on_approval: false });

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'approval_return', entity_type: 'invoice',
      entity_id: invoice._id, description: `Approval ${invoice.invoice_number} returned to stock`,
    });
    broadcast(req, 'invoice_updated', { id: invoice._id, invoice_number: invoice.invoice_number, action: 'returned' });
    broadcast(req, 'inventory_changed', { action: 'returned' });

    res.json({ invoice: forRole(req, invoice, await can(req, 'view_cost')), message: 'Approval items returned to stock.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/cancel — Owner cancels a sale (goods returned); issues a credit note
router.put('/:id/cancel', authenticate, allow('invoice_cancel'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const reason = String(req.body?.reason || '').trim();
    const refundMode = req.body?.refund_mode || 'cash';
    if (!reason) throw new BillError(400, 'Enter the reason for cancelling.');
    if (!PAYMENT_MODES.includes(refundMode)) throw new BillError(400, 'Invalid refund mode.');

    const settings = await getSettings();
    const creditNoteNo = await nextVoucherNo(`${settings.invoice_prefix || 'INV'}-CN`);
    const invoice = await Invoice.findOneAndUpdate(
      { _id: req.params.id, billing_type: 'sale', status: { $ne: 'cancelled' } },
      {
        status: 'cancelled', payment_status: 'cancelled', cancelled_at: new Date(),
        cancelled_by_name: req.user!.full_name, cancel_reason: reason.slice(0, 200), credit_note_number: creditNoteNo,
      },
      { new: false }, // keep the pre-cancel balance for the reversing entry
    );
    if (!invoice) throw new BillError(400, 'Only active sale invoices can be cancelled.');

    invoice.cancel_reason = reason;
    await postSalesReturn(invoice, creditNoteNo, refundMode, actorOf(req));
    await Invoice.updateOne({ _id: invoice._id }, { balance_due: 0 });

    // Goods come back into stock
    for (const line of invoice.items) {
      await Inventory.updateOne({ _id: line.inventory_id }, {
        $inc: { quantity: 1 }, $set: { is_sold: false }, $unset: { sold_date: 1, sold_invoice: 1 },
      });
    }
    await updateCustomerTotals(invoice, -1);

    // Scheme redemptions and order advances go back to the customer's account
    for (const p of invoice.payments.filter(x => x.mode === 'scheme')) {
      const e = await SchemeEnrollment.findById(p.source_id);
      if (e) {
        e.status = e.installments.length >= e.duration_months ? 'matured' : 'active';
        e.redeemed_value = 0;
        e.redeemed_invoice_number = '';
        e.redeemed_invoice_id = undefined;
        e.redeemed_at = undefined;
        await e.save();
      }
    }
    for (const p of invoice.payments.filter(x => x.mode === 'advance')) {
      await Order.updateOne({ _id: p.source_id }, { $inc: { advance_used: -p.amount } });
    }
    await Order.updateMany({ sale_invoice_id: invoice._id }, {
      status: 'ready', sale_invoice_number: '', $unset: { sale_invoice_id: 1, delivered_at: 1 },
      $push: { status_history: { status: 'ready', at: new Date(), by: req.user!.full_name, note: `Sale ${invoice.invoice_number} cancelled` } },
    });

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'invoice_cancel', entity_type: 'invoice',
      entity_id: invoice._id, description: `Cancelled ${invoice.invoice_number} — credit note ${creditNoteNo}: ${reason}`,
    });
    broadcast(req, 'invoice_updated', { id: invoice._id, invoice_number: invoice.invoice_number, action: 'cancelled' });
    broadcast(req, 'inventory_changed', { action: 'returned' });

    const fresh = await Invoice.findById(invoice._id);
    res.json({ invoice: forRole(req, fresh, await can(req, 'view_cost')), credit_note_number: creditNoteNo });
  } catch (error: any) {
    if (error instanceof BillError) { res.status(error.status).json({ error: error.message }); return; }
    console.error('Cancel error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
