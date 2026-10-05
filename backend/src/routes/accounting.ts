import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Journal, { CHART, EXPENSE_ACCOUNTS } from '../models/Journal';
import Invoice from '../models/Invoice';
import { Purchase } from '../models/Purchase';
import Order from '../models/Order';
import Activity from '../models/Activity';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { round2 } from '../utils/pricing';
import { guardObjectIdParam, stateCodeFor, toNumber } from '../utils/validation';
import { broadcast } from '../utils/realtime';
import { HSN_DESCRIPTIONS, monthRange, placeLabel, toCsv } from '../utils/gst';
import { hsnForType } from '../utils/storeConfig';
import { modeAccount, nextVoucherNo, postJournal } from '../services/ledger';

const router = Router();
guardObjectIdParam(router);

const books = allow('accounts');
const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
const MANUAL_TYPES = ['expense', 'contra', 'journal'];
const actorOf = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name });

class AccError extends Error { constructor(public status: number, message: string) { super(message); } }
const fail = (res: Response, error: any, label: string) => {
  if (error instanceof AccError) { res.status(error.status).json({ error: error.message }); return; }
  console.error(`${label} error:`, error);
  res.status(500).json({ error: 'Internal server error.' });
};

/** Parse from/to query params (to is inclusive of the whole day). */
const range = (from?: any, to?: any) => {
  const start = from ? new Date(from) : undefined;
  let end: Date | undefined;
  if (to) { end = new Date(to); end.setHours(23, 59, 59, 999); }
  if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) throw new AccError(400, 'Invalid date.');
  return { start, end };
};

/** Natural-side balance: assets/expenses are debit balances, the rest credit balances. */
const naturalBalance = (account: string, dr: number, cr: number) =>
  ['asset', 'expense'].includes(CHART[account]?.group) ? dr - cr : cr - dr;

/** Debit/credit totals per account (optionally per party) over a date range. */
const totalsByAccount = async (match: any, byParty = false) => {
  const group: any = { account: '$lines.account' };
  if (byParty) { group.party_id = '$lines.party_id'; group.party_name = '$lines.party_name'; }
  const rows = await Journal.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    { $group: { _id: group, dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } },
  ]);
  return rows;
};

// GET /api/accounting/meta — chart of accounts and expense heads
router.get('/meta', authenticate, books, async (_req, res: Response): Promise<void> => {
  res.json({ chart: CHART, expense_accounts: EXPENSE_ACCOUNTS });
});

// GET /api/accounting/trial-balance?to=YYYY-MM-DD
router.get('/trial-balance', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { end } = range(undefined, req.query.to);
    const match: any = end ? { date: { $lte: end } } : {};
    const rows = await totalsByAccount(match);
    const accounts = Object.entries(CHART).map(([code, a]) => {
      const row = rows.find(r => r._id.account === code);
      const dr = round2(row?.dr || 0);
      const cr = round2(row?.cr || 0);
      const net = round2(dr - cr);
      return { code, name: a.name, group: a.group, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
    }).filter(a => a.debit || a.credit);
    const totalDr = round2(accounts.reduce((s, a) => s + a.debit, 0));
    const totalCr = round2(accounts.reduce((s, a) => s + a.credit, 0));
    res.json({ accounts, total_debit: totalDr, total_credit: totalCr, balanced: Math.abs(totalDr - totalCr) < 0.05 });
  } catch (error) { fail(res, error, 'Trial balance'); }
});

