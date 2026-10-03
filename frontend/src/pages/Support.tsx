import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { LifeBuoy, Send, ShieldCheck, ShieldOff, RotateCcw, RefreshCw, Check, X, WifiOff, Copy } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { supportAPI, apiError } from '../services/api';
import { useLiveVersion } from '../hooks/useLive';

type Tab = 'chat' | 'session' | 'history' | 'preferences';

interface Actor { kind: string; id?: string; name?: string }
interface Connector {
  status: string; online: boolean; needs_enrollment?: boolean; last_heartbeat_at?: string;
  licence?: { required: boolean; suspended: boolean; message: string; valid_until: string | null }; last_error: string; queued_events: number; cloud_key_fingerprint: string;
}
type Preferences = Record<string, string>;
interface Status { connector: Connector; preferences: Preferences; scopes: Record<string, string> }
interface Message { message_id: string; author: Actor; body: string; at: string }
interface Ticket {
  ticket_id: string; number: number; subject: string; category: string; module: string; severity: string; status: string;
  last_activity_at: string; messages: Message[];
}
interface Queued { client_message_id: string; ticket_id: string | null; body: string; status: string }
interface Session {
  session_id: string; scopes: string[]; reason: string; status: string; expires_at: string; agent_name: string; created_at: string;
}
interface Command {
  command_id: string; label: string; payload: unknown; reason: string; issued_by?: { name: string }; status: string;
}
interface AuditEntry {
  id: string; createdAt: string; actor: Actor; action: string; target: string; reason: string;
  old_value?: unknown; new_value?: unknown; rollback_available: boolean; rolled_back_at?: string;
}

const when = (d?: string) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const words = (s: string) => s.replace(/[_.]/g, ' ');

const STATUS_BADGE: Record<string, string> = {
  open: 'badge-info', in_progress: 'badge-warning', waiting_on_owner: 'badge-warning', resolved: 'badge-success', closed: 'badge-success',
  pending: 'badge-info', active: 'badge-success', revoked: 'badge-error', ended: 'badge-info', expired: 'badge-info',
  succeeded: 'badge-success', failed: 'badge-error', rejected: 'badge-error', awaiting_approval: 'badge-warning',
};
const Badge = ({ status }: { status: string }) => <span className={`badge ${STATUS_BADGE[status] || 'badge-info'}`}>{words(status)}</span>;

const CHANNELS: Record<string, string> = { in_app: 'In the app', whatsapp: 'WhatsApp', phone: 'Phone call', email: 'Email' };
const HOURS: Record<string, string> = { any: 'Any time', business_hours: 'Shop hours', morning: 'Mornings', evening: 'Evenings' };
const LANGUAGES: Record<string, string> = { en: 'English', hi: 'हिन्दी', gu: 'ગુજરાતી', mr: 'मराठी', ta: 'தமிழ்', te: 'తెలుగు', kn: 'ಕನ್ನಡ', bn: 'বাংলা' };

