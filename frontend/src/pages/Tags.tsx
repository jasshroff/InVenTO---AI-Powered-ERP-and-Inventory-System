import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { tagAPI, inventoryAPI, apiError } from '../services/api';
import { useSettings, useCan } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import TagCard from '../components/TagCard';
import { formatINR } from '../utils/business';
import { Tag, Printer, Plus, Check, Trash2 } from 'lucide-react';

export default function Tags() {
  const settings = useSettings()!;
  const can = useCan();
  const canManage = can('tags_manage');

  const [tags, setTags] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [inventoryItems, setInventoryItems] = useState<any[]>([]);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [showGenerate, setShowGenerate] = useState(false);
  const [printTags, setPrintTags] = useState<any[] | null>(null);

  const inventoryVersion = useLiveVersion('inventory');
  useEffect(() => { if (!printTags) loadTags(); }, [inventoryVersion]);

  const loadTags = async () => {
    setLoading(true);
    try {
      const res = await tagAPI.list();
      setTags(res.data.tags);
    } catch (err) {
      toast.error(apiError(err, 'Could not load tags.'));
      setTags([]);
    } finally { setLoading(false); }
  };

  const openGenerate = async () => {
    try {
      const res = await inventoryAPI.list({ is_sold: false, limit: 500 });
      const tagged = new Set(tags.map(t => t.inventory_id));
      setInventoryItems(res.data.items.filter((i: any) => !tagged.has(i.id)));
    } catch (err) {
      toast.error(apiError(err, 'Could not load stock.'));
      return;
    }
    setSelectedItems([]);
    setShowGenerate(true);
  };

  const toggleItem = (id: string) => {
    setSelectedItems(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
  };

  const handleGenerate = async () => {
    try {
      const res = await tagAPI.generate(selectedItems);
      toast.success(res.data.message);
      setShowGenerate(false);
      loadTags();
    } catch (err) {
      toast.error(apiError(err, 'Could not generate tags.'));
    }
  };

  const handleDelete = async (tag: any) => {
    if (!confirm(`Delete tag ${tag.tag_number}?`)) return;
    try {
      await tagAPI.delete(tag.id);
      loadTags();
    } catch (err) {
      toast.error(apiError(err, 'Could not delete the tag.'));
    }
  };

  const doPrint = async () => {
    window.print();
    try {
      await tagAPI.markManyPrinted(printTags!.map(t => t.id));
    } catch { /* printing already happened; status will refresh next load */ }
  };

  const pending = tags.filter(t => !t.printed);

  if (printTags) {
    return (
      <>
        <Topbar title="Print tags" />
        <div className="page-container">
          <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
            <button className="btn btn-primary" onClick={doPrint}>🖨️ Print {printTags.length} tag{printTags.length === 1 ? '' : 's'}</button>
            <button className="btn btn-secondary" onClick={() => { setPrintTags(null); loadTags(); }}>← Back</button>
          </div>
          <div className="tag-grid" style={{ ['--tags-per-row' as any]: settings.tag_format.per_row }}>
            {printTags.map(tag => <TagCard key={tag.id} tag={tag} store={settings} format={settings.tag_format} />)}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar title="Tag Generation" />
      <div className="page-container">
        <div className="filter-bar">
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{tags.length} tags · {pending.length} not yet printed</span>
          <div style={{ flex: 1 }} />
          {pending.length > 0 && <button className="btn btn-secondary" onClick={() => setPrintTags(pending)}><Printer size={16} /> Print {pending.length} pending</button>}
          {canManage && <button className="btn btn-primary" onClick={openGenerate}><Plus size={16} /> Generate tags</button>}
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr><th>Tag number</th><th>Item code</th><th>Name</th><th>Category</th><th>Purity</th><th>Net wt</th><th>HUID</th><th style={{ textAlign: 'right' }}>Price today*</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={10}><div className="skeleton" style={{ height: 20 }} /></td></tr>
              )) : tags.length === 0 ? (
                <tr><td colSpan={10}><div className="empty-state"><Tag className="empty-icon" /><h3>No tags</h3><p>Generate tags for items in stock</p></div></td></tr>
              ) : tags.map(tag => (
                <tr key={tag.id}>
                  <td style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-gold)', fontSize: '0.78rem' }}>{tag.tag_number}</td>
                  <td style={{ fontFamily: 'monospace' }}>{tag.item_code}</td>
                  <td>{tag.item_name}</td>
                  <td><span className={`cell-category ${tag.category}`}>{tag.category}</span></td>
                  <td>{tag.purity}</td>
                  <td>{Number(tag.net_weight).toFixed(3)}g</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{tag.huid || '—'}</td>
                  <td style={{ fontWeight: 600, textAlign: 'right' }}>{tag.selling_price ? formatINR(tag.selling_price, 0) : '—'}</td>
                  <td>{tag.printed ? <span className="badge badge-success"><Check size={10} /> Printed</span> : <span className="badge badge-warning">Pending</span>}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => setPrintTags([tag])}><Printer size={14} /> Print</button>
                      {canManage && <button className="btn btn-ghost btn-sm btn-icon" title="Delete tag" onClick={() => handleDelete(tag)} style={{ color: 'var(--error)' }}><Trash2 size={14} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ textAlign: 'right', marginTop: 10, fontSize: '0.75rem', color: 'var(--text-muted)' }}>*Indicative price including {settings.gst_rate}% GST at today's rate</div>

        {showGenerate && createPortal(
          <div className="modal-overlay" onClick={() => setShowGenerate(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 600, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>Generate tags</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowGenerate(false)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                {inventoryItems.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)' }}>Every item in stock already has a tag.</p>
                ) : (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Items without a tag:</span>
                      <button className="btn btn-ghost btn-sm" onClick={() => setSelectedItems(selectedItems.length === inventoryItems.length ? [] : inventoryItems.map(i => i.id))}>
                        {selectedItems.length === inventoryItems.length ? 'Clear all' : 'Select all'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {inventoryItems.map(item => {
                        const on = selectedItems.includes(item.id);
                        return (
                          <div key={item.id} onClick={() => toggleItem(item.id)} style={{
                            display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 'var(--radius-md)', cursor: 'pointer',
                            border: `1px solid ${on ? 'var(--gold-400)' : 'var(--border-default)'}`, background: on ? 'rgba(245,204,77,0.06)' : 'transparent',
                          }}>
                            <div style={{ width: 20, height: 20, borderRadius: 4, border: `2px solid ${on ? 'var(--gold-400)' : 'var(--border-default)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              {on && <Check size={12} style={{ color: 'var(--gold-400)' }} />}
                            </div>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{item.item_name}</div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.item_code} · {item.category} · {item.purity} · {Number(item.net_weight).toFixed(2)}g</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowGenerate(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleGenerate} disabled={selectedItems.length === 0}>
                  <Tag size={16} /> Generate {selectedItems.length} tag{selectedItems.length !== 1 ? 's' : ''}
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
