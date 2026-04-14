import { Router, Response } from 'express';
import Inventory from '../models/Inventory';
import Activity from '../models/Activity';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import bwipjs from 'bwip-js';

const router = Router();

// GET /api/inventory — List all inventory items
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { category, search, is_sold, page = '1', limit = '50' } = req.query;
    const filter: any = { is_active: true };

    if (category) filter.category = category;
    if (is_sold !== undefined) filter.is_sold = is_sold === 'true';
    if (search) {
      filter.$or = [
        { item_name: { $regex: search, $options: 'i' } },
        { item_code: { $regex: search, $options: 'i' } },
        { huid: { $regex: search, $options: 'i' } },
      ];
    }

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [items, total] = await Promise.all([
      Inventory.find(filter).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit as string)),
      Inventory.countDocuments(filter),
    ]);

    res.json({ items, total, page: parseInt(page as string), limit: parseInt(limit as string) });
  } catch (error) {
    console.error('Inventory list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/inventory/alerts/active
router.get('/alerts/active', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const alerts = await Inventory.find({
      is_active: true,
      is_sold: false,
      $expr: { $lte: ['$quantity', '$min_stock_level'] },
    }).sort({ createdAt: -1 }).limit(50);

    res.json({
      alerts: alerts.map(a => ({
        id: a._id, item_code: a.item_code, item_name: a.item_name,
        category: a.category, current_stock: a.quantity, min_stock_level: a.min_stock_level,
        alert_type: a.quantity === 0 ? 'out_of_stock' : 'low_stock',
      })),
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/inventory/:id
router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findById(req.params.id);
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    res.json({ item });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/inventory/:id/barcode — Generate barcode image
router.get('/:id/barcode', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findById(req.params.id);
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }

    const barcodeData = item.barcode || item.item_code;
    const png = await bwipjs.toBuffer({
      bcid: 'code128',
      text: barcodeData,
      scale: 3,
      height: 10,
      includetext: true,
      textxalign: 'center',
    });

    res.set('Content-Type', 'image/png');
    res.send(png);
  } catch (error) {
    console.error('Barcode generation error:', error);
    res.status(500).json({ error: 'Failed to generate barcode.' });
  }
});

// Helper to generate unique item code: SGV + CategoryPrefix + Month + 5-digit Serial
const generateItemCode = async (category: string): Promise<string> => {
  const month = String(new Date().getMonth() + 1).padStart(2, '0');
  const catPrefix = category.toLowerCase().substring(0, 2).toUpperCase();
  const prefix = `SGV${catPrefix}${month}`;
  
  const lastItem = await Inventory.findOne({ item_code: new RegExp(`^${prefix}`) }).sort({ item_code: -1 });
  
  let seq = 1;
  if (lastItem) {
    const match = lastItem.item_code.match(/(\d{5})$/);
    if (match) seq = parseInt(match[1]) + 1;
  }
  
  return `${prefix}${String(seq).padStart(5, '0')}`;
};

// POST /api/inventory — Create Item (MERGED & FIXED)
router.post('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = { ...req.body, added_by: req.user!.id };

    // Auto-generate item_code if missing, empty, or set to placeholder
    if (!data.item_code || data.item_code === 'AUTO-GENERATE' || data.item_code.trim() === '') {
      data.item_code = await generateItemCode(data.category);
    }
    
    // Ensure barcode matches the unique item code if not manually provided
    if (!data.barcode) {
      data.barcode = data.item_code;
    }

    const item = await Inventory.create(data);

    // Log activity
    await Activity.create({
      user_id: req.user!.id, 
      user_name: req.user!.full_name,
      action: 'inventory_add', 
      entity_type: 'inventory', 
      entity_id: item._id,
      description: `Stock In: ${item.item_name} (${item.item_code})`,
    });

    // Emit socket event for real-time sync
    const io = req.app.get('io');
    if (io) io.emit('inventory_changed', { action: 'added', item });

    res.status(201).json({ item });
  } catch (error: any) {
    // Safely catch Duplicate Key error from MongoDB
    if (error.code === 11000) {
      res.status(409).json({ error: 'Item code already exists. Please try again.' });
      return;
    }
    console.error('Inventory create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/inventory/:id
router.put('/:id', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }

    const io = req.app.get('io');
    if (io) io.emit('inventory_changed', { action: 'updated', item });

    res.json({ item });
  } catch (error) {
    console.error('Inventory update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/inventory/:id (soft delete)
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findByIdAndUpdate(req.params.id, { is_active: false }, { new: true });
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    res.json({ message: 'Item deleted successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;