/** Ledger with opening balance and running balance for one account (optionally one party). */
const ledgerFor = async (account: string, from?: any, to?: any, partyId?: any) => {
  if (!CHART[account]) throw new AccError(400, 'Unknown account.');
  const { start, end } = range(from, to);
  const lineMatch: any = { account };
  if (partyId) {
    if (!mongoose.isValidObjectId(partyId)) throw new AccError(400, 'Invalid party.');
    lineMatch.party_id = new mongoose.Types.ObjectId(String(partyId));
  }

  let opening = 0;
  if (start) {
    const prior = await Journal.aggregate([
      { $match: { date: { $lt: start }, lines: { $elemMatch: lineMatch } } },
      { $unwind: '$lines' },
      { $match: Object.fromEntries(Object.entries(lineMatch).map(([k, v]) => [`lines.${k}`, v])) },
      { $group: { _id: null, dr: { $sum: '$lines.debit' }, cr: { $sum: '$lines.credit' } } },
    ]);
    opening = round2(naturalBalance(account, prior[0]?.dr || 0, prior[0]?.cr || 0));
  }

  const dateMatch: any = {};
  if (start) dateMatch.$gte = start;
  if (end) dateMatch.$lte = end;
  const vouchers = await Journal.find({
    ...(start || end ? { date: dateMatch } : {}),
    lines: { $elemMatch: lineMatch },
  }).sort({ date: 1, createdAt: 1 }).limit(2000);

  let running = opening;
  let totalDr = 0;
  let totalCr = 0;
  const entries = vouchers.map(v => {
    const mine = v.lines.filter(l => l.account === account && (!partyId || String(l.party_id) === String(partyId)));
    const dr = round2(mine.reduce((s, l) => s + l.debit, 0));
    const cr = round2(mine.reduce((s, l) => s + l.credit, 0));
    totalDr += dr; totalCr += cr;
    running = round2(running + naturalBalance(account, dr, cr));
    const contra = v.lines.filter(l => l.account !== account).map(l => CHART[l.account]?.name).filter(Boolean);
    return {
      id: v._id, date: v.date, voucher_type: v.voucher_type, voucher_no: v.voucher_no, narration: v.narration,
      against: [...new Set(contra)].join(', '), party_name: mine[0]?.party_name || '', debit: dr, credit: cr, balance: running,
      created_by_name: v.created_by_name,
    };
  });
  return { account, name: CHART[account].name, group: CHART[account].group, opening, entries, total_debit: round2(totalDr), total_credit: round2(totalCr), closing: running };
};

// GET /api/accounting/ledger/:account?from&to&party_id
router.get('/ledger/:account', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json(await ledgerFor(String(req.params.account), req.query.from, req.query.to, req.query.party_id));
  } catch (error) { fail(res, error, 'Ledger'); }
});

// GET /api/accounting/daybook?date=YYYY-MM-DD — every voucher of the day with cash summary
router.get('/daybook', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const day = req.query.date ? new Date(String(req.query.date)) : new Date();
    if (Number.isNaN(day.getTime())) throw new AccError(400, 'Invalid date.');
    day.setHours(0, 0, 0, 0);
    const dayStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const next = new Date(day); next.setDate(next.getDate() + 1);

    const [vouchers, cash, bank] = await Promise.all([
      Journal.find({ date: { $gte: day, $lt: next } }).sort({ createdAt: 1 }),
      ledgerFor('CASH', dayStr, dayStr),
      ledgerFor('BANK', dayStr, dayStr),
    ]);
    const byType: Record<string, { count: number; total: number }> = {};
    for (const v of vouchers) {
      byType[v.voucher_type] = byType[v.voucher_type] || { count: 0, total: 0 };
      byType[v.voucher_type].count++;
      byType[v.voucher_type].total = round2(byType[v.voucher_type].total + v.total);
    }
    res.json({
      date: dayStr,
      vouchers: vouchers.map(v => ({
        id: v._id, date: v.date, voucher_type: v.voucher_type, voucher_no: v.voucher_no, narration: v.narration, total: v.total,
        created_by_name: v.created_by_name,
        lines: v.lines.map(l => ({ ...((l as any).toObject?.() ?? l), account_name: CHART[l.account]?.name })),
      })),
      by_type: byType,
      cash: { opening: cash.opening, in: cash.total_debit, out: cash.total_credit, closing: cash.closing },
      bank: { opening: bank.opening, in: bank.total_debit, out: bank.total_credit, closing: bank.closing },
    });
  } catch (error) { fail(res, error, 'Day book'); }
});

