import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { dashboardAPI, settingsAPI, apiError } from '../services/api';
import { useAppDispatch } from '../store';
import { ratesUpdated } from '../store/slices/settingsSlice';
import { useSettings, useCan } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { useNavigate } from 'react-router-dom';
import { CATEGORY_LABELS, formatCompactINR, formatINR, rateFieldsFor, rateFor } from '../utils/business';
import { Package, Users, Receipt, IndianRupee, AlertTriangle, TrendingUp, Gem, Clock, Pencil, Save, X, FileClock } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area } from 'recharts';

export default function Dashboard() {
  const [stats, setStats] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [monthlySales, setMonthlySales] = useState<any[]>([]);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [loading, setLoading] = useState(true);
  const settings = useSettings()!;
  const dispatch = useAppDispatch();
  const can = useCan();
  const canEditRates = can('update_rates');
  const [editingRates, setEditingRates] = useState(false);
  const [rateForm, setRateForm] = useState<Record<string, string>>({});
  const rateFields = rateFieldsFor(settings.categories);
  // Lower karats are derived from 24K when not set, so only the base rate per metal is required
  const cats = settings.categories;
  const r = settings.metal_rates || ({} as any);
  const ratesMissing = ((cats.includes('gold') || cats.includes('diamond')) && !r.gold_24k && !r.gold_22k)
    || (cats.includes('silver') && !r.silver) || (cats.includes('platinum') && !r.platinum);

  const startEditRates = () => {
    setRateForm(Object.fromEntries(rateFields.map(f => [f.key, settings.metal_rates?.[f.key] ? String(settings.metal_rates[f.key]) : ''])));
    setEditingRates(true);
  };

  const saveRates = async () => {
    try {
      const payload = Object.fromEntries(Object.entries(rateForm).filter(([, v]) => v !== ''));
      const res = await settingsAPI.updateRates(payload);
      dispatch(ratesUpdated(res.data.metal_rates));
      setEditingRates(false);
      toast.success("Today's rates updated");
    } catch (err) {
      toast.error(apiError(err, 'Could not update rates.'));
    }
  };

  const navigate = useNavigate();
  const billingVersion = useLiveVersion('billing');
  const schemesVersion = useLiveVersion('schemes');
  const ordersVersion = useLiveVersion('orders');
  const inventoryVersion = useLiveVersion('inventory');
  const accountsVersion = useLiveVersion('accounts');
  const seesMoney = can('accounts');

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Reload whenever any counter bills, receives money or changes stock
  useEffect(() => { loadData(); }, [billingVersion, inventoryVersion, accountsVersion, schemesVersion, ordersVersion]);

  const loadData = async () => {
    try {
      const [statsRes, salesRes] = await Promise.all([
        dashboardAPI.stats(),
        dashboardAPI.monthlySales(),
      ]);
      setStats(statsRes.data.stats);
      setActivity(statsRes.data.recent_activity || []);
      setMonthlySales(salesRes.data.monthly_sales || []);
    } catch {
      // No data available — backend is offline
      setStats({
        inventory: { total: 0, available: 0 },
        customers: { total: 0 },
        invoices: { total: 0, today: 0 },
        revenue: { total: 0, today: 0, this_month: 0 },
        gold_stock: { count: 0, weight: 0 },
        silver_stock: { count: 0, weight: 0 },
        pending_alerts: 0,
      });
      setMonthlySales([]);
      setActivity([]);
    } finally {
      setLoading(false);
    }
  };

  const formatCurrency = formatCompactINR;

  const PIE_COLORS: Record<string, string> = { gold: '#F4BA26', silver: '#E2E2E8', diamond: '#7DD3FC', platinum: '#A1A1AA' };
  const pieData = stats ? settings.categories.map(c => ({
    name: CATEGORY_LABELS[c], value: stats[`${c}_stock`]?.count || 0, color: PIE_COLORS[c],
  })) : [];
  const updatedAt = settings.metal_rates?.updated_at ? new Date(settings.metal_rates.updated_at) : null;
  const ratesStale = !updatedAt || updatedAt.toDateString() !== new Date().toDateString();

  if (loading) {
    return (
      <>
        <Topbar title="Dashboard" />
        <div className="page-container">
          <div className="kpi-grid">
            {[1,2,3,4].map(i => <div key={i} className="skeleton" style={{ height: 120, borderRadius: 16 }} />)}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar title="Dashboard" />
      <div className="page-container">
        {/* Real-time Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 28 }}>
          <div>
            <h2 style={{ fontSize: '1.5rem', color: 'var(--text-primary)', marginBottom: 4, fontFamily: 'Inter, sans-serif', fontWeight: 600 }}>Overview</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Here's what's happening at {settings.business_name} today.</p>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '1.75rem', color: 'var(--gold-400)', fontFamily: 'monospace', fontWeight: 600, letterSpacing: 1, lineHeight: 1.1 }}>
              {currentTime.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </div>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 4 }}>
              {currentTime.toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </div>
          </div>
        </div>

        {/* Today's metal rates */}
        <div className="chart-card rates-strip" style={{ marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}><Gem size={16} style={{ color: 'var(--gold-400)' }} /> Today's rates <span style={{ fontSize: '0.75rem', color: ratesStale ? 'var(--warning)' : 'var(--text-muted)', fontWeight: 400 }}>
              {updatedAt ? `· updated ${updatedAt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '· not set'}
            </span></h3>
            {canEditRates && !editingRates && (
              <button className="btn btn-secondary btn-sm" onClick={startEditRates}><Pencil size={14} /> Update rates</button>
            )}
            {editingRates && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-ghost btn-sm" onClick={() => setEditingRates(false)}><X size={14} /> Cancel</button>
                <button className="btn btn-primary btn-sm" onClick={saveRates}><Save size={14} /> Save</button>
              </div>
            )}
          </div>
          <div className="rates-row">
            {rateFields.map(f => (
              <div key={f.key} className="rate-pill">
                <span className="rate-label">{f.label}</span>
                {editingRates ? (
                  <input className="form-input" type="number" min={0} step="0.01" value={rateForm[f.key] ?? ''}
                    onChange={e => setRateForm({ ...rateForm, [f.key]: e.target.value })} style={{ padding: '6px 10px' }} />
                ) : (<>
                  {settings.metal_rates?.[f.key] ? (
                    <span className="rate-value">{formatINR(Number(settings.metal_rates[f.key]), 0)}/g</span>
                  ) : f.category === 'gold' && rateFor(settings.metal_rates, 'gold', f.key.replace('gold_', '')) ? (
                    <span className="rate-value" style={{ opacity: 0.6 }} title="Derived from the 24K rate">≈{formatINR(rateFor(settings.metal_rates, 'gold', f.key.replace('gold_', '')), 0)}/g</span>
                  ) : (
                    <span className="rate-value">—</span>
                  )}
                </>)}
              </div>
            ))}
          </div>
          {ratesMissing && !editingRates && (
            <div style={{ fontSize: '0.8rem', color: 'var(--warning)', marginTop: 10 }}>
              Set today's rates — billing needs a rate for each metal you sell.
            </div>
          )}
        </div>

        {/* KPI Cards */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Total Revenue</span>
              <div className="kpi-icon gold"><IndianRupee size={20} /></div>
            </div>
            <div className="kpi-value">{formatCurrency(stats?.revenue?.total || 0)}</div>
            <div className="kpi-sub">Today: {formatCurrency(stats?.revenue?.today || 0)}</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Inventory Items</span>
              <div className="kpi-icon blue"><Package size={20} /></div>
            </div>
            <div className="kpi-value">{stats?.inventory?.available || 0}</div>
            <div className="kpi-sub">{stats?.inventory?.total || 0} total registered</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Customers</span>
              <div className="kpi-icon green"><Users size={20} /></div>
            </div>
            <div className="kpi-value">{(stats?.customers?.total || 0).toLocaleString()}</div>
            <div className="kpi-sub">Active customers</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Invoices Today</span>
              <div className="kpi-icon gold"><Receipt size={20} /></div>
            </div>
            <div className="kpi-value">{stats?.invoices?.today || 0}</div>
            <div className="kpi-sub">{stats?.invoices?.total || 0} total invoices</div>
          </div>

          {settings.categories.map(c => (
            <div className="kpi-card" key={c}>
              <div className="kpi-header">
                <span className="kpi-label">{CATEGORY_LABELS[c]} Stock</span>
                <div className={`kpi-icon ${c === 'gold' ? 'gold' : 'blue'}`}><Gem size={20} /></div>
              </div>
              <div className="kpi-value">{(stats?.[`${c}_stock`]?.weight || 0).toFixed(2)}g</div>
              <div className="kpi-sub">{stats?.[`${c}_stock`]?.count || 0} pieces in stock</div>
            </div>
          ))}

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">On Approval</span>
              <div className="kpi-icon blue"><FileClock size={20} /></div>
            </div>
            <div className="kpi-value">{stats?.invoices?.pending_approvals || 0}</div>
            <div className="kpi-sub">{stats?.inventory?.on_approval || 0} pieces out with customers</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">This Month</span>
              <div className="kpi-icon green"><TrendingUp size={20} /></div>
            </div>
            <div className="kpi-value">{formatCurrency(stats?.revenue?.this_month || 0)}</div>
            <div className="kpi-sub">Monthly revenue</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Stock Alerts</span>
              <div className="kpi-icon red"><AlertTriangle size={20} /></div>
            </div>
            <div className="kpi-value">{stats?.pending_alerts || 0}</div>
            <div className="kpi-sub">Below minimum stock</div>
          </div>

          <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={() => navigate('/billing?filter=due')}>
            <div className="kpi-header">
              <span className="kpi-label">Payments Due</span>
              <div className="kpi-icon red"><IndianRupee size={20} /></div>
            </div>
            <div className="kpi-value">{formatCurrency(stats?.receivables?.total || 0)}</div>
            <div className="kpi-sub">{stats?.receivables?.invoices || 0} bill(s) on credit · tap to collect</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Old Gold in Hand</span>
              <div className="kpi-icon gold"><Gem size={20} /></div>
            </div>
            <div className="kpi-value">{(stats?.old_metal?.gold_fine || 0).toFixed(2)}g</div>
            <div className="kpi-sub">fine gold · silver {(stats?.old_metal?.silver_fine || 0).toFixed(1)}g</div>
          </div>

          <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={() => navigate('/schemes')}>
            <div className="kpi-header">
              <span className="kpi-label">Gold Schemes</span>
              <div className="kpi-icon gold"><Gem size={20} /></div>
            </div>
            <div className="kpi-value">{stats?.schemes?.active || 0}</div>
            <div className="kpi-sub">{stats?.schemes?.matured || 0} matured · {formatCurrency(stats?.schemes?.deposits || 0)} deposits</div>
          </div>

          <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={() => navigate('/orders')}>
            <div className="kpi-header">
              <span className="kpi-label">Orders & Repairs</span>
              <div className="kpi-icon blue"><Package size={20} /></div>
            </div>
            <div className="kpi-value">{(stats?.orders?.repairs_open || 0) + (stats?.orders?.custom_open || 0)}</div>
            <div className="kpi-sub">{stats?.orders?.ready || 0} ready for pickup{stats?.orders?.overdue ? ` · ${stats.orders.overdue} overdue` : ''}</div>
          </div>

          {seesMoney && (
            <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={() => navigate('/accounting')}>
              <div className="kpi-header">
                <span className="kpi-label">Today's Collections</span>
                <div className="kpi-icon green"><IndianRupee size={20} /></div>
              </div>
              <div className="kpi-value">{formatCurrency((stats?.today_money?.cash_in || 0) + (stats?.today_money?.bank_in || 0))}</div>
              <div className="kpi-sub">Cash {formatCurrency(stats?.today_money?.cash_in || 0)} · Bank/UPI {formatCurrency(stats?.today_money?.bank_in || 0)}</div>
            </div>
          )}
        </div>

        {/* Charts */}
        <div className="charts-grid">
          <div className="chart-card">
            <h3>Monthly Revenue Trend</h3>
            <ResponsiveContainer width="100%" height={280}>
              <AreaChart data={monthlySales}>
                <defs>
                  <linearGradient id="goldGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#F4BA26" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#F4BA26" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey="month" stroke="#71717A" fontSize={11} tickFormatter={(v) => new Date(`${v}-01`).toLocaleDateString('en-IN', { month: 'short' })} />
                <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => formatCompactINR(v)} width={90} />
                <Tooltip
                  contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }}
                  formatter={(value: any) => [formatINR(Number(value), 0), '']}
                />
                <Area type="monotone" dataKey="total_revenue" stroke="#F4BA26" fill="url(#goldGrad)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className="chart-card">
            <h3>Gold & Diamond vs Silver Revenue</h3>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={monthlySales}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey="month" stroke="#71717A" fontSize={11} tickFormatter={(v) => new Date(`${v}-01`).toLocaleDateString('en-IN', { month: 'short' })} />
                <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => formatCompactINR(v)} width={90} />
                <Tooltip
                  contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }}
                  formatter={(value: any) => [formatINR(Number(value), 0), '']}
                />
                <Bar dataKey="gold_revenue" fill="#F4BA26" radius={[4, 4, 0, 0]} name="Gold & Diamond" />
                <Bar dataKey="silver_revenue" fill="#E2E2E8" radius={[4, 4, 0, 0]} name="Silver" />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="chart-card">
            <h3>Stock Distribution</h3>
            <ResponsiveContainer width="100%" height={280}>
              <PieChart>
                <Pie data={pieData} cx="50%" cy="50%" innerRadius={70} outerRadius={100} dataKey="value" paddingAngle={4}>
                  {pieData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                </Pie>
                <Tooltip contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }} />
              </PieChart>
            </ResponsiveContainer>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 24, marginTop: 8 }}>
              {pieData.map(d => (
                <span key={d.name} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  <span style={{ width: 10, height: 10, borderRadius: '50%', background: d.color, display: 'inline-block' }} />
                  {d.name} ({d.value})
                </span>
              ))}
            </div>
          </div>

          <div className="chart-card">
            <h3>Recent Activity</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {activity.length === 0 && (
                <div className="empty-state" style={{ padding: '30px 10px' }}>
                  <Clock size={32} style={{ opacity: 0.4, marginBottom: 8 }} />
                  <p>No recent activity</p>
                </div>
              )}
              {activity.map(a => (
                <div key={a.id || a._id} style={{
                  display: 'flex', alignItems: 'flex-start', gap: 12,
                  padding: '12px 16px', borderRadius: 'var(--r-md)',
                  background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)'
                }}>
                  <div style={{
                    width: 36, height: 36, borderRadius: 'var(--r-full)',
                    background: 'var(--gold-gradient-subtle)', border: '1px solid var(--border-gold)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: 'var(--gold-400)', flexShrink: 0, fontSize: '0.75rem', fontWeight: 700
                  }}>
                    {a.user_name?.slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', marginBottom: 2 }}>{a.description}</div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                      {a.user_name} · {new Date(a.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
