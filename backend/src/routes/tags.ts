import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Tag from '../models/Tag';
import Inventory from '../models/Inventory';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { rateFor, priceItem } from '../utils/pricing';
import { guardObjectIdParam } from '../utils/validation';

const router = Router();
guardObjectIdParam(router);

/**
 * Tags show an indicative price at today's rate including GST — priced exactly like the bill
 * (wastage/VA, making, stones) from the live stock record, so an edited piece never prints stale details.
 */
const withPrices = async (tags: any[]) => {
  const settings = await getSettings();
  const gst = (settings.gst_rate ?? 3) / 100;
  const items = await Inventory.find({ _id: { $in: tags.map(t => t.inventory_id) } });
  const byId = new Map(items.map(i => [String(i._id), i]));
  return tags.map(doc => {
    const tag = doc.toJSON();
    const item: any = byId.get(String(tag.inventory_id));
    const live = item ? {
      item_code: item.item_code, item_name: item.item_name, category: item.category, purity: item.purity, huid: item.huid,
      gross_weight: item.gross_weight, net_weight: item.net_weight, stone_weight: item.stone_weight || 0, stone_value: item.stone_value || 0,
      making_charge: item.making_charge, making_charge_type: item.making_charge_type, wastage_pct: item.wastage_pct || 0,
    } : { stone_weight: 0, wastage_pct: 0 };
    const merged = { ...tag, ...live };
    const rate = rateFor(settings.metal_rates, merged.category, merged.purity);
    const pre = rate ? priceItem(merged, rate).item_total : 0;
    return { ...merged, metal_rate: rate, selling_price: Math.round(pre * (1 + gst)) };
  });
};

// GET /api/tags
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { printed } = req.query;
    const filter: any = {};
    if (printed !== undefined) filter.printed = printed === 'true';

    // Hide tags for items that have since been sold or deleted
    const activeIds = await Inventory.find({ is_active: true, is_sold: false }).distinct('_id');
    filter.inventory_id = { $in: activeIds };

    const tags = await Tag.find(filter).sort({ createdAt: -1 });
    res.json({ tags: await withPrices(tags) });
  } catch (error) {
    console.error('Tag list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/tags/generate — Generate tags for inventory items
router.post('/generate', authenticate, allow('tags_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { inventory_ids } = req.body;
    if (!Array.isArray(inventory_ids) || inventory_ids.length === 0) {
      res.status(400).json({ error: 'No items selected.' });
      return;
    }
    const ids = inventory_ids.filter((id: string) => mongoose.isValidObjectId(id));

    const settings = await getSettings();
    const prefix = settings.tag_prefix || 'TAG';
    const created: any[] = [];
    let skipped = 0;

    for (const id of ids) {
      const item = await Inventory.findOne({ _id: id, is_active: true, is_sold: false });
      if (!item) { skipped++; continue; }
      if (await Tag.exists({ inventory_id: item._id })) { skipped++; continue; }

      const seq = await nextSequence(`tag:${prefix}`);
      const tag = await Tag.create({
        tag_number: `${prefix}-${item.category.slice(0, 2).toUpperCase()}-${String(seq).padStart(6, '0')}`,
        inventory_id: item._id,
        item_code: item.item_code,
        item_name: item.item_name,
        category: item.category,
        purity: item.purity,
        gross_weight: item.gross_weight,
        net_weight: item.net_weight,
        huid: item.huid,
        making_charge: item.making_charge,
        making_charge_type: item.making_charge_type,
        stone_value: item.stone_value,
        barcode_data: item.barcode || item.item_code,
      });
      created.push(tag);

      if (!item.barcode) {
        item.barcode = item.item_code;
        await item.save();
      }
    }

    res.status(201).json({
      tags: await withPrices(created),
      message: `Generated ${created.length} tag${created.length === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} (already tagged or unavailable)` : ''}.`,
    });
  } catch (error) {
    console.error('Tag generate error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/tags/print — Mark several tags printed
router.put('/print', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter((id: string) => mongoose.isValidObjectId(id));
    const result = await Tag.updateMany({ _id: { $in: ids } }, { printed: true });
    res.json({ updated: result.modifiedCount });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/tags/:id/print — Mark one tag printed
router.put('/:id/print', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tag = await Tag.findByIdAndUpdate(req.params.id, { printed: true }, { new: true });
    if (!tag) { res.status(404).json({ error: 'Tag not found.' }); return; }
    res.json({ tag });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/tags/:id
router.delete('/:id', authenticate, allow('tags_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tag = await Tag.findByIdAndDelete(req.params.id);
    if (!tag) { res.status(404).json({ error: 'Tag not found.' }); return; }
    res.json({ message: 'Tag deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
