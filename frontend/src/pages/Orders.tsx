import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { ordersAPI, customerAPI, apiError } from '../services/api';
import { useSettings, useCan, useItemTypes } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { PAYMENT_MODES } from '../utils/payments';
import { PURITY_OPTIONS, formatINR, rateFor, splitGst } from '../utils/business';
import { Wrench, Sparkles, Plus, Search, IndianRupee, Printer, PackageCheck, Truck, XCircle, Receipt } from 'lucide-react';

const STATUS_LABEL: Record<string, string> = {
  received: 'Received', at_karigar: 'With karigar', in_progress: 'In progress', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled',
};
const fmt = (d?: string) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—');
const today = () => new Date().toISOString().slice(0, 10);
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

export default function Orders() {
  const settings = useSettings()!;
  const navigate = useNavigate();
  const version = useLiveVersion('orders');
  const can = useCan();
  const itemTypes = useItemTypes();
  const canManage = can('order_manage');

  const [type, setType] = useState<'repair' | 'custom'>('repair');
  const [status, setStatus] = useState('open');
  const [search, setSearch] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [counts, setCounts] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<null | 'new' | 'advance' | 'deliver' | 'stock' | 'cancel'>(null);
  const [target, setTarget] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => { load(); }, [type, status, search, version]);

  const load = async () => {
    setLoading(true);
    try {
      const res = await ordersAPI.list({ type, status: status === 'all' ? undefined : status, search: search || undefined });
      setOrders(res.data.orders);
      setCounts(res.data.counts);
    } catch (err) { toast.error(apiError(err, 'Could not load orders.')); } finally { setLoading(false); }
  };

  const count = (t: string, pred: (s: string) => boolean) => counts.filter(c => c.type === t && pred(c.status)).reduce((s, c) => s + c.count, 0);

  const openNew = async () => {
    try { setCustomers((await customerAPI.list({ limit: 1000 })).data.customers); } catch { setCustomers([]); }
    setForm({
      order_type: type, customer_id: '', item_description: '', work_description: '', metal: 'gold', purity: '22K', pieces: '1',
      gross_weight_in: '', estimated_weight: '', rate_locked: '', estimated_cost: '', karigar_name: '', promised_date: inDays(type === 'repair' ? 7 : 21),
      advance_amount: '', advance_mode: 'cash', notes: '',
    });
    setModal('new');
  };

  const setOrderStatus = async (o: any, s: string) => {
    try { await ordersAPI.setStatus(o.id, { status: s }); load(); } catch (err) { toast.error(apiError(err, 'Could not update.')); }
  };

  // Repair delivery preview (server recomputes)
  const matRate = target && Number(form.material_weight) > 0 ? (form.material_rate !== '' && form.material_rate !== undefined ? Number(form.material_rate) : rateFor(settings.metal_rates, target.metal, target.purity || '22K')) : 0;
  const matValue = Math.round((Number(form.material_weight) || 0) * matRate * 100) / 100;
  const serviceTax = (Number(form.service_charge) || 0) * (settings.repair_gst_rate ?? 18) / 100;
  const matTax = matValue * (settings.gst_rate ?? 3) / 100;
  const deliverTotal = Math.round((Number(form.service_charge) || 0) + matValue + serviceTax + matTax);
  const advUse = target ? Math.min(target.advance_available || 0, deliverTotal) : 0;
  const toCollect = Math.max(0, deliverTotal - advUse);
  const inter = target ? splitGst(100, settings, { state: target.customer_state, gst_number: target.customer_gst }).inter : false;

  const submit = async () => {
    setSaving(true);
    try {
      if (modal === 'new') {
        if (!form.customer_id) { toast.error('Choose the customer'); setSaving(false); return; }
        const body: any = { ...form };
        if (Number(form.advance_amount) > 0) body.advance = { amount: Number(form.advance_amount), mode: form.advance_mode };
        const res = await ordersAPI.create(body);
        toast.success(`${res.data.order.order_no} booked`);
        setModal(null);
        // Same tab: a new window opened after the save is treated as a popup and blocked
        navigate(`/order/${res.data.order.id}`);
        return;
      }
      if (modal === 'advance') {
        const res = await ordersAPI.advance(target.id, { amount: Number(form.amount), mode: form.mode, reference: form.reference });
        toast.success(`Advance received · ${res.data.receipt_no}`);
      }
      if (modal === 'deliver') {
        const res = await ordersAPI.deliver(target.id, {
          service_charge: Number(form.service_charge) || 0, material_weight: Number(form.material_weight) || 0,
          material_rate: form.material_rate === '' ? undefined : Number(form.material_rate), gross_weight_out: Number(form.gross_weight_out),
          payments: toCollect > 0 ? [{ mode: form.mode, amount: toCollect, reference: form.reference }] : [], refund_mode: form.mode,
        });
        toast.success(`Delivered · invoice ${res.data.order.invoice_number}`);
        (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 7000 }));
        setModal(null);
        navigate(`/order/${target.id}`);
        return;
      }
      if (modal === 'stock') {
        const res = await ordersAPI.toStock(target.id, { ...form });
        toast.success(`Added to stock as ${res.data.item.item_code} — bill it from Billing`);
      }
      if (modal === 'cancel') {
        const res = await ordersAPI.cancel(target.id, form);
        toast.success(res.data.refunded ? `Cancelled · ${formatINR(res.data.refunded, 0)} refunded` : 'Order cancelled');
      }
      setModal(null);
      load();
    } catch (err) { toast.error(apiError(err, 'Could not save.')); } finally { setSaving(false); }
  };

  const isOpen = (o: any) => !['delivered', 'cancelled'].includes(o.status);

  return (
    <>
      <Topbar title="Orders & Repairs" />
      <div className="page-container">
        <div className="kpi-grid" style={{ marginBottom: 20 }}>
          <div className="rate-pill"><span className="rate-label">Repairs in workshop</span><span className="rate-value">{count('repair', s => !['delivered', 'cancelled', 'ready'].includes(s))}</span></div>
          <div className="rate-pill"><span className="rate-label">Repairs ready for pickup</span><span className="rate-value">{count('repair', s => s === 'ready')}</span></div>
          <div className="rate-pill"><span className="rate-label">Custom orders open</span><span className="rate-value">{count('custom', s => !['delivered', 'cancelled'].includes(s))}</span></div>
          <div className="rate-pill"><span className="rate-label">Custom pieces ready</span><span className="rate-value">{count('custom', s => s === 'ready')}</span></div>
        </div>

        <div className="filter-bar">
          <button className={`filter-chip ${type === 'repair' ? 'active' : ''}`} onClick={() => setType('repair')}><Wrench size={12} /> Repairs</button>
          <button className={`filter-chip ${type === 'custom' ? 'active' : ''}`} onClick={() => setType('custom')}><Sparkles size={12} /> Custom orders</button>
          <select className="form-select" value={status} onChange={e => setStatus(e.target.value)} style={{ width: 170, padding: '8px 12px' }}>
            <option value="open">Open</option><option value="ready">Ready</option><option value="overdue">Past promised date</option>
            <option value="delivered">Delivered</option><option value="cancelled">Cancelled</option><option value="all">All</option>
          </select>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" placeholder="Order no., customer, karigar" style={{ paddingLeft: 32, width: 230 }} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div style={{ flex: 1 }} />
          <button className="btn btn-primary" onClick={openNew}><Plus size={16} /> {type === 'repair' ? 'Take in repair' : 'Book custom order'}</button>
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead><tr><th>Order</th><th>Customer</th><th>Item & work</th><th>{type === 'repair' ? 'Wt in' : 'Est. wt · rate'}</th><th>Karigar</th><th>Promised</th><th style={{ textAlign: 'right' }}>Advance</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {loading && !orders.length ? <tr><td colSpan={9}><div className="skeleton" style={{ height: 20 }} /></td></tr>
                : orders.length === 0 ? <tr><td colSpan={9}><div className="empty-state">{type === 'repair' ? <Wrench className="empty-icon" /> : <Sparkles className="empty-icon" />}<h3>No {type === 'repair' ? 'repairs' : 'custom orders'} here</h3></div></td></tr>
                : orders.map(o => (
                  <tr key={o.id}>
                    <td style={{ fontFamily: 'monospace', color: 'var(--text-gold)' }}>{o.order_no}<div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{fmt(o.createdAt)}</div></td>
                    <td>{o.customer_name}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{o.customer_phone}</div></td>
                    <td style={{ maxWidth: 260 }}>{o.item_description}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{o.work_description || `${o.metal} ${o.purity}`}</div></td>
                    <td>{type === 'repair' ? `${o.gross_weight_in} g` : `${o.estimated_weight || '—'} g${o.rate_locked ? ` · ₹${o.rate_locked}/g locked` : ''}`}</td>
                    <td>{o.karigar_name || '—'}</td>
                    <td style={{ color: o.overdue ? 'var(--error)' : undefined }}>{fmt(o.promised_date)}{o.overdue ? ' ⚠' : ''}</td>
                    <td style={{ textAlign: 'right' }}>{o.advance_total ? formatINR(o.advance_total, 0) : '—'}{o.advance_available > 0 && o.advance_available !== o.advance_total ? <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{formatINR(o.advance_available, 0)} left</div> : null}</td>
                    <td>
                      {isOpen(o) ? (
                        <select className="form-select status-select" value={o.status} onChange={e => setOrderStatus(o, e.target.value)}>
                          {['received', 'at_karigar', 'in_progress', 'ready'].map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                        </select>
                      ) : <span className={`badge ${o.status === 'delivered' ? 'badge-success' : 'badge-error'}`}>{STATUS_LABEL[o.status]}</span>}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button className="btn btn-ghost btn-sm btn-icon" title="Print receipt / invoice" onClick={() => window.open(`/order/${o.id}`, '_blank')}><Printer size={14} /></button>
                        {isOpen(o) && <button className="btn btn-ghost btn-sm btn-icon" title="Take advance" onClick={() => { setTarget(o); setForm({ amount: '', mode: 'cash', reference: '' }); setModal('advance'); }}><IndianRupee size={14} /></button>}
                        {isOpen(o) && o.order_type === 'repair' && (
                          <button className="btn btn-ghost btn-sm btn-icon" title="Deliver & invoice" style={{ color: 'var(--success)' }}
                            onClick={() => { setTarget(o); setForm({ service_charge: String(o.estimated_cost || ''), material_weight: '', material_rate: '', gross_weight_out: String(o.gross_weight_in), mode: 'cash', reference: '' }); setModal('deliver'); }}><Truck size={14} /></button>
                        )}
                        {isOpen(o) && o.order_type === 'custom' && !o.inventory_id && canManage && (
                          <button className="btn btn-ghost btn-sm btn-icon" title="Piece ready — add to stock" style={{ color: 'var(--success)' }}
                            onClick={() => { setTarget(o); setForm({ item_name: o.item_description, category: ['gold', 'silver', 'diamond', 'platinum'].includes(o.metal) ? o.metal : 'gold', sub_category: itemTypes.some(t => t.id === 'other') ? 'other' : itemTypes[itemTypes.length - 1].id, purity: o.purity || '22K', gross_weight: String(o.estimated_weight || ''), net_weight: String(o.estimated_weight || ''), making_charge_type: 'per_gram', making_charge: '', stone_value: '', huid: '' }); setModal('stock'); }}><PackageCheck size={14} /></button>
                        )}
                        {isOpen(o) && o.order_type === 'custom' && o.inventory_id && (
                          <button className="btn btn-ghost btn-sm btn-icon" title="Bill to customer" style={{ color: 'var(--gold-400)' }} onClick={() => navigate(`/billing?customer=${o.customer_id}&item=${o.inventory_id}&order=${o.id}`)}><Receipt size={14} /></button>
                        )}
                        {isOpen(o) && canManage && <button className="btn btn-ghost btn-sm btn-icon" title="Cancel" style={{ color: 'var(--error)' }} onClick={() => { setTarget(o); setForm({ reason: '', refund_mode: 'cash' }); setModal('cancel'); }}><XCircle size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {modal && createPortal(
          <div className="modal-overlay" onClick={() => setModal(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 680, width: '95%', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>{modal === 'new' ? (form.order_type === 'repair' ? 'Take in repair' : 'Book custom order') : modal === 'advance' ? 'Take advance' : modal === 'deliver' ? 'Deliver repair' : modal === 'stock' ? 'Finished piece → stock' : 'Cancel order'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setModal(null)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                {modal === 'new' && (
                  <>
                    <div className="form-group"><label className="form-label">Customer *</label>
                      <select className="form-select" value={form.customer_id} onChange={e => setForm({ ...form, customer_id: e.target.value })}>
                        <option value="">Select customer…</option>
                        {customers.map(c => <option key={c.id} value={c.id}>{c.full_name} · {c.phone}</option>)}
                      </select>
                    </div>
                    <div className="form-group"><label className="form-label">{form.order_type === 'repair' ? 'Piece received *' : 'Piece to make *'}</label>
                      <input className="form-input" value={form.item_description} onChange={e => setForm({ ...form, item_description: e.target.value })} placeholder={form.order_type === 'repair' ? 'e.g. 22K gold chain, broken clasp' : 'e.g. Bridal necklace set as per photo'} autoFocus />
                    </div>
                    <div className="form-group"><label className="form-label">{form.order_type === 'repair' ? 'Work to be done' : 'Design details'}</label>
                      <input className="form-input" value={form.work_description} onChange={e => setForm({ ...form, work_description: e.target.value })} placeholder={form.order_type === 'repair' ? 'Replace clasp, polish' : 'Temple design, ruby stones, 45cm'} />
                    </div>
                    <div className="form-row form-grid-4">
                      <div className="form-group"><label className="form-label">Metal</label>
                        <select className="form-select" value={form.metal} onChange={e => setForm({ ...form, metal: e.target.value, purity: (PURITY_OPTIONS[e.target.value] || ['22K'])[0] })}>
                          <option value="gold">Gold</option><option value="silver">Silver</option><option value="diamond">Diamond</option><option value="platinum">Platinum</option>
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Purity</label>
                        <select className="form-select" value={form.purity} onChange={e => setForm({ ...form, purity: e.target.value })}>{(PURITY_OPTIONS[form.metal] || []).map(p => <option key={p}>{p}</option>)}</select>
                      </div>
                      {form.order_type === 'repair'
                        ? <div className="form-group"><label className="form-label">Weight in (g) *</label><input className="form-input" type="number" step="0.001" value={form.gross_weight_in} onChange={e => setForm({ ...form, gross_weight_in: e.target.value })} /></div>
                        : <div className="form-group"><label className="form-label">Approx. weight (g)</label><input className="form-input" type="number" step="0.1" value={form.estimated_weight} onChange={e => setForm({ ...form, estimated_weight: e.target.value })} /></div>}
                      <div className="form-group"><label className="form-label">Pieces</label><input className="form-input" type="number" min={1} value={form.pieces} onChange={e => setForm({ ...form, pieces: e.target.value })} /></div>
                    </div>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">{form.order_type === 'repair' ? 'Estimated charge ₹' : 'Estimated price ₹'}</label><input className="form-input" type="number" value={form.estimated_cost} onChange={e => setForm({ ...form, estimated_cost: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Karigar</label><input className="form-input" value={form.karigar_name} onChange={e => setForm({ ...form, karigar_name: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Promised date</label><input className="form-input" type="date" min={today()} value={form.promised_date} onChange={e => setForm({ ...form, promised_date: e.target.value })} /></div>
                    </div>
                    {form.order_type === 'custom' && (
                      <div className="form-group"><label className="form-label">Lock gold rate ₹/g (needs an advance)</label>
                        <input className="form-input" type="number" value={form.rate_locked} onChange={e => setForm({ ...form, rate_locked: e.target.value })} placeholder={`today ${rateFor(settings.metal_rates, form.metal, form.purity) || '—'}`} style={{ maxWidth: 220 }} />
                      </div>
                    )}
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Advance ₹</label><input className="form-input" type="number" value={form.advance_amount} onChange={e => setForm({ ...form, advance_amount: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Advance by</label><select className="form-select" value={form.advance_mode} onChange={e => setForm({ ...form, advance_mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                    </div>
                  </>
                )}

                {modal === 'advance' && target && (
                  <>
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>{target.order_no} · {target.customer_name} · advance so far {formatINR(target.advance_total || 0, 0)}</p>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Amount</label><input className="form-input" type="number" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} autoFocus /></div>
                      <div className="form-group"><label className="form-label">Mode</label><select className="form-select" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                      <div className="form-group"><label className="form-label">Reference</label><input className="form-input" value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></div>
                    </div>
                  </>
                )}

                {modal === 'deliver' && target && (
                  <>
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>{target.order_no} · {target.customer_name} · {target.item_description} · received {target.gross_weight_in} g</p>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Repair charge ₹ (before GST)</label><input className="form-input" type="number" value={form.service_charge} onChange={e => setForm({ ...form, service_charge: e.target.value })} autoFocus /></div>
                      <div className="form-group"><label className="form-label">Weight handed back (g) *</label><input className="form-input" type="number" step="0.001" value={form.gross_weight_out} onChange={e => setForm({ ...form, gross_weight_out: e.target.value })} /></div>
                    </div>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Metal added (g)</label><input className="form-input" type="number" step="0.001" value={form.material_weight} onChange={e => setForm({ ...form, material_weight: e.target.value })} placeholder="0" /></div>
                      {Number(form.material_weight) > 0 && <div className="form-group"><label className="form-label">Rate ₹/g</label><input className="form-input" type="number" value={form.material_rate} onChange={e => setForm({ ...form, material_rate: e.target.value })} placeholder={String(matRate || '')} /></div>}
                    </div>
                    {Number(form.gross_weight_out) > 0 && Number(form.gross_weight_out) < target.gross_weight_in - 0.01 && (
                      <div className="alert-banner warning" style={{ marginBottom: 12 }}>Piece is {(target.gross_weight_in - Number(form.gross_weight_out)).toFixed(3)} g lighter than received — explain the loss to the customer.</div>
                    )}
                    <div className="bill-summary" style={{ width: '100%' }}>
                      <div><span>Repair charge</span><span>{formatINR(Number(form.service_charge) || 0)}</span></div>
                      {matValue > 0 && <div><span>Metal added</span><span>{formatINR(matValue)}</span></div>}
                      <div><span>GST ({inter ? 'IGST' : 'CGST+SGST'}: {settings.repair_gst_rate ?? 18}% on service{matValue > 0 ? `, ${settings.gst_rate}% on metal` : ''})</span><span>{formatINR(serviceTax + matTax)}</span></div>
                      <div className="grand"><span>Invoice total</span><span>{formatINR(deliverTotal)}</span></div>
                      {advUse > 0 && <div style={{ color: 'var(--success)' }}><span>Less advance</span><span>- {formatINR(advUse)}</span></div>}
                      {(target.advance_available || 0) > deliverTotal && <div style={{ color: 'var(--warning)' }}><span>Advance to return</span><span>{formatINR((target.advance_available || 0) - deliverTotal)}</span></div>}
                      <div className="grand"><span>Collect now</span><span>{formatINR(toCollect)}</span></div>
                    </div>
                    <div className="form-row form-grid-2" style={{ marginTop: 12 }}>
                      <div className="form-group"><label className="form-label">{toCollect > 0 ? 'Collect by' : 'Return advance by'}</label><select className="form-select" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                      <div className="form-group"><label className="form-label">Reference</label><input className="form-input" value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></div>
                    </div>
                  </>
                )}

                {modal === 'stock' && target && (
                  <>
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>{target.order_no} for {target.customer_name}. The piece is added to stock, then billed from Billing with the advance adjusted{target.rate_locked ? ` and the locked rate of ₹${target.rate_locked}/g` : ''}.</p>
                    <div className="form-group"><label className="form-label">Item name</label><input className="form-input" value={form.item_name} onChange={e => setForm({ ...form, item_name: e.target.value })} /></div>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Category</label>
                        <select className="form-select" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>{settings.categories.map(c => <option key={c} value={c}>{c}</option>)}</select>
                      </div>
                      <div className="form-group"><label className="form-label">Type</label>
                        <select className="form-select" value={form.sub_category} onChange={e => setForm({ ...form, sub_category: e.target.value })}>{itemTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
                      </div>
                      <div className="form-group"><label className="form-label">Purity</label>
                        <select className="form-select" value={form.purity} onChange={e => setForm({ ...form, purity: e.target.value })}>{(PURITY_OPTIONS[form.category] || []).map(p => <option key={p}>{p}</option>)}</select>
                      </div>
                    </div>
                    <div className="form-row form-grid-4">
                      <div className="form-group"><label className="form-label">Gross wt *</label><input className="form-input" type="number" step="0.001" value={form.gross_weight} onChange={e => setForm({ ...form, gross_weight: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Net wt *</label><input className="form-input" type="number" step="0.001" value={form.net_weight} onChange={e => setForm({ ...form, net_weight: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Making ₹/g</label><input className="form-input" type="number" value={form.making_charge} onChange={e => setForm({ ...form, making_charge: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">HUID</label><input className="form-input" maxLength={6} value={form.huid} onChange={e => setForm({ ...form, huid: e.target.value.toUpperCase() })} /></div>
                    </div>
                  </>
                )}

                {modal === 'cancel' && target && (
                  <>
                    {target.advance_available > 0 && <div className="alert-banner warning" style={{ marginBottom: 16 }}>{formatINR(target.advance_available, 0)} advance will be refunded to {target.customer_name}.</div>}
                    <div className="form-group"><label className="form-label">Reason *</label><input className="form-input" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} autoFocus /></div>
                    <div className="form-group"><label className="form-label">Refund by</label><select className="form-select" value={form.refund_mode} onChange={e => setForm({ ...form, refund_mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                  </>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setModal(null)}>Back</button>
                <button className={`btn ${modal === 'cancel' ? 'btn-danger' : 'btn-primary'}`} disabled={saving} onClick={submit}>
                  {saving ? 'Saving…' : modal === 'deliver' ? `Deliver & invoice ${formatINR(deliverTotal, 0)}` : modal === 'cancel' ? 'Cancel order' : 'Save'}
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