// GET /api/accounting/pnl?from&to — Profit & loss from the ledger
router.get('/pnl', authenticate, allow('view_profit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { start, end } = range(req.query.from, req.query.to);
    const match: any = {};
    if (start || end) { match.date = {}; if (start) match.date.$gte = start; if (end) match.date.$lte = end; }
    const rows = await totalsByAccount(match);
    const pick = (group: string) => Object.entries(CHART).filter(([, a]) => a.group === group).map(([code, a]) => {
      const row = rows.find(r => r._id.account === code);
      return { code, name: a.name, amount: round2(naturalBalance(code, row?.dr || 0, row?.cr || 0)) };
    }).filter(a => a.amount !== 0);

    const income = pick('income');
    const expenses = pick('expense');
    const purchases = expenses.filter(e => e.code === 'PURCHASES' || e.code === 'OLD_GOLD_PURCHASE');
    const indirect = expenses.filter(e => !purchases.includes(e));
    const totalIncome = round2(income.reduce((s, a) => s + a.amount, 0));
    const totalPurchases = round2(purchases.reduce((s, a) => s + a.amount, 0));
    const totalIndirect = round2(indirect.reduce((s, a) => s + a.amount, 0));

    // Margin on pieces sold where a purchase cost was recorded (a stock-independent profit view)
    const invMatch: any = { billing_type: 'sale', status: { $ne: 'cancelled' } };
    if (match.date) invMatch.invoice_date = match.date;
    const margin = await Invoice.aggregate([
      { $match: invMatch },
      { $unwind: '$items' },
      { $match: { 'items.cost_price': { $gt: 0 } } },
      { $group: { _id: null, sales: { $sum: '$items.item_total' }, cost: { $sum: '$items.cost_price' }, pieces: { $sum: 1 } } },
    ]);

    res.json({
      income, purchases, expenses: indirect,
      total_income: totalIncome, total_purchases: totalPurchases, total_expenses: totalIndirect,
      gross_profit: round2(totalIncome - totalPurchases),
      net_profit: round2(totalIncome - totalPurchases - totalIndirect),
      item_margin: margin[0] ? {
        pieces: margin[0].pieces, sales: round2(margin[0].sales), cost: round2(margin[0].cost), margin: round2(margin[0].sales - margin[0].cost),
      } : null,
      note: 'Gross profit here treats all purchases as cost of the period. Unsold stock bought in the period lowers it; see item margin for pieces sold.',
    });
  } catch (error) { fail(res, error, 'P&L'); }
});

// GET /api/accounting/position — money in hand, dues and tax at a glance
router.get('/position', authenticate, books, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const rows = await totalsByAccount({});
    const bal = (code: string) => {
      const row = rows.find(r => r._id.account === code);
      return round2(naturalBalance(code, row?.dr || 0, row?.cr || 0));
    };
    const gstOut = bal('GST_OUT_CGST') + bal('GST_OUT_SGST') + bal('GST_OUT_IGST');
    const gstIn = bal('GST_IN_CGST') + bal('GST_IN_SGST') + bal('GST_IN_IGST');
    res.json({
      cash: bal('CASH'), bank: bal('BANK'), receivables: bal('DEBTORS'), payables: bal('CREDITORS'),
      gst_output: round2(gstOut), gst_input: round2(gstIn), gst_net_payable: round2(gstOut - gstIn),
    });
  } catch (error) { fail(res, error, 'Position'); }
});

// GET /api/accounting/outstanding — who owes the store, and whom the store owes
router.get('/outstanding', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const now = Date.now();
    const [dueInvoices, dueBills] = await Promise.all([
      Invoice.find({ billing_type: 'sale', status: { $ne: 'cancelled' }, balance_due: { $gt: 0.009 } })
        .select('invoice_number invoice_date customer_id customer_name customer_phone grand_total balance_due').sort({ invoice_date: 1 }),
      Purchase.find({ balance_due: { $gt: 0.009 } }).select('voucher_no bill_no bill_date supplier_id supplier_name total balance_due').sort({ bill_date: 1 }),
    ]);
    const age = (d: Date) => Math.floor((now - new Date(d).getTime()) / 86400000);
    const group = (items: any[], key: string, name: string) => {
      const map = new Map<string, any>();
      for (const it of items) {
        const k = String(it[key] || it[name]);
        const g = map.get(k) || { id: it[key], name: it[name], phone: it.customer_phone || '', total_due: 0, oldest_days: 0, documents: [] };
        g.total_due = round2(g.total_due + it.balance_due);
        g.oldest_days = Math.max(g.oldest_days, age(it.invoice_date || it.bill_date));
        g.documents.push(it);
        map.set(k, g);
      }
      return [...map.values()].sort((a, b) => b.total_due - a.total_due);
    };
    res.json({
      receivables: group(dueInvoices.map(i => i.toJSON()), 'customer_id', 'customer_name'),
      payables: group(dueBills.map(b => b.toJSON()), 'supplier_id', 'supplier_name'),
      total_receivable: round2(dueInvoices.reduce((s, i) => s + i.balance_due, 0)),
      total_payable: round2(dueBills.reduce((s, b) => s + b.balance_due, 0)),
    });
  } catch (error) { fail(res, error, 'Outstanding'); }
});

