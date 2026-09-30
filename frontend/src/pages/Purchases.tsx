import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { purchasesAPI, customerAPI, apiError } from '../services/api';
import { useSettings } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { PAYMENT_MODES } from '../utils/payments';
import { GSTIN_RE, PHONE_RE, formatINR, normalizePhone } from '../utils/business';
import { Coins, Truck, Building2, Plus, IndianRupee, X } from 'lucide-react';

type Tab = 'old' | 'bills' | 'suppliers';
const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
const PRESETS = { gold: [['24K', 99.9], ['22K', 91.6], ['18K', 75], ['14K', 58.5]], silver: [['999', 99.9], ['925', 92.5], ['80%', 80]] } as const;

export default function Purchases() {
  const settings = useSettings()!;
  const states = useSelector((s: RootState) => s.settings.states);
  const [params] = useSearchParams();
  const version = useLiveVersion('accounts');
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) || 'old');
  const [loading, setLoading] = useState(true);
  const [oldData, setOldData] = useState<any>({ records: [], stock: {} });
  const [bills, setBills] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [modal, setModal] = useState<null | 'old' | 'bill' | 'supplier' | 'pay'>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => { load(); }, [tab, version]);

  const load = async () => {
    setLoading(true);
    try {
      if (tab === 'old') setOldData((await purchasesAPI.oldMetal()).data);
      if (tab === 'bills') { setBills((await purchasesAPI.bills()).data.bills); setSuppliers((await purchasesAPI.suppliers()).data.suppliers); }
      if (tab === 'suppliers') setSuppliers((await purchasesAPI.suppliers()).data.suppliers);
    } catch (err) { toast.error(apiError(err, 'Could not load purchases.')); } finally { setLoading(false); }
  };

  const openOld = async () => {
    try { setCustomers((await customerAPI.list({ limit: 1000 })).data.customers); } catch { setCustomers([]); }
    setForm({ metal: 'gold', description: '', gross_weight: '', purity_pct: '91.6', deduction_pct: '1', rate: '', customer_id: '', customer_name: '', customer_phone: '', seller_pan: '', payment_mode: 'cash' });
    setModal('old');
  };
  const openBill = async () => {
    if (suppliers.length === 0) { toast.error('Add a supplier first'); setTab('suppliers'); return; }
    setForm({ supplier_id: suppliers[0].id, bill_no: '', bill_date: new Date().toISOString().slice(0, 10), gst_rate: String(settings.gst_rate ?? 3), paid_amount: '', payment_mode: 'bank_transfer', notes: '',
      lines: [{ description: '', metal: 'gold', purity: '22K', weight: '', pieces: '', hsn: '7113', amount: '' }] });
    setModal('bill');
  };
  const openSupplier = (s?: any) => {
    setForm(s ? { ...s } : { name: '', contact_person: '', phone: '', email: '', gstin: '', state: settings.state, address: '' });
    setModal('supplier');
  };

  // Old gold preview (server recomputes)
  const oldRate = form.rate !== '' && form.rate !== undefined ? Number(form.rate) : (form.metal === 'silver' ? settings.metal_rates.silver : settings.metal_rates.gold_24k);
  const oldFine = Math.round((Number(form.gross_weight) || 0) * (Number(form.purity_pct) || 0) / 100 * 1000) / 1000;
  const oldValue = Math.round(oldFine * (oldRate || 0) * (1 - (Number(form.deduction_pct) || 0) / 100));

  // Supplier bill preview
  const billSupplier = suppliers.find(s => s.id === form.supplier_id);
  const billTaxable = (form.lines || []).reduce((s: number, l: any) => s + (Number(l.amount) || 0), 0);
  const supplierCode = billSupplier?.gstin?.slice(0, 2) || Object.entries(states).find(([, n]) => n === billSupplier?.state)?.[0] || '';
  const billInter = Boolean(supplierCode && settings.state_code && supplierCode !== settings.state_code);
  const billTax = billSupplier?.gstin ? Math.round(billTaxable * (Number(form.gst_rate) || 0)) / 100 : 0;

  const submit = async () => {
    setSaving(true);
    try {
      if (modal === 'old') {
        if (!form.customer_id && (!form.customer_name.trim() || !PHONE_RE.test(normalizePhone(form.customer_phone)))) {
          toast.error("Enter the seller's name and mobile"); setSaving(false); return;
        }
        const res = await purchasesAPI.buyOldMetal({ ...form, customer_phone: normalizePhone(form.customer_phone), rate: form.rate === '' ? undefined : Number(form.rate) });
        toast.success(`Voucher ${res.data.record.voucher_no} · paid ${formatINR(res.data.record.amount, 0)}`);
        (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 6000 }));
      } else if (modal === 'bill') {
        const res = await purchasesAPI.createBill({ ...form, paid_amount: Number(form.paid_amount) || 0, gst_rate: Number(form.gst_rate),
          lines: form.lines.map((l: any) => ({ ...l, amount: Number(l.amount), weight: Number(l.weight) || 0, pieces: Number(l.pieces) || 0 })) });
        toast.success(`Purchase ${res.data.purchase.voucher_no} recorded`);
        (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 6000 }));
      } else if (modal === 'supplier') {
        if (form.gstin && !GSTIN_RE.test(form.gstin)) { toast.error('GSTIN is not valid'); setSaving(false); return; }
        if (form.id) await purchasesAPI.updateSupplier(form.id, form); else await purchasesAPI.createSupplier(form);
        toast.success('Supplier saved');
      } else if (modal === 'pay') {
        const res = await purchasesAPI.payBill(form.bill.id, { amount: Number(form.amount), mode: form.mode, reference: form.reference });
        toast.success(`Payment ${res.data.voucher_no} recorded`);
        (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 6000 }));
      }
      setModal(null);
      load();
    } catch (err) { toast.error(apiError(err, 'Could not save.')); } finally { setSaving(false); }
  };

  const setStatus = async (r: any, status: string) => {
    try { await purchasesAPI.setOldMetalStatus(r.id, status); load(); } catch (err) { toast.error(apiError(err, 'Could not update.')); }
  };
  const setLine = (i: number, patch: any) => setForm({ ...form, lines: form.lines.map((l: any, idx: number) => (idx === i ? { ...l, ...patch } : l)) });

  return (
    <>
      <Topbar title="Purchases & Old Gold" />
      <div className="page-container">
        <div className="filter-bar">
          <button className={`filter-chip ${tab === 'old' ? 'active' : ''}`} onClick={() => setTab('old')}><Coins size={12} /> Old gold / silver</button>
          <button className={`filter-chip ${tab === 'bills' ? 'active' : ''}`} onClick={() => setTab('bills')}><Truck size={12} /> Supplier bills</button>
          <button className={`filter-chip ${tab === 'suppliers' ? 'active' : ''}`} onClick={() => setTab('suppliers')}><Building2 size={12} /> Suppliers</button>
          <div style={{ flex: 1 }} />
          {tab === 'old' && <button className="btn btn-primary" onClick={openOld}><Plus size={16} /> Buy old gold</button>}
          {tab === 'bills' && <button className="btn btn-primary" onClick={openBill}><Plus size={16} /> Record supplier bill</button>}
          {tab === 'suppliers' && <button className="btn btn-primary" onClick={() => openSupplier()}><Plus size={16} /> Add supplier</button>}
        </div>

        {tab === 'old' && (
          <>
            <div className="kpi-grid" style={{ marginBottom: 20 }}>
              {(['gold', 'silver'] as const).map(m => (
                <div className="kpi-card" key={m}>
                  <div className="kpi-header"><span className="kpi-label">Old {m} in stock</span><div className={`kpi-icon ${m === 'gold' ? 'gold' : 'blue'}`}><Coins size={18} /></div></div>
                  <div className="kpi-value">{(oldData.stock[m]?.fine || 0).toFixed(3)}g <small style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>fine</small></div>
                  <div className="kpi-sub">{(oldData.stock[m]?.gross || 0).toFixed(2)}g gross · paid {formatINR(oldData.stock[m]?.value || 0, 0)} · {oldData.stock[m]?.count || 0} lot(s)</div>
                </div>
              ))}
            </div>
            <div className="data-table-container">
              <table className="data-table">
                <thead><tr><th>Date</th><th>Voucher</th><th>From</th><th>Metal</th><th>Gross</th><th>Touch</th><th>Less</th><th>Fine</th><th>Rate</th><th style={{ textAlign: 'right' }}>Value</th><th>Status</th></tr></thead>
                <tbody>
                  {loading ? <tr><td colSpan={11}><div className="skeleton" style={{ height: 20 }} /></td></tr> : oldData.records.length === 0 ? (
                    <tr><td colSpan={11}><div className="empty-state"><Coins className="empty-icon" /><h3>No old metal yet</h3><p>Old gold taken in exchange on bills also appears here.</p></div></td></tr>
                  ) : oldData.records.map((r: any) => (
                    <tr key={r.id}>
                      <td>{fmtDate(r.date)}</td>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{r.voucher_no}<div style={{ color: 'var(--text-muted)' }}>{r.source === 'exchange' ? 'exchange on bill' : 'bought (URD)'}</div></td>
                      <td>{r.customer_name}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{r.customer_phone}</div></td>
                      <td style={{ textTransform: 'capitalize' }}>{r.metal}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{r.description}</div></td>
                      <td>{r.gross_weight}g</td><td>{r.purity_pct}%</td><td>{r.deduction_pct}%</td>
                      <td style={{ fontWeight: 600 }}>{r.fine_weight}g</td><td>{formatINR(r.rate, 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(r.amount, 0)}</td>
                      <td>
                        <select className="form-select" value={r.status} onChange={e => setStatus(r, e.target.value)} style={{ padding: '4px 8px', fontSize: '0.78rem', width: 140 }}>
                          <option value="in_stock">In stock</option><option value="melted">Melted</option><option value="sent_to_refinery">Sent to refinery</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === 'bills' && (
          <div className="data-table-container">
            <table className="data-table">
              <thead><tr><th>Date</th><th>Voucher</th><th>Supplier</th><th>Bill no.</th><th style={{ textAlign: 'right' }}>Taxable</th><th style={{ textAlign: 'right' }}>GST (ITC)</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Due</th><th></th></tr></thead>
              <tbody>
                {loading ? <tr><td colSpan={9}><div className="skeleton" style={{ height: 20 }} /></td></tr> : bills.length === 0 ? (
                  <tr><td colSpan={9}><div className="empty-state"><Truck className="empty-icon" /><h3>No supplier bills</h3><p>Record bullion and jewellery purchases to claim input tax credit.</p></div></td></tr>
                ) : bills.map(b => (
                  <tr key={b.id}>
                    <td>{fmtDate(b.bill_date)}</td>
                    <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{b.voucher_no}</td>
                    <td>{b.supplier_name}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{b.supplier_gstin || 'unregistered'}</div></td>
                    <td>{b.bill_no || '—'}</td>
                    <td style={{ textAlign: 'right' }}>{formatINR(b.taxable_amount)}</td>
                    <td style={{ textAlign: 'right' }}>{formatINR(b.total_tax)}<div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{b.igst_amount > 0 ? 'IGST' : b.total_tax > 0 ? 'CGST+SGST' : '—'}</div></td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(b.total)}</td>
                    <td style={{ textAlign: 'right', color: b.balance_due > 0 ? 'var(--warning)' : 'var(--success)' }}>{b.balance_due > 0 ? formatINR(b.balance_due) : 'Paid'}</td>
                    <td>{b.balance_due > 0 && <button className="btn btn-ghost btn-sm" onClick={() => { setForm({ bill: b, amount: String(b.balance_due), mode: 'bank_transfer', reference: '' }); setModal('pay'); }}><IndianRupee size={14} /> Pay</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'suppliers' && (
          <div className="data-table-container">
            <table className="data-table">
              <thead><tr><th>Name</th><th>GSTIN</th><th>State</th><th>Contact</th><th style={{ textAlign: 'right' }}>We owe</th><th></th></tr></thead>
              <tbody>
                {suppliers.length === 0 && !loading && <tr><td colSpan={6}><div className="empty-state"><Building2 className="empty-icon" /><h3>No suppliers</h3><p>Add bullion dealers, wholesalers and karigars.</p></div></td></tr>}
                {suppliers.map(s => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 600 }}>{s.name}</td>
                    <td style={{ fontFamily: 'monospace' }}>{s.gstin || '—'}</td>
                    <td>{s.state || '—'}</td>
                    <td>{[s.contact_person, s.phone].filter(Boolean).join(' · ') || '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600, color: s.balance_due > 0 ? 'var(--warning)' : undefined }}>{formatINR(s.balance_due || 0, 0)}</td>
                    <td><button className="btn btn-ghost btn-sm" onClick={() => openSupplier(s)}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {modal && createPortal(
          <div className="modal-overlay" onClick={() => setModal(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: modal === 'bill' ? 900 : 600, width: '95%', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>{modal === 'old' ? 'Buy old gold / silver' : modal === 'bill' ? 'Record supplier bill' : modal === 'pay' ? 'Pay supplier' : form.id ? 'Edit supplier' : 'Add supplier'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setModal(null)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                {modal === 'old' && (
                  <>
                    <div className="form-group"><label className="form-label">Seller *</label>
                      <select className="form-select" value={form.customer_id} onChange={e => setForm({ ...form, customer_id: e.target.value })}>
                        <option value="">New / walk-in seller…</option>
                        {customers.map(c => <option key={c.id} value={c.id}>{c.full_name} · {c.phone}</option>)}
                      </select>
                    </div>
                    {!form.customer_id && (
                      <div className="form-row form-grid-2">
                        <div className="form-group"><label className="form-label">Seller name *</label><input className="form-input" value={form.customer_name} onChange={e => setForm({ ...form, customer_name: e.target.value })} /></div>
                        <div className="form-group"><label className="form-label">Mobile *</label><input className="form-input" value={form.customer_phone} onChange={e => setForm({ ...form, customer_phone: e.target.value })} /></div>
                      </div>
                    )}
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Metal</label>
                        <select className="form-select" value={form.metal} onChange={e => setForm({ ...form, metal: e.target.value, purity_pct: e.target.value === 'silver' ? '92.5' : '91.6' })}>
                          <option value="gold">Gold</option><option value="silver">Silver</option>
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Gross weight (g) *</label><input className="form-input" type="number" step="0.001" value={form.gross_weight} onChange={e => setForm({ ...form, gross_weight: e.target.value })} autoFocus /></div>
                      <div className="form-group"><label className="form-label">Description</label><input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="Old bangles" /></div>
                    </div>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Touch / purity % *</label>
                        <input className="form-input" type="number" step="0.1" value={form.purity_pct} onChange={e => setForm({ ...form, purity_pct: e.target.value })} />
                        <div className="purity-presets">{PRESETS[form.metal as 'gold' | 'silver'].map(([l, p]) => <button type="button" key={l} className={Number(form.purity_pct) === p ? 'on' : ''} onClick={() => setForm({ ...form, purity_pct: String(p) })}>{l}</button>)}</div>
                      </div>
                      <div className="form-group"><label className="form-label">Less (melting) %</label><input className="form-input" type="number" step="0.1" value={form.deduction_pct} onChange={e => setForm({ ...form, deduction_pct: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Rate ₹/g (fine)</label><input className="form-input" type="number" value={form.rate} placeholder={String(oldRate || '')} onChange={e => setForm({ ...form, rate: e.target.value })} /></div>
                    </div>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Paid by</label>
                        <select className="form-select" value={form.payment_mode} onChange={e => setForm({ ...form, payment_mode: e.target.value })}>
                          {PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                        </select>
                      </div>
                      {oldValue > 200000 && <div className="form-group"><label className="form-label">Seller PAN * (above ₹2 lakh)</label><input className="form-input" value={form.seller_pan} onChange={e => setForm({ ...form, seller_pan: e.target.value.toUpperCase() })} maxLength={10} /></div>}
                    </div>
                    <div className="price-preview" style={{ marginTop: 8 }}>
                      Pay {formatINR(oldValue, 0)}
                      <small>{oldFine}g fine × {formatINR(oldRate || 0, 0)} less {form.deduction_pct || 0}%</small>
                    </div>
                    {form.payment_mode === 'cash' && oldValue > 10000 && <div className="alert-banner warning" style={{ marginTop: 12 }}>Cash above ₹10,000 to one person in a day is disallowed as expense under Sec 40A(3). Prefer bank/UPI.</div>}
                  </>
                )}

                {modal === 'bill' && (
                  <>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Supplier *</label>
                        <select className="form-select" value={form.supplier_id} onChange={e => setForm({ ...form, supplier_id: e.target.value })}>
                          {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Supplier bill no.</label><input className="form-input" value={form.bill_no} onChange={e => setForm({ ...form, bill_no: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Bill date</label><input className="form-input" type="date" value={form.bill_date} onChange={e => setForm({ ...form, bill_date: e.target.value })} /></div>
                    </div>
                    <label className="form-label">Lines</label>
                    {form.lines.map((l: any, i: number) => (
                      <div key={i} className="purchase-line">
                        <input className="form-input" placeholder="Description" value={l.description} onChange={e => setLine(i, { description: e.target.value })} />
                        <select className="form-select" value={l.metal} onChange={e => setLine(i, { metal: e.target.value })}>
                          <option value="gold">Gold</option><option value="silver">Silver</option><option value="diamond">Diamond</option><option value="platinum">Platinum</option><option value="other">Other</option>
                        </select>
                        <input className="form-input" placeholder="Purity" value={l.purity} onChange={e => setLine(i, { purity: e.target.value })} />
                        <input className="form-input" type="number" placeholder="Weight g" value={l.weight} onChange={e => setLine(i, { weight: e.target.value })} />
                        <input className="form-input" placeholder="HSN" value={l.hsn} onChange={e => setLine(i, { hsn: e.target.value })} />
                        <input className="form-input" type="number" placeholder="Taxable ₹" value={l.amount} onChange={e => setLine(i, { amount: e.target.value })} />
                        {form.lines.length > 1 && <button className="btn btn-ghost btn-sm btn-icon" onClick={() => setForm({ ...form, lines: form.lines.filter((_: any, idx: number) => idx !== i) })}><X size={14} /></button>}
                      </div>
                    ))}
                    <button className="btn btn-ghost btn-sm" onClick={() => setForm({ ...form, lines: [...form.lines, { description: '', metal: 'gold', purity: '', weight: '', pieces: '', hsn: '7113', amount: '' }] })}><Plus size={14} /> Add line</button>
                    <div style={{ display: 'flex', gap: 24, marginTop: 16, flexWrap: 'wrap', justifyContent: 'space-between' }}>
                      <div className="form-row form-grid-3" style={{ flex: 1 }}>
                        <div className="form-group"><label className="form-label">GST %</label><input className="form-input" type="number" value={form.gst_rate} onChange={e => setForm({ ...form, gst_rate: e.target.value })} /></div>
                        <div className="form-group"><label className="form-label">Paid now</label><input className="form-input" type="number" value={form.paid_amount} onChange={e => setForm({ ...form, paid_amount: e.target.value })} placeholder="0" /></div>
                        <div className="form-group"><label className="form-label">Paid by</label>
                          <select className="form-select" value={form.payment_mode} onChange={e => setForm({ ...form, payment_mode: e.target.value })}>
                            {PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                          </select>
                        </div>
                      </div>
                      <div className="bill-summary" style={{ width: 280 }}>
                        <div><span>Taxable</span><span>{formatINR(billTaxable)}</span></div>
                        {!billSupplier?.gstin ? <div><span>GST</span><span style={{ color: 'var(--text-muted)' }}>unregistered — no ITC</span></div>
                          : billInter ? <div><span>IGST (ITC)</span><span>{formatINR(billTax)}</span></div>
                          : <><div><span>CGST (ITC)</span><span>{formatINR(billTax / 2)}</span></div><div><span>SGST (ITC)</span><span>{formatINR(billTax / 2)}</span></div></>}
                        <div className="grand"><span>Bill total</span><span>{formatINR(billTaxable + billTax)}</span></div>
                      </div>
                    </div>
                  </>
                )}

                {modal === 'pay' && (
                  <>
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>{form.bill.voucher_no} · {form.bill.supplier_name} · due <strong>{formatINR(form.bill.balance_due)}</strong></p>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Amount</label><input className="form-input" type="number" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Mode</label>
                        <select className="form-select" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
                      </div>
                      <div className="form-group"><label className="form-label">Reference</label><input className="form-input" value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></div>
                    </div>
                  </>
                )}

                {modal === 'supplier' && (
                  <>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Name *</label><input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} autoFocus /></div>
                      <div className="form-group"><label className="form-label">GSTIN</label><input className="form-input" value={form.gstin} maxLength={15} onChange={e => setForm({ ...form, gstin: e.target.value.toUpperCase(), state: GSTIN_RE.test(e.target.value.toUpperCase()) ? states[e.target.value.slice(0, 2)] || form.state : form.state })} /></div>
                    </div>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">State</label>
                        <select className="form-select" value={form.state} onChange={e => setForm({ ...form, state: e.target.value })}>
                          <option value="">—</option>{Object.values(states).sort().map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Contact person</label><input className="form-input" value={form.contact_person} onChange={e => setForm({ ...form, contact_person: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Phone</label><input className="form-input" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
                    </div>
                    <div className="form-group"><label className="form-label">Address</label><input className="form-input" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></div>
                  </>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                <button className="btn btn-primary" disabled={saving} onClick={submit}>{saving ? 'Saving…' : 'Save'}</button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
    </>
  );
}
