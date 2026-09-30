import Inventory, { IInventory } from '../models/Inventory';
import Tag from '../models/Tag';
import Invoice from '../models/Invoice';
import { escapeRegex } from './validation';

/** Scanners send what's printed on the tag; strip stray whitespace/control characters. */
export const cleanCode = (raw: any): string => String(raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64);

/**
 * Find a piece by whatever a scanner or person typed: barcode, item code, HUID or tag number.
 * Case-insensitive exact match. Includes sold / deleted pieces so the caller can explain why
 * a scanned piece can't be billed.
 */
export const findByCode = async (raw: any): Promise<IInventory | null> => {
  const code = cleanCode(raw);
  if (!code) return null;
  const exact = { $regex: `^${escapeRegex(code)}$`, $options: 'i' };
  const matches = await Inventory.find({ $or: [{ barcode: exact }, { item_code: exact }, { huid: exact }] }).limit(5);
  if (matches.length) {
    // Prefer an in-stock piece if an old sold piece shares the HUID/barcode
    return matches.find(m => m.is_active && !m.is_sold) || matches.find(m => m.is_active) || matches[0];
  }
  const tag = await Tag.findOne({ tag_number: exact });
  return tag ? Inventory.findById(tag.inventory_id) : null;
};

export type ScanState = 'available' | 'sold' | 'on_approval' | 'deleted';

/** Where a piece is right now, with the bill it went out on. */
export const pieceState = async (item: IInventory) => {
  let state: ScanState = 'available';
  let detail = '';
  if (!item.is_active) { state = 'deleted'; detail = 'removed from stock'; }
  else if (item.is_sold || item.quantity <= 0) {
    state = 'sold';
    const inv = item.sold_invoice ? await Invoice.findById(item.sold_invoice).select('invoice_number customer_name invoice_date') : null;
    detail = inv ? `sold on ${inv.invoice_number} to ${inv.customer_name}` : 'already sold';
  } else if (item.on_approval) {
    state = 'on_approval';
    const note = await Invoice.findOne({ billing_type: 'approval', approval_status: 'pending', 'items.inventory_id': item._id }).select('invoice_number customer_name');
    detail = note ? `out on approval ${note.invoice_number} with ${note.customer_name}` : 'out on approval';
  }
  return { state, detail };
};
