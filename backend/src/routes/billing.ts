import { Router, Response } from 'express';
import Invoice from '../models/Invoice';
import Inventory from '../models/Inventory';
import Customer from '../models/Customer';
import Account from '../models/Account';
import Activity from '../models/Activity';
import { AuthRequest, authenticate } from '../middleware/auth';

const router = Router();

// Helper to generate invoice number
const generateInvoiceNumber = async (type: string): Promise<string> => {
  const prefix = type === 'approval' ? 'APR' : 'SGVJ';
  const today = new Date();
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dateStr = `${dd}${mm}`;

  const todayStart = new Date(today.setHours(0, 0, 0, 0));
  const todayEnd = new Date(today.setHours(23, 59, 59, 999));

  const count = await Invoice.countDocuments({
    createdAt: { $gte: todayStart, $lte: todayEnd },
    billing_type: type,
  });

  return `${prefix}/${dateStr}/${String(count + 1).padStart(4, '0')}`;
};

// GET /api/billing — List invoices
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, billing_type, payment_status, page = '1', limit = '50' } = req.query;
    const filter: any = {};

    if (billing_type) filter.billing_type = billing_type;
    if (payment_status) filter.payment_status = payment_status;
    if (search) {
      filter.$or = [
        { invoice_number: { $regex: search, $options: 'i' } },
        { customer_name: { $regex: search, $options: 'i' } },
      ];
    }

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [invoices, total] = await Promise.all([
      Invoice.find(filter).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit as string)),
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

// POST /api/billing — Create invoice
router.post('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { customer_id, items, discount = 0, payment_mode = 'cash', billing_type = 'sale', notes = '' } = req.body;

    if (!items || items.length === 0) {
      res.status(400).json({ error: 'At least one item is required.' });
      return;
    }

    // Get customer details
    let customerData: any = { customer_name: 'Walk-in Customer' };
    if (customer_id) {
      const customer = await Customer.findById(customer_id);
      if (customer) {
        customerData = {
          customer_id: customer._id,
          customer_name: customer.full_name,
          customer_phone: customer.phone,
          customer_address: customer.address,
          customer_city: customer.city,
          customer_state: customer.state,
          customer_pincode: customer.pincode,
          customer_gst: customer.gst_number,
        };
      }
    }

    // Calculate totals
    const goldItems = items.filter((i: any) => i.category === 'gold' || i.category === 'diamond');
    const silverItems = items.filter((i: any) => i.category === 'silver');
    const goldSubtotal = goldItems.reduce((sum: number, i: any) => sum + (i.item_total || 0), 0);
    const silverSubtotal = silverItems.reduce((sum: number, i: any) => sum + (i.item_total || 0), 0);
    const subtotal = items.reduce((sum: number, i: any) => sum + (i.item_total || 0), 0);

    // GST Calculation (3% total = 1.5% CGST + 1.5% SGST)
    const taxable = subtotal - discount;
    const cgstRate = 1.5;
    const sgstRate = 1.5;
    const cgstAmount = parseFloat((taxable * cgstRate / 100).toFixed(2));
    const sgstAmount = parseFloat((taxable * sgstRate / 100).toFixed(2));
    const totalTax = cgstAmount + sgstAmount;

    // Round off to nearest rupee
    const exactTotal = taxable + totalTax;
    const grandTotal = Math.round(exactTotal);
    const roundOff = parseFloat((grandTotal - exactTotal).toFixed(2));

    const invoiceNumber = await generateInvoiceNumber(billing_type);

    const paymentStatus = billing_type === 'approval' ? 'approval' : 'paid';

    const invoice = await Invoice.create({
      invoice_number: invoiceNumber,
      billing_type,
      ...customerData,
      items,
      gold_subtotal: goldSubtotal,
      silver_subtotal: silverSubtotal,
      subtotal,
      discount,
      taxable_amount: taxable,
      cgst_rate: cgstRate,
      cgst_amount: cgstAmount,
      sgst_rate: sgstRate,
      sgst_amount: sgstAmount,
      total_tax: totalTax,
      round_off: roundOff,
      grand_total: grandTotal,
      amount_paid: paymentStatus === 'paid' ? grandTotal : 0,
      payment_mode,
      payment_status: paymentStatus,
      approval_status: billing_type === 'approval' ? 'pending' : 'converted',
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
      notes,
    });

    // If sale invoice, mark items as sold and create accounting entry
    if (billing_type === 'sale') {
      for (const item of items) {
        if (item.inventory_id) {
          await Inventory.findByIdAndUpdate(item.inventory_id, {
            is_sold: true,
            sold_date: new Date(),
            sold_invoice: invoice._id,
          });
        }
      }

      // Create accounting entry
      await Account.create({
        date: new Date(),
        type: 'sale',
        category: 'jewellery_sale',
        description: `Sale Invoice ${invoiceNumber} — ${customerData.customer_name}`,
        credit: grandTotal,
        payment_mode,
        reference_type: 'invoice',
        reference_id: invoice._id,
        customer_id: customer_id || undefined,
        customer_name: customerData.customer_name,
        created_by: req.user!.id,
        created_by_name: req.user!.full_name,
      });

      // Update customer total purchases
      if (customer_id) {
        await Customer.findByIdAndUpdate(customer_id, {
          $inc: { total_purchases: grandTotal, loyalty_points: Math.floor(grandTotal / 1000) },
        });
      }
    }

    // Log activity
    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: billing_type === 'approval' ? 'approval_create' : 'invoice_create',
      entity_type: 'invoice',
      entity_id: invoice._id,
      description: `Created ${billing_type} ${invoiceNumber} — ₹${grandTotal.toLocaleString('en-IN')}`,
    });

    // Emit socket event
    const io = req.app.get('io');
    if (io) io.emit('invoice_created', { invoice });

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
    if (invoice.billing_type !== 'approval') {
      res.status(400).json({ error: 'Only approval invoices can be converted.' });
      return;
    }

    invoice.billing_type = 'sale';
    invoice.payment_status = 'paid';
    invoice.approval_status = 'converted';
    invoice.amount_paid = invoice.grand_total;
    invoice.payment_mode = req.body.payment_mode || 'cash';
    await invoice.save();

    // Mark items as sold
    for (const item of invoice.items) {
      if (item.inventory_id) {
        await Inventory.findByIdAndUpdate(item.inventory_id, {
          is_sold: true, sold_date: new Date(), sold_invoice: invoice._id,
        });
      }
    }

    // Create accounting entry
    await Account.create({
      date: new Date(),
      type: 'sale',
      category: 'jewellery_sale',
      description: `Converted approval ${invoice.invoice_number} to sale`,
      credit: invoice.grand_total,
      payment_mode: invoice.payment_mode,
      reference_type: 'invoice',
      reference_id: invoice._id,
      customer_id: invoice.customer_id,
      customer_name: invoice.customer_name,
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
    });

    const io = req.app.get('io');
    if (io) io.emit('invoice_updated', { invoice });

    res.json({ invoice, message: 'Approval converted to sale successfully.' });
  } catch (error) {
    console.error('Convert error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/billing/:id/return — Return approval items
router.put('/:id/return', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found.' }); return; }
    if (invoice.billing_type !== 'approval') {
      res.status(400).json({ error: 'Only approval invoices can be returned.' });
      return;
    }

    invoice.approval_status = 'returned';
    invoice.approval_return_date = new Date();
    invoice.payment_status = 'unpaid';
    await invoice.save();

    const io = req.app.get('io');
    if (io) io.emit('invoice_updated', { invoice });

    res.json({ invoice, message: 'Approval items returned.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
