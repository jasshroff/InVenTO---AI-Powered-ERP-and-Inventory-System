import { Router, Response } from 'express';
import Account from '../models/Account';
import Invoice from '../models/Invoice';

import { AuthRequest, authenticate, authorize } from '../middleware/auth';

const router = Router();

// GET /api/accounting — List ledger entries
router.get('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { type, start_date, end_date, page = '1', limit = '50' } = req.query;
    const filter: any = {};

    if (type) filter.type = type;
    if (start_date || end_date) {
      filter.date = {};
      if (start_date) filter.date.$gte = new Date(start_date as string);
      if (end_date) filter.date.$lte = new Date(end_date as string);
    }

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [entries, total] = await Promise.all([
      Account.find(filter).sort({ date: -1, createdAt: -1 }).skip(skip).limit(parseInt(limit as string)),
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

    if (start_date || end_date) {
      filter.date = {};
      if (start_date) filter.date.$gte = new Date(start_date as string);
      if (end_date) filter.date.$lte = new Date(end_date as string);
    }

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

    if (start_date || end_date) {
      filter.date = {};
      if (start_date) filter.date.$gte = new Date(start_date as string);
      if (end_date) filter.date.$lte = new Date(end_date as string);
    }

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
            month: { $dateToString: { format: '%Y-%m', date: '$date' } },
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
    const entry = await Account.create({
      ...req.body,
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
    const entry = await Account.findByIdAndDelete(req.params.id);
    if (!entry) { res.status(404).json({ error: 'Entry not found.' }); return; }
    res.json({ message: 'Entry deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
