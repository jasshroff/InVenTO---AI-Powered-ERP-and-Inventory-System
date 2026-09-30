import { Router, Response } from 'express';
import Customer from '../models/Customer';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import { nextSequence } from '../models/Counter';
import { getSettings } from '../utils/settings';
import {
  EMAIL_RE, GSTIN_RE, PAN_RE, PINCODE_RE, PHONE_RE, escapeRegex, guardObjectIdParam, normalizePhone, pick,
} from '../utils/validation';
import multer from 'multer';
import * as XLSX from 'xlsx';

const router = Router();
guardObjectIdParam(router);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const FIELDS = [
  'full_name', 'phone', 'email', 'address', 'city', 'state', 'pincode', 'gst_number', 'pan_number',
  'aadhar_number', 'date_of_birth', 'anniversary', 'notes',
] as const;

const sanitizeCustomer = (body: any, full: boolean) => {
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(pick(body, FIELDS))) data[k] = String(v ?? '').trim();
  const errors: string[] = [];

  if (data.phone !== undefined) data.phone = normalizePhone(data.phone);
  if (data.gst_number) data.gst_number = data.gst_number.toUpperCase();
  if (data.pan_number) data.pan_number = data.pan_number.toUpperCase();
  if (data.aadhar_number) data.aadhar_number = data.aadhar_number.replace(/\s/g, '');

  if (full && !data.full_name) errors.push('Full name is required.');
  if (full && !data.phone) errors.push('Phone number is required.');
  if (data.full_name === '') errors.push('Full name cannot be empty.');
  if (data.phone !== undefined && data.phone !== '' && !PHONE_RE.test(data.phone)) errors.push('Phone must be a valid 10-digit mobile number.');
  if (data.phone === '' && !full) errors.push('Phone number cannot be empty.');
  if (data.email && !EMAIL_RE.test(data.email)) errors.push('Email address is not valid.');
  if (data.pincode && !PINCODE_RE.test(data.pincode)) errors.push('Pincode must be 6 digits.');
  if (data.gst_number && !GSTIN_RE.test(data.gst_number)) errors.push('Customer GSTIN is not valid.');
  if (data.pan_number && !PAN_RE.test(data.pan_number)) errors.push('PAN must look like ABCDE1234F.');
  if (data.aadhar_number && !/^\d{12}$/.test(data.aadhar_number)) errors.push('Aadhaar must be 12 digits.');
  return { data, errors };
};

const generateCustomerCode = async (): Promise<string> => {
  const settings = await getSettings();
  const prefix = settings.customer_code_prefix || 'CUST';
  const seq = await nextSequence(`customer:${prefix}`);
  return `${prefix}-${String(seq).padStart(5, '0')}`;
};

/** Create with a fresh code, skipping codes already taken (e.g. by imports). */
const createWithCode = async (data: Record<string, any>) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await Customer.create({ ...data, customer_code: await generateCustomerCode() });
    } catch (err: any) {
      if (err.code !== 11000 || !err.keyPattern?.customer_code) throw err;
    }
  }
  throw new Error('Could not allocate a customer code');
};

// GET /api/customers — List all customers
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, page = '1', limit = '50' } = req.query;
    const filter: any = { is_active: true };

    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ full_name: re }, { phone: re }, { customer_code: re }, { email: re }, { city: re }];
    }

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(1000, Math.max(1, parseInt(limit as string) || 50));
    const [customers, total] = await Promise.all([
      Customer.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum),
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
      const givenCode = String(row['Customer Code'] || row['customer_code'] || '').trim();
      const fullName = String(row['Full Name'] || row['full_name'] || row['Name'] || '').trim();
      const phone = normalizePhone(String(row['Phone'] || row['phone'] || ''));

      if (!fullName || !PHONE_RE.test(phone)) { skipped++; continue; }

      const existing = await Customer.findOne({
        is_active: true,
        $or: [{ phone }, ...(givenCode ? [{ customer_code: givenCode }] : [])],
      });
      if (existing) { skipped++; continue; }

      const record = {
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
      };
      if (givenCode && !(await Customer.exists({ customer_code: givenCode }))) {
        await Customer.create({ ...record, customer_code: givenCode });
      } else {
        await createWithCode(record);
      }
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
    const { data, errors } = sanitizeCustomer(req.body, true);
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    const duplicate = await Customer.findOne({ phone: data.phone, is_active: true });
    if (duplicate) {
      res.status(409).json({ error: `${duplicate.full_name} (${duplicate.customer_code}) already uses this phone number.` });
      return;
    }

    const customer = await createWithCode(data);
    res.status(201).json({ customer });
  } catch (error: any) {
    console.error('Customer create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/customers/:id
router.put('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { data, errors } = sanitizeCustomer(req.body, false);
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    if (data.phone) {
      const duplicate = await Customer.findOne({ phone: data.phone, is_active: true, _id: { $ne: req.params.id } });
      if (duplicate) {
        res.status(409).json({ error: `${duplicate.full_name} (${duplicate.customer_code}) already uses this phone number.` });
        return;
      }
    }

    const customer = await Customer.findByIdAndUpdate(req.params.id, data, { new: true });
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