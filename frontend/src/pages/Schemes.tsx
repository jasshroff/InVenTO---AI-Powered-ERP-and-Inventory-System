import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { schemesAPI, customerAPI, apiError } from '../services/api';
import { useSettings, useCan } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { PAYMENT_MODES } from '../utils/payments';
import { formatINR } from '../utils/business';
import { Coins, Plus, Search, BookOpen, IndianRupee, XCircle, Receipt, Printer } from 'lucide-react';

type Filter = 'active' | 'due' | 'matured' | 'redeemed' | 'closed' | '';
const fmt = (d?: string) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');

const planSummary = (p: any) => {
  const bonus = p.bonus_type === 'installments' ? `store adds ${p.bonus_value} instalment${p.bonus_value === 1 ? '' : 's'}`
    : p.bonus_type === 'percent' ? `${p.bonus_value}% bonus` : 'no bonus';
  return `${formatINR(p.installment_amount, 0)} × ${p.duration_months} months · ${p.scheme_type === 'weight' ? 'gold accumulated in grams' : 'fixed amount'} · ${bonus}`;
};

export default function Schemes() {
  const settings = useSettings()!;
  const navigate = useNavigate();
  const version = useLiveVersion('schemes');
  const can = useCan();
  const canManage = can('scheme_manage');

  const [tab, setTab] = useState<'members' | 'plans'>('members');
  const [filter, setFilter] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<any>({ enrollments: [], summary: {} });
  const [plans, setPlans] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<null | 'plan' | 'enroll' | 'pay' | 'close' | 'passbook'>(null);
  const [form, setForm] = useState<any>({});
  const [target, setTarget] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { load(); }, [filter, search, tab, version]);

  const load = async () => {
    setLoading(true);
    try {
      const [e, p] = await Promise.all([schemesAPI.enrollments({ status: filter || undefined, search: search || undefined }), schemesAPI.plans()]);
      setData(e.data);
      setPlans(p.data.plans);
    } catch (err) { toast.error(apiError(err, 'Could not load schemes.')); } finally { setLoading(false); }
  };

  const openEnroll = async () => {
    const active = plans.filter(p => p.is_active);
    if (!active.length) { toast.error(canManage ? 'Create a scheme plan first' : 'Ask a manager to create a scheme plan'); setTab('plans'); return; }
    try { setCustomers((await customerAPI.list({ limit: 1000 })).data.customers); } catch { setCustomers([]); }
    setForm({ plan_id: active[0].id, customer_id: '', nominee: '', pay_now: true, amount: String(active[0].installment_amount), mode: 'cash', reference: '' });
    setModal('enroll');
  };

  const submit = async () => {
    setSaving(true);
    try {
      if (modal === 'plan') {
        const body = { ...form, installment_amount: Number(form.installment_amount), duration_months: Number(form.duration_months), bonus_value: Number(form.bonus_value) };
        if (form.id) await schemesAPI.updatePlan(form.id, body); else await schemesAPI.createPlan(body);
        toast.success('Plan saved');
      } else if (modal === 'enroll') {
        if (!form.customer_id) { toast.error('Choose the customer'); setSaving(false); return; }
        const res = await schemesAPI.enroll({
          plan_id: form.plan_id, customer_id: form.customer_id, nominee: form.nominee,
          first_payment: form.pay_now ? { amount: Number(form.amount), mode: form.mode, reference: form.reference } : undefined,
        });
        toast.success(`Enrolled · ${res.data.enrollment.enrollment_no}${res.data.receipt_no ? ` · receipt ${res.data.receipt_no}` : ''}`);
      } else if (modal === 'pay') {
        const res = await schemesAPI.payInstallment(target.id, { amount: Number(form.amount), mode: form.mode, reference: form.reference });
        toast.success(`Receipt ${res.data.receipt_no}${res.data.enrollment.status === 'matured' ? ' · scheme matured!' : ''}`);
      } else if (modal === 'close') {
        if (!form.reason?.trim()) { toast.error('Enter the reason'); setSaving(false); return; }
        await schemesAPI.close(target.id, { reason: form.reason, refund_mode: form.refund_mode });
        toast.success('Scheme closed and refunded');
      }
      setModal(null);
      load();
    } catch (err) { toast.error(apiError(err, 'Could not save.')); } finally { setSaving(false); }
  };

  const statusBadge = (e: any) => {
    if (e.status === 'matured') return <span className="badge badge-success">matured</span>;
    if (e.status === 'redeemed') return <span className="badge badge-info">redeemed</span>;
    if (e.status === 'closed') return <span className="badge badge-error">closed</span>;
    if (e.next_due?.overdue) return <span className="badge badge-warning">{e.next_due.months_behind || 1} overdue</span>;
    return <span className="badge badge-gold">active</span>;
  };

  const selectedPlan = plans.find(p => p.id === form.plan_id);
  const s = data.summary || {};

  return (
    <>
      <Topbar title="Gold Savings Schemes" />
      <div className="page-container">
        <div className="kpi-grid" style={{ marginBottom: 20 }}>
          <div className="rate-pill"><span className="rate-label">Active members</span><span className="rate-value">{s.active ?? 0}</span></div>
          <div className="rate-pill"><span className="rate-label">Matured — ready to redeem</span><span className="rate-value">{s.matured ?? 0}</span></div>
          <div className="rate-pill"><span className="rate-label">Customer deposits held</span><span className="rate-value">{formatINR(s.deposits_held || 0, 0)}</span></div>
          <div className="rate-pill"><span className="rate-label">Overdue instalments</span><span className="rate-value" style={{ color: s.overdue ? 'var(--warning)' : undefined }}>{s.overdue ?? 0}</span></div>
        </div>

        <div className="filter-bar">
          <button className={`filter-chip ${tab === 'members' ? 'active' : ''}`} onClick={() => setTab('members')}><Coins size={12} /> Members</button>
          <button className={`filter-chip ${tab === 'plans' ? 'active' : ''}`} onClick={() => setTab('plans')}><BookOpen size={12} /> Plans ({plans.length})</button>
          {tab === 'members' && (
            <>
              <select className="form-select" value={filter} onChange={e => setFilter(e.target.value as Filter)} style={{ width: 190, padding: '8px 12px' }}>
                <option value="active">Active</option><option value="due">Due this month</option><option value="matured">Matured</option>
                <option value="redeemed">Redeemed</option><option value="closed">Closed</option><option value="">All</option>
              </select>
              <div style={{ position: 'relative' }}>
                <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input className="form-input" placeholder="Name, phone, scheme no." style={{ paddingLeft: 32, width: 220 }} value={search} onChange={e => setSearch(e.target.value)} />
              </div>
            </>
          )}
          <div style={{ flex: 1 }} />
          {tab === 'plans' && canManage && (
            <button className="btn btn-secondary" onClick={() => { setForm({ name: '', scheme_type: 'amount', installment_amount: '5000', duration_months: '11', bonus_type: 'installments', bonus_value: '1', description: '' }); setModal('plan'); }}>
              <Plus size={16} /> New plan
            </button>
          )}
          <button className="btn btn-primary" onClick={openEnroll}><Plus size={16} /> Enroll customer</button>
        </div>

        {tab === 'plans' && (
          <div className="charts-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
            {plans.length === 0 && <div className="chart-card"><div className="empty-state"><Coins className="empty-icon" /><h3>No plans yet</h3><p>Create a plan such as “Swarna Nidhi — ₹5,000 × 11 months, 12th month free”.</p></div></div>}
            {plans.map(p => (
              <div key={p.id} className="chart-card" style={{ opacity: p.is_active ? 1 : 0.55 }}>
                <h3>{p.name} {!p.is_active && <span className="badge badge-error">closed</span>}</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', lineHeight: 1.6 }}>{planSummary(p)}</p>
                {p.description && <p className="field-hint">{p.description}</p>}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{p.members} member{p.members === 1 ? '' : 's'}</span>
                  {canManage && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => { setForm({ ...p, installment_amount: String(p.installment_amount), duration_months: String(p.duration_months), bonus_value: String(p.bonus_value) }); setModal('plan'); }}>Edit</button>
                      <button className="btn btn-ghost btn-sm" onClick={async () => { await schemesAPI.updatePlan(p.id, { is_active: !p.is_active }); load(); }}>{p.is_active ? 'Close to new' : 'Reopen'}</button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'members' && (
          <div className="data-table-container">
            <table className="data-table">
              <thead><tr><th>Scheme no.</th><th>Customer</th><th>Plan</th><th>Paid</th><th style={{ textAlign: 'right' }}>Deposited</th><th style={{ textAlign: 'right' }}>Redeemable now</th><th>Next due</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {loading && !data.enrollments.length ? <tr><td colSpan={9}><div className="skeleton" style={{ height: 20 }} /></td></tr>
                  : data.enrollments.length === 0 ? <tr><td colSpan={9}><div className="empty-state"><Coins className="empty-icon" /><h3>No members here</h3><p>Enroll customers in a gold savings plan to build loyalty and advance sales.</p></div></td></tr>
                  : data.enrollments.map((e: any) => (
                    <tr key={e.id}>
                      <td style={{ fontFamily: 'monospace', color: 'var(--text-gold)' }}>{e.enrollment_no}</td>
                      <td>{e.customer_name}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{e.customer_phone}</div></td>
                      <td>{e.plan_name}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{e.scheme_type === 'weight' ? `${e.total_grams.toFixed(3)} g gold` : `${formatINR(e.installment_amount, 0)}/month`}</div></td>
                      <td>
                        <div className="progress-mini"><div style={{ width: `${e.installments_paid / e.duration_months * 100}%` }} /></div>
                        <span style={{ fontSize: '0.75rem' }}>{e.installments_paid}/{e.duration_months}</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>{formatINR(e.total_paid, 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600, color: 'var(--gold-300)' }}>
                        {['redeemed', 'closed'].includes(e.status) ? '—' : formatINR(e.redemption.value, 0)}
                        {e.redemption.bonus > 0 && !['redeemed', 'closed'].includes(e.status) && <div style={{ fontSize: '0.7rem', color: 'var(--success)' }}>incl. {formatINR(e.redemption.bonus, 0)} bonus</div>}
                      </td>
                      <td>{e.next_due?.date ? <span style={{ color: e.next_due.overdue ? 'var(--warning)' : undefined }}>{fmt(e.next_due.date)}</span> : e.status === 'redeemed' ? e.redeemed_invoice_number : '—'}</td>
                      <td>{statusBadge(e)}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button className="btn btn-ghost btn-sm btn-icon" title="Passbook" onClick={() => { setTarget(e); setModal('passbook'); }}><BookOpen size={14} /></button>
                          {e.status === 'active' && (
                            <button className="btn btn-ghost btn-sm btn-icon" title="Collect instalment" style={{ color: 'var(--success)' }}
                              onClick={() => { setTarget(e); setForm({ amount: String(e.installment_amount), mode: 'cash', reference: '' }); setModal('pay'); }}><IndianRupee size={14} /></button>
                          )}
                          {['active', 'matured'].includes(e.status) && (
                            <button className="btn btn-ghost btn-sm btn-icon" title="Redeem on a purchase" onClick={() => navigate(`/billing?scheme=${e.id}&customer=${e.customer_id}`)}><Receipt size={14} /></button>
                          )}
                          {canManage && ['active', 'matured'].includes(e.status) && (
                            <button className="btn btn-ghost btn-sm btn-icon" title="Close & refund" style={{ color: 'var(--error)' }}
                              onClick={() => { setTarget(e); setForm({ reason: '', refund_mode: 'cash' }); setModal('close'); }}><XCircle size={14} /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}

        {modal && createPortal(
          <div className="modal-overlay" onClick={() => setModal(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: modal === 'passbook' ? 720 : 560, width: '95%', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>{modal === 'plan' ? (form.id ? 'Edit plan' : 'New scheme plan') : modal === 'enroll' ? 'Enroll customer' : modal === 'pay' ? 'Collect instalment' : modal === 'close' ? 'Close scheme & refund' : 'Scheme passbook'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setModal(null)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                {modal === 'plan' && (
                  <>
                    <div className="form-group"><label className="form-label">Plan name *</label><input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Swarna Nidhi 11+1" autoFocus /></div>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Type</label>
                        <select className="form-select" value={form.scheme_type} onChange={e => setForm({ ...form, scheme_type: e.target.value })}>
                          <option value="amount">Fixed amount</option><option value="weight">Gold weight (grams)</option>
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Monthly ₹ {form.scheme_type === 'weight' ? '(minimum)' : ''}</label><input className="form-input" type="number" value={form.installment_amount} onChange={e => setForm({ ...form, installment_amount: e.target.value })} /></div>
                      <div className="form-group"><label className="form-label">Months (max 12)</label><input className="form-input" type="number" min={1} max={12} value={form.duration_months} onChange={e => setForm({ ...form, duration_months: e.target.value })} /></div>
                    </div>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Store bonus</label>
                        <select className="form-select" value={form.bonus_type} onChange={e => setForm({ ...form, bonus_type: e.target.value })}>
                          <option value="installments">Free instalments</option><option value="percent">% of amount</option><option value="none">None</option>
                        </select>
                      </div>
                      {form.bonus_type !== 'none' && <div className="form-group"><label className="form-label">{form.bonus_type === 'percent' ? 'Bonus %' : 'Instalments added by store'}</label><input className="form-input" type="number" value={form.bonus_value} onChange={e => setForm({ ...form, bonus_value: e.target.value })} /></div>}
                    </div>
                    <div className="form-group"><label className="form-label">Terms / description</label><input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="Redeemable on jewellery only; no cash refund of bonus" /></div>
                    {form.installment_amount && form.duration_months && (
                      <div className="alert-banner info">
                        {form.scheme_type === 'weight' ? 'Each instalment buys gold at that day’s 22K rate; at maturity the grams are valued at the current rate' : `Customer pays ${formatINR(Number(form.installment_amount) * Number(form.duration_months), 0)}`}
                        {form.bonus_type === 'installments' && Number(form.bonus_value) > 0 ? ` and gets ${formatINR(Number(form.installment_amount) * Number(form.bonus_value), 0)} extra from the store.` : form.bonus_type === 'percent' ? ` plus ${form.bonus_value}% bonus.` : '.'}
                      </div>
                    )}
                  </>
                )}

                {modal === 'enroll' && (
                  <>
                    <div className="form-group"><label className="form-label">Plan *</label>
                      <select className="form-select" value={form.plan_id} onChange={e => { const p = plans.find(x => x.id === e.target.value); setForm({ ...form, plan_id: e.target.value, amount: String(p?.installment_amount || '') }); }}>
                        {plans.filter(p => p.is_active).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                      {selectedPlan && <div className="field-hint">{planSummary(selectedPlan)}</div>}
                    </div>
                    <div className="form-group"><label className="form-label">Customer *</label>
                      <select className="form-select" value={form.customer_id} onChange={e => setForm({ ...form, customer_id: e.target.value })}>
                        <option value="">Select customer…</option>
                        {customers.map(c => <option key={c.id} value={c.id}>{c.full_name} · {c.phone}</option>)}
                      </select>
                    </div>
                    <div className="form-group"><label className="form-label">Nominee</label><input className="form-input" value={form.nominee} onChange={e => setForm({ ...form, nominee: e.target.value })} /></div>
                    <label className="check-row" style={{ marginBottom: 12 }}><input type="checkbox" checked={form.pay_now} onChange={e => setForm({ ...form, pay_now: e.target.checked })} /> Collect the first instalment now</label>
                    {form.pay_now && (
                      <div className="form-row form-grid-3">
                        <div className="form-group"><label className="form-label">Amount</label><input className="form-input" type="number" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></div>
                        <div className="form-group"><label className="form-label">Mode</label><select className="form-select" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                        <div className="form-group"><label className="form-label">Reference</label><input className="form-input" value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></div>
                      </div>
                    )}
                  </>
                )}

                {modal === 'pay' && target && (
                  <>
                    <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>
                      {target.enrollment_no} · {target.customer_name} · instalment {target.installments_paid + 1} of {target.duration_months}
                      {target.scheme_type === 'weight' && settings.metal_rates.gold_22k ? ` · credits gold at ₹${settings.metal_rates.gold_22k}/g (22K today)` : ''}
                    </p>
                    <div className="form-row form-grid-3">
                      <div className="form-group"><label className="form-label">Amount</label><input className="form-input" type="number" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} autoFocus /></div>
                      <div className="form-group"><label className="form-label">Mode</label><select className="form-select" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                      <div className="form-group"><label className="form-label">Reference</label><input className="form-input" value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></div>
                    </div>
                    {target.scheme_type === 'amount' && <div className="field-hint">Pay a multiple of {formatINR(target.installment_amount, 0)} to cover advance months.</div>}
                  </>
                )}

                {modal === 'close' && target && (
                  <>
                    <div className="alert-banner warning" style={{ marginBottom: 16 }}>
                      {target.customer_name} gets back the {formatINR(target.total_paid, 0)} deposited. No bonus is paid on closure.
                    </div>
                    <div className="form-group"><label className="form-label">Reason *</label><input className="form-input" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} autoFocus /></div>
                    <div className="form-group"><label className="form-label">Refund by</label><select className="form-select" value={form.refund_mode} onChange={e => setForm({ ...form, refund_mode: e.target.value })}>{PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                  </>
                )}

                {modal === 'passbook' && target && (
                  <div className="passbook">
                    <div className="passbook-head">
                      <div><strong>{settings.business_name}</strong><div>{target.plan_name}</div></div>
                      <div style={{ textAlign: 'right' }}><strong>{target.enrollment_no}</strong><div>{target.customer_name} · {target.customer_phone}</div></div>
                    </div>
                    <div className="kpi-grid" style={{ margin: '12px 0' }}>
                      <div className="rate-pill"><span className="rate-label">Started</span><span className="rate-value" style={{ fontSize: '0.95rem' }}>{fmt(target.start_date)}</span></div>
                      <div className="rate-pill"><span className="rate-label">Matures</span><span className="rate-value" style={{ fontSize: '0.95rem' }}>{fmt(target.maturity_date)}</span></div>
                      <div className="rate-pill"><span className="rate-label">Deposited</span><span className="rate-value" style={{ fontSize: '0.95rem' }}>{formatINR(target.total_paid, 0)}</span></div>
                      <div className="rate-pill"><span className="rate-label">Redeemable now</span><span className="rate-value" style={{ fontSize: '0.95rem' }}>{formatINR(target.redemption.value, 0)}</span></div>
                    </div>
                    <table className="data-table">
                      <thead><tr><th>#</th><th>Date</th><th>Receipt</th><th>Mode</th><th style={{ textAlign: 'right' }}>Amount</th>{target.scheme_type === 'weight' && <><th>Rate</th><th>Gold</th></>}</tr></thead>
                      <tbody>
                        {target.installments.map((i: any) => (
                          <tr key={i.number}><td>{i.number}</td><td>{fmt(i.date)}</td><td style={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>{i.receipt_no}</td><td>{i.mode}</td><td style={{ textAlign: 'right' }}>{formatINR(i.amount, 0)}</td>
                            {target.scheme_type === 'weight' && <><td>{formatINR(i.gold_rate, 0)}</td><td>{i.grams.toFixed(3)} g</td></>}</tr>
                        ))}
                        {target.installments.length === 0 && <tr><td colSpan={7} style={{ color: 'var(--text-muted)' }}>No instalments yet</td></tr>}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                {modal === 'passbook'
                  ? <button className="btn btn-secondary" onClick={() => window.print()}><Printer size={16} /> Print</button>
                  : <>
                    <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                    <button className={`btn ${modal === 'close' ? 'btn-danger' : 'btn-primary'}`} disabled={saving} onClick={submit}>{saving ? 'Saving…' : modal === 'close' ? 'Close & refund' : 'Save'}</button>
                  </>}
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
    </>
  );
}
