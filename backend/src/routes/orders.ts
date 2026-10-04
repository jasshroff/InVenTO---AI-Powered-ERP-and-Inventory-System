import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Order, { ORDER_STATUSES } from '../models/Order';
import Customer from '../models/Customer';
import Inventory from '../models/Inventory';
import Activity from '../models/Activity';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { rateFor, round2 } from '../utils/pricing';
import { cashLimitOf, roundTotal, rupees } from '../utils/storeConfig';
import { escapeRegex, financialYear, guardObjectIdParam, stateCodeFor, toNumber } from '../utils/validation';
import { broadcast } from '../utils/realtime';
import { nextVoucherNo, postCustomerDeposit, postCustomerRefund, postRepairInvoice } from '../services/ledger';

const router = Router();
guardObjectIdParam(router);

const MONEY_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
const actorOf = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name });

class OrderError extends Error { constructor(public status: number, message: string) { super(message); } }
const fail = (res: Response, error: any, label: string) => {
  if (error instanceof OrderError) { res.status(error.status).json({ error: error.message }); return; }
  console.error(`${label} error:`, error);
  res.status(500).json({ error: 'Internal server error.' });
};

const available = (o: any) => round2((o.advance_total || 0) - (o.advance_used || 0) - (o.advance_refunded || 0));

export const describeOrder = (o: any) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const open = !['delivered', 'cancelled'].includes(o.status);
  return {
    ...(typeof o.toJSON === 'function' ? o.toJSON() : o),
    advance_available: available(o),
    overdue: Boolean(open && o.promised_date && new Date(o.promised_date) < today),
  };
};

const parseMoney = (p: any, who: string) => {
  const amount = round2(toNumber(p?.amount, NaN));
  if (!(amount > 0)) throw new OrderError(400, 'Enter an amount greater than 0.');
  const mode = p?.mode || 'cash';
  if (!MONEY_MODES.includes(mode)) throw new OrderError(400, 'Invalid payment mode.');
  return { date: new Date(), mode, amount, reference: String(p?.reference || '').slice(0, 60), receipt_no: '', received_by: who };
};

// GET /api/orders?type&status&search
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { type, status, search, customer_id } = req.query;
    const filter: any = {};
    if (type) filter.order_type = type;
    if (status === 'open') filter.status = { $nin: ['delivered', 'cancelled'] };
    else if (status === 'overdue') { filter.status = { $nin: ['delivered', 'cancelled'] }; filter.promised_date = { $lt: new Date(new Date().setHours(0, 0, 0, 0)) }; }
    else if (status && status !== 'all') filter.status = status;
    if (customer_id && mongoose.isValidObjectId(customer_id)) filter.customer_id = customer_id;
    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ order_no: re }, { customer_name: re }, { customer_phone: re }, { item_description: re }, { karigar_name: re }];
    }
    const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(500);
    const all = await Order.aggregate([{ $group: { _id: { type: '$order_type', status: '$status' }, n: { $sum: 1 } } }]);
    res.json({ orders: orders.map(describeOrder), counts: all.map(a => ({ type: a._id.type, status: a._id.status, count: a.n })) });
  } catch (error) { fail(res, error, 'Order list'); }
});

router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const o = await Order.findById(req.params.id);
    if (!o) throw new OrderError(404, 'Order not found.');
    res.json({ order: describeOrder(o) });
  } catch (error) { fail(res, error, 'Order get'); }
});

