import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { tagAPI, inventoryAPI } from '../services/api';
import { Tag, Printer, Plus, Check } from 'lucide-react';

export default function Tags() {
  const [tags, setTags] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [inventoryItems, setInventoryItems] = useState<any[]>([]);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const [printTags, setPrintTags] = useState<any[]>([]);

  useEffect(() => { loadTags(); }, []);

  const loadTags = async () => {
    setLoading(true);
    try {
      const res = await tagAPI.list();
      setTags(res.data.tags);
    } catch {
      setTags([
        { id: '1', tag_number: 'SGVJ-GN-M4X2-A1B2', item_code: 'GN-001', item_name: 'Traditional Gold Necklace', category: 'gold', purity: '22K', gross_weight: 45.5, net_weight: 42.3, huid: 'HU12345678', metal_rate: 6250, making_charge: 850, selling_price: 290000, printed: true },
        { id: '2', tag_number: 'SGVJ-GR-K9P1-C3D4', item_code: 'GR-002', item_name: 'Diamond Studded Ring', category: 'gold', purity: '18K', gross_weight: 8.2, net_weight: 6.8, huid: 'HU12345679', metal_rate: 4800, making_charge: 1200, selling_price: 48000, printed: false },
        { id: '3', tag_number: 'SGVJ-SB-Z7W5-E5F6', item_code: 'SB-001', item_name: 'Silver Antique Bangle Set', category: 'silver', purity: '925', gross_weight: 120, net_weight: 118.5, huid: '', metal_rate: 82, making_charge: 35, selling_price: 16500, printed: false },
      ]);
    } finally { setLoading(false); }
  };

  const openGenerate = async () => {
    try {
      const res = await inventoryAPI.list({ is_sold: false });
      setInventoryItems(res.data.items);
    } catch {
      setInventoryItems([
        { id: '4', item_code: 'GE-003', item_name: 'Jhumka Earrings 22K', category: 'gold' },
        { id: '5', item_code: 'GP-004', item_name: 'Lakshmi Pendant', category: 'gold' },
      ]);
    }
    setSelectedItems([]);
    setShowGenerate(true);
  };

  const toggleItem = (id: string) => {
    setSelectedItems(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
  };

  const handleGenerate = async () => {
    try { await tagAPI.generate(selectedItems); } catch {}
    setShowGenerate(false);
    loadTags();
  };

  const openPrint = (selectedTags: any[]) => {
    setPrintTags(selectedTags);
    setShowPrint(true);
  };

  return (
    <>
      <Topbar title="Tag Generation" />
      <div className="page-container">
        {!showPrint ? (
          <>
            <div className="filter-bar">
              <div style={{ flex: 1 }} />
              <button className="btn btn-primary" onClick={openGenerate}><Plus size={16} /> Generate Tags</button>
            </div>

            <div className="data-table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Tag Number</th><th>Item Code</th><th>Name</th><th>Category</th><th>Purity</th><th>Net Wt</th><th>HUID</th><th>Price</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {loading ? Array.from({ length: 3 }).map((_, i) => (
                    <tr key={i}><td colSpan={10}><div className="skeleton" style={{ height: 20 }} /></td></tr>
                  )) : tags.length === 0 ? (
                    <tr><td colSpan={10}><div className="empty-state"><Tag className="empty-icon" /><h3>No Tags</h3><p>Generate tags for inventory items</p></div></td></tr>
                  ) : tags.map(tag => (
                    <tr key={tag.id}>
                      <td style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-gold)', fontSize: '0.78rem' }}>{tag.tag_number}</td>
                      <td style={{ fontFamily: 'monospace' }}>{tag.item_code}</td>
                      <td>{tag.item_name}</td>
                      <td><span className={`cell-category ${tag.category}`}>{tag.category}</span></td>
                      <td>{tag.purity}</td>
                      <td>{tag.net_weight}g</td>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{tag.huid || '—'}</td>
                      <td style={{ fontWeight: 600 }}>₹{Number(tag.selling_price).toLocaleString('en-IN')}</td>
                      <td>{tag.printed ? <span className="badge badge-success"><Check size={10} /> Printed</span> : <span className="badge badge-warning">Pending</span>}</td>
                      <td>
                        <button className="btn btn-ghost btn-sm" onClick={() => openPrint([tag])}><Printer size={14} /> Print</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Generate Modal */}
            {showGenerate && (
              <div className="modal-overlay" onClick={() => setShowGenerate(false)}>
                <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 600 }}>
                  <div className="modal-header">
                    <h2>Generate Tags</h2>
                    <button className="btn btn-ghost btn-icon" onClick={() => setShowGenerate(false)}>✕</button>
                  </div>
                  <div className="modal-body">
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Select inventory items to generate tags for:</p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {inventoryItems.map(item => (
                        <div key={item.id} onClick={() => toggleItem(item.id)} style={{
                          display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px',
                          borderRadius: 'var(--radius-md)', cursor: 'pointer',
                          border: `1px solid ${selectedItems.includes(item.id) ? 'var(--gold-400)' : 'var(--border-default)'}`,
                          background: selectedItems.includes(item.id) ? 'rgba(245,204,77,0.06)' : 'transparent'
                        }}>
                          <div style={{ width: 20, height: 20, borderRadius: 4, border: `2px solid ${selectedItems.includes(item.id) ? 'var(--gold-400)' : 'var(--border-default)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            {selectedItems.includes(item.id) && <Check size={12} style={{ color: 'var(--gold-400)' }} />}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{item.item_name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.item_code} · {item.category}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="modal-footer">
                    <button className="btn btn-secondary" onClick={() => setShowGenerate(false)}>Cancel</button>
                    <button className="btn btn-primary" onClick={handleGenerate} disabled={selectedItems.length === 0}>
                      <Tag size={16} /> Generate {selectedItems.length} Tag{selectedItems.length !== 1 ? 's' : ''}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
              <button className="btn btn-primary" onClick={() => window.print()}>🖨️ Print Tags</button>
              <button className="btn btn-secondary" onClick={() => setShowPrint(false)}>← Back</button>
            </div>
            <div className="tag-grid">
              {printTags.map(tag => (
                <div key={tag.id} className="jewellery-tag">
                  <div className="tag-header">
                    <span>SGVJ</span>
                    <span>{tag.tag_number}</span>
                  </div>
                  <div className="tag-body">
                    <div className="tag-field"><span>Item</span>{tag.item_name}</div>
                    <div className="tag-field"><span>Purity</span>{tag.purity}</div>
                    <div className="tag-field"><span>Gr.Wt</span>{tag.gross_weight}g</div>
                    <div className="tag-field"><span>Net.Wt</span>{tag.net_weight}g</div>
                    <div className="tag-field"><span>HUID</span>{tag.huid || 'N/A'}</div>
                    <div className="tag-field"><span>Price</span>₹{Number(tag.selling_price).toLocaleString('en-IN')}</div>
                  </div>
                  <div className="tag-footer">{tag.item_code} | MRP inclusive of all taxes</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}
