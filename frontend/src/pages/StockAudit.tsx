import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { ClipboardCheck, ScanLine, Play, CheckCircle2, XCircle, Download, Undo2, ArrowLeft, Printer, AlertTriangle } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import CameraScanner from '../components/CameraScanner';
import { auditAPI, apiError, downloadBlob } from '../services/api';
import { useCan, useCurrentUser, useSettings } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { scanSound } from '../utils/scanFeedback';
import { CATEGORY_LABELS, formatINR } from '../utils/business';

const SOUND: Record<string, 'ok' | 'warn' | 'error'> = {
  found: 'ok', duplicate: 'warn', out_of_scope: 'warn', unknown: 'error', sold: 'error', on_approval: 'error', deleted: 'error',
};
const TONE: Record<string, string> = { ok: 'success', warn: 'warning', error: 'error' };
const fmtDate = (d?: string) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const scopeOf = (a: any) => [a.category ? CATEGORY_LABELS[a.category] : 'All metals', a.location || 'all locations'].join(' · ');

/** Physical stock count: scan every piece; the books show what's missing. */
export default function StockAudit() {
  const settings = useSettings()!;
  const user = useCurrentUser();
  const can = useCan();
  const version = useLiveVersion('audit');
  const [audits, setAudits] = useState<any[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<null | { name: string; category: string; location: string }>(null);

  const loadList = useCallback(async () => {
    try {
      const r = await auditAPI.list();
      setAudits(r.data.audits);
      setOpenId(r.data.open_id);
    } catch (err) {
      toast.error(apiError(err, 'Could not load stock counts.'));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { loadList(); }, [loadList, version]);

  // A running count opens straight away (once) — staff just start scanning
  const autoOpened = useRef(false);
  useEffect(() => {
    if (openId && !autoOpened.current) { autoOpened.current = true; setViewId(openId); }
  }, [openId]);

  const start = async () => {
    if (!starting) return;
    try {
      const r = await auditAPI.start(starting);
      setStarting(null);
      toast.success(`${r.data.audit.audit_no} started — scan every piece`);
      await loadList();
      setViewId(r.data.audit.id);
    } catch (err) { toast.error(apiError(err, 'Could not start the count.')); }
  };

  if (viewId) return <AuditView id={viewId} onBack={() => { setViewId(null); loadList(); }} canManage={can('stock_audit')} userId={user?.id} />;

  return (
    <>
      <Topbar title="Stock Count" />
      <div className="page-container">
        <div className="filter-bar">
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
            Scan every piece on the shelves; anything the books list but nobody scanned shows up as missing. Several counters can scan together.
          </span>
          <div style={{ flex: 1 }} />
          {can('stock_audit') && !openId && (
            <button className="btn btn-primary" onClick={() => setStarting({ name: '', category: '', location: '' })}><Play size={16} /> Start stock count</button>
          )}
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead><tr><th>Count</th><th>Scope</th><th>Status</th><th>Started</th><th style={{ textAlign: 'right' }}>Counted</th><th style={{ textAlign: 'right' }}>Missing</th><th style={{ textAlign: 'right' }}>Missing value</th></tr></thead>
            <tbody>
              {loading && <tr><td colSpan={7}><div className="skeleton" style={{ height: 40 }} /></td></tr>}
              {!loading && audits.length === 0 && (
                <tr><td colSpan={7}><div className="empty-state"><ClipboardCheck className="empty-icon" /><h3>No stock counts yet</h3><p>{can('stock_audit') ? 'Start one, then scan tags with a barcode scanner or the camera.' : 'Ask a manager to start a stock count.'}</p></div></td></tr>
              )}
              {audits.map(a => (
                <tr key={a.id} style={{ cursor: 'pointer' }} onClick={() => setViewId(a.id)}>
                  <td><strong>{a.audit_no}</strong><div className="field-hint">{a.name}</div></td>
                  <td>{scopeOf(a)}</td>
                  <td><span className={`badge ${a.status === 'open' ? 'badge-warning' : a.status === 'completed' ? 'badge-success' : 'badge-neutral'}`}>{a.status === 'open' ? 'Counting' : a.status}</span></td>
                  <td>{fmtDate(a.started_at)}<div className="field-hint">{a.started_by_name}</div></td>
                  <td style={{ textAlign: 'right' }}>{a.result ? `${a.result.found} / ${a.result.expected}` : '—'}</td>
                  <td style={{ textAlign: 'right', color: a.result?.missing ? 'var(--error)' : undefined }}>{a.result ? a.result.missing : '—'}</td>
                  <td style={{ textAlign: 'right' }}>{a.result ? formatINR(a.result.missing_value, 0) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {starting && createPortal(
        <div className="modal-overlay" onClick={() => setStarting(null)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="modal-header"><h2>Start stock count</h2><button className="btn btn-ghost btn-icon" onClick={() => setStarting(null)}>✕</button></div>
            <div className="modal-body">
              <div className="form-group"><label className="form-label" htmlFor="aud-name">Name</label>
                <input id="aud-name" className="form-input" maxLength={80} value={starting.name} placeholder={`e.g. Month-end count ${new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}`} onChange={e => setStarting({ ...starting, name: e.target.value })} />
              </div>
              <div className="form-row form-grid-2">
                <div className="form-group"><label className="form-label" htmlFor="aud-cat">Metal</label>
                  <select id="aud-cat" className="form-select" value={starting.category} onChange={e => setStarting({ ...starting, category: e.target.value })}>
                    <option value="">All metals</option>
                    {settings.categories.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                </div>
                <div className="form-group"><label className="form-label" htmlFor="aud-loc">Location / counter</label>
                  <input id="aud-loc" className="form-input" maxLength={60} value={starting.location} placeholder="All locations" onChange={e => setStarting({ ...starting, location: e.target.value })} />
                </div>
              </div>
              <p className="field-hint">Pieces out on approval aren't expected on the shelf. Sales made during the count are handled automatically.</p>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setStarting(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={start}><Play size={16} /> Start</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function AuditView({ id, onBack, canManage, userId }: { id: string; onBack: () => void; canManage: boolean; userId?: string }) {
  const version = useLiveVersion('audit');
  const inventoryVersion = useLiveVersion('inventory');
  const [audit, setAudit] = useState<any>(null);
  const [report, setReport] = useState<any>(null);
  const [tab, setTab] = useState<'scans' | 'missing' | 'problems'>('scans');
  const [code, setCode] = useState('');
  const [last, setLast] = useState<any>(null);
  const [camera, setCamera] = useState(false);
  const [closing, setClosing] = useState<null | { notes: string }>(null);
  const [busy, setBusy] = useState(false);
  const reloadTimer = useRef<number | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await auditAPI.get(id);
      setAudit(r.data.audit);
      setReport(r.data.report);
    } catch (err) { toast.error(apiError(err, 'Could not load the count.')); }
  }, [id]);

  // Other counters' scans arrive live; reload at most every second while scanning is busy
  const scheduleReload = useCallback(() => {
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(load, 900);
  }, [load]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (audit) scheduleReload(); }, [version, inventoryVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(reloadTimer.current), []);

  const isOpen = audit?.status === 'open';

  const scan = useCallback(async (raw: string) => {
    const value = raw.trim();
    if (!value || !isOpen) return;
    try {
      const r = await auditAPI.scan(id, value);
      const s = r.data.scan;
      scanSound(SOUND[s.result] || 'warn');
      setLast(s);
      setReport((prev: any) => prev && ({
        ...prev, found: r.data.progress.found,
        scans: [s, ...(prev.scans || [])].slice(0, 200),
        missing_items: s.result === 'found' ? (prev.missing_items || []).filter((m: any) => m.inventory_id !== s.inventory_id) : prev.missing_items,
      }));
      scheduleReload();
    } catch (err) {
      scanSound('error');
      toast.error(apiError(err, 'Scan not recorded.'));
    }
  }, [id, isOpen, scheduleReload]);

  useBarcodeScanner(scan, isOpen && !camera && !closing);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = code;
    setCode('');
    scan(v);
  };

  const undo = async (s: any) => {
    try {
      await auditAPI.undo(id, s.id);
      toast.success('Scan removed');
      if (last?.id === s.id) setLast(null);
      load();
    } catch (err) { toast.error(apiError(err, 'Could not undo.')); }
  };

  const complete = async () => {
    if (!closing) return;
    setBusy(true);
    try {
      const r = await auditAPI.complete(id, closing.notes);
      setAudit(r.data.audit);
      setReport(r.data.report);
      setClosing(null);
      setTab('missing');
      toast.success('Stock count completed');
    } catch (err) { toast.error(apiError(err, 'Could not complete the count.')); }
    finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!confirm('Cancel this stock count? Scans so far are kept but it won\'t produce a result.')) return;
    try { await auditAPI.cancel(id); onBack(); } catch (err) { toast.error(apiError(err, 'Could not cancel.')); }
  };

  const exportCsv = async () => {
    try { downloadBlob((await auditAPI.exportCsv(id)).data, `${audit.audit_no}.csv`); }
    catch (err) { toast.error(apiError(err, 'Could not export.')); }
  };

  if (!audit || !report) return (<><Topbar title="Stock Count" /><div className="page-container"><div className="skeleton" style={{ height: 300, borderRadius: 16 }} /></div></>);

  const pct = report.expected ? Math.min(100, Math.round(report.found / report.expected * 100)) : 0;
  const tone = last ? TONE[SOUND[last.result] || 'warn'] : '';

  return (
    <>
      <Topbar title={`Stock Count · ${audit.audit_no}`} />
      <div className="page-container">
        <div className="filter-bar no-print">
          <button className="btn btn-ghost btn-sm" onClick={onBack}><ArrowLeft size={14} /> All counts</button>
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{audit.name} · {scopeOf(audit)} · started {fmtDate(audit.started_at)} by {audit.started_by_name}</span>
          <div style={{ flex: 1 }} />
          {canManage && <button className="btn btn-secondary btn-sm" onClick={exportCsv}><Download size={14} /> Export</button>}
          {!isOpen && <button className="btn btn-secondary btn-sm" onClick={() => window.print()}><Printer size={14} /> Print</button>}
          {isOpen && canManage && <button className="btn btn-ghost btn-sm" onClick={cancel}><XCircle size={14} /> Cancel count</button>}
          {isOpen && canManage && <button className="btn btn-primary btn-sm" onClick={() => setClosing({ notes: '' })}><CheckCircle2 size={14} /> Complete count</button>}
        </div>

        <div className="audit-stats">
          <div className="kpi-card"><div className="kpi-label">Counted</div><div className="kpi-value">{report.found} <small>/ {report.expected}</small></div>
            <div className="audit-progress"><span style={{ width: `${pct}%` }} /></div><div className="kpi-sub">{pct}% of pieces the books expect on the shelf</div></div>
          <div className="kpi-card"><div className="kpi-label">{isOpen ? 'Not yet scanned' : 'Missing'}</div><div className="kpi-value" style={{ color: report.missing && !isOpen ? 'var(--error)' : undefined }}>{report.missing}</div>
            <div className="kpi-sub">{Number(report.missing_weight || 0).toFixed(3)} g · {formatINR(report.missing_value || 0, 0)} at today's rate</div></div>
          <div className="kpi-card"><div className="kpi-label">Problems</div><div className="kpi-value" style={{ color: report.problems ? 'var(--warning)' : undefined }}>{report.problems}</div>
            <div className="kpi-sub">Unknown tags, pieces marked sold or on approval · {report.duplicates} repeat scans</div></div>
          <div className="kpi-card"><div className="kpi-label">Out on approval</div><div className="kpi-value">{report.on_approval}</div><div className="kpi-sub">Not expected on the shelf</div></div>
        </div>

        {report.by_category?.length > 1 && (
          <div className="audit-cats">
            {report.by_category.map((c: any) => <span key={c.category} className="choice-chip"><span className={`dot ${c.category}`} /> {CATEGORY_LABELS[c.category]} {c.found}/{c.expected}</span>)}
          </div>
        )}

        {isOpen && (
          <div className="chart-card audit-scanbox no-print">
            <div style={{ display: 'flex', gap: 10 }}>
              <input ref={inputRef} className="form-input audit-input" data-scan-input autoFocus value={code} onChange={e => setCode(e.target.value)} onKeyDown={onKey}
                placeholder="Scan a tag (scanner works anywhere on this page) or type the code and press Enter" aria-label="Scan or type a code" />
              <button className="btn btn-secondary" onClick={() => setCamera(true)} title="Scan with camera"><ScanLine size={18} /> Camera</button>
            </div>
            {last && (
              <div className={`audit-last ${tone}`} role="status" aria-live="polite">
                <strong>{last.label}</strong>
                <span>{last.item_name ? `${last.item_name} (${last.item_code})` : last.code}</span>
                <small>{last.detail}</small>
              </div>
            )}
          </div>
        )}

        {!isOpen && audit.status === 'completed' && (
          <div className={`alert-banner ${report.missing ? 'warning' : 'success'}`} style={{ marginBottom: 16 }}>
            {report.missing ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            Completed {fmtDate(audit.completed_at)} by {audit.completed_by_name}: {report.found} of {report.expected} pieces counted, {report.missing} missing
            {report.missing ? ` (${formatINR(report.missing_value, 0)})` : ''}.{audit.notes ? ` Note: ${audit.notes}` : ''}
          </div>
        )}

        <div className="filter-bar no-print">
          {([['scans', `Scans (${report.total_scans})`], ['missing', `${isOpen ? 'Not yet scanned' : 'Missing'} (${report.missing})`], ['problems', `Problems (${report.problems})`]] as const).map(([k, label]) => (
            <button key={k} className={`filter-chip ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>

        <div className="data-table-container">
          {tab === 'scans' && (
            <table className="data-table">
              <thead><tr><th>Time</th><th>Result</th><th>Piece</th><th>Detail</th><th>By</th><th></th></tr></thead>
              <tbody>
                {report.scans.length === 0 && <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No scans yet</td></tr>}
                {report.scans.map((s: any) => (
                  <tr key={s.id}>
                    <td>{new Date(s.createdAt).toLocaleTimeString('en-IN')}</td>
                    <td><span className={`badge badge-${TONE[SOUND[s.result]] === 'success' ? 'success' : TONE[SOUND[s.result]] === 'error' ? 'error' : 'warning'}`}>{s.label}</span></td>
                    <td>{s.item_name ? <>{s.item_name}<div className="field-hint" style={{ fontFamily: 'monospace' }}>{s.item_code}</div></> : <span style={{ fontFamily: 'monospace' }}>{s.code}</span>}</td>
                    <td className="field-hint">{s.detail}</td>
                    <td>{s.by_name}</td>
                    <td>{isOpen && (canManage || s.by_id === userId) && <button className="btn btn-ghost btn-sm btn-icon" title="Undo this scan" onClick={() => undo(s)}><Undo2 size={14} /></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === 'missing' && (
            <table className="data-table">
              <thead><tr><th>Item code</th><th>Piece</th><th>Metal</th><th>Net wt</th><th>HUID</th><th>Location</th><th style={{ textAlign: 'right' }}>Value today</th></tr></thead>
              <tbody>
                {report.missing_items.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--success)' }}>{isOpen ? 'Everything expected has been scanned 🎉' : 'Nothing missing 🎉'}</td></tr>}
                {report.missing_items.map((m: any) => (
                  <tr key={m.inventory_id}>
                    <td style={{ fontFamily: 'monospace' }}>{m.item_code}</td>
                    <td>{m.item_name}</td>
                    <td>{CATEGORY_LABELS[m.category]} {m.purity}</td>
                    <td>{Number(m.net_weight).toFixed(3)} g</td>
                    <td style={{ fontFamily: 'monospace' }}>{m.huid || '—'}</td>
                    <td>{m.location || '—'}</td>
                    <td style={{ textAlign: 'right' }}>{formatINR(m.value, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === 'problems' && (
            <table className="data-table">
              <thead><tr><th>Time</th><th>Problem</th><th>Scanned</th><th>What to do</th><th>By</th></tr></thead>
              <tbody>
                {report.problem_scans.length === 0 && <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No problems</td></tr>}
                {report.problem_scans.map((s: any) => (
                  <tr key={s.id}>
                    <td>{new Date(s.createdAt).toLocaleTimeString('en-IN')}</td>
                    <td><span className="badge badge-warning">{s.label}</span></td>
                    <td>{s.item_name ? `${s.item_name} (${s.item_code})` : <span style={{ fontFamily: 'monospace' }}>{s.code}</span>}</td>
                    <td className="field-hint">{s.detail}</td>
                    <td>{s.by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {camera && <CameraScanner continuous title={`Counting · ${audit.audit_no}`} onScan={scan} onClose={() => { setCamera(false); inputRef.current?.focus(); }} />}

      {closing && createPortal(
        <div className="modal-overlay" onClick={() => setClosing(null)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
            <div className="modal-header"><h2>Complete {audit.audit_no}</h2><button className="btn btn-ghost btn-icon" onClick={() => setClosing(null)}>✕</button></div>
            <div className="modal-body">
              <div className={`alert-banner ${report.missing ? 'warning' : 'success'}`} style={{ marginBottom: 16 }}>
                {report.found} of {report.expected} pieces counted. {report.missing ? `${report.missing} piece(s) worth ${formatINR(report.missing_value, 0)} will be reported missing.` : 'Nothing is missing.'}
              </div>
              <div className="form-group"><label className="form-label" htmlFor="aud-notes">Notes</label>
                <textarea id="aud-notes" className="form-textarea" rows={3} maxLength={1000} value={closing.notes} placeholder="e.g. 2 pieces with the karigar for polishing" onChange={e => setClosing({ notes: e.target.value })} />
              </div>
              <p className="field-hint">Stock isn't changed automatically — check missing pieces, then remove or adjust them in Inventory if needed.</p>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setClosing(null)}>Keep counting</button>
              <button className="btn btn-primary" disabled={busy} onClick={complete}><CheckCircle2 size={16} /> Complete count</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