// POST /api/orders — take in a repair or book a custom order
router.post('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const b = req.body;
    const order_type = b.order_type === 'custom' ? 'custom' : 'repair';
    if (!mongoose.isValidObjectId(b.customer_id)) throw new OrderError(400, 'Choose the customer.');
    const customer = await Customer.findOne({ _id: b.customer_id, is_active: true });
    if (!customer) throw new OrderError(404, 'Customer not found.');
    const item = String(b.item_description || '').trim();
    if (!item) throw new OrderError(400, order_type === 'repair' ? 'Describe the piece received.' : 'Describe the piece to be made.');

    const grossIn = toNumber(b.gross_weight_in, 0);
    if (order_type === 'repair' && !(grossIn > 0)) throw new OrderError(400, 'Record the weight of the piece received (for the customer’s safety and yours).');
    const promised = b.promised_date ? new Date(b.promised_date) : undefined;
    if (promised && Number.isNaN(promised.getTime())) throw new OrderError(400, 'Invalid promised date.');
    const rateLocked = toNumber(b.rate_locked, 0);
    if (rateLocked < 0) throw new OrderError(400, 'Rate cannot be negative.');

    const advance = b.advance?.amount ? parseMoney(b.advance, req.user!.full_name) : null;
    const settings = await getSettings();
    if (advance && advance.mode === 'cash' && advance.amount >= cashLimitOf(settings)) {
      throw new OrderError(400, `Cash of ${rupees(cashLimitOf(settings))} or more cannot be received at once (Sec 269ST).`);
    }
    if (order_type === 'custom' && rateLocked > 0 && !advance) {
      throw new OrderError(400, 'Take an advance to lock the gold rate for a custom order.');
    }

    const prefix = order_type === 'repair' ? 'RPR' : 'ORD';
    const seq = await nextSequence(`order:${prefix}:${financialYear()}`);
    const order_no = `${prefix}/${financialYear()}/${String(seq).padStart(4, '0')}`;
    const order = await Order.create({
      order_no, order_type,
      customer_id: customer._id, customer_name: customer.full_name, customer_phone: customer.phone,
      customer_state: customer.state, customer_gst: customer.gst_number,
      item_description: item.slice(0, 200), work_description: String(b.work_description || '').slice(0, 500),
      metal: ['gold', 'silver', 'diamond', 'platinum', 'other'].includes(b.metal) ? b.metal : 'gold',
      purity: String(b.purity || ''), pieces: Math.max(1, Math.round(toNumber(b.pieces, 1))),
      gross_weight_in: grossIn, estimated_weight: toNumber(b.estimated_weight, 0),
      rate_locked: rateLocked, estimated_cost: Math.max(0, toNumber(b.estimated_cost, 0)),
      karigar_name: String(b.karigar_name || '').slice(0, 80), promised_date: promised,
      status: 'received', status_history: [{ status: 'received', at: new Date(), by: req.user!.full_name, note: '' }],
      notes: String(b.notes || '').slice(0, 500), created_by_name: req.user!.full_name,
    });

    if (advance) {
      advance.receipt_no = await postCustomerDeposit({
        kind: 'advance', amount: advance.amount, mode: advance.mode, customerId: customer._id, customerName: customer.full_name,
        narration: `Advance for ${order_no} — ${item}`, referenceType: 'order', referenceId: order._id, actor: actorOf(req),
      });
      order.advances.push(advance);
      order.advance_total = advance.amount;
      await order.save();
    }

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'order_create', entity_type: 'order', entity_id: order._id,
      description: `${order_type === 'repair' ? 'Repair' : 'Custom order'} ${order_no} for ${customer.full_name}: ${item}${advance ? ` (advance ₹${advance.amount.toLocaleString('en-IN')})` : ''}`,
    });
    broadcast(req, 'orders_changed', { action: 'created', order_no, customer_name: customer.full_name, order_type });
    res.status(201).json({ order: describeOrder(order) });
  } catch (error) { fail(res, error, 'Order create'); }
});