// GET /api/accounting/vouchers?type&from&to — voucher register
router.get('/vouchers', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { start, end } = range(req.query.from, req.query.to);
    const filter: any = {};
    if (req.query.type) filter.voucher_type = req.query.type;
    if (start || end) { filter.date = {}; if (start) filter.date.$gte = start; if (end) filter.date.$lte = end; }
    const vouchers = await Journal.find(filter).sort({ date: -1, createdAt: -1 }).limit(500);
    res.json({
      vouchers: vouchers.map(v => ({
        ...v.toJSON(),
        lines: v.lines.map(l => ({ ...((l as any).toObject?.() ?? l), account_name: CHART[l.account]?.name })),
        deletable: MANUAL_TYPES.includes(v.voucher_type),
      })),
    });
  } catch (error) { fail(res, error, 'Vouchers'); }
});

const parseAmount = (v: any) => {
  const n = round2(toNumber(v, NaN));
  if (!(n > 0)) throw new AccError(400, 'Enter an amount greater than 0.');
  return n;
};
const parseDate = (v: any) => {
  const d = v ? new Date(v) : new Date();
  if (Number.isNaN(d.getTime())) throw new AccError(400, 'Invalid date.');
  if (d.getTime() > Date.now() + 86400000) throw new AccError(400, 'Date cannot be in the future.');
  return d;
};

// POST /api/accounting/expense — shop expense paid by cash/bank
router.post('/expense', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const account = String(req.body.account || 'EXP_GENERAL');
    if (!account.startsWith('EXP_') || !CHART[account]) throw new AccError(400, 'Choose an expense head.');
    const amount = parseAmount(req.body.amount);
    const mode = req.body.payment_mode || 'cash';
    if (!PAYMENT_MODES.includes(mode)) throw new AccError(400, 'Invalid payment mode.');
    const description = String(req.body.description || '').trim();
    if (!description) throw new AccError(400, 'Describe the expense.');
    const date = parseDate(req.body.date);
    const paidTo = String(req.body.paid_to || '').trim();

    const voucher_no = await nextVoucherNo('EXP', date);
    const entry = await postJournal({
      date, voucher_type: 'expense', voucher_no,
      narration: `${description}${paidTo ? ` — paid to ${paidTo}` : ''}`,
      lines: [
        { account, debit: amount, credit: 0 },
        { account: modeAccount(mode), debit: 0, credit: amount },
      ],
      reference_type: 'manual', actor: actorOf(req),
    });
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'expense', entity_type: 'journal', entity_id: entry._id,
      description: `Expense ${voucher_no}: ${CHART[account].name} ₹${amount.toLocaleString('en-IN')}`,
    });
    broadcast(req, 'accounts_changed', { action: 'expense', voucher_no });
    res.status(201).json({
      voucher: entry,
      warnings: mode === 'cash' && amount > 10000 ? ['Cash expense above ₹10,000 to one party in a day is disallowed under Income-tax Sec 40A(3).'] : [],
    });
  } catch (error) { fail(res, error, 'Expense'); }
});

