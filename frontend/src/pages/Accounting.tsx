import { Fragment, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { accountingAPI, apiError, downloadBlob } from '../services/api';
import { useCurrentUser, useSettings, useCan } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { PAYMENT_MODES } from '../utils/payments';
import { formatINR } from '../utils/business';
import {
  Wallet, Landmark, ArrowDownLeft, ArrowUpRight, Receipt, Plus, Trash2, Download, Scale, FileSpreadsheet, ChevronDown, ChevronRight,
} from 'lucide-react';

type Tab = 'overview' | 'daybook' | 'cash' | 'bank' | 'outstanding' | 'vouchers' | 'trial' | 'pnl' | 'gst';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'daybook', label: 'Day book' }, { id: 'cash', label: 'Cash book' },
  { id: 'bank', label: 'Bank book' }, { id: 'outstanding', label: 'Outstanding' }, { id: 'vouchers', label: 'Vouchers' },
  { id: 'trial', label: 'Trial balance' }, { id: 'pnl', label: 'Profit & loss' }, { id: 'gst', label: 'GST returns' },
];

const VOUCHER_LABELS: Record<string, string> = {
  sale: 'Sale', receipt: 'Receipt', purchase: 'Purchase', payment: 'Payment', old_gold: 'Old gold (URD)',
  expense: 'Expense', contra: 'Contra', journal: 'Journal', sales_return: 'Credit note',
  scheme_installment: 'Scheme instalment', scheme_refund: 'Scheme refund', order_advance: 'Order advance',
  advance_refund: 'Advance refund', repair_invoice: 'Repair invoice',
};

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
const thisMonth = () => today().slice(0, 7);
const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });

