import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { reportsAPI, apiError, downloadBlob } from '../services/api';
import { useLiveVersion } from '../hooks/useLive';
import { CATEGORY_LABELS, formatINR } from '../utils/business';
import { Download, Gem, Users, FileText } from 'lucide-react';

type Tab = 'sales' | 'stock' | 'staff';
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };

export default function Reports() {
  const [tab, setTab] = useState<Tab>('sales');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const billing = useLiveVersion('billing');
  const inventory = useLiveVersion('inventory');

  useEffect(() => { load(); }, [tab, from, to, billing, inventory]);

  const load = async () => {
    setLoading(true);
    try {
      const res = tab === 'sales' ? await reportsAPI.salesRegister({ from, to })
        : tab === 'stock' ? await reportsAPI.stockValuation()
        : await reportsAPI.staffPerformance({ from, to });
      setData(res.data);
    } catch (err) { toast.error(apiError(err, 'Could not load report.')); setData(null); } finally { setLoading(false); }
  };

  const exportCsv = async () => {
    try { downloadBlob((await reportsAPI.salesRegisterCsv({ from, to })).data, `sales_register_${from}_${to}.csv`); }
    catch (err) { toast.error(apiError(err, 'Export failed.')); }
  };

  const range = (
    <div className="date-range">
      <label>From</label><input type="date" className="form-input" value={from} max={to} onChange={e => setFrom(e.target.value)} />
      <label>To</label><input type="date" className="form-input" value={to} max={today()} onChange={e => setTo(e.target.value)} />
      {tab === 'sales' && <button className="btn btn-secondary btn-sm" onClick={exportCsv}><Download size={14} /> Export CSV</button>}
    </div>
  );

  return (
    <>
      <Topbar title="Reports" />
      <div className="page-container">
        <div className="filter-bar">
          <button className={`filter-chip ${tab === 'sales' ? 'active' : ''}`} onClick={() => { setData(null); setTab('sales'); }}><FileText size={12} /> Sales register</button>
          <button className={`filter-chip ${tab === 'stock' ? 'active' : ''}`} onClick={() => { setData(null); setTab('stock'); }}><Gem size={12} /> Stock valuation</button>
          <button className={`filter-chip ${tab === 'staff' ? 'active' : ''}`} onClick={() => { setData(null); setTab('staff'); }}><Users size={12} /> Staff performance</button>
        </div>

        {tab !== 'stock' && range}
        {loading && !data && <div className="skeleton" style={{ height: 300, borderRadius: 16 }} />}

        {data && tab === 'sales' && (
          <>
            <div className="kpi-grid" style={{ marginBottom: 16 }}>
              <div className="rate-pill"><span className="rate-label">Invoices</span><span className="rate-value">{data.totals.invoices}</span></div>
              <div className="rate-pill"><span className="rate-label">Taxable</span><span className="rate-value">{formatINR(data.totals.taxable, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">GST</span><span className="rate-value">{formatINR(data.totals.tax, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Sales incl. GST</span><span className="rate-value">{formatINR(data.totals.total, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Still due</span><span className="rate-value">{formatINR(data.totals.due, 0)}</span></div>
              {(data.totals.by_metal || []).filter((m: any) => m.invoices > 0).length > 1 && data.totals.by_metal.map((m: any) => (
                <div key={m.metal} className="rate-pill"><span className="rate-label">{m.metal === 'gold' ? 'Gold bills' : 'Silver bills'} ({m.invoices})</span><span className="rate-value">{formatINR(m.total, 0)}</span></div>
              ))}
            </div>
            <div className="data-table-container">
              <table className="data-table">
                <thead><tr><th>Invoice</th><th>Bill</th><th>Date</th><th>Customer</th><th>Pcs</th><th>Net wt</th><th style={{ textAlign: 'right' }}>Taxable</th><th style={{ textAlign: 'right' }}>GST</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Due</th><th>By</th></tr></thead>
                <tbody>
                  {data.rows.length === 0 && <tr><td colSpan={11}><div className="empty-state" style={{ padding: 30 }}><p>No sales in this period</p></div></td></tr>}
                  {data.rows.map((r: any) => (
                    <tr key={r.invoice_number} style={r.status === 'cancelled' ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}>
                      <td style={{ fontFamily: 'monospace', color: 'var(--text-gold)' }}>{r.invoice_number}</td>
                      <td><span className={`bill-metal ${r.metal}`} style={{ marginLeft: 0 }}>{r.metal === 'silver' ? 'Silver' : r.metal === 'mixed' ? 'Gold & silver' : 'Gold'}</span></td>
                      <td>{new Date(r.date).toLocaleDateString('en-IN')}</td>
                      <td>{r.customer}{r.gstin && <div style={{ fontSize: '0.7rem', fontFamily: 'monospace', color: 'var(--text-muted)' }}>{r.gstin}</div>}</td>
                      <td>{r.pieces}</td><td>{r.net_weight}g</td>
                      <td style={{ textAlign: 'right' }}>{formatINR(r.taxable)}</td>
                      <td style={{ textAlign: 'right' }}>{formatINR(r.cgst + r.sgst + r.igst)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(r.total)}</td>
                      <td style={{ textAlign: 'right', color: r.due > 0 ? 'var(--warning)' : 'var(--text-muted)' }}>{r.due > 0 ? formatINR(r.due) : '—'}</td>
                      <td style={{ fontSize: '0.8rem' }}>{r.billed_by}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {data && tab === 'stock' && (
          <>
            <div className="kpi-grid" style={{ marginBottom: 16 }}>
              <div className="rate-pill"><span className="rate-label">Pieces in stock</span><span className="rate-value">{data.totals.pieces}</span></div>
              <div className="rate-pill"><span className="rate-label">Metal value today</span><span className="rate-value">{formatINR(data.totals.metal_value, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Retail value (pre-GST)</span><span className="rate-value">{formatINR(data.totals.retail_value, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Recorded cost</span><span className="rate-value">{formatINR(data.totals.cost_value, 0)}</span></div>
              <div className="rate-pill"><span className="rate-label">Old metal value today</span><span className="rate-value">{formatINR(data.totals.old_metal_value, 0)}</span></div>
            </div>
            <div className="data-table-container">
              <table className="data-table">
                <thead><tr><th>Category</th><th>Purity</th><th>Pieces</th><th>On approval</th><th>Gross wt</th><th>Net wt</th><th>Rate/g</th><th style={{ textAlign: 'right' }}>Metal value</th><th style={{ textAlign: 'right' }}>Retail value</th></tr></thead>
                <tbody>
                  {data.rows.map((r: any) => (
                    <tr key={r.category + r.purity}>
                      <td><span className={`cell-category ${r.category}`}>{CATEGORY_LABELS[r.category] || r.category}</span></td>
                      <td>{r.purity}</td><td>{r.pieces}</td><td>{r.on_approval || '—'}</td>
                      <td>{r.gross_weight.toFixed(3)}g</td><td>{r.net_weight.toFixed(3)}g</td>
                      <td>{r.rate ? formatINR(r.rate, 0) : <span style={{ color: 'var(--warning)' }}>no rate</span>}</td>
                      <td style={{ textAlign: 'right' }}>{formatINR(r.metal_value, 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(r.retail_value, 0)}</td>
                    </tr>
                  ))}
                  {data.old_metal.map((o: any) => (
                    <tr key={o.metal} style={{ color: 'var(--text-secondary)' }}>
                      <td>Old {o.metal}</td><td>fine</td><td>—</td><td>—</td><td>{o.gross_weight}g</td><td>{o.fine_weight}g</td><td></td>
                      <td style={{ textAlign: 'right' }}>{formatINR(o.value_today, 0)}</td><td style={{ textAlign: 'right' }}>paid {formatINR(o.paid, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="field-hint" style={{ marginTop: 10 }}>Valued at today's rates{data.rates_updated_at ? ` (updated ${new Date(data.rates_updated_at).toLocaleString('en-IN')})` : ''}.</p>
          </>
        )}

        {data && tab === 'staff' && (
          <div className="data-table-container">
            <table className="data-table">
              <thead><tr><th>Staff</th><th>Bills</th><th>Pieces</th><th style={{ textAlign: 'right' }}>Sales</th><th style={{ textAlign: 'right' }}>Avg bill</th><th style={{ textAlign: 'right' }}>Discount given</th><th style={{ textAlign: 'right' }}>Credit given (open)</th></tr></thead>
              <tbody>
                {data.staff.length === 0 && <tr><td colSpan={7}><div className="empty-state" style={{ padding: 30 }}><p>No sales in this period</p></div></td></tr>}
                {data.staff.map((s: any) => (
                  <tr key={s.name}>
                    <td style={{ fontWeight: 600 }}>{s.name}</td><td>{s.invoices}</td><td>{s.pieces}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(s.sales, 0)}</td>
                    <td style={{ textAlign: 'right' }}>{formatINR(s.average_bill, 0)}</td>
                    <td style={{ textAlign: 'right' }}>{formatINR(s.discount, 0)}</td>
                    <td style={{ textAlign: 'right', color: s.credit_given > 0 ? 'var(--warning)' : undefined }}>{formatINR(s.credit_given, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
