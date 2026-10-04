import { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Puzzle, Play, Download, Power, Trash2, ShieldCheck, LifeBuoy } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { pluginsAPI, apiError } from '../services/api';
import { useLiveVersion } from '../hooks/useLive';

interface Param { key: string; label: string; type: 'date' | 'text' | 'number' }
interface Plugin {
  plugin_id: string; version: string; name: string; description: string; enabled: boolean; roles: string[];
  data: { id: string; label: string; personal: boolean }[];
  reports: { id: string; title: string; description: string; params: Param[] }[];
  widgets: { id: string; title: string }[];
  installed_at?: string;
}
interface Widget { plugin_id: string; id: string; title: string; value: string | number | null; hint: string; error?: string }
interface Report { columns: { key: string; label: string }[]; rows: Record<string, string | number | boolean | null>[]; summary: { label: string; value: string | number | null }[]; truncated: boolean }

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fmt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : v === null || v === undefined ? '—' : String(v));
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Features InvyoX built just for this store. They run in a sandbox on the store's own server and
 * only see the data the owner approved when installing them.
 */
export default function AddOns() {
  const user = useSelector((s: RootState) => s.auth.user);
  const isOwner = user?.role === 'admin';
  const navigate = useNavigate();
  const version = useLiveVersion('plugins');
  const [plugins, setPlugins] = useState<Plugin[] | null>(null);
  const [widgets, setWidgets] = useState<Widget[]>([]);
  const [active, setActive] = useState<{ plugin: Plugin; reportId: string } | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [report, setReport] = useState<Report | null>(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(() => {
    pluginsAPI.list().then(r => setPlugins(r.data.plugins)).catch(err => { toast.error(apiError(err, 'Could not load add-ons.')); setPlugins([]); });
    pluginsAPI.widgets().then(r => setWidgets(r.data.widgets)).catch(() => setWidgets([]));
  }, []);
  useEffect(() => { load(); }, [load, version]);

  const open = (plugin: Plugin, reportId: string) => {
    const r = plugin.reports.find(x => x.id === reportId);
    const defaults: Record<string, string> = {};
    for (const p of r?.params || []) {
      if (p.type === 'date') defaults[p.key] = p.key === 'from' ? isoDay(new Date(Date.now() - 30 * 86_400_000)) : isoDay(new Date());
    }
    setActive({ plugin, reportId });
    setParams(defaults);
    setReport(null);
  };

  const run = async () => {
    if (!active) return;
    setRunning(true);
    try {
      const r = await pluginsAPI.runReport(active.plugin.plugin_id, active.reportId, params);
      setReport(r.data.report);
    } catch (err) {
      toast.error(apiError(err, 'The report could not run.'));
    } finally { setRunning(false); }
  };

  const download = () => {
    if (!report || !active) return;
    const lines = [report.columns.map(c => csvCell(c.label)).join(','), ...report.rows.map(r => report.columns.map(c => csvCell(r[c.key])).join(','))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `${active.plugin.plugin_id}-${active.reportId}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const toggle = async (p: Plugin) => {
    try { await pluginsAPI.setEnabled(p.plugin_id, !p.enabled); toast.success(p.enabled ? `${p.name} switched off` : `${p.name} switched on`); load(); } catch (err) { toast.error(apiError(err)); }
  };
  const remove = async (p: Plugin) => {
    if (!confirm(`Remove "${p.name}"? You can restore it from Support → History.`)) return;
    try { await pluginsAPI.remove(p.plugin_id); toast.success('Removed'); if (active?.plugin.plugin_id === p.plugin_id) setActive(null); load(); } catch (err) { toast.error(apiError(err)); }
  };

  const activeReport = active?.plugin.reports.find(r => r.id === active.reportId);

  return (
    <>
      <Topbar title="Add-ons" />
      <div className="page-container">
        {plugins && plugins.length === 0 && (
          <div className="chart-card">
            <div className="empty-state">
              <Puzzle className="empty-icon" />
              <h3>Features made just for your store</h3>
              <p style={{ marginBottom: 16 }}>Need a report or figure InVenTO doesn't have? InvyoX can build it for your store only — ask in Support. You approve it before it's installed.</p>
              {(isOwner || user?.role === 'manager') && <button className="btn btn-primary" onClick={() => navigate('/support')}><LifeBuoy size={16} /> Ask InvyoX</button>}
            </div>
          </div>
        )}

        {widgets.length > 0 && (
          <div className="kpi-grid" style={{ marginBottom: 16 }}>
            {widgets.map(w => (
              <div key={`${w.plugin_id}:${w.id}`} className="kpi-card">
                <div className="kpi-header"><span className="kpi-label">{w.title}</span></div>
                <div className="kpi-value">{w.error ? '—' : fmt(w.value)}</div>
                <div className="kpi-sub">{w.error || w.hint}</div>
              </div>
            ))}
          </div>
        )}

        <div className="addon-grid">
          {(plugins || []).map(p => (
            <div key={p.plugin_id} className={`chart-card addon-card ${p.enabled ? '' : 'off'}`}>
              <div className="addon-head">
                <h3>{p.name}</h3>
                <span className={`badge ${p.enabled ? 'badge-success' : 'badge-info'}`}>{p.enabled ? `v${p.version}` : 'off'}</span>
              </div>
              {p.description && <p className="field-hint">{p.description}</p>}
              {p.reports.length > 0 && (
                <div className="addon-reports">
                  {p.reports.map(r => (
                    <button key={r.id} className={`filter-chip ${active?.reportId === r.id && active.plugin.plugin_id === p.plugin_id ? 'active' : ''}`} disabled={!p.enabled} onClick={() => open(p, r.id)}>{r.title}</button>
                  ))}
                </div>
              )}
              {isOwner && (
                <div className="addon-owner">
                  <div className="field-hint"><ShieldCheck size={12} /> Reads: {p.data.map(d => d.label + (d.personal ? ' (personal data)' : '')).join('; ')} · For: {p.roles.join(', ')}</div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => toggle(p)}><Power size={14} /> {p.enabled ? 'Switch off' : 'Switch on'}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => remove(p)}><Trash2 size={14} /> Remove</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        {active && activeReport && (
          <div className="chart-card" style={{ marginTop: 16 }}>
            <h3>{activeReport.title}</h3>
            {activeReport.description && <p className="field-hint" style={{ marginBottom: 12 }}>{activeReport.description}</p>}
            <div className="filter-bar" style={{ alignItems: 'flex-end' }}>
              {activeReport.params.map(p => (
                <div key={p.key} className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">{p.label}</label>
                  <input className="form-input" type={p.type === 'date' ? 'date' : p.type === 'number' ? 'number' : 'text'} value={params[p.key] || ''}
                    onChange={e => setParams({ ...params, [p.key]: e.target.value })} />
                </div>
              ))}
              <button className="btn btn-primary" disabled={running} onClick={run}><Play size={16} /> {running ? 'Running…' : 'Run'}</button>
              {report && <button className="btn btn-secondary" onClick={download}><Download size={16} /> CSV</button>}
            </div>
            {report && (
              <>
                {report.summary.length > 0 && (
                  <div className="addon-summary">{report.summary.map(s => <span key={s.label}><span className="field-hint">{s.label}</span> <strong>{fmt(s.value)}</strong></span>)}</div>
                )}
                <div className="data-table-container" style={{ marginTop: 12 }}>
                  <table className="data-table">
                    <thead><tr>{report.columns.map(c => <th key={c.key}>{c.label}</th>)}</tr></thead>
                    <tbody>
                      {report.rows.length === 0
                        ? <tr><td colSpan={report.columns.length || 1}>No results for this period.</td></tr>
                        : report.rows.map((r, i) => <tr key={i}>{report.columns.map(c => <td key={c.key}>{fmt(r[c.key])}</td>)}</tr>)}
                    </tbody>
                  </table>
                </div>
                {report.truncated && <p className="field-hint">Showing the first 5,000 rows.</p>}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
