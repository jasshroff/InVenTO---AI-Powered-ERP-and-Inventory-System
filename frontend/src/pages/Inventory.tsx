import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { inventoryAPI } from '../services/api';
import { Plus, Search, Edit, Tag, Package, Key } from 'lucide-react';
import { createPortal } from 'react-dom';

/**
 * CONFIGURATION: Purity & Categories
 * Centralized mapping for easy future updates.
 */
const PURITY_OPTIONS: Record<string, string[]> = {
  gold: ['24K', '22K', '20K', '18K', '14K'],
  silver: ['999', '925', '900', '800'],
  platinum: ['950', '900'],
  diamond: ['18K', '14K'] 
};

const SUB_CATEGORIES = [
  'necklace', 'ring', 'bangle', 'earring', 'pendant', 
  'chain', 'bracelet', 'anklet', 'mangalsutra', 'other'
];

export default function Inventory() {
  // --- STATE ---
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [showModal, setShowModal] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);

  const initialFormState = {
    item_code: 'AUTO-GENERATE', // Visual placeholder
    category: 'gold', 
    sub_category: 'necklace', 
    item_name: '', 
    huid: '',
    purity: '22K', 
    gross_weight: '', 
    net_weight: '', 
    stone_weight: '', 
    stone_value: '',
    making_charge_type: 'per_gram', 
    making_charge: '', 
    quantity: '1', 
    min_stock_level: '1', 
    location: '', 
    supplier: '', 
    description: ''
  };

  const [form, setForm] = useState(initialFormState);

  // --- API EFFECTS ---
  useEffect(() => { loadItems(); }, [filter, search]);

  /** * FEATURE: Purity Auto-Sync
   * Resets purity to a logical default when category changes.
   */
  useEffect(() => {
    if (!editItem) {
      const defaults: Record<string, string> = { 
        gold: '22K', silver: '925', diamond: '18K', platinum: '950' 
      };
      setForm(prev => ({ ...prev, purity: defaults[prev.category] || '22K' }));
    }
  }, [form.category, editItem]);

  const loadItems = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (filter !== 'all') params.category = filter;
      if (search) params.search = search;
      const res = await inventoryAPI.list(params);
      setItems(res.data.items);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  /**
   * FEATURE: handleSave
   * Sanitizes input data to prevent backend crashes.
   */
  const handleSave = async () => {
    try {
      if (!form.item_name || !form.gross_weight || !form.net_weight) {
        alert('Please fill Item Name and Weights.');
        return;
      }

      // Convert string inputs to Numbers; default to 0 to avoid DB 500 errors
      const payload: any = {
        ...form,
        gross_weight: Number(form.gross_weight) || 0,
        net_weight: Number(form.net_weight) || 0,
        stone_weight: Number(form.stone_weight) || 0,
        stone_value: Number(form.stone_value) || 0,
        making_charge: Number(form.making_charge) || 0,
        quantity: Number(form.quantity) || 1,
        min_stock_level: Number(form.min_stock_level) || 1,
      };

      if (editItem) {
        // For edits, keep the existing item_code
        await inventoryAPI.update(editItem.id, payload);
      } else {
        // FIX: For new items, completely remove item_code so Mongoose doesn't fail on an empty string
        delete payload.item_code; 
        await inventoryAPI.create(payload);
      }

      setShowModal(false);
      setEditItem(null);
      loadItems();
    } catch (err: any) {
      console.error(err);
      alert(err.response?.data?.error || 'Failed to save item. Check backend terminal.');
    }
  };

  const openNew = () => {
    setEditItem(null);
    setForm(initialFormState);
    setShowModal(true);
  };

  const openEdit = (item: any) => {
    setEditItem(item);
    setForm({
      ...item,
      gross_weight: String(item.gross_weight),
      net_weight: String(item.net_weight),
      stone_weight: String(item.stone_weight || ''),
      stone_value: String(item.stone_value || ''),
      making_charge: String(item.making_charge || ''),
      quantity: String(item.quantity),
      min_stock_level: String(item.min_stock_level || 1)
    });
    setShowModal(true);
  };

  return (
    <>
      <Topbar title="Inventory" />
      <div className="page-container">
        
        {/* --- FILTER & SEARCH BAR --- */}
        <div className="filter-bar">
          {['all', 'gold', 'silver', 'diamond', 'platinum'].map(f => (
            <button key={f} className={`filter-chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All Items' : f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
          <div style={{ flex: 1 }} />
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              className="form-input" placeholder="Search items, HUID..."
              style={{ paddingLeft: 32, width: 240 }}
              value={search} onChange={e => setSearch(e.target.value)}
            />
          </div>
          <button className="btn btn-primary" onClick={openNew}><Plus size={16} /> Add Item</button>
        </div>

        {/* --- DATA TABLE --- */}
        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item Code</th>
                <th>Name</th>
                <th>Category</th>
                <th>Purity</th>
                <th>HUID</th>
                <th>Gross Wt</th>
                <th>Net Wt</th>
                <th>Qty</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}><td colSpan={10}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
                ))
              ) : items.length === 0 ? (
                <tr><td colSpan={10}>
                  <div className="empty-state"><Package className="empty-icon" /><h3>No Items Found</h3></div>
                </td></tr>
              ) : items.map(item => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 600, color: 'var(--text-gold)', fontFamily: 'monospace' }}>{item.item_code}</td>
                  <td>{item.item_name}</td>
                  <td><span className={`cell-category ${item.category}`}>{item.category}</span></td>
                  <td>{item.purity}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{item.huid || '—'}</td>
                  <td>{item.gross_weight}g</td>
                  <td>{item.net_weight}g</td>
                  <td>{item.quantity}</td>
                  <td>
                    {item.quantity <= 0 ? <span className="badge badge-error">Sold</span> : 
                     item.quantity <= (item.min_stock_level || 1) ? <span className="badge badge-warning">Low Stock</span> : 
                     <span className="badge badge-success">In Stock</span>}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-ghost btn-sm btn-icon" onClick={() => openEdit(item)}><Edit size={14} /></button>
                      <button className="btn btn-ghost btn-sm btn-icon"><Tag size={14} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* --- ADD/EDIT PORTAL MODAL --- */}
        {showModal && createPortal(
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '800px', width: '95%', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              
              <div className="modal-header">
                <h2>{editItem ? 'Edit Item' : 'Add New Item'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>

              <div className="modal-body" style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: '20px 16px' }}>
                  
                  {/* Item Code: Now visible but read-only for new items */}
                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Key size={14} /> Item Code {editItem && '*'}
                    </label>
                    <input 
                      className="form-input" 
                      value={form.item_code} 
                      readOnly={!editItem}
                      onChange={e => setForm({ ...form, item_code: e.target.value })} 
                      style={{
                        backgroundColor: !editItem ? 'rgba(245, 158, 11, 0.05)' : 'transparent',
                        color: 'var(--text-gold)',
                        border: !editItem ? '1px dashed var(--text-gold)' : '1px solid var(--border-light)',
                        cursor: !editItem ? 'default' : 'text',
                        opacity: 1 // Ensures text is not dimmed
                      }}
                    />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Category *</label>
                    <select className="form-select" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                      <option value="gold">Gold</option>
                      <option value="silver">Silver</option>
                      <option value="diamond">Diamond</option>
                      <option value="platinum">Platinum</option>
                    </select>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Purity *</label>
                    <select className="form-select" value={form.purity} onChange={e => setForm({ ...form, purity: e.target.value })}>
                      {(PURITY_OPTIONS[form.category] || []).map(p => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 8' }}>
                    <label className="form-label">Item Name *</label>
                    <input className="form-input" value={form.item_name} onChange={e => setForm({ ...form, item_name: e.target.value })} placeholder="e.g. Traditional Gold Necklace" />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Sub Category</label>
                    <select className="form-select" value={form.sub_category} onChange={e => setForm({ ...form, sub_category: e.target.value })}>
                      {SUB_CATEGORIES.map(sub => (
                        <option key={sub} value={sub}>{sub.charAt(0).toUpperCase() + sub.slice(1)}</option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 6' }}>
                    <label className="form-label">HUID</label>
                    <input className="form-input" value={form.huid} onChange={e => setForm({ ...form, huid: e.target.value })} placeholder="Hallmark UID" />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 6' }}>
                    <label className="form-label">Location</label>
                    <input className="form-input" value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} placeholder="Shelf / Rack ID" />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Gross Wt *</label>
                    <input className="form-input" type="number" step="0.001" value={form.gross_weight} onChange={e => setForm({ ...form, gross_weight: e.target.value })} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Net Wt *</label>
                    <input className="form-input" type="number" step="0.001" value={form.net_weight} onChange={e => setForm({ ...form, net_weight: e.target.value })} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Stone Wt</label>
                    <input className="form-input" type="number" step="0.001" value={form.stone_weight} onChange={e => setForm({ ...form, stone_weight: e.target.value })} />
                  </div>
                  <div className="form-group" style={{ gridColumn: 'span 3' }}>
                    <label className="form-label">Stone Value</label>
                    <input className="form-input" type="number" value={form.stone_value} onChange={e => setForm({ ...form, stone_value: e.target.value })} />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Making Charge (%)</label>
                    <input className="form-input" type="number" value={form.making_charge} onChange={e => setForm({ ...form, making_charge: e.target.value })} />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Quantity</label>
                    <input className="form-input" type="number" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 4' }}>
                    <label className="form-label">Supplier</label>
                    <input className="form-input" value={form.supplier} onChange={e => setForm({ ...form, supplier: e.target.value })} />
                  </div>

                </div>
              </div>

              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSave}>
                  {editItem ? 'Update Item' : 'Add Item'}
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