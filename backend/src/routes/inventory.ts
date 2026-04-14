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

// POST /api/inventory
router.post('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { item_code, category, item_name, purity, gross_weight, net_weight, metal_rate } = req.body;
    if (!item_code || !category || !item_name || !purity || gross_weight === undefined || net_weight === undefined || metal_rate === undefined) {
      res.status(400).json({ error: 'Item Code, Category, Item Name, Purity, Gross Weight, Net Weight, and Metal Rate are mandatory.' });
      return;
    }

    const data = { ...req.body, added_by: req.user!.id };
    // Auto-generate barcode from item_code if not provided
    if (!data.barcode) data.barcode = data.item_code;

    const item = await Inventory.create(data);

    // Log activity
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name,
      action: 'inventory_add', entity_type: 'inventory', entity_id: item._id,
      description: `Added ${item.item_name} (${item.item_code})`,
    });

    // Emit socket event for real-time sync
    const io = req.app.get('io');
    if (io) io.emit('inventory_changed', { action: 'added', item });

    res.status(201).json({ item });
  } catch (error: any) {
    if (error.code === 11000) {
      res.status(409).json({ error: 'Item code already exists.' });
      return;
    }
    console.error('Inventory create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/inventory/:id
router.put('/:id', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { item_code, category, item_name, purity, gross_weight, net_weight, metal_rate } = req.body;
    if (!item_code || !category || !item_name || !purity || gross_weight === undefined || net_weight === undefined || metal_rate === undefined) {
      res.status(400).json({ error: 'Item Code, Category, Item Name, Purity, Gross Weight, Net Weight, and Metal Rate are mandatory.' });
      return;
    }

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
