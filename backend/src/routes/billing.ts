import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Invoice, { IInvoice } from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import Account from '../models/Account';
import Activity from '../models/Activity';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { rateFor, priceItem, round2 } from '../utils/pricing';
import { escapeRegex, financialYear, guardObjectIdParam, stateCodeFor, toNumber } from '../utils/validation';

const router = Router();
guardObjectIdParam(router);

const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque', 'mixed'];

/** GST invoice number, unique per financial year: SGVJ/2026-27/0001 */
const generateInvoiceNumber = async (type: 'sale' | 'approval'): Promise<string> => {
  const settings = await getSettings();
  const prefix = type === 'approval' ? (settings.approval_prefix || 'APR') : (settings.invoice_prefix || 'INV');
  const fy = financialYear();
  const seq = await nextSequence(`invoice:${prefix}:${fy}`);
  return `${prefix}/${fy}/${String(seq).padStart(4, '0')}`;
};

/**
 * Split GST: intra-state supply → CGST + SGST (half each); inter-state → IGST.
 * Place of supply is the customer's state (GSTIN state code wins), else the store's own state.
 */
const computeTax = (taxable: number, gstRate: number, storeStateCode: string, customer: { state_code: string; state: string } | null) => {
  const placeCode = customer?.state_code || storeStateCode;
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

/** Mark invoice items as sold (decrementing quantity) and clear any approval hold. */
const markItemsSold = async (invoice: IInvoice) => {
  for (const line of invoice.items) {
    if (!line.inventory_id) continue;
    const item = await Inventory.findById(line.inventory_id);
    if (!item) continue;
    item.quantity = Math.max(0, (item.quantity || 1) - 1);
    item.on_approval = false;
    if (item.quantity === 0) {
      item.is_sold = true;
      item.sold_date = new Date();
      item.sold_invoice = invoice._id as mongoose.Types.ObjectId;
    }
    await item.save();
  }
};

const recordSale = async (invoice: IInvoice, req: AuthRequest, description: string) => {
  const settings = await getSettings();
  await Account.create({
    date: new Date(),
    type: 'sale',
    category: 'jewellery_sale',
    description,
    credit: invoice.grand_total,
    payment_mode: invoice.payment_mode,
    reference_type: 'invoice',
    reference_id: invoice._id,
    customer_id: invoice.customer_id || undefined,
    customer_name: invoice.customer_name,
    created_by: req.user!.id,
    created_by_name: req.user!.full_name,
  });

  if (invoice.customer_id) {
    const perPoint = settings.loyalty_amount_per_point || 0;
    await Customer.findByIdAndUpdate(invoice.customer_id, {
      $inc: {
        total_purchases: invoice.grand_total,
        loyalty_points: perPoint > 0 ? Math.floor(invoice.grand_total / perPoint) : 0,
      },
    });
  }
};

// GET /api/billing — List invoices
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, billing_type, payment_status, approval_status, page = '1', limit = '50' } = req.query;
    const filter: any = {};

    if (billing_type) filter.billing_type = billing_type;
    if (payment_status) filter.payment_status = payment_status;
    if (approval_status) filter.approval_status = approval_status;
    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ invoice_number: re }, { customer_name: re }, { customer_phone: re }];
    }

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit as string) || 50));
    const [invoices, total] = await Promise.all([
      Invoice.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum),
      Invoice.countDocuments(filter),
    ]);

    res.json({ invoices, total });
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
    res.json({ invoice, items: invoice.items });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/billing — Create sale invoice or approval note