// POST /api/orders/:id/advance — additional advance
router.post('/:id/advance', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const payment = parseMoney(req.body, req.user!.full_name);
    const settings = await getSettings();
    if (payment.mode === 'cash' && payment.amount >= cashLimitOf(settings)) {
      throw new OrderError(400, `Cash of ${rupees(cashLimitOf(settings))} or more cannot be received at once (Sec 269ST).`);
    }
    const order = await Order.findOne({ _id: req.params.id, status: { $nin: ['delivered', 'cancelled'] } });
    if (!order) throw new OrderError(400, 'Advances can only be taken on open orders.');
    payment.receipt_no = await postCustomerDeposit({
      kind: 'advance', amount: payment.amount, mode: payment.mode, customerId: order.customer_id, customerName: order.customer_name,
      narration: `Advance for ${order.order_no} — ${order.item_description}`, referenceType: 'order', referenceId: order._id, actor: actorOf(req),
    });
    const updated = await Order.findByIdAndUpdate(order._id, { $push: { advances: payment }, $inc: { advance_total: payment.amount } }, { new: true });
    broadcast(req, 'orders_changed', { action: 'advance', order_no: order.order_no });
    res.status(201).json({ order: describeOrder(updated), receipt_no: payment.receipt_no });
  } catch (error) { fail(res, error, 'Order advance'); }
});

// PUT /api/orders/:id/status — move through the workshop
router.put('/:id/status', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const status = String(req.body.status);
    if (!['received', 'at_karigar', 'in_progress', 'ready'].includes(status)) {
      throw new OrderError(400, 'Use Deliver or Cancel to close an order.');
    }
    const update: any = {
      status,
      $push: { status_history: { status, at: new Date(), by: req.user!.full_name, note: String(req.body.note || '').slice(0, 200) } },
    };
    if (req.body.karigar_name !== undefined) update.karigar_name = String(req.body.karigar_name).slice(0, 80);
    if (req.body.promised_date) update.promised_date = new Date(req.body.promised_date);
    const order = await Order.findOneAndUpdate({ _id: req.params.id, status: { $nin: ['delivered', 'cancelled'] } }, update, { new: true });
    if (!order) throw new OrderError(400, 'This order is already closed.');
    broadcast(req, 'orders_changed', { action: 'status', order_no: order.order_no, status, customer_name: order.customer_name });
    res.json({ order: describeOrder(order) });
  } catch (error) { fail(res, error, 'Order status'); }
});

/**
 * POST /api/orders/:id/deliver — hand a repair back and raise its tax invoice.
 * Service charge is taxed at the repair GST rate; any gold/silver added is goods at the jewellery rate.
 */