/** Short, human description of a change in the history. */
const describeValue = (v: unknown) => {
  if (v === undefined || v === null) return '—';
  if (typeof v !== 'object') return String(v);
  const show = (k: string, x: unknown) => {
    if (Array.isArray(x)) return x.map(i => words(String(i))).join(', ');
    if (k.endsWith('_at') && typeof x === 'string') return when(x);
    return CHANNELS[x as string] || HOURS[x as string] || LANGUAGES[x as string] || (typeof x === 'object' ? JSON.stringify(x) : String(x));
  };
  return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${words(k)}: ${show(k, x)}`).join(' · ');
};

export default function Support() {
  const user = useSelector((s: RootState) => s.auth.user);
  const isOwner = user?.role === 'admin';
  const liveVersion = useLiveVersion('support');
  const [tab, setTab] = useState<Tab>('chat');
  const [status, setStatus] = useState<Status | null>(null);

  const loadStatus = useCallback(() => {
    supportAPI.status().then(r => setStatus(r.data)).catch(err => toast.error(apiError(err, 'Could not load support status.')));
  }, []);
  useEffect(() => { loadStatus(); }, [loadStatus, liveVersion]);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'chat', label: 'Ask for help' },
    ...(isOwner ? [{ id: 'session' as Tab, label: 'Support session' }, { id: 'history' as Tab, label: 'History' }, { id: 'preferences' as Tab, label: 'Contact preference' }] : []),
  ];

  return (
    <>
      <Topbar title="Support" />
      <div className="page-container">
        {status?.connector.needs_enrollment
          ? <EnrollBanner isOwner={isOwner} onDone={loadStatus} />
          : <ConnectionBanner status={status?.connector} isOwner={isOwner} onRetry={async () => { await supportAPI.connect(); setTimeout(loadStatus, 2500); }} />}
        <div className="filter-bar settings-tabs">
          {tabs.map(t => (
            <button key={t.id} className={`filter-chip ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>
        {tab === 'chat' && <ChatTab liveVersion={liveVersion} />}
        {tab === 'session' && isOwner && status && <SessionTab status={status} liveVersion={liveVersion} />}
        {tab === 'history' && isOwner && <HistoryTab liveVersion={liveVersion} />}
        {tab === 'preferences' && isOwner && status && <PreferencesTab preferences={status.preferences} onSaved={loadStatus} />}
      </div>
    </>
  );
}

