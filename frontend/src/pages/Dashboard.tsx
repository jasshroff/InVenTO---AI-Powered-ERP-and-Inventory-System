import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { dashboardAPI } from '../services/api';
import { Package, Users, Receipt, IndianRupee, AlertTriangle, TrendingUp, Gem, Clock } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area } from 'recharts';

export default function Dashboard() {
  const [stats, setStats] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [monthlySales, setMonthlySales] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadData();
  }, []);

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
      // Demo data when backend is offline
      setStats({
        inventory: { total: 1245, available: 892 },
        customers: { total: 3421 },
        invoices: { total: 8734, today: 12 },
        revenue: { total: 45872340, today: 324500, this_month: 8745200 },
        gold_stock: { count: 623, weight: 4521.5 },
        silver_stock: { count: 269, weight: 12340.8 },
        pending_alerts: 7,
      });
      setMonthlySales([
        { month: '2025-07', total_revenue: 5234000, gold_revenue: 3980000, silver_revenue: 1254000 },
        { month: '2025-08', total_revenue: 6120000, gold_revenue: 4650000, silver_revenue: 1470000 },
        { month: '2025-09', total_revenue: 7845000, gold_revenue: 5920000, silver_revenue: 1925000 },
        { month: '2025-10', total_revenue: 8234000, gold_revenue: 6200000, silver_revenue: 2034000 },
        { month: '2025-11', total_revenue: 9120000, gold_revenue: 7100000, silver_revenue: 2020000 },
        { month: '2025-12', total_revenue: 11450000, gold_revenue: 8800000, silver_revenue: 2650000 },
        { month: '2026-01', total_revenue: 7654000, gold_revenue: 5900000, silver_revenue: 1754000 },
        { month: '2026-02', total_revenue: 8234000, gold_revenue: 6200000, silver_revenue: 2034000 },
        { month: '2026-03', total_revenue: 8745200, gold_revenue: 6720000, silver_revenue: 2025200 },
      ]);
      setActivity([
        { id: '1', user_name: 'Rajesh M.', action: 'invoice_create', description: 'Created invoice SGVJ/2603/0012 - ₹1,24,500', created_at: new Date().toISOString() },
        { id: '2', user_name: 'Priya S.', action: 'inventory_add', description: 'Added Gold Necklace 22K (GN-0098)', created_at: new Date(Date.now() - 3600000).toISOString() },
        { id: '3', user_name: 'Admin', action: 'customer_add', description: 'Added customer Ramesh Patel', created_at: new Date(Date.now() - 7200000).toISOString() },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const formatCurrency = (val: number) => {
    if (val >= 10000000) return `₹${(val / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(val / 100000).toFixed(2)} L`;
    if (val >= 1000) return `₹${(val / 1000).toFixed(1)}K`;
    return `₹${val.toLocaleString('en-IN')}`;
  };

  const pieData = stats ? [
    { name: 'Gold', value: stats.gold_stock.count, color: '#F4BA26' },
    { name: 'Silver', value: stats.silver_stock.count, color: '#E2E2E8' },
  ] : [];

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

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Gold Stock</span>
              <div className="kpi-icon gold"><Gem size={20} /></div>
            </div>
            <div className="kpi-value">{(stats?.gold_stock?.weight || 0).toFixed(1)}g</div>
            <div className="kpi-sub">{stats?.gold_stock?.count || 0} items in stock</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-header">
              <span className="kpi-label">Silver Stock</span>
              <div className="kpi-icon blue"><Gem size={20} /></div>
            </div>
            <div className="kpi-value">{(stats?.silver_stock?.weight || 0).toFixed(1)}g</div>
            <div className="kpi-sub">{stats?.silver_stock?.count || 0} items in stock</div>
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
            <div className="kpi-sub">Pending alerts</div>
          </div>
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
                <XAxis dataKey="month" stroke="#71717A" fontSize={11} tickFormatter={(v) => v.slice(5)} />
                <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => `₹${(v/100000).toFixed(0)}L`} />
                <Tooltip
                  contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }}
                  formatter={(value: any) => [`₹${(Number(value)/100000).toFixed(2)} L`, '']}
                />
                <Area type="monotone" dataKey="total_revenue" stroke="#F4BA26" fill="url(#goldGrad)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className="chart-card">
            <h3>Gold vs Silver Revenue</h3>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={monthlySales}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis dataKey="month" stroke="#71717A" fontSize={11} tickFormatter={(v) => v.slice(5)} />
                <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => `₹${(v/100000).toFixed(0)}L`} />
                <Tooltip
                  contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12, boxShadow: '0 10px 25px -5px rgba(0,0,0,0.8)' }}
                  formatter={(value: any) => [`₹${(Number(value)/100000).toFixed(2)} L`, '']}
                />
                <Bar dataKey="gold_revenue" fill="#F4BA26" radius={[4, 4, 0, 0]} name="Gold" />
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
                <div key={a.id} style={{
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
                      {a.user_name} · {new Date(a.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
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