router.post('/:id/deliver', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) throw new OrderError(404, 'Order not found.');
    if (order.order_type !== 'repair') throw new OrderError(400, 'Custom orders are delivered by billing the finished piece.');
    if (['delivered', 'cancelled'].includes(order.status)) throw new OrderError(400, `Order is already ${order.status}.`);

    const settings = await getSettings();
    const service = round2(toNumber(req.body.service_charge, NaN));
    if (!(service >= 0)) throw new OrderError(400, 'Enter the repair charge (0 if free).');
    const matWeight = Math.max(0, toNumber(req.body.material_weight, 0));
    const matRate = matWeight > 0
      ? (req.body.material_rate !== undefined && req.body.material_rate !== '' ? toNumber(req.body.material_rate, NaN) : rateFor(settings.metal_rates, order.metal, order.purity || '22K'))
      : 0;
    if (matWeight > 0 && !(matRate > 0)) throw new OrderError(400, "Set today's rate to charge for metal added.");
    const weightOut = toNumber(req.body.gross_weight_out, NaN);
    if (!(weightOut > 0)) throw new OrderError(400, 'Record the weight of the piece handed back.');

    const materialValue = round2(matWeight * matRate);
    const serviceRate = settings.repair_gst_rate ?? 18;
    const goodsRate = settings.gst_rate ?? 3;
    const custCode = order.customer_gst ? order.customer_gst.slice(0, 2) : stateCodeFor(order.customer_state);
    const inter = Boolean(settings.state_code && custCode && custCode !== settings.state_code);
    const serviceTax = round2(service * serviceRate / 100);
    const materialTax = round2(materialValue * goodsRate / 100);
    const totalTax = round2(serviceTax + materialTax);
    const cgst = inter ? 0 : round2(totalTax / 2);
    const sgst = inter ? 0 : round2(totalTax - cgst);
    const igst = inter ? totalTax : 0;
    const taxable = round2(service + materialValue);
    const exact = taxable + totalTax;
    const grand = roundTotal(settings, exact);

    const adv = available(order);
    const useAdvance = Math.min(adv, grand);
    const payments = (Array.isArray(req.body.payments) ? req.body.payments : [])
      .filter((p: any) => toNumber(p?.amount, 0) > 0).map((p: any) => parseMoney(p, req.user!.full_name));
    const paid = round2(payments.reduce((s: number, p: any) => s + p.amount, 0));
    if (Math.abs(paid - (grand - useAdvance)) > 0.009) {
      throw new OrderError(400, `Collect exactly ₹${(grand - useAdvance).toLocaleString('en-IN')} (bill ₹${grand.toLocaleString('en-IN')} less advance ₹${useAdvance.toLocaleString('en-IN')}).`);
    }
    const cash = payments.filter((p: any) => p.mode === 'cash').reduce((s: number, p: any) => s + p.amount, 0);
    if (cash >= cashLimitOf(settings)) throw new OrderError(400, `Cash of ${rupees(cashLimitOf(settings))} or more is not allowed (Sec 269ST).`);

    // Claim the order for delivery so it can't be delivered twice from two counters
    const invoiceNo = await nextVoucherNo(`${settings.invoice_prefix || 'INV'}R`);
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, status: { $nin: ['delivered', 'cancelled'] } },
      {
        status: 'delivered', delivered_at: new Date(), invoice_number: invoiceNo,
        service_charge: service, material_weight: matWeight, material_rate: matRate, material_value: materialValue,
        service_gst_rate: serviceRate, service_tax: serviceTax, material_tax: materialTax,
        taxable_amount: taxable, cgst_amount: cgst, sgst_amount: sgst, igst_amount: igst, total_tax: totalTax,
        round_off: round2(grand - exact), grand_total: grand, delivery_payments: payments, gross_weight_out: weightOut,
        place_of_supply: inter ? order.customer_state : settings.state,
        $inc: { advance_used: useAdvance },
        $push: { status_history: { status: 'delivered', at: new Date(), by: req.user!.full_name, note: invoiceNo } },
      },
      { new: true },
    );
    if (!claimed) throw new OrderError(409, 'This order was just delivered at another counter.');
    await postRepairInvoice(claimed, actorOf(req));

    // Advance larger than the bill is returned to the customer
    const excess = available(claimed);
    if (excess > 0) {
      const refundMode = MONEY_MODES.includes(req.body.refund_mode) ? req.body.refund_mode : 'cash';
      await postCustomerRefund({
        kind: 'advance', amount: excess, mode: refundMode, customerId: claimed.customer_id, customerName: claimed.customer_name,
        narration: `Balance advance returned on ${claimed.order_no}`, referenceType: 'order', referenceId: claimed._id, actor: actorOf(req),
      });
      claimed.advance_refunded = round2((claimed.advance_refunded || 0) + excess);
      await claimed.save();
    }

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'repair_deliver', entity_type: 'order', entity_id: claimed._id,
      description: `Repair ${claimed.order_no} delivered to ${claimed.customer_name} — invoice ${invoiceNo} ₹${grand.toLocaleString('en-IN')}`,
    });
    broadcast(req, 'orders_changed', { action: 'delivered', order_no: claimed.order_no, customer_name: claimed.customer_name });
    broadcast(req, 'accounts_changed', { action: 'repair_invoice' });

    const weightNote = order.gross_weight_in && weightOut < order.gross_weight_in - 0.01
      ? [`Piece returned ${round2(order.gross_weight_in - weightOut)}g lighter than received — note it with the customer.`] : [];
    res.json({ order: describeOrder(claimed), warnings: weightNote });
  } catch (error) { fail(res, error, 'Deliver'); }
});