/** First connection: the owner types the activation code InvyoX gave them. */
function EnrollBanner({ isOwner, onDone }: { isOwner: boolean; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  if (!isOwner) return <div className="alert-banner info"><LifeBuoy size={16} /> Online support isn't activated yet. Ask the owner to enter the InvyoX activation code here.</div>;
  const activate = async () => {
    setBusy(true);
    try { await supportAPI.enroll(code); toast.success('Connected to InvyoX'); setCode(''); onDone(); }
    catch (err) { toast.error(apiError(err, 'Could not activate.')); }
    finally { setBusy(false); }
  };
  return (
    <div className="alert-banner info support-banner">
      <LifeBuoy size={16} />
      <span>Activate online support with the code you received from InvyoX. Your store works fully without it.</span>
      <input className="form-input support-enroll-input" value={code} maxLength={20} placeholder="XXXX-XXXX-XXXX" aria-label="InvyoX activation code"
        onChange={e => setCode(e.target.value.toUpperCase())} onKeyDown={e => { if (e.key === 'Enter' && code.trim()) activate(); }} />
      <button className="btn btn-primary btn-sm" disabled={busy || !code.trim()} onClick={activate}>Activate</button>
    </div>
  );
}

function ConnectionBanner({ status, isOwner, onRetry }: { status?: Connector; isOwner: boolean; onRetry: () => void }) {
  if (!status) return null;
  if (status.status === 'not_configured') {
    return <div className="alert-banner info"><LifeBuoy size={16} /> This installation is not connected to InvyoX Cloud. Everything in the store works as usual; online support is unavailable.</div>;
  }
  if (status.licence?.suspended) {
    return (
      <div className="alert-banner warning support-banner">
        <ShieldOff size={16} />
        <span>{status.licence.message} You can still message InvyoX below.</span>
        {isOwner && <button className="btn btn-secondary btn-sm" onClick={onRetry}><RefreshCw size={14} /> Check again</button>}
      </div>
    );
  }
  if (!status.online) {
    return (
      <div className="alert-banner warning support-banner">
        <WifiOff size={16} />
        <span>Can't reach InvyoX right now. Messages are saved and sent automatically when the internet is back{status.queued_events ? ` (${status.queued_events} waiting)` : ''}.</span>
        {isOwner && <button className="btn btn-secondary btn-sm" onClick={onRetry}><RefreshCw size={14} /> Try now</button>}
      </div>
    );
  }
  return (
    <div className="alert-banner info support-banner">
      <ShieldCheck size={16} />
      <span>Connected to InvyoX · last check {when(status.last_heartbeat_at)}{status.licence?.valid_until ? ` · licence renews automatically (valid until ${when(status.licence.valid_until)})` : ''}{isOwner && status.cloud_key_fingerprint ? ` · InvyoX key ${status.cloud_key_fingerprint}` : ''}</span>
    </div>
  );
}

// ───────────────────────────── chat & tickets ─────────────────────────────

function ChatTab({ liveVersion }: { liveVersion: number }) {
  const [data, setData] = useState<{ tickets: Ticket[]; queued: Queued[]; offline: boolean }>({ tickets: [], queued: [], offline: false });
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(() => {
    supportAPI.tickets().then(r => setData(r.data)).catch(err => toast.error(apiError(err, 'Could not load your requests.')));
  }, []);
  useEffect(() => { load(); }, [load, liveVersion]);
  // Replies from InvyoX arrive through the cloud; refresh while the page is open
  useEffect(() => { const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  const ticket = data.tickets.find(t => t.ticket_id === selected) || null;
  const queuedHere = data.queued.filter(q => (q.ticket_id || null) === (selected || null));

  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    try {
      const r = await supportAPI.sendMessage({ body: text, ticket_id: selected || undefined, page: '/support' });
      setText('');
      if (r.data.queued) toast('Saved — it will be sent to InvyoX when the internet is back', { icon: '📮' });
      else if (r.data.ticket) { setSelected(r.data.ticket.ticket_id); toast.success(selected ? 'Sent' : `Request #${r.data.ticket.number} created`); }
      load();
    } catch (err) {
      toast.error(apiError(err, 'Could not send.'));
    } finally { setSending(false); }
  };

  return (
    <div className="support-chat">
      <div className="chart-card support-ticket-list">
        <button className={`support-ticket ${selected === null ? 'active' : ''}`} onClick={() => setSelected(null)}>
          <strong>+ New request</strong>
          <span className="field-hint">Describe a problem, ask how to do something, or request a change</span>
        </button>
        {data.tickets.map(t => (
          <button key={t.ticket_id} className={`support-ticket ${selected === t.ticket_id ? 'active' : ''}`} onClick={() => setSelected(t.ticket_id)}>
            <span className="support-ticket-top"><span>#{t.number} · {words(t.category)}</span><Badge status={t.status} /></span>
            <strong>{t.subject}</strong>
            <span className="field-hint">{when(t.last_activity_at)}</span>
          </button>
        ))}
        {data.offline && <div className="field-hint" style={{ padding: 8 }}>Showing the last copy — InvyoX is not reachable.</div>}
      </div>

      <div className="chart-card support-thread">
        {ticket ? (
          <>
            <h3>#{ticket.number} {ticket.subject}</h3>
            <div className="field-hint" style={{ marginBottom: 12 }}>{words(ticket.category)} · {ticket.module} · priority {ticket.severity}</div>
            <div className="support-messages">
              {ticket.messages.map(m => (
                <div key={m.message_id} className={`support-msg ${m.author.kind === 'owner' ? 'mine' : ''}`}>
                  <div className="support-msg-meta">{m.author.kind === 'ai' ? 'InvyoX AI' : m.author.name || 'InvyoX'} · {when(m.at)}</div>
                  <div>{m.body}</div>
                </div>
              ))}
              {queuedHere.map(q => (
                <div key={q.client_message_id} className="support-msg mine pending">
                  <div className="support-msg-meta">{q.status === 'failed' ? 'Could not send' : 'Waiting to send…'}</div>
                  <div>{q.body}</div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <h3>How can InvyoX help?</h3>
            <p className="field-hint" style={{ marginBottom: 12 }}>
              Your message goes to InvyoX support with your app version and the screen you're on — never your customers, stock or bills.
            </p>
            {queuedHere.map(q => (
              <div key={q.client_message_id} className="support-msg mine pending">
                <div className="support-msg-meta">{q.status === 'failed' ? 'Could not send' : 'Waiting to send…'}</div>
                <div>{q.body}</div>
              </div>
            ))}
          </>
        )}
        <div className="support-compose">
          <textarea className="form-textarea" rows={3} value={text} maxLength={4000} placeholder={ticket ? 'Reply…' : 'e.g. The invoice printout is cut off on the right side'}
            onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
          <button className="btn btn-primary" disabled={sending || !text.trim()} onClick={send}><Send size={16} /> Send</button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── support session ─────────────────────────────

function SessionTab({ status, liveVersion }: { status: Status; liveVersion: number }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [commands, setCommands] = useState<Command[]>([]);
  const [scopes, setScopes] = useState<string[]>(['diagnostics']);
  const [minutes, setMinutes] = useState(30);
  const [reason, setReason] = useState('');
  const [code, setCode] = useState<{ code: string; session_id: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    Promise.all([supportAPI.sessions(), supportAPI.commands()])
      .then(([s, c]) => { setSessions(s.data.sessions); setCommands(c.data.commands); })
      .catch(err => toast.error(apiError(err, 'Could not load sessions.')));
  }, []);
  useEffect(() => { load(); }, [load, liveVersion]);

  const live = sessions.filter(s => s.status === 'pending' || s.status === 'active');
  const waiting = commands.filter(c => c.status === 'awaiting_approval');
  const scopeLabels = status.scopes || {};
  const sensitiveScopes = new Set(['repair', 'backup_restore', 'screen_help']);

  const start = async () => {
    if (!scopes.length) { toast.error('Choose at least one thing support may do'); return; }
    setBusy(true);
    try {
      const r = await supportAPI.startSession({ scopes, duration_minutes: minutes, reason });
      setCode({ code: r.data.code, session_id: r.data.session.session_id });
      setReason('');
      load();
    } catch (err) {
      toast.error(apiError(err, 'Could not start a session.'));
    } finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    if (!confirm('End this support session now? InvyoX will not be able to make any more changes.')) return;
    try { await supportAPI.revokeSession(id); toast.success('Session ended'); if (code?.session_id === id) setCode(null); load(); } catch (err) { toast.error(apiError(err)); }
  };

  const decide = async (id: string, approve: boolean) => {
    try {
      const r = approve ? await supportAPI.approve(id) : await supportAPI.reject(id);
      toast.success(r.data.outcome.status === 'succeeded' ? 'Approved and applied' : approve ? `Not applied: ${r.data.outcome.failure?.message}` : 'Declined');
      load();
    } catch (err) { toast.error(apiError(err)); }
  };

  return (
    <div className="support-session-grid">
      <div className="chart-card">
        {code && live.some(s => s.session_id === code.session_id) ? (
          <div className="support-code-box">
            <div className="field-hint">Read this code to InvyoX support. It works once and only for this session.</div>
            <div className="support-code">{code.code}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => { navigator.clipboard?.writeText(code.code); toast.success('Copied'); }}><Copy size={14} /> Copy</button>
          </div>
        ) : null}

        {live.length > 0 ? live.map(s => (
          <div key={s.session_id} className="support-live">
            <div className="support-ticket-top"><strong>{s.status === 'active' ? `${s.agent_name} is connected` : 'Waiting for InvyoX to join'}</strong><Badge status={s.status} /></div>
            <div className="field-hint">Allowed: {s.scopes.map((x: string) => scopeLabels[x] || x).join(', ')}</div>
            <div className="field-hint">Ends automatically {when(s.expires_at)}{s.reason ? ` · ${s.reason}` : ''}</div>
            <button className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => revoke(s.session_id)}><ShieldOff size={14} /> End session now</button>
          </div>
        )) : (
          <>
            <h3>Start a support session</h3>
            <p className="field-hint" style={{ marginBottom: 12 }}>
              Only start a session when you are talking to InvyoX. Choose exactly what they may do; every change is recorded under History and most can be undone.
            </p>
            {status.connector.status === 'not_configured' && <div className="alert-banner info" style={{ marginBottom: 12 }}>Needs a connection to InvyoX Cloud.</div>}
            <div className="support-scopes">
              {Object.entries(scopeLabels).map(([id, label]) => (
                <label key={id} className="support-scope">
                  <input type="checkbox" checked={scopes.includes(id)} onChange={e => setScopes(e.target.checked ? [...scopes, id] : scopes.filter(x => x !== id))} />
                  <span>{label}{sensitiveScopes.has(id) && <span className="badge badge-warning" style={{ marginLeft: 6 }}>sensitive</span>}</span>
                </label>
              ))}
            </div>
            <div className="form-grid-12" style={{ marginTop: 12 }}>
              <div className="form-group" style={{ gridColumn: 'span 4' }}>
                <label className="form-label">Ends after</label>
                <select className="form-select" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
                  {[15, 30, 60, 120, 240].map(m => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
                </select>
              </div>
              <div className="form-group" style={{ gridColumn: 'span 8' }}>
                <label className="form-label">Why (optional)</label>
                <input className="form-input" value={reason} maxLength={300} placeholder="e.g. Fix invoice printing" onChange={e => setReason(e.target.value)} />
              </div>
            </div>
            <button className="btn btn-primary" disabled={busy || status.connector.status === 'not_configured'} onClick={start}><ShieldCheck size={16} /> Start session &amp; show code</button>
          </>
        )}
      </div>

      <div className="chart-card">
        <h3>Waiting for your approval</h3>
        {waiting.length === 0 ? <p className="field-hint">Nothing waiting. Sensitive changes always ask you first.</p> : waiting.map(c => (
          <div key={c.command_id} className="support-live">
            <strong>{c.label}</strong>
            <div className="field-hint">From {c.issued_by?.name} · {c.reason}</div>
            <div className="field-hint">{describeValue(c.payload)}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button className="btn btn-primary btn-sm" onClick={() => decide(c.command_id, true)}><Check size={14} /> Approve</button>
              <button className="btn btn-secondary btn-sm" onClick={() => decide(c.command_id, false)}><X size={14} /> Decline</button>
            </div>
          </div>
        ))}

        <h3 style={{ marginTop: 20 }}>Past sessions</h3>
        {sessions.filter(s => !live.includes(s)).slice(0, 10).map(s => (
          <div key={s.session_id} className="support-ticket-top support-row">
            <span>{when(s.created_at)} · {s.agent_name || 'not joined'} · {s.scopes.length} permission{s.scopes.length > 1 ? 's' : ''}</span>
            <Badge status={s.status} />
          </div>
        ))}
        {sessions.length === live.length && <p className="field-hint">No earlier sessions.</p>}
      </div>
    </div>
  );
}

// ───────────────────────────── history ─────────────────────────────

const ACTION_LABELS: Record<string, string> = {
  'support_preferences.update': 'Changed support contact preference',
  'support_preferences.update.rollback': 'Undid a contact-preference change',
  'session.started': 'Started a support session',
  'session.joined': 'Joined the support session',
  'session.revoked': 'Ended the support session',
  'session.ended': 'Left the support session',
  'command.refused': 'Change refused by your store',
  'command.awaiting_approval': 'Asked for your approval',
  'command.rejected': 'Declined a change',
  'diagnostics.request': 'Collected a diagnostic report',
  'connector.enrolled': 'Activated InvyoX support',
  'plugin.install': 'Installed an add-on',
  'plugin.install.rollback': 'Undid an add-on install',
  'plugin.uninstall': 'Removed an add-on',
  'plugin.uninstall.rollback': 'Restored a removed add-on',
  'plugin.set_enabled': 'Switched an add-on on/off',
  'plugin.set_enabled.rollback': 'Undid an add-on switch',
};

/** Add-on snapshots: "Staff-wise sales 1.1.0 (on)" instead of the whole package. */
const describePlugin = (v: unknown) => {
  const s = v as { installed?: boolean; plugin_id?: string; version?: string; enabled?: boolean; manifest?: { name?: string } } | undefined;
  if (!s) return '—';
  if (!s.installed) return 'not installed';
  return `${s.manifest?.name || s.plugin_id} ${s.version}${s.enabled === false ? ' (off)' : ''}`;
};

function HistoryTab({ liveVersion }: { liveVersion: number }) {
  const [events, setEvents] = useState<AuditEntry[]>([]);
  const load = useCallback(() => {
    supportAPI.audit().then(r => setEvents(r.data.events)).catch(err => toast.error(apiError(err, 'Could not load history.')));
  }, []);
  useEffect(() => { load(); }, [load, liveVersion]);

  // Only the latest change to each setting can be undone (so nothing later is silently overwritten)
  const undoable = useMemo(() => {
    const seen = new Set<string>();
    const ids = new Set<string>();
    for (const e of events) {
      if (!e.rollback_available || seen.has(e.target)) continue;
      seen.add(e.target);
      ids.add(e.id);
    }
    return ids;
  }, [events]);

  const undo = async (e: AuditEntry) => {
    if (!confirm(`Undo this change?\n\nIt will go back to: ${describeValue(e.old_value)}`)) return;
    try { await supportAPI.rollback(e.id); toast.success('Change undone'); load(); } catch (err) { toast.error(apiError(err)); }
  };

  const who = (a: Actor) => (a.kind === 'owner' ? `${a.name || 'Owner'} (you)` : a.kind === 'support' ? `${a.name || 'InvyoX'} · InvyoX` : 'InVenTO');

  return (
    <div className="chart-card">
      <h3>Everything InvyoX support did, and every support setting you changed</h3>
      {events.length === 0 ? <div className="empty-state"><LifeBuoy className="empty-icon" /><p>No support activity yet.</p></div> : (
        <div className="data-table-container">
          <table className="data-table support-history">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Change</th><th>Why</th><th /></tr></thead>
            <tbody>
              {events.map(e => (
                <tr key={e.id}>
                  <td>{when(e.createdAt)}</td>
                  <td>{who(e.actor)}</td>
                  <td>{ACTION_LABELS[e.action] || words(e.action)}{e.rolled_back_at && <span className="badge badge-info" style={{ marginLeft: 6 }}>undone</span>}</td>
                  <td className="support-change">{e.action === 'diagnostics.request'
                    ? <details><summary>See exactly what was shared</summary><pre className="support-report">{JSON.stringify(e.new_value, null, 2)}</pre></details>
                    : e.action.startsWith('plugin.') ? <>{describePlugin(e.old_value)} → <strong>{describePlugin(e.new_value)}</strong></>
                    : e.old_value !== undefined || e.new_value !== undefined ? <>{describeValue(e.old_value)} → <strong>{describeValue(e.new_value)}</strong></> : '—'}</td>
                  <td>{e.reason || '—'}</td>
                  <td>{undoable.has(e.id) && <button className="btn btn-ghost btn-sm" onClick={() => undo(e)}><RotateCcw size={14} /> Undo</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── preferences ─────────────────────────────

function PreferencesTab({ preferences, onSaved }: { preferences: Preferences; onSaved: () => void }) {
  const [form, setForm] = useState(preferences);
  useEffect(() => { setForm(preferences); }, [preferences]);
  const save = async () => {
    try { await supportAPI.updatePreferences(form); toast.success('Saved'); onSaved(); } catch (err) { toast.error(apiError(err, 'Could not save.')); }
  };
  const select = (key: string, label: string, options: Record<string, string>) => (
    <div className="form-group" style={{ gridColumn: 'span 4' }}>
      <label className="form-label">{label}</label>
      <select className="form-select" value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })}>
        {Object.entries(options).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
  return (
    <div className="chart-card settings-panel">
      <h3>How should InvyoX support contact you?</h3>
      <p className="field-hint" style={{ marginBottom: 12 }}>InvyoX support can also change this for you during a support session — you'll see it under History.</p>
      <div className="form-grid-12">
        {select('contact_channel', 'Contact me by', CHANNELS)}
        {select('contact_hours', 'Best time', HOURS)}
        {select('language', 'Language', LANGUAGES)}
      </div>
      <button className="btn btn-primary" onClick={save}>Save</button>
    </div>
  );
}