// POST /api/accounting/contra — cash deposited to / withdrawn from bank
router.post('/contra', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const amount = parseAmount(req.body.amount);
    const deposit = req.body.direction !== 'withdraw';
    const date = parseDate(req.body.date);
    const voucher_no = await nextVoucherNo('CON', date);
    const entry = await postJournal({
      date, voucher_type: 'contra', voucher_no,
      narration: String(req.body.narration || (deposit ? 'Cash deposited in bank' : 'Cash withdrawn from bank')),
      lines: deposit
        ? [{ account: 'BANK', debit: amount, credit: 0 }, { account: 'CASH', debit: 0, credit: amount }]
        : [{ account: 'CASH', debit: amount, credit: 0 }, { account: 'BANK', debit: 0, credit: amount }],
      reference_type: 'manual', actor: actorOf(req),
    });
    broadcast(req, 'accounts_changed', { action: 'contra', voucher_no });
    res.status(201).json({ voucher: entry });
  } catch (error) { fail(res, error, 'Contra'); }
});

// POST /api/accounting/capital — owner brings in money / opening balance, or takes drawings
router.post('/capital', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const amount = parseAmount(req.body.amount);
    const mode = req.body.payment_mode || 'cash';
    if (!PAYMENT_MODES.includes(mode)) throw new AccError(400, 'Invalid payment mode.');
    const drawings = req.body.direction === 'out';
    const date = parseDate(req.body.date);
    const voucher_no = await nextVoucherNo('JV', date);
    const money = modeAccount(mode);
    const entry = await postJournal({
      date, voucher_type: 'journal', voucher_no,
      narration: String(req.body.narration || (drawings ? 'Owner drawings' : 'Capital introduced / opening balance')),
      lines: drawings
        ? [{ account: 'CAPITAL', debit: amount, credit: 0 }, { account: money, debit: 0, credit: amount }]
        : [{ account: money, debit: amount, credit: 0 }, { account: 'CAPITAL', debit: 0, credit: amount }],
      reference_type: 'manual', actor: actorOf(req),
    });
    broadcast(req, 'accounts_changed', { action: 'capital', voucher_no });
    res.status(201).json({ voucher: entry });
  } catch (error) { fail(res, error, 'Capital'); }
});

// DELETE /api/accounting/vouchers/:id — owner removes a manual voucher entered by mistake
router.delete('/vouchers/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const v = await Journal.findById(req.params.id);
    if (!v) throw new AccError(404, 'Voucher not found.');
    if (!MANUAL_TYPES.includes(v.voucher_type)) {
      throw new AccError(400, 'Vouchers created by bills, receipts and purchases cannot be deleted. Cancel the bill instead.');
    }
    await v.deleteOne();
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'voucher_delete', entity_type: 'journal', entity_id: v._id,
      description: `Deleted voucher ${v.voucher_no} (₹${v.total.toLocaleString('en-IN')}): ${v.narration}`,
    });
    broadcast(req, 'accounts_changed', { action: 'voucher_delete' });
    res.json({ message: 'Voucher deleted.' });
  } catch (error) { fail(res, error, 'Voucher delete'); }
});

// ─── GST returns ───────────────────────────────────────────────────────────

/** Allocate an invoice's discount across items so HSN taxable values add up. */
const itemTaxables = (inv: any) => {
  const subtotal = inv.subtotal || 0;
  return (inv.items || []).map((doc: any) => {
    // Plain fields (spreading a mongoose sub-document would not copy sub_category, net_weight, hsn…)
    const it = typeof doc?.toObject === 'function' ? doc.toObject() : doc;
    const share = subtotal > 0 ? it.item_total / subtotal : 0;
    const taxable = round2(it.item_total - (inv.discount || 0) * share);
    return { ...it, taxable, share };
  });
};