// POST /api/orders/:id/cancel — cancel and refund the unused advance
router.post('/:id/cancel', authenticate, allow('order_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const reason = String(req.body.reason || '').trim();
    const refundMode = MONEY_MODES.includes(req.body.refund_mode) ? req.body.refund_mode : 'cash';
    if (!reason) throw new OrderError(400, 'Enter the reason for cancelling.');
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, status: { $nin: ['delivered', 'cancelled'] } },
      { status: 'cancelled', $push: { status_history: { status: 'cancelled', at: new Date(), by: req.user!.full_name, note: reason.slice(0, 200) } } },
      { new: true },
    );
    if (!order) throw new OrderError(400, 'Only open orders can be cancelled.');
    const refund = available(order);
    if (refund > 0) {
      await postCustomerRefund({
        kind: 'advance', amount: refund, mode: refundMode, customerId: order.customer_id, customerName: order.customer_name,
        narration: `Advance refunded — ${order.order_no} cancelled: ${reason}`, referenceType: 'order', referenceId: order._id, actor: actorOf(req),
      });
      order.advance_refunded = round2((order.advance_refunded || 0) + refund);
      await order.save();
    }
    broadcast(req, 'orders_changed', { action: 'cancelled', order_no: order.order_no });
    res.json({ order: describeOrder(order), refunded: refund });
  } catch (error) { fail(res, error, 'Cancel order'); }
});

// POST /api/orders/:id/stock — finished custom piece goes into stock, ready to bill
router.post('/:id/stock', authenticate, allow('order_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order || order.order_type !== 'custom') throw new OrderError(400, 'Only custom orders can be added to stock.');
    if (order.inventory_id) throw new OrderError(400, 'This order is already in stock.');
    if (['delivered', 'cancelled'].includes(order.status)) throw new OrderError(400, `Order is ${order.status}.`);
    const settings = await getSettings();
    const b = req.body;
    const gross = toNumber(b.gross_weight, NaN);
    const net = toNumber(b.net_weight ?? b.gross_weight, NaN);
    if (!(gross > 0) || !(net > 0) || net > gross) throw new OrderError(400, 'Enter the finished gross and net weight.');
    const category = ['gold', 'silver', 'diamond', 'platinum'].includes(b.category) ? b.category : (['gold', 'silver', 'diamond', 'platinum'].includes(order.metal) ? order.metal : 'gold');
    const prefix = `${settings.item_code_prefix || 'IT'}${category.slice(0, 2).toUpperCase()}`;
    const item_code = `${prefix}${String(await nextSequence(`item:${prefix}`)).padStart(6, '0')}`;
    const huid = String(b.huid || '').toUpperCase();
    if (huid && !/^[A-Z0-9]{6}$/.test(huid)) throw new OrderError(400, 'HUID must be 6 letters/digits.');
    const item = await Inventory.create({
      item_code, barcode: item_code, category, sub_category: String(b.sub_category || 'other'),
      item_name: String(b.item_name || order.item_description).slice(0, 120),
      description: `Made to order ${order.order_no} for ${order.customer_name}`,
      huid, purity: String(b.purity || order.purity || '22K'), gross_weight: gross, net_weight: net,
      stone_value: Math.max(0, toNumber(b.stone_value, 0)),
      making_charge_type: ['per_gram', 'fixed', 'percentage'].includes(b.making_charge_type) ? b.making_charge_type : 'per_gram',
      making_charge: Math.max(0, toNumber(b.making_charge, 0)), cost_price: Math.max(0, toNumber(b.cost_price, 0)),
      quantity: 1, min_stock_level: 0, location: 'Order shelf', supplier: order.karigar_name, added_by: req.user!.id,
    });
    order.inventory_id = item._id as mongoose.Types.ObjectId;
    if (order.status !== 'ready') {
      order.status = 'ready';
      order.status_history.push({ status: 'ready', at: new Date(), by: req.user!.full_name, note: `In stock as ${item_code}` });
    }
    await order.save();
    broadcast(req, 'inventory_changed', { action: 'added', item_code, item_name: item.item_name });
    broadcast(req, 'orders_changed', { action: 'ready', order_no: order.order_no, customer_name: order.customer_name });
    res.status(201).json({ order: describeOrder(order), item });
  } catch (error) { fail(res, error, 'Order to stock'); }
});

export { ORDER_STATUSES };
export default router;
