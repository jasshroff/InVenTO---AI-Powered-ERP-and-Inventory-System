import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { inventoryAPI } from '../services/api';
import { Plus, Search, Edit, Eye, Tag, Package } from 'lucide-react';

export default function Inventory() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [showModal, setShowModal] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    item_code: '', category: 'gold', sub_category: 'necklace', item_name: '', huid: '',
    purity: '22K', gross_weight: '', net_weight: '', stone_weight: '0', stone_value: '0',
    making_charge_type: 'per_gram', making_charge: '', metal_rate: '', cost_price: '',
    selling_price: '', quantity: '1', min_stock_level: '1', location: '', supplier: '', description: ''
  });

  useEffect(() => { loadItems(); }, [filter, search]);

  const loadItems = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (filter !== 'all') params.category = filter;
      if (search) params.search = search;
      const res = await inventoryAPI.list(params);
      setItems(res.data.items);
    } catch {
      // Demo data
      setItems([
        { id: '1', item_code: 'GN-001', category: 'gold', sub_category: 'necklace', item_name: 'Traditional Gold Necklace', huid: 'HU12345678', purity: '22K', gross_weight: 45.5, net_weight: 42.3, making_charge: 850, metal_rate: 6250, cost_price: 276125, selling_price: 290000, quantity: 1, is_sold: false },
        { id: '2', item_code: 'GR-002', category: 'gold', sub_category: 'ring', item_name: 'Diamond Studded Ring', huid: 'HU12345679', purity: '18K', gross_weight: 8.2, net_weight: 6.8, making_charge: 1200, metal_rate: 4800, cost_price: 40960, selling_price: 48000, quantity: 1, is_sold: false },
        { id: '3', item_code: 'SB-001', category: 'silver', sub_category: 'bangle', item_name: 'Silver Antique Bangle Set', huid: '', purity: '925', gross_weight: 120.0, net_weight: 118.5, making_charge: 35, metal_rate: 82, cost_price: 13857, selling_price: 16500, quantity: 4, is_sold: false },
        { id: '4', item_code: 'GE-003', category: 'gold', sub_category: 'earring', item_name: 'Jhumka Earrings 22K', huid: 'HU12345680', purity: '22K', gross_weight: 18.4, net_weight: 16.9, making_charge: 950, metal_rate: 6250, cost_price: 121675, selling_price: 132000, quantity: 2, is_sold: false },
        { id: '5', item_code: 'GP-004', category: 'gold', sub_category: 'pendant', item_name: 'Lakshmi Pendant', huid: 'HU12345681', purity: '22K', gross_weight: 5.8, net_weight: 5.2, making_charge: 1100, metal_rate: 6250, cost_price: 38200, selling_price: 42000, quantity: 1, is_sold: false },
        { id: '6', item_code: 'SC-002', category: 'silver', sub_category: 'chain', item_name: 'Silver Rope Chain', huid: '', purity: '925', gross_weight: 32.0, net_weight: 31.5, making_charge: 45, metal_rate: 82, cost_price: 3995, selling_price: 4800, quantity: 6, is_sold: false },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    try {
      if (editItem) {
        await inventoryAPI.update(editItem.id, form);
      } else {
        await inventoryAPI.create(form);
      }
      setShowModal(false);
      setEditItem(null);
      loadItems();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to save item');
    }
  };

  const openEdit = (item: any) => {
    setEditItem(item);
    setForm({
      item_code: item.item_code, category: item.category, sub_category: item.sub_category,
      item_name: item.item_name, huid: item.huid || '', purity: item.purity,
      gross_weight: String(item.gross_weight), net_weight: String(item.net_weight),
      stone_weight: String(item.stone_weight || 0), stone_value: String(item.stone_value || 0),
      making_charge_type: item.making_charge_type || 'per_gram', making_charge: String(item.making_charge),
      metal_rate: String(item.metal_rate), cost_price: String(item.cost_price),
      selling_price: String(item.selling_price || ''), quantity: String(item.quantity),
      min_stock_level: String(item.min_stock_level || 1), location: item.location || '',
      supplier: item.supplier || '', description: item.description || ''
    });
    setShowModal(true);
  };

  const openNew = () => {
    setEditItem(null);
    setForm({
      item_code: '', category: 'gold', sub_category: 'necklace', item_name: '', huid: '',
      purity: '22K', gross_weight: '', net_weight: '', stone_weight: '0', stone_value: '0',
      making_charge_type: 'per_gram', making_charge: '', metal_rate: '', cost_price: '',
      selling_price: '', quantity: '1', min_stock_level: '1', location: '', supplier: '', description: ''
    });
    setShowModal(true);
  };

  return (
    <>
      <Topbar title="Inventory" />
      <div className="page-container">
        {/* Filters */}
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

        {/* Data Table */}
        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item Code</th>
                <th>Name</th>
                <th>Category</th>
                <th>Purity</th>
                <th>HUID</th>
                <th>Gross Wt (g)</th>
                <th>Net Wt (g)</th>
                <th>Rate/g</th>
                <th>Price</th>
                <th>Qty</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}><td colSpan={12}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
                ))
              ) : items.length === 0 ? (
                <tr><td colSpan={12}>
                  <div className="empty-state"><Package className="empty-icon" /><h3>No Items Found</h3><p>Add your first inventory item to get started</p></div>
                </td></tr>
              ) : items.map(item => (
                <tr key={item.id}>
                  <td style={{ fontWeight: 600, color: 'var(--text-gold)', fontFamily: 'monospace' }}>{item.item_code}</td>
                  <td>{item.item_name}</td>
                  <td><span className={`cell-category ${item.category}`}>{item.category}</span></td>
                  <td>{item.purity}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{item.huid || '—'}</td>
                  <td>{item.gross_weight}</td>
                  <td>{item.net_weight}</td>
                  <td>₹{Number(item.metal_rate).toLocaleString('en-IN')}</td>
                  <td style={{ fontWeight: 600 }}>₹{Number(item.selling_price || item.cost_price).toLocaleString('en-IN')}</td>
                  <td>{item.quantity}</td>
                  <td>
                    {item.is_sold
                      ? <span className="badge badge-error">Sold</span>
                      : item.quantity <= 1
                        ? <span className="badge badge-warning">Low Stock</span>
                        : <span className="badge badge-success">In Stock</span>
                    }
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-ghost btn-sm btn-icon" title="View"><Eye size={14} /></button>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Edit" onClick={() => openEdit(item)}><Edit size={14} /></button>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Generate Tag"><Tag size={14} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Add/Edit Modal */}
        {showModal && (
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 800 }}>
              <div className="modal-header">
                <h2>{editItem ? 'Edit Item' : 'Add New Item'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-3">
                  <div className="form-group">
                    <label className="form-label">Item Code *</label>
                    <input className="form-input" value={form.item_code} onChange={e => setForm({...form, item_code: e.target.value})} placeholder="e.g. GN-001" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Category *</label>
                    <select className="form-select" value={form.category} onChange={e => setForm({...form, category: e.target.value})}>
                      <option value="gold">Gold</option><option value="silver">Silver</option>
                      <option value="diamond">Diamond</option><option value="platinum">Platinum</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Sub Category *</label>
                    <select className="form-select" value={form.sub_category} onChange={e => setForm({...form, sub_category: e.target.value})}>
                      <option value="necklace">Necklace</option><option value="ring">Ring</option>
                      <option value="bangle">Bangle</option><option value="earring">Earring</option>
                      <option value="pendant">Pendant</option><option value="chain">Chain</option>
                      <option value="bracelet">Bracelet</option><option value="anklet">Anklet</option>
                      <option value="mangalsutra">Mangalsutra</option><option value="other">Other</option>
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">Item Name *</label>
                  <input className="form-input" value={form.item_name} onChange={e => setForm({...form, item_name: e.target.value})} placeholder="e.g. Traditional Gold Necklace" />
                </div>
                <div className="form-row form-grid-3">
                  <div className="form-group">
                    <label className="form-label">HUID</label>
                    <input className="form-input" value={form.huid} onChange={e => setForm({...form, huid: e.target.value})} placeholder="Hallmark UID" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Purity *</label>
                    <select className="form-select" value={form.purity} onChange={e => setForm({...form, purity: e.target.value})}>
                      <option value="24K">24K</option><option value="22K">22K</option>
                      <option value="18K">18K</option><option value="14K">14K</option>
                      <option value="999">999 (Silver)</option><option value="925">925 (Silver)</option>
                      <option value="950">950 (Platinum)</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Metal Rate (₹/g) *</label>
                    <input className="form-input" type="number" value={form.metal_rate} onChange={e => setForm({...form, metal_rate: e.target.value})} />
                  </div>
                </div>
                <div className="form-row form-grid-4">
                  <div className="form-group">
                    <label className="form-label">Gross Weight (g) *</label>
                    <input className="form-input" type="number" step="0.001" value={form.gross_weight} onChange={e => setForm({...form, gross_weight: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Net Weight (g) *</label>
                    <input className="form-input" type="number" step="0.001" value={form.net_weight} onChange={e => setForm({...form, net_weight: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Stone Weight (g)</label>
                    <input className="form-input" type="number" step="0.001" value={form.stone_weight} onChange={e => setForm({...form, stone_weight: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Stone Value (₹)</label>
                    <input className="form-input" type="number" value={form.stone_value} onChange={e => setForm({...form, stone_value: e.target.value})} />
                  </div>
                </div>
                <div className="form-row form-grid-4">
                  <div className="form-group">
                    <label className="form-label">Making Charge (₹)</label>
                    <input className="form-input" type="number" value={form.making_charge} onChange={e => setForm({...form, making_charge: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Cost Price (₹) *</label>
                    <input className="form-input" type="number" value={form.cost_price} onChange={e => setForm({...form, cost_price: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Selling Price (₹)</label>
                    <input className="form-input" type="number" value={form.selling_price} onChange={e => setForm({...form, selling_price: e.target.value})} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Quantity</label>
                    <input className="form-input" type="number" value={form.quantity} onChange={e => setForm({...form, quantity: e.target.value})} />
                  </div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Location / Shelf</label>
                    <input className="form-input" value={form.location} onChange={e => setForm({...form, location: e.target.value})} placeholder="e.g. Rack A, Shelf 3" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Supplier</label>
                    <input className="form-input" value={form.supplier} onChange={e => setForm({...form, supplier: e.target.value})} />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSave}>{editItem ? 'Update' : 'Add Item'}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