export const buildGstr1 = async (month?: string) => {
  const settings = await getSettings();
  const { start, end, label } = monthRange(month);
  const B2CL_LIMIT = 100000; // inter-state B2C invoices above ₹1 lakh are reported individually

  const invoices = await Invoice.find({ billing_type: 'sale', invoice_date: { $gte: start, $lt: end } }).sort({ invoice_date: 1 });
  const creditNotes = await Invoice.find({ billing_type: 'sale', status: 'cancelled', cancelled_at: { $gte: start, $lt: end } });

  const b2b: any[] = [];
  const b2cl: any[] = [];
  const b2csMap = new Map<string, any>();
  const hsnMap = new Map<string, any>();
  const gstRate = settings.gst_rate ?? 3;

  const storeCode = settings.state_code;
  for (const inv of invoices.map(i => i.toJSON() as any)) {
    const placeCode = inv.customer_gst ? inv.customer_gst.slice(0, 2) : (stateCodeFor(inv.place_of_supply) || storeCode);
    const rate = inv.igst_amount > 0 ? inv.igst_rate : (inv.cgst_rate + inv.sgst_rate) || gstRate;
    const row = {
      invoice_number: inv.invoice_number, date: inv.invoice_date, customer_name: inv.customer_name, gstin: inv.customer_gst,
      place_of_supply: placeLabel(placeCode), rate, invoice_value: inv.grand_total, taxable: inv.taxable_amount,
      igst: inv.igst_amount || 0, cgst: inv.cgst_amount, sgst: inv.sgst_amount, cancelled: inv.status === 'cancelled',
    };
    // Invoices raised and cancelled are still reported; the credit note reverses them
    if (inv.customer_gst) b2b.push(row);
    else if (inv.igst_amount > 0 && inv.grand_total > B2CL_LIMIT) b2cl.push(row);
    else {
      const key = `${placeCode}|${rate}`;
      const g = b2csMap.get(key) || { place_of_supply: placeLabel(placeCode), rate, type: inv.igst_amount > 0 ? 'Inter-state' : 'Intra-state', taxable: 0, igst: 0, cgst: 0, sgst: 0, invoices: 0 };
      g.taxable = round2(g.taxable + row.taxable); g.igst = round2(g.igst + row.igst);
      g.cgst = round2(g.cgst + row.cgst); g.sgst = round2(g.sgst + row.sgst); g.invoices++;
      b2csMap.set(key, g);
    }
    for (const it of itemTaxables(inv)) {
      const hsn = it.hsn || hsnForType(settings, it.sub_category);
      const h = hsnMap.get(hsn) || { hsn, description: HSN_DESCRIPTIONS[hsn], uqc: 'GMS', quantity: 0, pieces: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, total_value: 0 };
      h.quantity = Math.round((h.quantity + (it.net_weight || 0)) * 1000) / 1000;
      h.pieces += 1;
      h.taxable = round2(h.taxable + it.taxable);
      h.igst = round2(h.igst + (inv.igst_amount || 0) * it.share);
      h.cgst = round2(h.cgst + inv.cgst_amount * it.share);
      h.sgst = round2(h.sgst + inv.sgst_amount * it.share);
      h.total_value = round2(h.taxable + h.igst + h.cgst + h.sgst);
      hsnMap.set(hsn, h);
    }
  }

  // Repair (service) invoices: service charge under SAC 998729, metal added under HSN 7113
  const repairs = await Order.find({ order_type: 'repair', status: 'delivered', delivered_at: { $gte: start, $lt: end } });
  const repairRows: any[] = [];
  for (const o of repairs) {
    const placeCode = o.customer_gst ? o.customer_gst.slice(0, 2) : (stateCodeFor(o.customer_state) || storeCode);
    const inter = (o.igst_amount || 0) > 0;
    const parts = [
      { code: '998729', desc: 'Repair of jewellery (services)', uqc: 'OTH', qty: 1, taxable: o.service_charge, tax: o.service_tax, rate: o.service_gst_rate },
      { code: '7113', desc: HSN_DESCRIPTIONS['7113'], uqc: 'GMS', qty: o.material_weight, taxable: o.material_value, tax: o.material_tax, rate: gstRate },
    ].filter(x => x.taxable > 0);
    for (const part of parts) {
      const t = { igst: inter ? part.tax : 0, cgst: inter ? 0 : round2(part.tax / 2), sgst: inter ? 0 : round2(part.tax - round2(part.tax / 2)) };
      const row = {
        invoice_number: o.invoice_number, date: o.delivered_at, customer_name: o.customer_name, gstin: o.customer_gst,
        place_of_supply: placeLabel(placeCode), rate: part.rate, invoice_value: o.grand_total, taxable: part.taxable, ...t, cancelled: false,
      };
      repairRows.push(row);
      if (o.customer_gst) b2b.push(row);
      else {
        const key = `${placeCode}|${part.rate}`;
        const g = b2csMap.get(key) || { place_of_supply: placeLabel(placeCode), rate: part.rate, type: inter ? 'Inter-state' : 'Intra-state', taxable: 0, igst: 0, cgst: 0, sgst: 0, invoices: 0 };
        g.taxable = round2(g.taxable + row.taxable); g.igst = round2(g.igst + t.igst); g.cgst = round2(g.cgst + t.cgst); g.sgst = round2(g.sgst + t.sgst); g.invoices++;
        b2csMap.set(key, g);
      }
      const h = hsnMap.get(part.code) || { hsn: part.code, description: part.desc, uqc: part.uqc, quantity: 0, pieces: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, total_value: 0 };
      h.quantity = Math.round((h.quantity + part.qty) * 1000) / 1000;
      h.pieces += 1;
      h.taxable = round2(h.taxable + part.taxable); h.igst = round2(h.igst + t.igst); h.cgst = round2(h.cgst + t.cgst); h.sgst = round2(h.sgst + t.sgst);
      h.total_value = round2(h.taxable + h.igst + h.cgst + h.sgst);
      hsnMap.set(part.code, h);
    }
  }

  const credit_notes = creditNotes.map(i => ({
    note_number: i.credit_note_number, date: i.cancelled_at, invoice_number: i.invoice_number, customer_name: i.customer_name,
    gstin: i.customer_gst, taxable: i.taxable_amount, igst: i.igst_amount || 0, cgst: i.cgst_amount, sgst: i.sgst_amount,
    reason: i.cancel_reason, registered: Boolean(i.customer_gst),
  }));

  const sum = (rows: any[], k: string) => round2(rows.reduce((s, r) => s + (r[k] || 0), 0));
  const all = invoices.map(i => i.toJSON() as any);
  const numbers = all.map(i => i.invoice_number).sort();
  return {
    month: label,
    gstin: settings.gstin,
    legal_name: settings.legal_name || settings.business_name,
    b2b, b2cl, b2cs: [...b2csMap.values()], hsn: [...hsnMap.values()], credit_notes,
    documents: {
      from: numbers[0] || '', to: numbers[numbers.length - 1] || '', total: numbers.length, cancelled: all.filter(i => i.status === 'cancelled').length,
      repair_invoices: repairs.length,
    },
    totals: {
      invoices: all.length + repairs.length,
      taxable: round2(sum(all, 'taxable_amount') + sum(repairRows, 'taxable')),
      igst: round2(sum(all, 'igst_amount') + sum(repairRows, 'igst')),
      cgst: round2(sum(all, 'cgst_amount') + sum(repairRows, 'cgst')),
      sgst: round2(sum(all, 'sgst_amount') + sum(repairRows, 'sgst')),
      credit_note_taxable: sum(credit_notes, 'taxable'), credit_note_tax: round2(sum(credit_notes, 'igst') + sum(credit_notes, 'cgst') + sum(credit_notes, 'sgst')),
    },
  };
};