router.post('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { customer_id, items, payment_mode = 'cash', billing_type = 'sale', notes = '' } = req.body;
    const discount = round2(toNumber(req.body.discount, 0));

    if (!['sale', 'approval'].includes(billing_type)) { res.status(400).json({ error: 'Invalid billing type.' }); return; }
    if (!PAYMENT_MODES.includes(payment_mode)) { res.status(400).json({ error: 'Invalid payment mode.' }); return; }
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'At least one item is required.' });
      return;
    }

    const settings = await getSettings();

    // Customer (optional — walk-in allowed for sales; approvals need a known customer)
    let customer: any = null;
    if (customer_id) {
      if (!mongoose.isValidObjectId(customer_id)) { res.status(400).json({ error: 'Invalid customer.' }); return; }
      customer = await Customer.findOne({ _id: customer_id, is_active: true });
      if (!customer) { res.status(404).json({ error: 'Customer not found.' }); return; }
    }
    if (billing_type === 'approval' && !customer) {
      res.status(400).json({ error: 'Select a customer for an approval note.' });
      return;
    }

    // Price every line on the server from the stock record — never trust client totals.
    const seen = new Set<string>();
    const lines: any[] = [];
    for (const line of items) {
      const id = String(line?.inventory_id || '');
      if (!mongoose.isValidObjectId(id)) { res.status(400).json({ error: 'Invalid item in bill.' }); return; }
      if (seen.has(id)) { res.status(400).json({ error: 'The same item was added twice.' }); return; }
      seen.add(id);

      const stock = await Inventory.findOne({ _id: id, is_active: true });
      if (!stock) { res.status(404).json({ error: 'An item in the bill no longer exists.' }); return; }
      if (stock.is_sold || stock.quantity <= 0) { res.status(400).json({ error: `${stock.item_name} (${stock.item_code}) is already sold.` }); return; }
      if (stock.on_approval) { res.status(400).json({ error: `${stock.item_name} (${stock.item_code}) is out on approval.` }); return; }

      // Staff may override today's rate and the making charge per line (common at the counter).
      const defaultRate = rateFor(settings.metal_rates, stock.category, stock.purity);
      const rate = line.metal_rate !== undefined && line.metal_rate !== '' ? toNumber(line.metal_rate, -1) : defaultRate;
      if (!(rate > 0)) {
        res.status(400).json({ error: `Set today's ${stock.category} rate (Settings → Metal rates) or enter a rate for ${stock.item_name}.` });
        return;
      }
      const priced = priceItem(stock, rate);
      let making = priced.making_charge;
      if (line.making_charge !== undefined && line.making_charge !== '') {
        making = round2(toNumber(line.making_charge, -1));
        if (making < 0) { res.status(400).json({ error: 'Making charge cannot be negative.' }); return; }
      }
      const itemTotal = round2(priced.metal_value + making + priced.stone_value);

      lines.push({
        inventory_id: stock._id,
        item_code: stock.item_code,
        item_name: stock.item_name,
        category: stock.category,
        sub_category: stock.sub_category,
        huid: stock.huid,
        purity: stock.purity,
        gross_weight: stock.gross_weight,
        net_weight: stock.net_weight,
        stone_weight: stock.stone_weight || 0,
        stone_value: priced.stone_value,
        metal_rate: rate,
        metal_value: priced.metal_value,
        making_charge_pct: priced.metal_value > 0 ? round2(making / priced.metal_value * 100) : 0,
        making_charge: making,
        cost_price: stock.cost_price || 0,
        selling_price: itemTotal,
        item_total: itemTotal,
      });
    }

    const subtotal = round2(lines.reduce((sum, l) => sum + l.item_total, 0));
    if (discount < 0 || discount > subtotal) {
      res.status(400).json({ error: 'Discount must be between 0 and the subtotal.' });
      return;
    }
    const goldSubtotal = round2(lines.filter(l => l.category === 'gold' || l.category === 'diamond').reduce((s, l) => s + l.item_total, 0));
    const silverSubtotal = round2(lines.filter(l => l.category === 'silver').reduce((s, l) => s + l.item_total, 0));

    const taxable = round2(subtotal - discount);
    const customerStateCode = customer?.gst_number ? customer.gst_number.slice(0, 2) : '';
    const tax = computeTax(taxable, settings.gst_rate ?? 3, settings.state_code, customer
      ? { state_code: customerStateCode || stateCodeFor(customer.state), state: customer.state }
      : null);

    const exactTotal = taxable + tax.total_tax;
    const grandTotal = Math.round(exactTotal);
    const roundOff = round2(grandTotal - exactTotal);

    const invoiceNumber = await generateInvoiceNumber(billing_type);
    const isSale = billing_type === 'sale';

    const invoice = await Invoice.create({
      invoice_number: invoiceNumber,
      billing_type,
      customer_id: customer?._id,
      customer_name: customer?.full_name || 'Walk-in Customer',
      customer_phone: customer?.phone || '',
      customer_address: customer?.address || '',
      customer_city: customer?.city || '',
      customer_state: customer?.state || '',
      customer_pincode: customer?.pincode || '',
      customer_gst: customer?.gst_number || '',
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
      amount_paid: isSale ? grandTotal : 0,
      payment_mode,
      payment_status: isSale ? 'paid' : 'approval',
      approval_status: isSale ? 'converted' : 'pending',
      approval_date: isSale ? undefined : new Date(),
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
      notes: String(notes || '').slice(0, 500),
    });

    if (isSale) {
      await markItemsSold(invoice);
      await recordSale(invoice, req, `Sale ${invoiceNumber} — ${invoice.customer_name}`);
    } else {
      // Items leave the counter with the customer; hold them so they can't be billed twice.
      await Inventory.updateMany({ _id: { $in: lines.map(l => l.inventory_id) } }, { on_approval: true });
    }

    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: isSale ? 'invoice_create' : 'approval_create',
      entity_type: 'invoice',
      entity_id: invoice._id,
      description: `${isSale ? 'Sale' : 'Approval'} ${invoiceNumber} — ₹${grandTotal.toLocaleString('en-IN')}`,
    });

    const io = req.app.get('io');
    if (io) {
      io.emit('invoice_created', { invoice });
      io.emit('inventory_changed', { action: 'billed' });
    }

    res.status(201).json({ invoice });
  } catch (error) {
    console.error('Billing create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/convert — Convert approval to sale
router.put('/:id/convert', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found.' }); return; }
    if (invoice.billing_type !== 'approval' || invoice.approval_status !== 'pending') {
      res.status(400).json({ error: 'Only pending approval notes can be converted.' });
      return;
    }
    const paymentMode = req.body?.payment_mode || 'cash';
    if (!PAYMENT_MODES.includes(paymentMode)) { res.status(400).json({ error: 'Invalid payment mode.' }); return; }

    for (const line of invoice.items) {
      const stock = await Inventory.findById(line.inventory_id);
      if (!stock || !stock.is_active || stock.is_sold) {
        res.status(400).json({ error: `${line.item_name} is no longer available to sell.` });
        return;
      }
    }

    // The approval note becomes a proper tax invoice with its own number
    const saleNumber = await generateInvoiceNumber('sale');
    const approvalNumber = invoice.invoice_number;
    invoice.notes = [invoice.notes, `Converted from approval ${approvalNumber}`].filter(Boolean).join(' · ');
    invoice.invoice_number = saleNumber;
    invoice.invoice_date = new Date();
    invoice.billing_type = 'sale';
    invoice.payment_status = 'paid';
    invoice.approval_status = 'converted';
    invoice.amount_paid = invoice.grand_total;
    invoice.payment_mode = paymentMode;
    await invoice.save();

    await markItemsSold(invoice);
    await recordSale(invoice, req, `Sale ${saleNumber} (from approval ${approvalNumber}) — ${invoice.customer_name}`);

    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: 'approval_convert',
      entity_type: 'invoice',
      entity_id: invoice._id,
      description: `Approval ${approvalNumber} converted to sale ${saleNumber}`,
    });

    const io = req.app.get('io');
    if (io) {
      io.emit('invoice_updated', { invoice });
      io.emit('inventory_changed', { action: 'billed' });
    }

    res.json({ invoice, message: 'Approval converted to sale successfully.' });
  } catch (error) {
    console.error('Convert error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/return — Customer returned the approval items
router.put('/:id/return', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found.' }); return; }
    if (invoice.billing_type !== 'approval' || invoice.approval_status !== 'pending') {
      res.status(400).json({ error: 'Only pending approval notes can be returned.' });
      return;
    }

    invoice.approval_status = 'returned';
    invoice.approval_return_date = new Date();
    invoice.payment_status = 'unpaid';
    await invoice.save();

    await Inventory.updateMany({ _id: { $in: invoice.items.map(i => i.inventory_id) } }, { on_approval: false });

    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: 'approval_return',
      entity_type: 'invoice',
      entity_id: invoice._id,
      description: `Approval ${invoice.invoice_number} returned to stock`,
    });

    const io = req.app.get('io');
    if (io) {
      io.emit('invoice_updated', { invoice });
      io.emit('inventory_changed', { action: 'returned' });
    }

    res.json({ invoice, message: 'Approval items returned to stock.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
