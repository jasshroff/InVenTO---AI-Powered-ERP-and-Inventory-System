import { Router, Response } from 'express';
import Inventory from '../models/Inventory';
import Tag from '../models/Tag';
import Activity from '../models/Activity';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { roleCan } from '../utils/storeConfig';
import { getSettings } from '../utils/settings';
import { rateFor, priceItem } from '../utils/pricing';
import { escapeRegex, guardObjectIdParam, pick, toNumber } from '../utils/validation';
import bwipjs from 'bwip-js';
import { broadcast } from '../utils/realtime';
import { cleanCode, findByCode, pieceState } from '../utils/scan';

const router = Router();
guardObjectIdParam(router);

const CATEGORIES = ['gold', 'silver', 'diamond', 'platinum'];
const MAKING_TYPES = ['per_gram', 'fixed', 'percentage'];
const EDITABLE_FIELDS = [
  'barcode', 'category', 'sub_category', 'item_name', 'description', 'huid', 'purity',
  'gross_weight', 'net_weight', 'stone_weight', 'stone_value', 'wastage_pct', 'making_charge_type', 'making_charge',
  'cost_price', 'quantity', 'min_stock_level', 'location', 'supplier', 'supplier_invoice', 'image_url',
] as const;
const NUMERIC_FIELDS = ['gross_weight', 'net_weight', 'stone_weight', 'stone_value', 'wastage_pct', 'making_charge', 'cost_price', 'quantity', 'min_stock_level'];

/** Validate an inventory payload; `full` requires every mandatory field (create). */
const sanitizeItem = (body: any, full: boolean) => {
  const data: Record<string, any> = pick(body, EDITABLE_FIELDS);
  const errors: string[] = [];

  for (const key of NUMERIC_FIELDS) {
    if (data[key] === undefined) continue;
    if (data[key] === '') { data[key] = 0; continue; }
    const n = toNumber(data[key], NaN);
    if (!Number.isFinite(n) || n < 0) errors.push(`${key.replace(/_/g, ' ')} must be a positive number.`);
    else data[key] = n;
  }
  for (const key of ['item_name', 'huid', 'purity', 'sub_category', 'location', 'supplier', 'description', 'barcode'] as const) {
    if (data[key] !== undefined) data[key] = String(data[key]).trim();
  }
  if (data.huid) {
    data.huid = data.huid.toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(data.huid)) errors.push('HUID must be 6 letters/digits (BIS hallmark unique ID).');
  }

  if (full) {
    if (!data.item_name) errors.push('Item name is required.');
    if (!data.category) errors.push('Category is required.');
    if (!data.purity) errors.push('Purity is required.');
    if (!(data.gross_weight > 0)) errors.push('Gross weight must be greater than 0.');
    if (!(data.net_weight > 0)) errors.push('Net weight must be greater than 0.');
  }
  if (data.category !== undefined && !CATEGORIES.includes(data.category)) errors.push('Invalid category.');
  if (data.making_charge_type !== undefined && !MAKING_TYPES.includes(data.making_charge_type)) errors.push('Invalid making charge type.');
  if (data.quantity !== undefined && !Number.isInteger(data.quantity)) errors.push('Quantity must be a whole number.');
  if (data.wastage_pct !== undefined && data.wastage_pct > 50) errors.push('Wastage / VA above 50% looks wrong.');
  if (data.gross_weight !== undefined && data.net_weight !== undefined && data.net_weight > data.gross_weight) {
    errors.push('Net weight cannot exceed gross weight.');
  }
  return { data, errors };
};

/** Attach the live estimated price (today's rate, pre-GST); purchase cost is hidden from counter staff. */
const withEstimates = async (items: any[], req?: AuthRequest) => {
  const settings = await getSettings();
  const hideCost = !roleCan(settings, req?.user?.role, 'view_cost');
  return items.map(doc => {
    const item = typeof doc.toJSON === 'function' ? doc.toJSON() : doc;
    if (hideCost) delete item.cost_price;
    const rate = rateFor(settings.metal_rates, item.category, item.purity);
    return { ...item, current_rate: rate, estimated_price: rate ? priceItem(item, rate).item_total : 0 };
  });
};

// GET /api/inventory — List inventory items
router.get('/', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { category, search, status, is_sold, page = '1', limit = '100' } = req.query;
    const filter: any = { is_active: true };

    if (category && category !== 'all') filter.category = category;
    if (is_sold !== undefined) filter.is_sold = is_sold === 'true';
    // "available" = can be billed right now
    if (status === 'available') Object.assign(filter, { is_sold: false, on_approval: { $ne: true }, quantity: { $gt: 0 } });
    if (status === 'sold') filter.is_sold = true;
    if (status === 'approval') filter.on_approval = true;
    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ item_name: re }, { item_code: re }, { huid: re }, { barcode: re }, { sub_category: re }];
    }

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit as string) || 100));
    const [items, total] = await Promise.all([
      Inventory.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum),
      Inventory.countDocuments(filter),
    ]);

    res.json({ items: await withEstimates(items, req), total, page: pageNum, limit: limitNum });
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
      $expr: { $lt: ['$quantity', '$min_stock_level'] },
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

