import { Router, Response } from 'express';
import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import Activity from '../models/Activity';
import { AuthRequest, authenticate } from '../middleware/auth';

const router = Router();

// GET /api/dashboard/stats
router.get('/stats', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    const [
      totalInventory, availableInventory, totalCustomers,
      totalInvoices, todayInvoices,
      goldStock, silverStock,
      revenueAgg, todayRevenueAgg, monthRevenueAgg,
      recentActivity, pendingAlerts,
    ] = await Promise.all([
      Inventory.countDocuments({ is_active: true }),
      Inventory.countDocuments({ is_active: true, is_sold: false }),
      Customer.countDocuments({ is_active: true }),
      Invoice.countDocuments({ billing_type: 'sale' }),
      Invoice.countDocuments({ billing_type: 'sale', createdAt: { $gte: today, $lt: tomorrow } }),
      Inventory.aggregate([
        { $match: { category: 'gold', is_active: true, is_sold: false } },
        { $group: { _id: null, count: { $sum: 1 }, weight: { $sum: '$net_weight' } } },
      ]),
      Inventory.aggregate([
        { $match: { category: 'silver', is_active: true, is_sold: false } },
        { $group: { _id: null, count: { $sum: 1 }, weight: { $sum: '$net_weight' } } },
      ]),
      Invoice.aggregate([
        { $match: { billing_type: 'sale', payment_status: 'paid' } },
        { $group: { _id: null, total: { $sum: '$grand_total' } } },
      ]),
      Invoice.aggregate([
        { $match: { billing_type: 'sale', payment_status: 'paid', createdAt: { $gte: today, $lt: tomorrow } } },
        { $group: { _id: null, total: { $sum: '$grand_total' } } },
      ]),
      Invoice.aggregate([
        { $match: { billing_type: 'sale', payment_status: 'paid', createdAt: { $gte: firstOfMonth } } },
        { $group: { _id: null, total: { $sum: '$grand_total' } } },
      ]),
      Activity.find().sort({ createdAt: -1 }).limit(10),
      Inventory.countDocuments({
        is_active: true,
        is_sold: false,
        $expr: { $lte: ['$quantity', '$min_stock_level'] },
      }),
    ]);

    const stats = {
      inventory: { total: totalInventory, available: availableInventory },
      customers: { total: totalCustomers },
      invoices: { total: totalInvoices, today: todayInvoices },
      revenue: {
        total: revenueAgg[0]?.total || 0,
        today: todayRevenueAgg[0]?.total || 0,
        this_month: monthRevenueAgg[0]?.total || 0,
      },
      gold_stock: { count: goldStock[0]?.count || 0, weight: goldStock[0]?.weight || 0 },
      silver_stock: { count: silverStock[0]?.count || 0, weight: silverStock[0]?.weight || 0 },
      pending_alerts: pendingAlerts,
    };

    res.json({ stats, recent_activity: recentActivity });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/dashboard/monthly-sales
router.get('/monthly-sales', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const monthlySales = await Invoice.aggregate([
      { $match: { billing_type: 'sale', payment_status: 'paid' } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$invoice_date' } },
          total_revenue: { $sum: '$grand_total' },
          gold_revenue: { $sum: '$gold_subtotal' },
          silver_revenue: { $sum: '$silver_subtotal' },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: 12 },
      {
        $project: {
          month: '$_id',
          total_revenue: 1,
          gold_revenue: 1,
          silver_revenue: 1,
          count: 1,
          _id: 0,
        },
      },
    ]);

    res.json({ monthly_sales: monthlySales });
  } catch (error) {
    console.error('Monthly sales error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