// GET /api/accounting/gst/gstr1?month=YYYY-MM
router.get('/gst/gstr1', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try { res.json(await buildGstr1(req.query.month as string)); } catch (error) { fail(res, error, 'GSTR-1'); }
});

// GET /api/accounting/gst/gstr1.csv?month&section=b2b|b2cl|b2cs|hsn|cdn
router.get('/gst/gstr1.csv', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = await buildGstr1(req.query.month as string);
    const section = String(req.query.section || 'b2b');
    const d = (x: any) => (x ? new Date(x).toLocaleDateString('en-GB').replace(/\//g, '-') : '');
    let csv = '';
    if (section === 'b2b') {
      csv = toCsv(['GSTIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
        data.b2b.map(r => [r.gstin, r.customer_name, r.invoice_number, d(r.date), r.invoice_value, r.place_of_supply, r.rate, r.taxable, r.igst, r.cgst, r.sgst]));
    } else if (section === 'b2cl') {
      csv = toCsv(['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Rate', 'Taxable Value', 'Integrated Tax'],
        data.b2cl.map(r => [r.invoice_number, d(r.date), r.invoice_value, r.place_of_supply, r.rate, r.taxable, r.igst]));
    } else if (section === 'b2cs') {
      csv = toCsv(['Type', 'Place Of Supply', 'Rate', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
        data.b2cs.map(r => ['OE', r.place_of_supply, r.rate, r.taxable, r.igst, r.cgst, r.sgst]));
    } else if (section === 'hsn') {
      csv = toCsv(['HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Taxable Value', 'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount'],
        data.hsn.map(r => [r.hsn, r.description, r.uqc, r.quantity, r.total_value, r.taxable, r.igst, r.cgst, r.sgst]));
    } else if (section === 'cdn') {
      csv = toCsv(['Note Number', 'Note Date', 'Original Invoice', 'Party', 'GSTIN', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax', 'Reason'],
        data.credit_notes.map(r => [r.note_number, d(r.date), r.invoice_number, r.customer_name, r.gstin, r.taxable, r.igst, r.cgst, r.sgst, r.reason]));
    } else throw new AccError(400, 'Unknown section.');

    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename=GSTR1_${section}_${data.month}.csv` });
    res.send(csv);
  } catch (error) { fail(res, error, 'GSTR-1 CSV'); }
});

// GET /api/accounting/gst/gstr3b?month=YYYY-MM — summary return with ITC set-off
router.get('/gst/gstr3b', authenticate, books, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const g1 = await buildGstr1(req.query.month as string);
    const { start, end } = monthRange(req.query.month as string);
    const t = g1.totals;
    const cn = g1.credit_notes;
    const sum = (rows: any[], k: string) => round2(rows.reduce((s, r) => s + (r[k] || 0), 0));
    const outward = {
      taxable: round2(t.taxable - sum(cn, 'taxable')),
      igst: round2(t.igst - sum(cn, 'igst')),
      cgst: round2(t.cgst - sum(cn, 'cgst')),
      sgst: round2(t.sgst - sum(cn, 'sgst')),
    };

    const itcAgg = await Purchase.aggregate([
      { $match: { bill_date: { $gte: start, $lt: end } } },
      { $group: { _id: null, taxable: { $sum: '$taxable_amount' }, igst: { $sum: '$igst_amount' }, cgst: { $sum: '$cgst_amount' }, sgst: { $sum: '$sgst_amount' }, bills: { $sum: 1 } } },
    ]);
    const itc = { igst: round2(itcAgg[0]?.igst || 0), cgst: round2(itcAgg[0]?.cgst || 0), sgst: round2(itcAgg[0]?.sgst || 0), bills: itcAgg[0]?.bills || 0 };

    // Set-off order (CGST Act s.49A/49B): IGST credit → IGST, then CGST, then SGST;
    // CGST credit → CGST, then IGST; SGST credit → SGST, then IGST. CGST↔SGST cross use is not allowed.
    const liab = { igst: Math.max(0, outward.igst), cgst: Math.max(0, outward.cgst), sgst: Math.max(0, outward.sgst) };
    const credit = { ...itc };
    const use = (from: 'igst' | 'cgst' | 'sgst', to: 'igst' | 'cgst' | 'sgst') => {
      const amt = Math.min(credit[from], liab[to]);
      credit[from] = round2(credit[from] - amt); liab[to] = round2(liab[to] - amt);
    };
    use('igst', 'igst'); use('igst', 'cgst'); use('igst', 'sgst');
    use('cgst', 'cgst'); use('cgst', 'igst');
    use('sgst', 'sgst'); use('sgst', 'igst');

    // 3.2: inter-state supplies to unregistered persons, by state
    const interUnreg = [...g1.b2cl.map(r => ({ place_of_supply: r.place_of_supply, taxable: r.taxable, igst: r.igst })),
      ...g1.b2cs.filter(r => r.type === 'Inter-state').map(r => ({ place_of_supply: r.place_of_supply, taxable: r.taxable, igst: r.igst }))];

    res.json({
      month: g1.month, gstin: g1.gstin, legal_name: g1.legal_name,
      outward, inter_state_unregistered: interUnreg, itc,
      tax_payable_in_cash: { igst: liab.igst, cgst: liab.cgst, sgst: liab.sgst, total: round2(liab.igst + liab.cgst + liab.sgst) },
      credit_carried_forward: { igst: credit.igst, cgst: credit.cgst, sgst: credit.sgst },
    });
  } catch (error) { fail(res, error, 'GSTR-3B'); }
});

export default router;
