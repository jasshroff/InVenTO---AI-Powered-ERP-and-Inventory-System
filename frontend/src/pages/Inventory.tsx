import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { inventoryAPI, tagAPI, apiError } from '../services/api';
import { useSettings, useCan, useCurrentUser, useItemTypes } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { scanSound } from '../utils/scanFeedback';
import {
  CATEGORY_LABELS, DEFAULT_PURITY, PURITY_OPTIONS, formatINR, rateFor, makingFor, typeLabel,
} from '../utils/business';
import { Plus, Search, Edit, Tag, Package, Key, Trash2, AlertTriangle } from 'lucide-react';

const emptyForm = (category: string, type = 'necklace') => ({
  category,
  sub_category: type,   // the store's first item type
  item_name: '',
  huid: '',
  purity: DEFAULT_PURITY[category] || '22K',
  gross_weight: '',
  net_weight: '',
  stone_weight: '',
  stone_value: '',
  wastage_pct: '',
  making_charge_type: 'per_gram',
  making_charge: '',
  cost_price: '',
  quantity: '1',
  min_stock_level: '0',
  location: '',
  supplier: '',
  description: '',
});

type FormState = ReturnType<typeof emptyForm>;

export default function Inventory() {
  const settings = useSettings()!;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const can = useCan();
  const itemTypes = useItemTypes();
  const isOwner = useCurrentUser()?.role === 'admin';
  const canEdit = can('inventory_edit');
  const canDelete = can('inventory_delete');

  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState('all');
  const [status, setStatus] = useState(params.get('alerts') ? 'alerts' : 'in_stock');
  const [showModal, setShowModal] = useState(false);

  // Scan a tag anywhere on this page to find that piece (in stock or sold)
  useBarcodeScanner(async code => {
    try {
      const { item, state, detail } = (await inventoryAPI.lookup(code)).data;
      setFilter('all');
      setStatus(state === 'sold' ? 'sold' : 'in_stock');
      setSearch(item.item_code);
      scanSound(state === 'available' ? 'ok' : 'warn');
      toast(`${item.item_name} (${item.item_code})${state === 'available' ? ' — in stock' : ` — ${detail}`}`, { icon: state === 'available' ? '✅' : '⚠️', id: 'scan' });
    } catch (err: any) {
      scanSound('error');
      toast.error(err?.response?.status === 404 ? `No piece found for “${code}”` : apiError(err, 'Lookup failed.'), { id: 'scan' });
    }
  }, !showModal);
  const [editItem, setEditItem] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm(settings.categories[0], itemTypes[0]?.id));
  const inventoryVersion = useLiveVersion('inventory');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => { loadItems(); }, [filter, debounced, status, inventoryVersion]);

  const loadItems = async () => {
    setLoading(true);
    try {
      const query: any = { limit: 500 };
      if (filter !== 'all') query.category = filter;
      if (debounced) query.search = debounced;
      if (status === 'sold') query.status = 'sold';
      else if (status === 'approval') query.status = 'approval';
      else query.is_sold = false;
      const res = await inventoryAPI.list(query);
      let list = res.data.items;
      if (status === 'alerts') list = list.filter((i: any) => i.quantity < (i.min_stock_level || 0));
      setItems(list);
      setTotal(status === 'alerts' ? list.length : res.data.total);
    } catch (err) {
      toast.error(apiError(err, 'Could not load inventory.'));
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  const set = (key: keyof FormState, value: string) => {
    setForm(prev => {
      const next = { ...prev, [key]: value };
      if (key === 'category' && !editItem) next.purity = DEFAULT_PURITY[value] || prev.purity;
      // Plain metal pieces: net weight usually equals gross weight
      if (key === 'gross_weight' && (!prev.net_weight || prev.net_weight === prev.gross_weight)) next.net_weight = value;
      return next;
    });
  };

  const handleSave = async () => {
    if (!form.item_name.trim()) { toast.error('Enter the item name'); return; }
    if (!(Number(form.gross_weight) > 0) || !(Number(form.net_weight) > 0)) { toast.error('Enter gross and net weight'); return; }
    if (Number(form.net_weight) > Number(form.gross_weight)) { toast.error('Net weight cannot be more than gross weight'); return; }
    if (form.huid && !/^[A-Za-z0-9]{6}$/.test(form.huid)) { toast.error('HUID is a 6-character hallmark code'); return; }

    const payload: any = {
      ...form,
      gross_weight: Number(form.gross_weight),
      net_weight: Number(form.net_weight),
      stone_weight: Number(form.stone_weight) || 0,
      stone_value: Number(form.stone_value) || 0,
      wastage_pct: Number(form.wastage_pct) || 0,
      making_charge: Number(form.making_charge) || 0,
      cost_price: Number(form.cost_price) || 0,
      quantity: Math.max(0, Math.round(Number(form.quantity) || 1)),
      min_stock_level: Math.max(0, Math.round(Number(form.min_stock_level) || 0)),
    };

    setSaving(true);
    try {
      if (editItem) {
        await inventoryAPI.update(editItem.id, payload);
        toast.success('Item updated');
      } else {
        const res = await inventoryAPI.create(payload);
        toast.success(`Added ${res.data.item.item_code}`);
      }
      setShowModal(false);
      setEditItem(null);
      loadItems();
    } catch (err) {
      toast.error(apiError(err, 'Could not save the item.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: any) => {
    if (!confirm(`Delete ${item.item_name} (${item.item_code})? This removes it from stock.`)) return;
    try {
      await inventoryAPI.delete(item.id);
      toast.success('Item deleted');
      loadItems();
    } catch (err) {
      toast.error(apiError(err, 'Could not delete the item.'));
    }
  };

  const handleTag = async (item: any) => {
    try {
      const res = await tagAPI.generate([item.id]);
      toast.success(res.data.tags.length ? `Tag created for ${item.item_code}` : 'This item already has a tag');
      navigate('/tags');
    } catch (err) {
      toast.error(apiError(err, 'Could not create the tag.'));
    }
  };

  const openNew = () => {
    setEditItem(null);
    setForm(emptyForm(filter !== 'all' ? filter : settings.categories[0], itemTypes[0]?.id));
    setShowModal(true);
  };

  const openEdit = (item: any) => {
    setEditItem(item);
    setForm({
      category: item.category,
      sub_category: item.sub_category || 'other',
      item_name: item.item_name,
      huid: item.huid || '',
      purity: item.purity,
      gross_weight: String(item.gross_weight),
      net_weight: String(item.net_weight),
      stone_weight: item.stone_weight ? String(item.stone_weight) : '',
      stone_value: item.stone_value ? String(item.stone_value) : '',
      wastage_pct: item.wastage_pct ? String(item.wastage_pct) : '',
      making_charge_type: item.making_charge_type || 'per_gram',
      making_charge: item.making_charge ? String(item.making_charge) : '',
      cost_price: item.cost_price ? String(item.cost_price) : '',
      quantity: String(item.quantity),
      min_stock_level: String(item.min_stock_level ?? 0),
      location: item.location || '',
      supplier: item.supplier || '',
      description: item.description || '',
    });
    setShowModal(true);
  };

  // Live price preview in the form, at today's rate
  const previewRate = rateFor(settings.metal_rates, form.category, form.purity);
  const previewMetal = (Number(form.net_weight) || 0) * (1 + (Number(form.wastage_pct) || 0) / 100) * previewRate;
  const previewMaking = makingFor({ ...form, net_weight: Number(form.net_weight) }, previewMetal);
  const previewTotal = previewMetal + previewMaking + (Number(form.stone_value) || 0);
  const makingLabel = form.making_charge_type === 'per_gram' ? 'Making (₹ per gram)' : form.making_charge_type === 'fixed' ? 'Making (₹ flat)' : 'Making (% of metal)';

  const statusBadge = (item: any) => {
    if (item.is_sold) return <span className="badge badge-error">Sold</span>;
    if (item.on_approval) return <span className="badge badge-info">On approval</span>;
    if (item.quantity < (item.min_stock_level || 0)) return <span className="badge badge-warning">Low stock</span>;
    return <span className="badge badge-success">In stock</span>;
  };

  return (
    <>
      <Topbar title="Inventory" />
      <div className="page-container">
        <div className="filter-bar">
          {['all', ...settings.categories].map(f => (
            <button key={f} className={`filter-chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All items' : CATEGORY_LABELS[f]}
            </button>
          ))}
          <select className="form-select" value={status} onChange={e => setStatus(e.target.value)} style={{ width: 170, padding: '8px 12px' }}>
            <option value="in_stock">In stock</option>
            <option value="approval">On approval</option>
            <option value="alerts">Low stock alerts</option>
            <option value="sold">Sold</option>
          </select>
          <div style={{ flex: 1 }} />
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" placeholder="Search name, code, HUID…" style={{ paddingLeft: 32, width: 240 }}
              value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {canEdit && <button className="btn btn-primary" onClick={openNew}><Plus size={16} /> Add item</button>}
        </div>

        {status === 'alerts' && (
          <div className="alert-banner warning" style={{ marginBottom: 16 }}>
            <AlertTriangle size={16} /> Items whose quantity has dropped below their minimum stock level.
          </div>
        )}

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item code</th><th>Name</th><th>Category</th><th>Purity</th><th>HUID</th>
                <th>Gross wt</th><th>Net wt</th><th>Qty</th><th style={{ textAlign: 'right' }}>Est. price*</th><th>Status</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}><td colSpan={11}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
                ))
              ) : items.length === 0 ? (
                <tr><td colSpan={11}>
                  <div className="empty-state">
                    <Package className="empty-icon" />
                    <h3>No items found</h3>
                    {canEdit && status === 'in_stock' && !debounced && <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={openNew}><Plus size={16} /> Add your first item</button>}
                  </div>
                </td></tr>
              ) : items.map(item => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 600, color: 'var(--text-gold)', fontFamily: 'monospace' }}>{item.item_code}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{item.item_name}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', }}>{typeLabel(itemTypes, item.sub_category)}{item.location ? ` · ${item.location}` : ''}</div>
                  </td>
                  <td><span className={`cell-category ${item.category}`}>{item.category}</span></td>
                  <td>{item.purity}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{item.huid || '—'}</td>
                  <td>{Number(item.gross_weight).toFixed(3)}g</td>
                  <td>{Number(item.net_weight).toFixed(3)}g</td>
                  <td>{item.quantity}</td>
                  <td style={{ textAlign: 'right', fontWeight: 600 }}>{item.is_sold ? '—' : item.estimated_price ? formatINR(item.estimated_price, 0) : <span style={{ color: 'var(--warning)', fontSize: '0.75rem' }}>Set rate</span>}</td>
                  <td>{statusBadge(item)}</td>
                  <td>
                    {!item.is_sold && canEdit && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-ghost btn-sm btn-icon" title="Edit" onClick={() => openEdit(item)}><Edit size={14} /></button>
                        <button className="btn btn-ghost btn-sm btn-icon" title="Create tag" onClick={() => handleTag(item)}><Tag size={14} /></button>
                        {canDelete && <button className="btn btn-ghost btn-sm btn-icon" title="Delete" onClick={() => handleDelete(item)} style={{ color: 'var(--error)' }}><Trash2 size={14} /></button>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
          <span>{total} item{total === 1 ? '' : 's'}</span>
          <span>*Estimated at today's rate, before GST</span>
        </div>

        {showModal && createPortal(
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '820px', width: '95%', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>{editItem ? 'Edit item' : 'Add new item'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>

              <div className="modal-body" style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
                <div className="form-grid-12">
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Key size={14} /> Item code</label>
                    <input className="form-input" value={editItem ? editItem.item_code : 'Generated on save'} readOnly
                      style={{ color: 'var(--text-gold)', border: '1px dashed var(--border-gold)', fontFamily: 'monospace' }} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Category *</label>
                    <select className="form-select" value={form.category} onChange={e => set('category', e.target.value)}>
                      {settings.categories.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                    </select>
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Purity *</label>
                    <select className="form-select" value={form.purity} onChange={e => set('purity', e.target.value)}>
                      {(PURITY_OPTIONS[form.category] || []).map(p => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 8' }}>
                    <label className="form-label">Item name *</label>
                    <input className="form-input" value={form.item_name} onChange={e => set('item_name', e.target.value)} placeholder="e.g. Temple design necklace" autoFocus />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Type</span>
                      {isOwner && <button type="button" className="link-button" onClick={() => navigate('/settings?tab=types')}>Manage types</button>}
                    </label>
                    <select className="form-select" value={form.sub_category} onChange={e => set('sub_category', e.target.value)}>
                      {itemTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                      {/* An item whose type was deleted later keeps it until changed */}
                      {form.sub_category && !itemTypes.some(t => t.id === form.sub_category) && <option value={form.sub_category}>{typeLabel(itemTypes, form.sub_category)} (removed type)</option>}
                    </select>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">HUID</label>
                    <input className="form-input" value={form.huid} onChange={e => set('huid', e.target.value.toUpperCase())} placeholder="6-char hallmark ID" maxLength={6} style={{ fontFamily: 'monospace' }} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Location</label>
                    <input className="form-input" value={form.location} onChange={e => set('location', e.target.value)} placeholder="Counter / tray" />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Supplier</label>
                    <input className="form-input" value={form.supplier} onChange={e => set('supplier', e.target.value)} />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Gross wt (g) *</label>
                    <input className="form-input" type="number" step="0.001" min={0} value={form.gross_weight} onChange={e => set('gross_weight', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Net wt (g) *</label>
                    <input className="form-input" type="number" step="0.001" min={0} value={form.net_weight} onChange={e => set('net_weight', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Diamond / stone wt (ct)</label>
                    <input className="form-input" type="number" step="0.001" min={0} value={form.stone_weight} onChange={e => set('stone_weight', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Stone value (₹)</label>
                    <input className="form-input" type="number" min={0} value={form.stone_value} onChange={e => set('stone_value', e.target.value)} />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Wastage / VA %</label>
                    <input className="form-input" type="number" min={0} step="0.1" value={form.wastage_pct} onChange={e => set('wastage_pct', e.target.value)} placeholder="0" />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Making charge type</label>
                    <select className="form-select" value={form.making_charge_type} onChange={e => set('making_charge_type', e.target.value)}>
                      <option value="per_gram">Per gram</option>
                      <option value="percentage">% of metal value</option>
                      <option value="fixed">Fixed amount</option>
                    </select>
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">{makingLabel}</label>
                    <input className="form-input" type="number" min={0} step="0.01" value={form.making_charge} onChange={e => set('making_charge', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Purchase cost (₹)</label>
                    <input className="form-input" type="number" min={0} value={form.cost_price} onChange={e => set('cost_price', e.target.value)} placeholder="Internal only" />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Quantity</label>
                    <input className="form-input" type="number" min={0} step={1} value={form.quantity} onChange={e => set('quantity', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Alert below qty</label>
                    <input className="form-input" type="number" min={0} step={1} value={form.min_stock_level} onChange={e => set('min_stock_level', e.target.value)} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Price today (est.)</label>
                    <div className="price-preview">
                      {previewRate ? formatINR(previewTotal, 0) : <span style={{ color: 'var(--warning)' }}>Set today's {form.category === 'diamond' ? 'gold' : form.category} rate</span>}
                      {previewRate > 0 && <small>{formatINR(previewRate, 0)}/g · +GST</small>}
                    </div>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 12' }}>
                    <label className="form-label">Description</label>
                    <textarea className="form-textarea" rows={2} value={form.description} onChange={e => set('description', e.target.value)} />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                  {saving ? 'Saving…' : editItem ? 'Update item' : 'Add item'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
    </>
  );
}
