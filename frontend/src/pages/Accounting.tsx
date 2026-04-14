import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Topbar from '../components/Layout/Topbar';
import { accountingAPI } from '../services/api';
import { BookOpen, Plus, TrendingUp, TrendingDown, IndianRupee, Calendar, Wallet, ArrowUpRight, ArrowDownRight, ReceiptText } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export default function Accounting() {
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'daybook' | 'cashbook' | 'ledger' | 'pnl'>('daybook');
  const [summary, setSummary] = useState<any>({});
  const [pnlData, setPnlData] = useState<any>(null);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    type: 'expense', category: 'general', description: '', debit: '', credit: '',
    payment_mode: 'cash', customer_name: '', notes: '',
  });

  useEffect(() => { loadData(); }, [tab]);

  const loadData = async () => {
    setLoading(true);
    try {
      if (tab === 'daybook') {
        const res = await accountingAPI.daybook();
        setEntries(res.data.entries);
        setSummary(res.data.summary);
      } else if (tab === 'cashbook') {
        const res = await accountingAPI.cashbook();
        setEntries(res.data.entries);
        setSummary(res.data.summary);
      } else if (tab === 'pnl') {
        const res = await accountingAPI.pnl();
        setPnlData(res.data);
        setEntries([]);
      } else {
        const res = await accountingAPI.list();
        setEntries(res.data.entries);
      }
    } catch {
      setEntries([]);
      setSummary({ total_debit: 0, total_credit: 0, net: 0, cash_in: 0, cash_out: 0, balance: 0 });
      setPnlData({
        pnl: { income: 0, expenses: 0, profit: 0 },
        monthly: [],
      });
    } finally { setLoading(false); }
  };

  const handleCreate = async () => {
    try {
      await accountingAPI.create({
        ...form,
        debit: Number(form.debit) || 0,
        credit: Number(form.credit) || 0,
        date: new Date(),
      });
      setShowModal(false);
      loadData();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed to create entry'); }
  };

  const formatCurrency = (val: number) => `₹${Number(val).toLocaleString('en-IN', { minimumFractionDigits: 0 })}`;

  const typeColor = (type: string) => {
    switch (type) {
      case 'sale': case 'receipt': return 'badge-success';
      case 'purchase': return 'badge-warning';
      case 'expense': case 'payment': return 'badge-error';
      default: return 'badge-info';
    }
  };

  // Build PnL chart data
  const pnlChartData = pnlData?.monthly ? (() => {
    const months: Record<string, any> = {};
    pnlData.monthly.forEach((m: any) => {
      const month = m._id.month;
      if (!months[month]) months[month] = { month: month.slice(5), income: 0, expense: 0 };
      if (['sale', 'receipt'].includes(m._id.type)) months[month].income += m.total_credit || 0;
      if (['expense', 'purchase', 'payment'].includes(m._id.type)) months[month].expense += m.total_debit || 0;
    });
    return Object.values(months);
  })() : [];

  // Current date label
  const todayLabel = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

  // Tab display name
  const tabLabel = tab === 'daybook' ? 'Day Book' : tab === 'cashbook' ? 'Cash Book' : tab === 'pnl' ? 'P&L Statement' : 'General Ledger';

  return (
    <>
      <Topbar title="Accounting" />
      <div className="page-container">

        {/* Tab Navigation + Actions */}
        <div className="filter-bar" style={{ marginBottom: 20 }}>
          {(['daybook', 'cashbook', 'ledger', 'pnl'] as const).map(t => (
            <button key={t} className={`filter-chip ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
              {t === 'daybook' ? '📅 Day Book' : t === 'cashbook' ? '💰 Cash Book' : t === 'pnl' ? '📊 P&L' : '📒 Ledger'}
            </button>
          ))}
          <div style={{ flex: 1 }} />
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: 'var(--text-secondary)', marginRight: 8 }}>
            <Calendar size={14} style={{ color: 'var(--gold-400)' }} />
            {todayLabel}
          </span>
          <button className="btn btn-primary" onClick={() => { setForm({ type: 'expense', category: 'general', description: '', debit: '', credit: '', payment_mode: 'cash', customer_name: '', notes: '' }); setShowModal(true); }}>
            <Plus size={16} /> Add Entry
          </button>
        </div>

        {/* Summary Cards — Day Book / Cash Book / Ledger */}
        {tab !== 'pnl' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20, marginBottom: 24 }}>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">{tab === 'cashbook' ? 'Cash In' : 'Total Credit'}</span>
                <div className="kpi-icon green"><ArrowUpRight size={20} /></div>
              </div>
              <div className="kpi-value" style={{ color: 'var(--success)' }}>{formatCurrency(summary.total_credit || summary.cash_in || 0)}</div>
              <div className="kpi-sub">Incoming funds</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">{tab === 'cashbook' ? 'Cash Out' : 'Total Debit'}</span>
                <div className="kpi-icon red"><ArrowDownRight size={20} /></div>
              </div>
              <div className="kpi-value" style={{ color: 'var(--error)' }}>{formatCurrency(summary.total_debit || summary.cash_out || 0)}</div>
              <div className="kpi-sub">Outgoing funds</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Net Balance</span>
                <div className="kpi-icon gold"><IndianRupee size={20} /></div>
              </div>
              <div className="kpi-value">{formatCurrency(summary.net || summary.balance || 0)}</div>
              <div className="kpi-sub">Current balance</div>
            </div>
          </div>
        )}

        {/* P&L View */}
        {tab === 'pnl' && pnlData && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20, marginBottom: 24 }}>
              <div className="kpi-card">
                <div className="kpi-header"><span className="kpi-label">Total Income</span><div className="kpi-icon green"><TrendingUp size={20} /></div></div>
                <div className="kpi-value" style={{ color: 'var(--success)' }}>{formatCurrency(pnlData.pnl.income)}</div>
                <div className="kpi-sub">All revenue streams</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-header"><span className="kpi-label">Total Expenses</span><div className="kpi-icon red"><TrendingDown size={20} /></div></div>
                <div className="kpi-value" style={{ color: 'var(--error)' }}>{formatCurrency(pnlData.pnl.expenses)}</div>
                <div className="kpi-sub">All expenditures</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-header"><span className="kpi-label">Net Profit</span><div className="kpi-icon gold"><Wallet size={20} /></div></div>
                <div className="kpi-value" style={{ color: pnlData.pnl.profit >= 0 ? 'var(--gold-300)' : 'var(--error)' }}>{formatCurrency(pnlData.pnl.profit)}</div>
                <div className="kpi-sub">{pnlData.pnl.profit >= 0 ? 'Net positive' : 'Net loss'}</div>
              </div>
            </div>

            {pnlChartData.length > 0 ? (
              <div className="chart-card" style={{ marginBottom: 24 }}>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ReceiptText size={16} style={{ color: 'var(--gold-400)' }} /> Income vs Expenses (Monthly)
                </h3>
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={pnlChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                    <XAxis dataKey="month" stroke="#71717A" fontSize={11} />
                    <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => `₹${(v / 100000).toFixed(0)}L`} />
                    <Tooltip
                      contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }}
                      formatter={(v: any) => [`₹${(Number(v) / 100000).toFixed(2)}L`, '']}
                    />
                    <Bar dataKey="income" fill="#10B981" name="Income" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="expense" fill="#EF4444" name="Expenses" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="chart-card" style={{ marginBottom: 24 }}>
                <div className="empty-state" style={{ padding: '48px 20px' }}>
                  <ReceiptText style={{ width: 48, height: 48, opacity: 0.15, marginBottom: 16 }} />
                  <h3>No P&L Data</h3>
                  <p>Monthly income vs expense data will appear here once entries are recorded.</p>
                </div>
              </div>
            )}
          </>
        )}

        {/* Section Header for Table */}
        {tab !== 'pnl' && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
            <h3 style={{ fontFamily: 'Inter, sans-serif', letterSpacing: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-primary)' }}>
              <BookOpen size={16} style={{ color: 'var(--gold-400)' }} /> {tabLabel} Entries
            </h3>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
            </span>
          </div>
        )}

        {/* Transactions Table */}
        {tab !== 'pnl' && (
          <div className="data-table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ whiteSpace: 'nowrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Calendar size={13} /> Date
                    </span>
                  </th>
                  <th>Type</th><th>Description</th><th>Customer</th>
                  <th style={{ textAlign: 'right' }}>Debit (₹)</th>
                  <th style={{ textAlign: 'right' }}>Credit (₹)</th>
                  <th>Mode</th><th>By</th>
                </tr>
              </thead>
              <tbody>
                {loading ? Array.from({ length: 4 }).map((_, i) => (
                  <tr key={i}><td colSpan={8}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
                )) : entries.length === 0 ? (
                  <tr><td colSpan={8}>
                    <div className="empty-state" style={{ padding: '60px 20px' }}>
                      <BookOpen style={{ width: 56, height: 56, opacity: 0.15, marginBottom: 20 }} />
                      <h3>No Entries Yet</h3>
                      <p style={{ marginBottom: 20, maxWidth: 360 }}>Start recording your daily transactions — sales, purchases, expenses, and receipts — to maintain clean books.</p>
                      <button className="btn btn-primary" onClick={() => { setForm({ type: 'expense', category: 'general', description: '', debit: '', credit: '', payment_mode: 'cash', customer_name: '', notes: '' }); setShowModal(true); }}>
                        <Plus size={16} /> Add First Entry
                      </button>
                    </div>
                  </td></tr>
                ) : entries.map(e => (
                  <tr key={e._id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{new Date(e.date).toLocaleDateString('en-IN')}</td>
                    <td><span className={`badge ${typeColor(e.type)}`}>{e.type}</span></td>
                    <td style={{ maxWidth: 300 }}>{e.description}</td>
                    <td>{e.customer_name || '—'}</td>
                    <td style={{ fontWeight: 600, color: e.debit > 0 ? 'var(--error)' : 'var(--text-muted)', textAlign: 'right', fontFamily: 'monospace' }}>
                      {e.debit > 0 ? formatCurrency(e.debit) : '—'}
                    </td>
                    <td style={{ fontWeight: 600, color: e.credit > 0 ? 'var(--success)' : 'var(--text-muted)', textAlign: 'right', fontFamily: 'monospace' }}>
                      {e.credit > 0 ? formatCurrency(e.credit) : '—'}
                    </td>
                    <td><span className="badge badge-info" style={{ textTransform: 'uppercase' }}>{e.payment_mode}</span></td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{e.created_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Create Entry Modal */}
        {showModal && createPortal(
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 640 }}>
              <div className="modal-header">
                <h2>Add Accounting Entry</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Type *</label>
                    <select className="form-select" value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
                      <option value="sale">Sale</option><option value="purchase">Purchase</option>
                      <option value="expense">Expense</option><option value="receipt">Receipt</option>
                      <option value="payment">Payment</option><option value="adjustment">Adjustment</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Category</label>
                    <select className="form-select" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                      <option value="general">General</option><option value="jewellery_sale">Jewellery Sale</option>
                      <option value="gold_purchase">Gold Purchase</option><option value="silver_purchase">Silver Purchase</option>
                      <option value="utilities">Utilities</option><option value="rent">Rent</option>
                      <option value="salary">Salary</option><option value="maintenance">Maintenance</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">Description *</label>
                  <input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="e.g. Gold purchase from supplier" />
                </div>
                <div className="form-row form-grid-3">
                  <div className="form-group">
                    <label className="form-label">Debit (₹)</label>
                    <input className="form-input" type="number" value={form.debit} onChange={e => setForm({ ...form, debit: e.target.value })} placeholder="0" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Credit (₹)</label>
                    <input className="form-input" type="number" value={form.credit} onChange={e => setForm({ ...form, credit: e.target.value })} placeholder="0" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Payment Mode</label>
                    <select className="form-select" value={form.payment_mode} onChange={e => setForm({ ...form, payment_mode: e.target.value })}>
                      <option value="cash">Cash</option><option value="card">Card</option>
                      <option value="upi">UPI</option><option value="bank_transfer">Bank Transfer</option>
                      <option value="cheque">Cheque</option>
                    </select>
                  </div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Customer / Party Name</label>
                    <input className="form-input" value={form.customer_name} onChange={e => setForm({ ...form, customer_name: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Notes</label>
                    <input className="form-input" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleCreate} disabled={!form.description}>
                  <BookOpen size={16} /> Add Entry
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