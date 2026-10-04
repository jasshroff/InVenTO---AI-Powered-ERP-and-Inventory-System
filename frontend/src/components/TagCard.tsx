import type { TagFormat } from '../store/slices/settingsSlice';
import { inventoryAPI } from '../services/api';
import { formatINR, initialsOf } from '../utils/business';

/** One printable price tag, laid out per Settings → Tags. */
export default function TagCard({ tag, store, format: t }: { tag: any; store: any; format: TagFormat }) {
  const on = (k: string) => t.fields?.[k] !== false;
  const brand = t.brand === 'logo' && store.logo
    ? <img src={store.logo} alt="" style={{ height: 18, objectFit: 'contain', background: '#fff' }} />
    : t.brand === 'name' ? store.business_name : initialsOf(store.business_name, 5);

  return (
    <div className={`jewellery-tag tag-${t.size}`}>
      <div className="tag-header">
        <span title={store.business_name} className="tag-brand">{brand}</span>
        <span>{tag.tag_number}</span>
      </div>
      <div className="tag-body">
        {on('item') && <div className="tag-field wide"><span>Item</span>{tag.item_name}</div>}
        {on('code') && <div className="tag-field"><span>Code</span>{tag.item_code}</div>}
        {on('purity') && <div className="tag-field"><span>Purity</span>{tag.purity}</div>}
        {on('gross_wt') && <div className="tag-field"><span>Gr.Wt</span>{Number(tag.gross_weight).toFixed(3)}g</div>}
        {on('net_wt') && <div className="tag-field"><span>Net.Wt</span>{Number(tag.net_weight).toFixed(3)}g</div>}
        {on('stone_wt') && tag.stone_weight > 0 && <div className="tag-field"><span>Dia/Stn</span>{Number(tag.stone_weight).toFixed(2)} ct</div>}
        {on('huid') && <div className="tag-field"><span>HUID</span>{tag.huid || 'N/A'}</div>}
        {on('price') && tag.selling_price > 0 && <div className="tag-field"><span>Price</span>{formatINR(tag.selling_price, 0)}*</div>}
      </div>
      {on('barcode') && (
        tag.inventory_id
          ? <img src={inventoryAPI.barcode(tag.inventory_id)} alt={tag.barcode_data} className="tag-barcode" />
          : <div className="tag-barcode tag-barcode-sample" aria-hidden />
      )}
      <div className="tag-footer">
        {on('price') && tag.selling_price > 0 ? "*Incl. GST at today's rate · " : ''}
        {t.footer || (on('phone') ? store.phone : '')}
      </div>
    </div>
  );
}
