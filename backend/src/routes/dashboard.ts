import { Router, Response } from 'express';
import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import Activity from '../models/Activity';
import { AuthRequest, authenticate } from '../middleware/auth';
import { TIMEZONE } from '../utils/validation';

const router = Router();

const stockBy = (category: string) => Inventory.aggregate([
  { $match: { category, is_active: true, is_sold: false } },
  { $group: { _id: null, count: { $sum: '$quantity' }, weight: { $sum: { $multiply: ['$net_weight', '$quantity'] } } } },
]);

const revenueSince = (from?: Date, to?: Date) => {
  const match: any = { billing_type: 'sale', payment_status: 'paid' };
  if (from || to) {
    match.invoice_date = {};
    if (from) match.invoice_date.$gte = from;
    if (to) match.invoice_date.$lt = to;
  }
  return Invoice.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$grand_total' } } }]);
};

// GET /api/dashboard/stats
router.get('/stats', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    const [
      totalInventory, availableInventory, onApproval, totalCustomers,
      totalInvoices, todayInvoices, pendingApprovals,
      goldStock, silverStock, diamondStock, platinumStock,
      revenueAgg, todayRevenueAgg, monthRevenueAgg,
      recentActivity, pendingAlerts,
    ] = await Promise.all([
      Inventory.countDocuments({ is_active: true }),
      Inventory.countDocuments({ is_active: true, is_sold: false, on_approval: { $ne: true } }),
      Inventory.countDocuments({ is_active: true, on_approval: true }),
      Customer.countDocuments({ is_active: true }),
      Invoice.countDocuments({ billing_type: 'sale' }),
      Invoice.countDocuments({ billing_type: 'sale', invoice_date: { $gte: today, $lt: tomorrow } }),
      Invoice.countDocuments({ billing_type: 'approval', approval_status: 'pending' }),
      stockBy('gold'), stockBy('silver'), stockBy('diamond'), stockBy('platinum'),
      revenueSince(),
      revenueSince(today, tomorrow),
      revenueSince(firstOfMonth),
      Activity.find().sort({ createdAt: -1 }).limit(10),
      Inventory.countDocuments({
        is_active: true,
        is_sold: false,
        $expr: { $lt: ['$quantity', '$min_stock_level'] },
      }),
    ]);

    const stock = (agg: any[]) => ({ count: agg[0]?.count || 0, weight: Math.round((agg[0]?.weight || 0) * 1000) / 1000 });

    res.json({
      stats: {
        inventory: { total: totalInventory, available: availableInventory, on_approval: onApproval },
        customers: { total: totalCustomers },
        invoices: { total: totalInvoices, today: todayInvoices, pending_approvals: pendingApprovals },
        revenue: {
          total: revenueAgg[0]?.total || 0,
          today: todayRevenueAgg[0]?.total || 0,
          this_month: monthRevenueAgg[0]?.total || 0,
        },
        gold_stock: stock(goldStock),
        silver_stock: stock(silverStock),
        diamond_stock: stock(diamondStock),
        platinum_stock: stock(platinumStock),
        pending_alerts: pendingAlerts,
      },
      recent_activity: recentActivity,
    });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/dashboard/monthly-sales — last 12 months, oldest first
router.get('/monthly-sales', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const since = new Date();
    since.setMonth(since.getMonth() - 11, 1);
    since.setHours(0, 0, 0, 0);

    const monthlySales = await Invoice.aggregate([
      { $match: { billing_type: 'sale', payment_status: 'paid', invoice_date: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$invoice_date', timezone: TIMEZONE } },
          total_revenue: { $sum: '$grand_total' },
          gold_revenue: { $sum: '$gold_subtotal' },
          silver_revenue: { $sum: '$silver_subtotal' },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { month: '$_id', total_revenue: 1, gold_revenue: 1, silver_revenue: 1, count: 1, _id: 0 } },
    ]);

    res.json({ monthly_sales: monthlySales });
  } catch (error) {
    console.error('Monthly sales error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
