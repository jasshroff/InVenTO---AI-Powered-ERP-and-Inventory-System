import { Router, Response } from 'express';
import Account from '../models/Account';
import Invoice from '../models/Invoice';

import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import { guardObjectIdParam, TIMEZONE, toNumber } from '../utils/validation';

const router = Router();
guardObjectIdParam(router);

const ENTRY_TYPES = ['sale', 'purchase', 'expense', 'receipt', 'payment', 'adjustment'];
const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];

/** Date-range filter where end_date is inclusive of the whole day. */
const dateRange = (start?: any, end?: any) => {
  if (!start && !end) return undefined;
  const range: any = {};
  if (start) range.$gte = new Date(start as string);
  if (end) {
    const e = new Date(end as string);
    e.setHours(23, 59, 59, 999);
    range.$lte = e;
  }
  return range;
};

// GET /api/accounting — List ledger entries
router.get('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { type, start_date, end_date, page = '1', limit = '50' } = req.query;
    const filter: any = {};

    if (type) filter.type = type;
    const range = dateRange(start_date, end_date);
    if (range) filter.date = range;

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit as string) || 50));
    const [entries, total] = await Promise.all([
      Account.find(filter).sort({ date: -1, createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum),
      Account.countDocuments(filter),
    ]);

    res.json({ entries, total });
  } catch (error) {
    console.error('Accounting list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/accounting/daybook — Today's transactions
router.get('/daybook', authenticate, authorize('admin', 'manager'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const entries = await Account.find({ date: { $gte: today, $lt: tomorrow } }).sort({ createdAt: -1 });

    const totalDebit = entries.reduce((sum: any, e: any) => sum + e.debit, 0);
    const totalCredit = entries.reduce((sum: any, e: any) => sum + e.credit, 0);

    res.json({ entries, summary: { total_debit: totalDebit, total_credit: totalCredit, net: totalCredit - totalDebit } });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/accounting/cashbook — Cash transactions
router.get('/cashbook', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { start_date, end_date } = req.query;
    const filter: any = { payment_mode: 'cash' };

    const range = dateRange(start_date, end_date);
    if (range) filter.date = range;

    const entries = await Account.find(filter).sort({ date: -1 });
    const totalIn = entries.reduce((sum: any, e: any) => sum + e.credit, 0);
    const totalOut = entries.reduce((sum: any, e: any) => sum + e.debit, 0);

    res.json({ entries, summary: { cash_in: totalIn, cash_out: totalOut, balance: totalIn - totalOut } });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/accounting/pnl — Profit & Loss summary
router.get('/pnl', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { start_date, end_date } = req.query;
    const filter: any = {};

    const range = dateRange(start_date, end_date);
    if (range) filter.date = range;

    const summary = await Account.aggregate([
      { $match: filter },
      {
        $group: {
          _id: '$type',
          total_debit: { $sum: '$debit' },
          total_credit: { $sum: '$credit' },
          count: { $sum: 1 },
        },
      },
    ]);

    const monthlySummary = await Account.aggregate([
      { $match: filter },
      {
        $group: {
          _id: {
            month: { $dateToString: { format: '%Y-%m', date: '$date', timezone: TIMEZONE } },
            type: '$type',
          },
          total_debit: { $sum: '$debit' },
          total_credit: { $sum: '$credit' },
        },
      },
      { $sort: { '_id.month': 1 } },
    ]);

    const income = summary.filter((s: any) => ['sale', 'receipt'].includes(s._id)).reduce((sum: any, s: any) => sum + s.total_credit, 0);
    const expenses = summary.filter((s: any) => ['purchase', 'expense', 'payment'].includes(s._id)).reduce((sum: any, s: any) => sum + s.total_debit, 0);

    res.json({
      summary,
      monthly: monthlySummary,
      pnl: { income, expenses, profit: income - expenses },
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/accounting — Create manual entry
router.post('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { type, category, description, payment_mode = 'cash', customer_name = '', notes = '' } = req.body;
    const debit = toNumber(req.body.debit, NaN);
    const credit = toNumber(req.body.credit, NaN);

    if (!ENTRY_TYPES.includes(type)) { res.status(400).json({ error: 'Invalid entry type.' }); return; }
    if (!String(description || '').trim()) { res.status(400).json({ error: 'Description is required.' }); return; }
    if (!PAYMENT_MODES.includes(payment_mode)) { res.status(400).json({ error: 'Invalid payment mode.' }); return; }
    const d = Number.isFinite(debit) ? debit : 0;
    const c = Number.isFinite(credit) ? credit : 0;
    if (d < 0 || c < 0) { res.status(400).json({ error: 'Amounts cannot be negative.' }); return; }
    if (d === 0 && c === 0) { res.status(400).json({ error: 'Enter a debit or credit amount.' }); return; }

    const date = req.body.date ? new Date(req.body.date) : new Date();
    if (Number.isNaN(date.getTime())) { res.status(400).json({ error: 'Invalid date.' }); return; }

    const entry = await Account.create({
      date,
      type,
      category: String(category || 'general'),
      description: String(description).trim(),
      debit: d,
      credit: c,
      payment_mode,
      reference_type: 'manual',
      customer_name: String(customer_name).trim(),
      notes: String(notes).trim(),
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
    });
    res.status(201).json({ entry });
  } catch (error) {
    console.error('Accounting create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/accounting/:id
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const entry = await Account.findById(req.params.id);
    if (!entry) { res.status(404).json({ error: 'Entry not found.' }); return; }
    if (entry.reference_type === 'invoice') {
      res.status(400).json({ error: 'Entries created by invoices cannot be deleted.' });
      return;
    }
    await entry.deleteOne();
    res.json({ message: 'Entry deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