// GET /api/inventory/lookup?code= — what a scanned barcode / item code / HUID / tag number is
router.get('/lookup', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const code = cleanCode(req.query.code);
    if (!code) { res.status(400).json({ error: 'Scan or type a code.' }); return; }
    const item = await findByCode(code);
    if (!item) { res.status(404).json({ error: `No piece found for “${code}”.`, code }); return; }
    const [withPrice] = await withEstimates([item], req);
    res.json({ item: withPrice, ...(await pieceState(item)), code });
  } catch (error) {
    console.error('Lookup error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/inventory/:id
router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findById(req.params.id);
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    const [withPrice] = await withEstimates([item], req);
    res.json({ item: withPrice });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/inventory/:id/barcode — Barcode PNG (loaded via <img>, so no auth header)
router.get('/:id/barcode', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const item = await Inventory.findById(req.params.id);
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }

    const png = await bwipjs.toBuffer({
      bcid: 'code128',
      text: item.barcode || item.item_code,
      scale: 3,
      height: 10,
      includetext: true,
      textxalign: 'center',
    });

    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(png);
  } catch (error) {
    console.error('Barcode generation error:', error);
    res.status(500).json({ error: 'Failed to generate barcode.' });
  }
});

/** Item code: <store prefix><category initials><serial>, e.g. SGVJGO000123. */
const generateItemCode = async (category: string): Promise<string> => {
  const settings = await getSettings();
  const prefix = `${settings.item_code_prefix || 'IT'}${category.slice(0, 2).toUpperCase()}`;
  const seq = await nextSequence(`item:${prefix}`);
  return `${prefix}${String(seq).padStart(6, '0')}`;
};

/** A barcode or HUID must identify one piece in stock, or scanning becomes ambiguous. */
const codeClash = async (data: { barcode?: string; huid?: string }, exceptId?: any) => {
  for (const [field, label] of [['barcode', 'barcode'], ['huid', 'HUID']] as const) {
    const value = String(data[field] || '').trim();
    if (!value) continue;
    const other = await Inventory.findOne({
      _id: { $ne: exceptId }, is_active: true, is_sold: false,
      [field]: { $regex: `^${escapeRegex(value)}$`, $options: 'i' },
    }).select('item_code item_name');
    if (other) return `${label} ${value} is already on ${other.item_name} (${other.item_code}).`;
  }
  return '';
};

// POST /api/inventory — Create item
router.post('/', authenticate, allow('inventory_edit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { data, errors } = sanitizeItem(req.body, true);
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }

    const clash = await codeClash(data);
    if (clash) { res.status(409).json({ error: clash }); return; }

    const settings = await getSettings();
    if (!settings.categories.includes(data.category)) {
      res.status(400).json({ error: `Your store is not set up for ${data.category}. Enable it in Settings.` });
      return;
    }

    let item;
    for (let attempt = 0; attempt < 5 && !item; attempt++) {
      const item_code = await generateItemCode(data.category);
      try {
        item = await Inventory.create({
          ...data,
          item_code,
          barcode: data.barcode || item_code,
          quantity: data.quantity ?? 1,
          added_by: req.user!.id,
        });
      } catch (err: any) {
        // Counter behind existing codes (e.g. imported data) — take the next number
        if (err.code !== 11000) throw err;
      }
    }
    if (!item) { res.status(409).json({ error: 'Could not allocate a unique item code. Please retry.' }); return; }

    await Activity.create({
      user_id: req.user!.id,
      user_name: req.user!.full_name,
      action: 'inventory_add',
      entity_type: 'inventory',
      entity_id: item._id,
      description: `Stock in: ${item.item_name} (${item.item_code})`,
    });

    broadcast(req, 'inventory_changed', { action: 'added', item_code: item.item_code, item_name: item.item_name });

    res.status(201).json({ item });
  } catch (error: any) {
    console.error('Inventory create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// PUT /api/inventory/:id
router.put('/:id', authenticate, allow('inventory_edit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const existing = await Inventory.findById(req.params.id);
    if (!existing || !existing.is_active) { res.status(404).json({ error: 'Item not found.' }); return; }
    if (existing.is_sold) { res.status(400).json({ error: 'Sold items cannot be edited.' }); return; }

    const { data, errors } = sanitizeItem(req.body, false);
    const gross = data.gross_weight ?? existing.gross_weight;
    const net = data.net_weight ?? existing.net_weight;
    if (net > gross) errors.push('Net weight cannot exceed gross weight.');
    if (data.item_name === '') errors.push('Item name cannot be empty.');
    if (errors.length) { res.status(400).json({ error: errors[0], errors }); return; }
    const clash = await codeClash(data, existing._id);
    if (clash) { res.status(409).json({ error: clash }); return; }

    const item = await Inventory.findByIdAndUpdate(req.params.id, data, { new: true });

    // Keep printed tag details in sync with the item
    await Tag.updateMany({ inventory_id: req.params.id }, {
      item_name: item!.item_name, category: item!.category, purity: item!.purity,
      gross_weight: item!.gross_weight, net_weight: item!.net_weight, huid: item!.huid,
      making_charge: item!.making_charge, making_charge_type: item!.making_charge_type, stone_value: item!.stone_value,
    });

    broadcast(req, 'inventory_changed', { action: 'updated', item_code: item!.item_code, item_name: item!.item_name });

    res.json({ item });
  } catch (error) {
    console.error('Inventory update error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/inventory/:id (soft delete)
router.delete('/:id', authenticate, allow('inventory_delete'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const existing = await Inventory.findById(req.params.id);
    if (!existing || !existing.is_active) { res.status(404).json({ error: 'Item not found.' }); return; }
    if (existing.on_approval) { res.status(400).json({ error: 'Item is out on approval. Return it first.' }); return; }

    existing.is_active = false;
    await existing.save();
    await Tag.deleteMany({ inventory_id: existing._id });

    broadcast(req, 'inventory_changed', { action: 'deleted', item_code: existing.item_code, item_name: existing.item_name });

    res.json({ message: 'Item deleted successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