export default function Accounting() {
  const user = useCurrentUser();
  const settings = useSettings()!;
  const navigate = useNavigate();
  const version = useLiveVersion('accounts');
  const isOwner = user?.role === 'admin';
  const can = useCan();
  const tabs = TABS.filter(t => t.id !== 'pnl' || can('view_profit'));

  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [day, setDay] = useState(today());
  const [month, setMonth] = useState(thisMonth());
  const [voucherType, setVoucherType] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [expenseHeads, setExpenseHeads] = useState<{ code: string; name: string }[]>([]);

  const [modal, setModal] = useState<null | 'expense' | 'contra' | 'capital'>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => { accountingAPI.meta().then(r => setExpenseHeads(r.data.expense_accounts)).catch(() => undefined); }, []);
  useEffect(() => { load(); }, [tab, from, to, day, month, voucherType, version]);

  const load = async () => {
    setLoading(true);
    try {
      let res;
      switch (tab) {
        case 'overview': {
          const [pos, dayb] = await Promise.all([accountingAPI.position(), accountingAPI.daybook(today())]);
          setData({ position: pos.data, today: dayb.data });
          setLoading(false);
          return;
        }
        case 'daybook': res = await accountingAPI.daybook(day); break;
        case 'cash': res = await accountingAPI.ledger('CASH', { from, to }); break;
        case 'bank': res = await accountingAPI.ledger('BANK', { from, to }); break;
        case 'outstanding': res = await accountingAPI.outstanding(); break;
        case 'vouchers': res = await accountingAPI.vouchers({ from, to, type: voucherType || undefined }); break;
        case 'trial': res = await accountingAPI.trialBalance({ to }); break;
        case 'pnl': res = await accountingAPI.pnl({ from, to }); break;
        case 'gst': {
          const [g1, g3] = await Promise.all([accountingAPI.gstr1(month), accountingAPI.gstr3b(month)]);
          setData({ gstr1: g1.data, gstr3b: g3.data });
          setLoading(false);
          return;
        }
      }
      setData(res!.data);
    } catch (err) {
      toast.error(apiError(err, 'Could not load accounts.'));
      setData(null);
    } finally { setLoading(false); }
  };

  const openModal = (m: 'expense' | 'contra' | 'capital') => {
    setForm(m === 'expense' ? { account: 'EXP_GENERAL', amount: '', payment_mode: 'cash', description: '', paid_to: '', date: today() }
      : m === 'contra' ? { direction: 'deposit', amount: '', date: today(), narration: '' }
      : { direction: 'in', amount: '', payment_mode: 'cash', date: today(), narration: '' });
    setModal(m);
  };

  const submit = async () => {
    if (!(Number(form.amount) > 0)) { toast.error('Enter an amount'); return; }
    if (modal === 'expense' && !form.description.trim()) { toast.error('Describe the expense'); return; }
    setSaving(true);
    try {
      const body = { ...form, amount: Number(form.amount) };
      const res = modal === 'expense' ? await accountingAPI.expense(body) : modal === 'contra' ? await accountingAPI.contra(body) : await accountingAPI.capital(body);
      toast.success(`Voucher ${res.data.voucher.voucher_no} saved`);
      (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 6000 }));
      setModal(null);
      load();
    } catch (err) { toast.error(apiError(err, 'Could not save.')); } finally { setSaving(false); }
  };

  const deleteVoucher = async (v: any) => {
    if (!confirm(`Delete voucher ${v.voucher_no} (${formatINR(v.total)})?`)) return;
    try { await accountingAPI.deleteVoucher(v.id); toast.success('Voucher deleted'); load(); }
    catch (err) { toast.error(apiError(err, 'Could not delete.')); }
  };

  const downloadGst = async (section: string) => {
    try {
      const res = await accountingAPI.gstr1Csv(month, section);
      downloadBlob(res.data, `GSTR1_${section}_${month}.csv`);
    } catch (err) { toast.error(apiError(err, 'Download failed.')); }
  };

  const Kpi = ({ label, value, icon: Icon, tone = 'gold', sub }: any) => (
    <div className="kpi-card">
      <div className="kpi-header"><span className="kpi-label">{label}</span><div className={`kpi-icon ${tone}`}><Icon size={18} /></div></div>
      <div className="kpi-value" style={{ fontSize: '1.5rem' }}>{formatINR(value, 0)}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );

  const dateInputs = (showFrom = true) => (
    <>
      {showFrom && <><label>From</label><input type="date" className="form-input" value={from} max={to} onChange={e => setFrom(e.target.value)} /></>}
      <label>{showFrom ? 'To' : 'As on'}</label><input type="date" className="form-input" value={to} max={today()} onChange={e => setTo(e.target.value)} />
    </>
  );
  const dateRangeBar = (showFrom = true) => <div className="date-range">{dateInputs(showFrom)}</div>;

  const ledgerTable = (l: any) => (
    <>
      <div className="ledger-summary">
        <span>Opening <strong>{formatINR(l.opening)}</strong></span>
        <span style={{ color: 'var(--success)' }}>In <strong>{formatINR(l.total_debit)}</strong></span>
        <span style={{ color: 'var(--error)' }}>Out <strong>{formatINR(l.total_credit)}</strong></span>
        <span>Closing <strong style={{ color: 'var(--gold-300)' }}>{formatINR(l.closing)}</strong></span>
      </div>
      <div className="data-table-container">
        <table className="data-table">
          <thead><tr><th>Date</th><th>Voucher</th><th>Particulars</th><th style={{ textAlign: 'right' }}>In (Dr)</th><th style={{ textAlign: 'right' }}>Out (Cr)</th><th style={{ textAlign: 'right' }}>Balance</th></tr></thead>
          <tbody>
            {l.entries.length === 0 && <tr><td colSpan={6}><div className="empty-state" style={{ padding: 30 }}><p>No entries in this period</p></div></td></tr>}
            {l.entries.map((e: any) => (
              <tr key={e.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                <td><span className="badge badge-info">{VOUCHER_LABELS[e.voucher_type] || e.voucher_type}</span><div style={{ fontSize: '0.7rem', fontFamily: 'monospace', color: 'var(--text-muted)' }}>{e.voucher_no}</div></td>
                <td style={{ maxWidth: 360 }}>{e.narration}<div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{e.against} · {e.created_by_name}</div></td>
                <td style={{ textAlign: 'right', color: 'var(--success)' }}>{e.debit ? formatINR(e.debit) : ''}</td>
                <td style={{ textAlign: 'right', color: 'var(--error)' }}>{e.credit ? formatINR(e.credit) : ''}</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(e.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );

  const voucherLines = (v: any) => (
    <table className="voucher-lines">
      <tbody>
        {v.lines.map((l: any, i: number) => (
          <tr key={i}>
            <td>{l.debit ? 'Dr' : 'Cr'}</td>
            <td>{l.account_name}{l.party_name ? ` — ${l.party_name}` : ''}</td>
            <td style={{ textAlign: 'right' }}>{l.debit ? formatINR(l.debit) : ''}</td>
            <td style={{ textAlign: 'right' }}>{l.credit ? formatINR(l.credit) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  const voucherTable = (vouchers: any[], showDate: boolean) => (
    <div className="data-table-container">
      <table className="data-table">
        <thead><tr><th style={{ width: 28 }}></th>{showDate && <th>Date</th>}<th>Type</th><th>Voucher no.</th><th>Narration</th><th>By</th><th style={{ textAlign: 'right' }}>Amount</th><th></th></tr></thead>
        <tbody>
          {vouchers.length === 0 && <tr><td colSpan={8}><div className="empty-state" style={{ padding: 30 }}><p>No vouchers</p></div></td></tr>}
          {vouchers.map((v: any) => (
            <Fragment key={v.id}>
              <tr style={{ cursor: 'pointer' }} onClick={() => setExpanded(expanded === v.id ? null : v.id)}>
                <td>{expanded === v.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                {showDate && <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(v.date)}</td>}
                <td><span className="badge badge-info">{VOUCHER_LABELS[v.voucher_type] || v.voucher_type}</span></td>
                <td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{v.voucher_no}</td>
                <td style={{ maxWidth: 380 }}>{v.narration}</td>
                <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{v.created_by_name}</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(v.total)}</td>
                <td onClick={e => e.stopPropagation()}>
                  {isOwner && v.deletable && <button className="btn btn-ghost btn-sm btn-icon" title="Delete" style={{ color: 'var(--error)' }} onClick={() => deleteVoucher(v)}><Trash2 size={14} /></button>}
                </td>
              </tr>
              {expanded === v.id && <tr><td></td><td colSpan={showDate ? 7 : 6}>{voucherLines(v)}</td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderTab = () => {
    if (loading && !data) return <div className="skeleton" style={{ height: 300, borderRadius: 16 }} />;
    if (!data) return null;
    switch (tab) {
      case 'overview': {
        const p = data.position;
        const t = data.today;
        return (
          <>
            <div className="kpi-grid">
              <Kpi label="Cash in hand" value={p.cash} icon={Wallet} tone="green" sub={`Today: +${formatINR(t.cash.in, 0)} / −${formatINR(t.cash.out, 0)}`} />
              <Kpi label="Bank / UPI / card" value={p.bank} icon={Landmark} tone="blue" sub={`Today: +${formatINR(t.bank.in, 0)} / −${formatINR(t.bank.out, 0)}`} />
              <Kpi label="Customers owe you" value={p.receivables} icon={ArrowDownLeft} tone="gold" sub="Credit / udhaar outstanding" />
              <Kpi label="You owe suppliers" value={p.payables} icon={ArrowUpRight} tone="red" sub="Unpaid purchase bills" />
              <Kpi label="GST output" value={p.gst_output} icon={Receipt} tone="gold" sub="Collected on sales (all time)" />
              <Kpi label="GST input credit" value={p.gst_input} icon={Receipt} tone="green" sub="Paid on purchases (all time)" />
              <Kpi label="Net GST liability" value={p.gst_net_payable} icon={Scale} tone={p.gst_net_payable > 0 ? 'red' : 'green'} sub="Output − input, before payments to govt" />
            </div>
            <div className="chart-card" style={{ marginTop: 20 }}>
              <h3>Today's vouchers</h3>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                {Object.entries(t.by_type).length === 0 && <p style={{ color: 'var(--text-muted)' }}>Nothing recorded yet today.</p>}
                {Object.entries(t.by_type).map(([type, v]: any) => (
                  <div key={type} className="rate-pill" style={{ flex: '0 1 180px' }}>
                    <span className="rate-label">{VOUCHER_LABELS[type] || type} · {v.count}</span>
                    <span className="rate-value" style={{ fontSize: '1rem' }}>{formatINR(v.total, 0)}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        );
      }
      case 'daybook':
        return (
          <>
            <div className="date-range"><label>Date</label><input type="date" className="form-input" value={day} max={today()} onChange={e => setDay(e.target.value)} /></div>
            <div className="kpi-grid" style={{ marginBottom: 16 }}>
              <Kpi label="Cash: opening → closing" value={data.cash.closing} icon={Wallet} tone="green" sub={`Opened ${formatINR(data.cash.opening, 0)} · in ${formatINR(data.cash.in, 0)} · out ${formatINR(data.cash.out, 0)}`} />
              <Kpi label="Bank: opening → closing" value={data.bank.closing} icon={Landmark} tone="blue" sub={`Opened ${formatINR(data.bank.opening, 0)} · in ${formatINR(data.bank.in, 0)} · out ${formatINR(data.bank.out, 0)}`} />
            </div>
            {voucherTable(data.vouchers, false)}
          </>
        );
      case 'cash':
      case 'bank':
        return <>{dateRangeBar()}{ledgerTable(data)}</>;
      case 'outstanding':
        return (
          <div className="charts-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            {[['Customers owe you', data.receivables, data.total_receivable, true], ['You owe suppliers', data.payables, data.total_payable, false]].map(([title, groups, total, isRecv]: any) => (
              <div className="chart-card" key={title}>
                <h3>{title} <span style={{ marginLeft: 'auto', color: 'var(--gold-300)' }}>{formatINR(total, 0)}</span></h3>
                {groups.length === 0 && <p style={{ color: 'var(--text-muted)' }}>Nothing outstanding.</p>}
                {groups.map((g: any) => (
                  <div key={String(g.id || g.name)} className="outstanding-row">
                    <div>
                      <div style={{ fontWeight: 600 }}>{g.name}</div>
                      <div style={{ fontSize: '0.75rem', color: g.oldest_days > 30 ? 'var(--error)' : 'var(--text-muted)' }}>
                        {g.documents.length} bill{g.documents.length === 1 ? '' : 's'} · oldest {g.oldest_days} day{g.oldest_days === 1 ? '' : 's'}{g.phone ? ` · ${g.phone}` : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 700 }}>{formatINR(g.total_due, 0)}</div>
                      <button className="btn btn-ghost btn-sm" onClick={() => navigate(isRecv ? '/billing?filter=due' : '/purchases?tab=bills')}>{isRecv ? 'Collect' : 'Pay'} →</button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      case 'vouchers':
        return (
          <>
            <div className="date-range">
              {dateInputs()}
              <select className="form-select" value={voucherType} onChange={e => setVoucherType(e.target.value)} style={{ width: 180 }}>
                <option value="">All vouchers</option>
                {Object.entries(VOUCHER_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            {voucherTable(data.vouchers, true)}
          </>
        );
      case 'trial':
        return (
          <>
            {dateRangeBar(false)}
            <div className="data-table-container">
              <table className="data-table">
                <thead><tr><th>Account</th><th>Group</th><th style={{ textAlign: 'right' }}>Debit</th><th style={{ textAlign: 'right' }}>Credit</th></tr></thead>
                <tbody>
                  {data.accounts.map((a: any) => (
                    <tr key={a.code}>
                      <td>{a.name}</td><td style={{ textTransform: 'capitalize', color: 'var(--text-muted)' }}>{a.group}</td>
                      <td style={{ textAlign: 'right' }}>{a.debit ? formatINR(a.debit) : ''}</td>
                      <td style={{ textAlign: 'right' }}>{a.credit ? formatINR(a.credit) : ''}</td>
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 700 }}>
                    <td>Total {data.balanced ? <span className="badge badge-success" style={{ marginLeft: 8 }}>balanced</span> : <span className="badge badge-error" style={{ marginLeft: 8 }}>not balanced</span>}</td><td></td>
                    <td style={{ textAlign: 'right' }}>{formatINR(data.total_debit)}</td><td style={{ textAlign: 'right' }}>{formatINR(data.total_credit)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        );
      case 'pnl':
        return (
          <>
            {dateRangeBar()}
            <div className="kpi-grid">
              <Kpi label="Sales (net of GST)" value={data.total_income} icon={ArrowDownLeft} tone="green" />
              <Kpi label="Purchases (incl. old gold)" value={data.total_purchases} icon={ArrowUpRight} tone="red" />
              <Kpi label="Shop expenses" value={data.total_expenses} icon={Receipt} tone="red" />
              <Kpi label="Net profit (cash basis)" value={data.net_profit} icon={Scale} tone={data.net_profit >= 0 ? 'gold' : 'red'} />
            </div>
            <div className="charts-grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 20 }}>
              <div className="chart-card">
                <h3>Income</h3>
                {data.income.map((a: any) => <div key={a.code} className="pnl-row"><span>{a.name}</span><span>{formatINR(a.amount)}</span></div>)}
                <h3 style={{ marginTop: 16 }}>Purchases</h3>
                {data.purchases.map((a: any) => <div key={a.code} className="pnl-row"><span>{a.name}</span><span>{formatINR(a.amount)}</span></div>)}
                <div className="pnl-row total"><span>Gross profit</span><span>{formatINR(data.gross_profit)}</span></div>
              </div>
              <div className="chart-card">
                <h3>Expenses</h3>
                {data.expenses.length === 0 && <p style={{ color: 'var(--text-muted)' }}>No expenses recorded.</p>}
                {data.expenses.map((a: any) => <div key={a.code} className="pnl-row"><span>{a.name}</span><span>{formatINR(a.amount)}</span></div>)}
                <div className="pnl-row total"><span>Net profit</span><span>{formatINR(data.net_profit)}</span></div>
                {data.item_margin && (
                  <div className="alert-banner info" style={{ marginTop: 16 }}>
                    Margin on {data.item_margin.pieces} sold piece(s) with a recorded purchase cost: {formatINR(data.item_margin.margin)} on sales of {formatINR(data.item_margin.sales)}.
                  </div>
                )}
                <p className="field-hint" style={{ marginTop: 12 }}>{data.note}</p>
              </div>
            </div>
          </>
        );
      case 'gst': {
        const g1 = data.gstr1;
        const g3 = data.gstr3b;
        const taxCols = (r: any) => (<><td style={{ textAlign: 'right' }}>{formatINR(r.taxable)}</td><td style={{ textAlign: 'right' }}>{formatINR(r.igst)}</td><td style={{ textAlign: 'right' }}>{formatINR(r.cgst)}</td><td style={{ textAlign: 'right' }}>{formatINR(r.sgst)}</td></>);
        const section = (title: string, csv: string, head: string[], rows: any[], render: (r: any) => any) => (
          <div className="chart-card" style={{ marginBottom: 16 }}>
            <h3>{title} <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: '0.8rem' }}>({rows.length})</span>
              <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={() => downloadGst(csv)}><Download size={14} /> CSV</button></h3>
            {rows.length === 0 ? <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Nothing to report.</p> : (
              <div className="data-table-container" style={{ overflowX: 'auto' }}>
                <table className="data-table"><thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(render)}</tbody></table>
              </div>
            )}
          </div>
        );
        return (
          <>
            <div className="date-range">
              <label>Return period</label><input type="month" className="form-input" value={month} max={thisMonth()} onChange={e => setMonth(e.target.value)} />
              <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>GSTIN {g1.gstin || <span style={{ color: 'var(--warning)' }}>not set in Settings</span>} · {g1.legal_name}</span>
            </div>

            <div className="chart-card" style={{ marginBottom: 16 }}>
              <h3><FileSpreadsheet size={16} style={{ color: 'var(--gold-400)' }} /> GSTR-3B summary</h3>
              <div className="data-table-container">
                <table className="data-table">
                  <thead><tr><th></th><th style={{ textAlign: 'right' }}>Taxable</th><th style={{ textAlign: 'right' }}>IGST</th><th style={{ textAlign: 'right' }}>CGST</th><th style={{ textAlign: 'right' }}>SGST</th></tr></thead>
                  <tbody>
                    <tr><td>3.1(a) Outward taxable supplies (net of credit notes)</td>{taxCols(g3.outward)}</tr>
                    <tr><td>4(A) Input tax credit ({g3.itc.bills} purchase bill{g3.itc.bills === 1 ? '' : 's'})</td><td></td><td style={{ textAlign: 'right' }}>{formatINR(g3.itc.igst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.itc.cgst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.itc.sgst)}</td></tr>
                    <tr style={{ fontWeight: 700 }}><td>Tax payable in cash after set-off</td><td style={{ textAlign: 'right' }}>{formatINR(g3.tax_payable_in_cash.total)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.tax_payable_in_cash.igst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.tax_payable_in_cash.cgst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.tax_payable_in_cash.sgst)}</td></tr>
                    <tr><td style={{ color: 'var(--text-muted)' }}>Credit carried forward</td><td></td><td style={{ textAlign: 'right' }}>{formatINR(g3.credit_carried_forward.igst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.credit_carried_forward.cgst)}</td><td style={{ textAlign: 'right' }}>{formatINR(g3.credit_carried_forward.sgst)}</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="field-hint">Set-off follows the IGST → CGST/SGST order of the CGST Act. Verify with your CA before filing.</p>
            </div>

            <div className="kpi-grid" style={{ marginBottom: 16 }}>
              <div className="rate-pill"><span className="rate-label">Invoices</span><span className="rate-value">{g1.documents.total} <small style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{g1.documents.from} … {g1.documents.to}</small></span></div>
              <div className="rate-pill"><span className="rate-label">Cancelled</span><span className="rate-value">{g1.documents.cancelled}</span></div>
              <div className="rate-pill"><span className="rate-label">Taxable value</span><span className="rate-value">{formatINR(g1.totals.taxable, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Tax on invoices</span><span className="rate-value">{formatINR(g1.totals.igst + g1.totals.cgst + g1.totals.sgst, 0)}</span></div>
            </div>

            {section('GSTR-1 · B2B (customers with GSTIN)', 'b2b', ['Invoice', 'Date', 'Customer', 'GSTIN', 'Place of supply', 'Taxable', 'IGST', 'CGST', 'SGST'], g1.b2b,
              (r: any) => <tr key={r.invoice_number}><td style={{ fontFamily: 'monospace' }}>{r.invoice_number}</td><td>{fmtDate(r.date)}</td><td>{r.customer_name}</td><td style={{ fontFamily: 'monospace' }}>{r.gstin}</td><td>{r.place_of_supply}</td>{taxCols(r)}</tr>)}
            {section('GSTR-1 · B2C Large (inter-state above ₹1 lakh)', 'b2cl', ['Invoice', 'Date', 'Place of supply', 'Value', 'Taxable', 'IGST'], g1.b2cl,
              (r: any) => <tr key={r.invoice_number}><td style={{ fontFamily: 'monospace' }}>{r.invoice_number}</td><td>{fmtDate(r.date)}</td><td>{r.place_of_supply}</td><td>{formatINR(r.invoice_value)}</td><td>{formatINR(r.taxable)}</td><td>{formatINR(r.igst)}</td></tr>)}
            {section('GSTR-1 · B2C Small (state-wise summary)', 'b2cs', ['Place of supply', 'Type', 'Rate', 'Invoices', 'Taxable', 'IGST', 'CGST', 'SGST'], g1.b2cs,
              (r: any) => <tr key={r.place_of_supply + r.rate}><td>{r.place_of_supply}</td><td>{r.type}</td><td>{r.rate}%</td><td>{r.invoices}</td>{taxCols(r)}</tr>)}
            {section('GSTR-1 · HSN summary', 'hsn', ['HSN', 'Description', 'UQC', 'Qty (g)', 'Pieces', 'Taxable', 'IGST', 'CGST', 'SGST'], g1.hsn,
              (r: any) => <tr key={r.hsn}><td style={{ fontFamily: 'monospace' }}>{r.hsn}</td><td>{r.description}</td><td>{r.uqc}</td><td>{r.quantity}</td><td>{r.pieces}</td>{taxCols(r)}</tr>)}
            {section('GSTR-1 · Credit notes (cancelled invoices)', 'cdn', ['Note', 'Date', 'Against', 'Party', 'Taxable', 'IGST', 'CGST', 'SGST'], g1.credit_notes,
              (r: any) => <tr key={r.note_number}><td style={{ fontFamily: 'monospace' }}>{r.note_number}</td><td>{fmtDate(r.date)}</td><td>{r.invoice_number}</td><td>{r.customer_name}</td>{taxCols(r)}</tr>)}
          </>
        );
      }
    }
  };

  return (
    <>
      <Topbar title="Accounts & GST" />
      <div className="page-container">
        <div className="filter-bar" style={{ marginBottom: 20 }}>
          {tabs.map(t => <button key={t.id} className={`filter-chip ${tab === t.id ? 'active' : ''}`} onClick={() => { setData(null); setTab(t.id); }}>{t.label}</button>)}
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary btn-sm" onClick={() => openModal('contra')}><Landmark size={14} /> Cash ⇄ bank</button>
          {isOwner && <button className="btn btn-secondary btn-sm" onClick={() => openModal('capital')}><Wallet size={14} /> Capital / drawings</button>}
          <button className="btn btn-primary btn-sm" onClick={() => openModal('expense')}><Plus size={14} /> Expense</button>
        </div>

        {renderTab()}

        {modal && createPortal(
          <div className="modal-overlay" onClick={() => setModal(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
              <div className="modal-header">
                <h2>{modal === 'expense' ? 'Record expense' : modal === 'contra' ? 'Cash deposit / withdrawal' : 'Capital, opening balance or drawings'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setModal(null)}>✕</button>
              </div>
              <div className="modal-body">
                {modal === 'expense' && (
                  <>
                    <div className="form-row form-grid-2">
                      <div className="form-group"><label className="form-label">Expense head</label>
                        <select className="form-select" value={form.account} onChange={e => setForm({ ...form, account: e.target.value })}>
                          {expenseHeads.map(h => <option key={h.code} value={h.code}>{h.name}</option>)}
                        </select>
                      </div>
                      <div className="form-group"><label className="form-label">Paid to</label>
                        <input className="form-input" value={form.paid_to} onChange={e => setForm({ ...form, paid_to: e.target.value })} placeholder="Landlord, karigar, MPEB…" />
                      </div>
                    </div>
                    <div className="form-group"><label className="form-label">Description *</label>
                      <input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="e.g. Shop rent for October" autoFocus />
                    </div>
                  </>
                )}
                {modal === 'contra' && (
                  <div className="form-group"><label className="form-label">Type</label>
                    <select className="form-select" value={form.direction} onChange={e => setForm({ ...form, direction: e.target.value })}>
                      <option value="deposit">Cash deposited into bank</option><option value="withdraw">Cash withdrawn from bank</option>
                    </select>
                  </div>
                )}
                {modal === 'capital' && (
                  <div className="form-group"><label className="form-label">Type</label>
                    <select className="form-select" value={form.direction} onChange={e => setForm({ ...form, direction: e.target.value })}>
                      <option value="in">Capital introduced / opening balance</option><option value="out">Owner drawings</option>
                    </select>
                  </div>
                )}
                <div className="form-row form-grid-3">
                  <div className="form-group"><label className="form-label">Amount *</label>
                    <input className="form-input" type="number" min={0} value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} />
                  </div>
                  {modal !== 'contra' && (
                    <div className="form-group"><label className="form-label">Paid by</label>
                      <select className="form-select" value={form.payment_mode} onChange={e => setForm({ ...form, payment_mode: e.target.value })}>
                        {PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="form-group"><label className="form-label">Date</label>
                    <input className="form-input" type="date" value={form.date} max={today()} onChange={e => setForm({ ...form, date: e.target.value })} />
                  </div>
                </div>
                {modal !== 'expense' && (
                  <div className="form-group"><label className="form-label">Narration</label>
                    <input className="form-input" value={form.narration} onChange={e => setForm({ ...form, narration: e.target.value })} />
                  </div>
                )}
                {modal === 'expense' && form.payment_mode === 'cash' && Number(form.amount) > 10000 && (
                  <div className="alert-banner warning">Cash expense above ₹10,000 to one party in a day is disallowed under Sec 40A(3). Prefer bank/UPI.</div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                <button className="btn btn-primary" disabled={saving} onClick={submit}>{saving ? 'Saving…' : 'Save voucher'}</button>
              </div>
            </div>
          </div>,
          document.body
        )}
        <p className="field-hint" style={{ marginTop: 16 }}>Books are kept automatically in double entry for {settings.business_name}: every bill, receipt, purchase, old-gold deal and expense posts its own voucher.</p>
      </div>
    </>
  );
}
