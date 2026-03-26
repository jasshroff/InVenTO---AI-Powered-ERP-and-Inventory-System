import { Router, Response } from 'express';
import Tag from '../models/Tag';
import Inventory from '../models/Inventory';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import { v4 as uuidv4 } from 'uuid';

const router = Router();

// GET /api/tags
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { printed } = req.query;
    const filter: any = {};
    if (printed !== undefined) filter.printed = printed === 'true';

    const tags = await Tag.find(filter).sort({ createdAt: -1 });
    res.json({ tags });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/tags/generate — Generate tags for inventory items
router.post('/generate', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { inventory_ids } = req.body;
    if (!inventory_ids || inventory_ids.length === 0) {
      res.status(400).json({ error: 'No items selected.' });
      return;
    }

    const tags: any[] = [];
    for (const id of inventory_ids) {
      const item = await Inventory.findById(id);
      if (!item) continue;

      // Check if tag already exists
      const existing = await Tag.findOne({ inventory_id: item._id });
      if (existing) continue;

      const shortId = uuidv4().split('-').slice(0, 2).join('').toUpperCase().slice(0, 8);
      const catPrefix = item.category.toUpperCase().slice(0, 2);
      const tagNumber = `SGVJ-${catPrefix}-${shortId}`;

      const tag = await Tag.create({
        tag_number: tagNumber,
        inventory_id: item._id,
        item_code: item.item_code,
        item_name: item.item_name,
        category: item.category,
        purity: item.purity,
        gross_weight: item.gross_weight,
        net_weight: item.net_weight,
        huid: item.huid,
        metal_rate: item.metal_rate,
        making_charge: item.making_charge,
        selling_price: item.selling_price || item.cost_price,
        barcode_data: item.barcode || item.item_code,
      });
      tags.push(tag);

      // Update inventory with barcode
      if (!item.barcode) {
        item.barcode = item.item_code;
        await item.save();
      }
    }

    res.status(201).json({ tags, message: `Generated ${tags.length} tags.` });
  } catch (error) {
    console.error('Tag generate error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/tags/:id/print — Mark tag as printed
router.put('/:id/print', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tag = await Tag.findByIdAndUpdate(req.params.id, { printed: true }, { new: true });
    if (!tag) { res.status(404).json({ error: 'Tag not found.' }); return; }
    res.json({ tag });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
