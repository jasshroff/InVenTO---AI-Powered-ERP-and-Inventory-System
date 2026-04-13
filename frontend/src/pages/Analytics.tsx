import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { aiAPI } from '../services/api';
import { Brain, TrendingUp, TrendingDown, Package, Users, Calendar, Star, Flame, ArrowUpRight, Snowflake, Sun } from 'lucide-react';
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar } from 'recharts';

export default function Analytics() {
  const [loading, setLoading] = useState(true);
  const [salesTrends, setSalesTrends] = useState<any>(null);
  const [inventoryInsights, setInventoryInsights] = useState<any>(null);
  const [revenueForecast, setRevenueForecast] = useState<any>(null);
  const [seasonalDemand, setSeasonalDemand] = useState<any>(null);
  const [recommendations, setRecommendations] = useState<any[]>([]);
  const [tab, setTab] = useState<'overview' | 'seasonal' | 'recommendations'>('overview');

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    setLoading(true);

    let fetchedTrends = null;
    let fetchedInsights = null;
    let fetchedForecast = null;
    let fetchedSeason = null;
    let fetchedRecos: any[] = [];

    try {
      const [trendRes, insightRes, forecastRes, seasonRes, recoRes] = await Promise.all([
        aiAPI.salesTrends().catch(() => null),
        aiAPI.inventoryInsights().catch(() => null),
        aiAPI.revenueForecast().catch(() => null),
        aiAPI.seasonalDemand().catch(() => null),
        aiAPI.recommendations().catch(() => null),
      ]);
      if (trendRes?.data) fetchedTrends = trendRes.data;
      if (insightRes?.data) fetchedInsights = insightRes.data;
      if (forecastRes?.data) fetchedForecast = forecastRes.data;
      if (seasonRes?.data) fetchedSeason = seasonRes.data;
      if (recoRes?.data) fetchedRecos = recoRes.data.recommendations || [];
    } catch { /* fall through to demo data */ }

    setSalesTrends(fetchedTrends ?? {
      monthly_sales: [],
      top_categories: [],
    });

    setInventoryInsights(fetchedInsights ?? {
      slow_moving: [],
      fast_moving: [],
    });

    setRevenueForecast(fetchedForecast ?? {
      next_month: 0,
      growth_pct: 0,
      total_customers: 0,
      declining_months: [],
    });

    setSeasonalDemand(fetchedSeason ?? {
      seasons: [],
      upcoming_events: [],
    });

    setRecommendations(fetchedRecos.length > 0 ? fetchedRecos : []);

    setLoading(false);
  };

  const formatCurrency = (val: number) => `₹${(val / 100000).toFixed(1)}L`;
  const PIE_COLORS = ['#D4AF37', '#B8860B', '#8B6914', '#FFD700', '#DAA520'];

  const urgencyColor = (u: string) => u === 'high' ? 'badge-error' : u === 'medium' ? 'badge-warning' : 'badge-info';
  const impactColor = (i: string) => i === 'very_high' ? 'var(--error)' : i === 'high' ? 'var(--gold-400)' : 'var(--text-secondary)';

  // Derived stats from revenueForecast — consumes the state so it's not unused
  const totalCustomers: number = revenueForecast?.total_customers ?? 0;
  const growthPct: number = revenueForecast?.growth_pct ?? 0;
  const isGrowthPositive = growthPct >= 0;

  return (
    <>
      <Topbar title="AI Analytics & Predictions" />
      <div className="page-container">

        {/* Tab Navigation */}
        <div className="filter-bar">
          {(['overview', 'seasonal', 'recommendations'] as const).map(t => (
            <button key={t} className={`filter-chip ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
              {t === 'overview' ? '📊 Sales Overview' : t === 'seasonal' ? '📅 Seasonal Demand' : '🤖 AI Recommendations'}
            </button>
          ))}
        </div>

        {loading ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 20 }}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="chart-card"><div className="skeleton" style={{ height: 250 }} /></div>
            ))}
          </div>
        ) : (
          <>
            {/* ── OVERVIEW TAB ── */}
            {tab === 'overview' && salesTrends && (
              <>
                {/* KPI stat row — uses TrendingUp, TrendingDown, Users, Package */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, marginBottom: 20 }}>
                  <div className="chart-card" style={{ padding: '16px 20px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      {isGrowthPositive
                        ? <TrendingUp size={16} style={{ color: 'var(--success)' }} />
                        : <TrendingDown size={16} style={{ color: 'var(--error)' }} />}
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Monthly Growth</span>
                    </div>
                    <span style={{ fontSize: '1.6rem', fontWeight: 700, color: isGrowthPositive ? 'var(--success)' : 'var(--error)' }}>
                      {isGrowthPositive ? '+' : ''}{growthPct}%
                    </span>
                  </div>

                  <div className="chart-card" style={{ padding: '16px 20px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <Users size={16} style={{ color: 'var(--gold-400)' }} />
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Total Customers</span>
                    </div>
                    <span style={{ fontSize: '1.6rem', fontWeight: 700 }}>{totalCustomers.toLocaleString()}</span>
                  </div>

                  <div className="chart-card" style={{ padding: '16px 20px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <Package size={16} style={{ color: 'var(--gold-400)' }} />
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Transactions (Last 6M)</span>
                    </div>
                    <span style={{ fontSize: '1.6rem', fontWeight: 700 }}>
                      {salesTrends.monthly_sales.reduce((acc: number, m: any) => acc + m.transactions, 0)}
                    </span>
                  </div>
                </div>

                {/* Revenue area chart + Pie category chart */}
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20, marginBottom: 20 }}>
                  <div className="chart-card">
                    <h3><TrendingUp size={16} style={{ color: 'var(--gold-400)' }} /> Monthly Revenue Trend</h3>
                    <ResponsiveContainer width="100%" height={280}>
                      <AreaChart data={salesTrends.monthly_sales}>
                        <defs>
                          <linearGradient id="goldGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#D4AF37" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#D4AF37" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                        <XAxis dataKey="month" stroke="#71717A" fontSize={11} />
                        <YAxis stroke="#71717A" fontSize={11} tickFormatter={(v) => `₹${(v / 100000).toFixed(0)}L`} />
                        <Tooltip
                          contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12 }}
                          formatter={(v: any) => [formatCurrency(v), 'Revenue']}
                        />
                        <Area type="monotone" dataKey="revenue" stroke="#D4AF37" fill="url(#goldGrad)" strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="chart-card">
                    <h3><Package size={16} style={{ color: 'var(--gold-400)' }} /> Sales by Category</h3>
                    <ResponsiveContainer width="100%" height={280}>
                      <PieChart>
                        <Pie
                          data={salesTrends.top_categories}
                          cx="50%" cy="50%"
                          innerRadius={60} outerRadius={95}
                          dataKey="value" nameKey="name"
                          label={({ name, percent }: { name?: string; percent?: number }) =>
                            `${name ?? ''} ${((percent ?? 0) * 100).toFixed(0)}%`
                          }
                          labelLine={false}
                          style={{ fontSize: '11px', fill: 'var(--text-secondary)' }}
                        >
                          {salesTrends.top_categories.map((_: any, i: number) => (
                            <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12 }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Bar chart: Revenue vs Transactions — uses BarChart + Bar */}
                <div className="chart-card" style={{ marginBottom: 20 }}>
                  <h3>
                    <TrendingDown size={16} style={{ color: 'var(--gold-400)' }} /> Revenue vs Transactions by Month
                  </h3>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={salesTrends.monthly_sales} barCategoryGap="30%">
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                      <XAxis dataKey="month" stroke="#71717A" fontSize={11} />
                      <YAxis yAxisId="left" stroke="#71717A" fontSize={11} tickFormatter={(v) => `₹${(v / 100000).toFixed(0)}L`} />
                      <YAxis yAxisId="right" orientation="right" stroke="#71717A" fontSize={11} />
                      <Tooltip
                        contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12 }}
                        formatter={(v: any, name?: string | number) =>
                          name === 'revenue' ? [formatCurrency(v), 'Revenue'] : [v, 'Transactions']
                        }
                      />
                      <Bar yAxisId="left" dataKey="revenue" fill="#D4AF37" radius={[4, 4, 0, 0]} />
                      <Bar yAxisId="right" dataKey="transactions" fill="#8B6914" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Fast / Slow Moving */}
                {inventoryInsights && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
                    <div className="chart-card">
                      <h3><Flame size={16} style={{ color: 'var(--success)' }} /> Fast Moving Items</h3>
                      <div style={{ marginTop: 16 }}>
                        {inventoryInsights.fast_moving.map((item: any, i: number) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border-default)' }}>
                            <div>
                              <span style={{ fontWeight: 600 }}>{item.item}</span><br />
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Avg {item.avg_days_sold} days to sell</span>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                              <span className="badge badge-success">{item.sold_last_month} sold</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="chart-card">
                      <h3><Snowflake size={16} style={{ color: 'var(--error)' }} /> Slow Moving Items</h3>
                      <div style={{ marginTop: 16 }}>
                        {inventoryInsights.slow_moving.map((item: any, i: number) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border-default)' }}>
                            <div>
                              <span style={{ fontWeight: 600 }}>{item.item}</span><br />
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{item.days_in_stock} days in stock</span>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                              <span className="badge badge-error">{item.stock} in stock</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ── SEASONAL TAB ── */}
            {tab === 'seasonal' && seasonalDemand && (
              <>
                {/* Sun icon — current season context banner */}
                <div className="chart-card" style={{ marginBottom: 20, padding: '14px 20px', display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Sun size={20} style={{ color: '#D4AF37', flexShrink: 0 }} />
                  <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                    Currently in <strong>Spring season</strong> — Everyday demand is steady and Akshaya Tritiya is approaching. Prepare gold and bridal inventory now.
                  </p>
                </div>

                <div className="chart-card" style={{ marginBottom: 20 }}>
                  <h3><Calendar size={16} style={{ color: 'var(--gold-400)' }} /> Seasonal Demand Heatmap — Product Categories by Month</h3>
                  <ResponsiveContainer width="100%" height={320}>
                    <RadarChart data={seasonalDemand.seasons}>
                      <PolarGrid stroke="rgba(255,255,255,0.08)" />
                      <PolarAngleAxis dataKey="month" stroke="#71717A" fontSize={11} />
                      <PolarRadiusAxis angle={30} domain={[0, 100]} stroke="#71717A" fontSize={9} />
                      <Radar name="Bridal" dataKey="bridal" stroke="#D4AF37" fill="#D4AF37" fillOpacity={0.2} />
                      <Radar name="Festive" dataKey="festive" stroke="#EF4444" fill="#EF4444" fillOpacity={0.15} />
                      <Radar name="Everyday" dataKey="everyday" stroke="#10B981" fill="#10B981" fillOpacity={0.1} />
                      <Tooltip
                        contentStyle={{ background: '#0A0A0E', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: '#E2E2E8', fontSize: 12 }}
                      />
                    </RadarChart>
                  </ResponsiveContainer>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 24, marginTop: 12 }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem' }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: '#D4AF37' }} /> Bridal Demand</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem' }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: '#EF4444' }} /> Festival Demand</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem' }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: '#10B981' }} /> Everyday Demand</span>
                  </div>
                </div>

                <h3 style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Star size={18} style={{ color: 'var(--gold-400)' }} /> Upcoming Events & Predictions
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16 }}>
                  {seasonalDemand.upcoming_events.map((event: any, i: number) => (
                    <div key={i} className="chart-card" style={{ padding: 20 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
                        <div>
                          <h4 style={{ fontWeight: 700, fontSize: '1rem', marginBottom: 4 }}>{event.event}</h4>
                          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{event.date}</span>
                        </div>
                        <span style={{
                          fontSize: '0.7rem', fontWeight: 700,
                          color: impactColor(event.impact),
                          textTransform: 'uppercase',
                          background: `${impactColor(event.impact)}15`,
                          padding: '4px 10px', borderRadius: 20,
                        }}>
                          {event.impact.replace('_', ' ')} impact
                        </span>
                      </div>
                      <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{event.suggestion}</p>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* ── RECOMMENDATIONS TAB ── */}
            {tab === 'recommendations' && (
              <>
                <div style={{ marginBottom: 16 }}>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                    <Brain size={14} style={{ verticalAlign: 'middle' }} /> AI analyzes historical sales patterns, market trends, seasonal events, and current inventory to generate actionable insights.
                  </p>
                </div>
                {recommendations.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {recommendations.map((reco, i) => (
                      <div key={i} className="chart-card" style={{ padding: '20px 24px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <h4 style={{ fontWeight: 700, fontSize: '1rem' }}>{reco.category}</h4>
                            <span className={`badge ${urgencyColor(reco.urgency)}`}>{reco.urgency} priority</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{
                              fontWeight: 700, fontSize: '0.9rem',
                              color: reco.predicted_demand.startsWith('+') ? 'var(--success)' : reco.predicted_demand.startsWith('-') ? 'var(--error)' : 'var(--text-muted)',
                            }}>
                              <ArrowUpRight size={14} style={{ verticalAlign: 'middle' }} /> {reco.predicted_demand}
                            </span>
                            <span className={`badge ${reco.action === 'INCREASE STOCK' ? 'badge-success' : reco.action === 'REDUCE ORDERS' ? 'badge-error' : 'badge-info'}`} style={{ fontWeight: 700 }}>
                              {reco.action}
                            </span>
                          </div>
                        </div>
                        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{reco.reason}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="chart-card" style={{ padding: '48px 20px' }}>
                    <div className="empty-state">
                      <Brain size={48} style={{ opacity: 0.15, marginBottom: 16 }} />
                      <h3>No Recommendations Yet</h3>
                      <p>AI recommendations will appear here once enough sales and inventory data is available.</p>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}