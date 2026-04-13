import { Router, Response } from 'express';
import Customer from '../models/Customer';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import multer from 'multer';
import * as XLSX from 'xlsx';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

// GET /api/customers — List all customers
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, page = '1', limit = '50' } = req.query;
    const filter: any = { is_active: true };

    if (search) {
      filter.$or = [
        { full_name: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { customer_code: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ];
    }

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [customers, total] = await Promise.all([
      Customer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit as string)),
      Customer.countDocuments(filter),
    ]);

    res.json({ customers, total });
  } catch (error) {
    console.error('Customer list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/customers/export — Export all customers as Excel
router.get('/export', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const customers = await Customer.find({ is_active: true }).lean();
    const data = customers.map(c => ({
      'Customer Code': c.customer_code,
      'Full Name': c.full_name,
      'Phone': c.phone,
      'Email': c.email,
      'Address': c.address,
      'City': c.city,
      'State': c.state,
      'Pincode': c.pincode,
      'GST Number': c.gst_number,
      'PAN Number': c.pan_number,
      'Aadhar': c.aadhar_number,
      'Date of Birth': c.date_of_birth,
      'Anniversary': c.anniversary,
      'Total Purchases': c.total_purchases,
      'Loyalty Points': c.loyalty_points,
      'Notes': c.notes,
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, 'Customers');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename=InVenTO_Customers_${new Date().toISOString().slice(0, 10)}.xlsx`,
    });
    res.send(buffer);
  } catch (error) {
    console.error('Export error:', error);
    res.status(500).json({ error: 'Failed to export customers.' });
  }
});

// POST /api/customers/import — Import customers from Excel
router.post('/import', authenticate, authorize('admin', 'manager'), upload.single('file'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.file) { res.status(400).json({ error: 'No file uploaded.' }); return; }

    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows: any[] = XLSX.utils.sheet_to_json(ws);

    let imported = 0;
    let skipped = 0;

    for (const row of rows) {
      const customerCode = row['Customer Code'] || row['customer_code'] || `CUST-${Date.now()}-${imported}`;
      const fullName = row['Full Name'] || row['full_name'] || row['Name'] || '';
      const phone = String(row['Phone'] || row['phone'] || '');

      if (!fullName || !phone) { skipped++; continue; }

      const existing = await Customer.findOne({ $or: [{ customer_code: customerCode }, { phone }] });
      if (existing) { skipped++; continue; }

      await Customer.create({
        customer_code: customerCode,
        full_name: fullName,
        phone,
        email: row['Email'] || row['email'] || '',
        address: row['Address'] || row['address'] || '',
        city: row['City'] || row['city'] || '',
        state: row['State'] || row['state'] || '',
        pincode: String(row['Pincode'] || row['pincode'] || ''),
        gst_number: row['GST Number'] || row['gst_number'] || '',
        pan_number: row['PAN Number'] || row['pan_number'] || '',
        aadhar_number: String(row['Aadhar'] || row['aadhar_number'] || ''),
        date_of_birth: row['Date of Birth'] || row['date_of_birth'] || '',
        anniversary: row['Anniversary'] || row['anniversary'] || '',
        notes: row['Notes'] || row['notes'] || '',
      });
      imported++;
    }

    res.json({ message: `Imported ${imported} customers, skipped ${skipped} (duplicates or missing data).`, imported, skipped });
  } catch (error) {
    console.error('Import error:', error);
    res.status(500).json({ error: 'Failed to import customers.' });
  }
});

// GET /api/customers/:id
router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) { res.status(404).json({ error: 'Customer not found.' }); return; }
    res.json({ customer });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/customers
router.post('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { customer_code, full_name, phone } = req.body;
    if (!customer_code || !full_name || !phone) {
      res.status(400).json({ error: 'Customer code, Full name, and Phone are mandatory.' });
      return;
    }
    const customer = await Customer.create(req.body);
    res.status(201).json({ customer });
  } catch (error: any) {
    if (error.code === 11000) {
      res.status(409).json({ error: 'Customer code already exists.' });
      return;
    }
    console.error('Customer create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/customers/:id
router.put('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { customer_code, full_name, phone } = req.body;
    if (!customer_code || !full_name || !phone) {
      res.status(400).json({ error: 'Customer code, Full name, and Phone are mandatory.' });
      return;
    }
    const customer = await Customer.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!customer) { res.status(404).json({ error: 'Customer not found.' }); return; }
    res.json({ customer });
  } catch (error) {
    console.error('Customer update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/customers/:id (soft delete)
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const customer = await Customer.findByIdAndUpdate(req.params.id, { is_active: false }, { new: true });
    if (!customer) { res.status(404).json({ error: 'Customer not found.' }); return; }
    res.json({ message: 'Customer deleted successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
