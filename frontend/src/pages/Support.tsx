import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { LifeBuoy, Send, ShieldCheck, ShieldOff, RotateCcw, RefreshCw, Check, X, WifiOff, Copy, KeyRound, Paperclip, Search, Monitor } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { supportAPI, apiError } from '../services/api';
import { useLiveVersion } from '../hooks/useLive';
import { type SupportTab as Tab, needsUrlFix, resolveSupportTab, tabParam } from '../utils/supportTabs';
import { browserName, deviceId, deviceKind, deviceLabel, reportDevice, setDeviceLabel } from '../utils/deviceReport';

interface Actor { kind: string; id?: string; name?: string }
interface Connector {
  status: string; online: boolean; config_error?: string; needs_software_id?: boolean; activated?: boolean; plan?: string; store_id?: string; software_id?: string; last_heartbeat_at?: string;
  licence?: { required: boolean; suspended: boolean; message: string; valid_until: string | null }; last_error: string; queued_events: number; cloud_key_fingerprint: string;
}
type Preferences = Record<string, string>;
interface Consents { diagnostics: boolean; addons: boolean; camera: string; microphone: string; accepted_at: string | null; accepted_by: string }
interface Status { connector: Connector; preferences: Preferences; consents?: Consents; scopes: Record<string, string> }
interface Message { message_id: string; author: Actor; body: string; at: string }
interface Attachment { attachment_id: string; filename: string; content_type: string; size_bytes: number; source: string; created_at: string }
interface Ticket {
  ticket_id: string; number: number; subject: string; category: string; module: string; severity: string; status: string;
  last_activity_at: string; messages: Message[]; attachments?: Attachment[];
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
  // The tab lives in the URL (?tab=…), so links, refresh and back/forward all work while the page is open
  const [search, setSearch] = useSearchParams();
  const wanted = search.get('tab');
  const tab = resolveSupportTab(wanted, isOwner);
  const setTab = (t: Tab) => setSearch(prev => { const next = new URLSearchParams(prev); const v = tabParam(t); if (v) next.set('tab', v); else next.delete('tab'); return next; });
  useEffect(() => {
    // Unknown or not-allowed tabs fall back to chat; fix the address bar without adding history
    if (user && needsUrlFix(wanted, tab)) setSearch(prev => { const next = new URLSearchParams(prev); const v = tabParam(tab); if (v) next.set('tab', v); else next.delete('tab'); return next; }, { replace: true });
  }, [user, wanted, tab, setSearch]);
  const [status, setStatus] = useState<Status | null>(null);

  const loadStatus = useCallback(() => {
    supportAPI.status().then(r => setStatus(r.data)).catch(err => toast.error(apiError(err, 'Could not load support status.')));
  }, []);
  useEffect(() => { loadStatus(); }, [loadStatus, liveVersion]);

  const tabs: { id: Tab; label: string }[] = [
    { id: 'chat', label: 'Ask for help' },
    ...(isOwner ? [
      { id: 'session' as Tab, label: 'Support session' }, { id: 'history' as Tab, label: 'History' },
      { id: 'preferences' as Tab, label: 'Contact preference' }, { id: 'licence' as Tab, label: 'Licence & activation' },
    ] : []),
  ];

  return (
    <>
      <Topbar title="Support" />
      <div className="page-container">
        {status?.connector.needs_software_id
          ? <EnrollBanner isOwner={isOwner} onDone={loadStatus} />
          : <ConnectionBanner status={status?.connector} isOwner={isOwner} onRetry={async () => { await supportAPI.connect(); setTimeout(loadStatus, 2500); }} />}
        {status?.connector.software_id && <SoftwareIdStrip id={status.connector.software_id} />}
        <ThisDevice />
        <div className="filter-bar settings-tabs">
          {tabs.map(t => (
            <button key={t.id} className={`filter-chip ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>
        {tab === 'chat' && <ChatTab liveVersion={liveVersion} />}
        {tab === 'session' && isOwner && status && <SessionTab status={status} liveVersion={liveVersion} />}
        {tab === 'history' && isOwner && <HistoryTab liveVersion={liveVersion} />}
        {tab === 'preferences' && isOwner && status && <PreferencesTab preferences={status.preferences} onSaved={loadStatus} />}
        {tab === 'licence' && isOwner && status && <LicenceTab connector={status.connector} consents={status.consents} onDone={loadStatus} />}
      </div>
    </>
  );
}

/** The ID the owner reads out to InvyoX support (support searches the console with it). */
function SoftwareIdStrip({ id }: { id: string }) {
  return (
    <div className="software-id-strip">
      <span className="field-hint">Your Software ID</span>
      <strong className="software-id">{id}</strong>
      <button className="btn btn-ghost btn-sm" onClick={() => { navigator.clipboard?.writeText(id); toast.success('Software ID copied'); }}><Copy size={14} /> Copy</button>
      <span className="field-hint">Quote it when you call or message InvyoX.</span>
    </div>
  );
}

/** First connection: the owner types the activation code InvyoX gave them. */
function EnrollBanner({ isOwner, onDone }: { isOwner: boolean; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  if (!isOwner) return <div className="alert-banner info"><LifeBuoy size={16} /> InVenTO isn't activated yet. Ask the owner to enter the Software ID from InvyoX here.</div>;
  const activate = async () => {
    setBusy(true);
    try { await supportAPI.enroll(code, pin); toast.success('InVenTO is activated'); setCode(''); setPin(''); onDone(); }
    catch (err) { toast.error(apiError(err, 'Could not activate.')); }
    finally { setBusy(false); }
  };
  return (
    <div className="alert-banner info support-banner">
      <LifeBuoy size={16} />
      <span>Enter the Software ID and PIN you received from InvyoX to activate InVenTO.</span>
      <input className="form-input support-enroll-input" value={code} maxLength={9} placeholder="IX48213" aria-label="Software ID"
        onChange={e => setCode(e.target.value.toUpperCase())} />
      <input className="form-input support-enroll-input" style={{ maxWidth: 120 }} value={pin} maxLength={6} placeholder="PIN" inputMode="numeric" aria-label="PIN"
        onChange={e => setPin(e.target.value.replace(/\D/g, ''))} onKeyDown={e => { if (e.key === 'Enter' && code.trim() && pin.length === 6) activate(); }} />
      <button className="btn btn-primary btn-sm" disabled={busy || !code.trim() || pin.length !== 6} onClick={activate}>Activate</button>
    </div>
  );
}

function ConnectionBanner({ status, isOwner, onRetry }: { status?: Connector; isOwner: boolean; onRetry: () => void }) {
  if (!status) return null;
  if (status.status === 'config_error') {
    return <div className="alert-banner warning"><ShieldOff size={16} /> InvyoX connection is misconfigured: {status.config_error} Ask whoever installed InVenTO to fix INVYOX_CLOUD_URL.</div>;
  }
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
      const r = await supportAPI.sendMessage({ body: text, ticket_id: selected || undefined, page: '/support', device_id: deviceId() });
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
            {!!ticket.attachments?.length && (
              <div className="field-hint" style={{ margin: '8px 0' }}>
                <Paperclip size={12} /> Shared files: {ticket.attachments.map(a => `${a.filename} (${Math.max(1, Math.round(a.size_bytes / 1024))} KB, ${a.source === 'owner' ? 'you' : 'InvyoX'})`).join(' · ')}
              </div>
            )}
            {!data.offline && <AttachBox ticketId={ticket.ticket_id} onDone={load} />}
          </>
        ) : (
          <>
            <h3>How can InvyoX help?</h3>
            <p className="field-hint" style={{ marginBottom: 12 }}>
              Your message goes to InvyoX support with your app version and the screen you're on — never your customers, stock or bills.
            </p>
            <HelpSearch />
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

/** Share a photo, screenshot or PDF with support — only after the owner ticks the consent box. */
function AttachBox({ ticketId, onDone }: { ticketId: string; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const upload = async () => {
    if (!file) return;
    if (file.size > 2_500_000) { toast.error('Files can be at most 2.5 MB. Take a smaller photo or crop it.'); return; }
    setBusy(true);
    try {
      const data_base64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] || '');
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
      });
      await supportAPI.attach(ticketId, { filename: file.name, content_type: file.type, data_base64, consent });
      toast.success('File shared with InvyoX');
      setFile(null); setConsent(false); onDone();
    } catch (err) { toast.error(apiError(err, 'Could not share the file.')); } finally { setBusy(false); }
  };
  return (
    <div className="support-attach">
      <label className="btn btn-ghost btn-sm">
        <Paperclip size={14} /> {file ? file.name : 'Attach a photo or PDF'}
        <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf,text/plain" hidden onChange={e => setFile(e.target.files?.[0] || null)} />
      </label>
      {file && (
        <>
          <label className="support-scope" style={{ margin: 0 }}>
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            <span>I agree to share this file with InvyoX support for this request. Avoid photos showing customer details.</span>
          </label>
          <button className="btn btn-primary btn-sm" disabled={busy || !consent} onClick={upload}>Share file</button>
        </>
      )}
    </div>
  );
}

/** Search InvyoX help articles before (or instead of) opening a request. */
function HelpSearch() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ article_id: string; title: string; body: string }[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const run = async () => {
    if (!q.trim()) return;
    try {
      const r = await supportAPI.help(q);
      setResults(r.data.articles || []);
      if (r.data.offline) toast('Help articles need a connection to InvyoX', { icon: '📶' });
    } catch (err) { toast.error(apiError(err)); }
  };
  return (
    <div className="support-help">
      <div style={{ display: 'flex', gap: 8 }}>
        <input className="form-input" value={q} placeholder="Search help, e.g. printer margin" onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') run(); }} />
        <button className="btn btn-secondary btn-sm" onClick={run}><Search size={14} /> Search</button>
      </div>
      {results && (results.length ? results.map(a => (
        <div key={a.article_id} className="support-live">
          <button className="btn btn-ghost btn-sm" onClick={() => setOpen(open === a.article_id ? null : a.article_id)}><strong>{a.title}</strong></button>
          {open === a.article_id && <div style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{a.body}</div>}
        </div>
      )) : <p className="field-hint">No help articles matched. Describe the problem below and InvyoX will reply.</p>)}
    </div>
  );
}

/** Name this counter/phone/tablet so InvyoX support can tell devices apart ("Counter 2"). */
function ThisDevice() {
  const [label, setLabel] = useState(deviceLabel());
  const save = async () => { setDeviceLabel(label.trim()); await reportDevice(); toast.success('Device name saved'); };
  return (
    <div className="software-id-strip">
      <Monitor size={14} />
      <span className="field-hint">This device: {deviceKind()} · {browserName()}</span>
      <input className="form-input" style={{ maxWidth: 200 }} value={label} maxLength={60} placeholder="e.g. Counter 2" onChange={e => setLabel(e.target.value)} />
      <button className="btn btn-ghost btn-sm" onClick={save}>Save name</button>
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
  const switchedOff = new Set([...(status.consents?.diagnostics === false ? ['diagnostics'] : []), ...(status.consents?.addons === false ? ['plugins'] : [])]);
  const scopeLabels = Object.fromEntries(Object.entries(status.scopes || {}).filter(([id]) => !switchedOff.has(id)));
  const sensitiveScopes = new Set(['repair', 'backup_restore', 'screen_help']);

  const start = async () => {
    const allowed = scopes.filter(s => !switchedOff.has(s));
    if (!allowed.length) { toast.error('Choose at least one thing support may do'); return; }
    setBusy(true);
    try {
      const r = await supportAPI.startSession({ scopes: allowed, duration_minutes: minutes, reason });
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
  'connector.code_applied': 'Applied an InvyoX plan code',
  'connector.software_id_claimed': 'Activated with the Software ID',
  'consents.update': 'Changed what InvyoX may do',
  'plugin.install': 'Installed an add-on',
  'plugin.install.rollback': 'Undid an add-on install',
  'plugin.uninstall': 'Removed an add-on',
  'plugin.uninstall.rollback': 'Restored a removed add-on',
  'plugin.set_enabled': 'Switched an add-on on/off',
  'plugin.set_enabled.rollback': 'Undid an add-on switch',
  'reconciliation.check': 'Checked that bills, payments and accounts add up (nothing changed)',
  'printer.test': 'Checked the print setup (nothing printed or changed)',
  'settings.diff': 'Compared your settings with the defaults (nothing changed)',
  'backup.verify': 'Checked your backups are readable (nothing changed)',
  'migration.status': 'Checked the database structure (nothing changed)',
  'licence.refresh': 'Re-checked the licence',
  'cache.clear': 'Reloaded settings from the database',
  'ticket.attachment_shared': 'You shared a file with InvyoX support',
};

/** Read-only reports: the owner can open exactly what was shared. */
const REPORT_ACTIONS = new Set(['diagnostics.request', 'reconciliation.check', 'printer.test', 'settings.diff', 'backup.verify', 'migration.status', 'licence.refresh', 'cache.clear']);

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
                  <td className="support-change">{REPORT_ACTIONS.has(e.action)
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

// ───────────────────────────── licence & activation ─────────────────────────────

const PLAN_LABELS: Record<string, string> = { trial: 'Trial', starter: 'Starter', pro: 'Pro', enterprise: 'Enterprise' };

/** Always available to the owner: activation status, plan, licence, and the code box. */
function LicenceTab({ connector, consents, onDone }: { connector: Connector; consents?: Consents; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const configured = connector.status !== 'not_configured';
  const apply = async () => {
    setBusy(true);
    try {
      const r = await supportAPI.enroll(code, connector.activated ? undefined : pin);
      const c = r.data.connector;
      toast.success(connector.activated ? `Code applied — plan: ${PLAN_LABELS[c.plan] || c.plan || 'updated'}` : `Activated as ${c.software_id}`);
      setCode('');
      setPin('');
      onDone();
    } catch (err) {
      toast.error(apiError(err, 'Could not apply the code.'));
    } finally { setBusy(false); }
  };
  const row = (label: string, value: string) => (
    <div className="support-ticket-top support-row"><span>{label}</span><strong style={{ color: 'var(--text-primary)' }}>{value}</strong></div>
  );
  return (
    <div className="support-session-grid">
      <div className="chart-card">
        <h3>This store's InvyoX licence</h3>
        {row('Status', !configured ? 'Not connected to InvyoX' : connector.licence?.suspended ? 'Locked' : connector.activated ? 'Activated' : 'Not activated yet')}
        {connector.activated && row('Plan', PLAN_LABELS[connector.plan || ''] || connector.plan || '—')}
        {connector.licence?.valid_until && row('Licence valid until', when(connector.licence.valid_until))}
        {connector.last_heartbeat_at && row('Last check-in', when(connector.last_heartbeat_at))}
        {connector.software_id && row('Software ID', connector.software_id)}
        {connector.licence?.suspended && <div className="alert-banner warning" style={{ marginTop: 12 }}>{connector.licence.message}</div>}
        <p className="field-hint" style={{ marginTop: 12 }}>The licence renews automatically every time InVenTO checks in with InvyoX — you don't need to do anything.</p>
      </div>
      <div className="chart-card">
        <h3><KeyRound size={16} style={{ verticalAlign: '-2px' }} /> {connector.activated ? 'Enter a plan code' : 'Activate with your Software ID'}</h3>
        <p className="field-hint" style={{ marginBottom: 12 }}>
          {connector.activated
            ? 'Got a code from InvyoX for a plan change or renewal? Enter it here — it applies straight away.'
            : 'Enter the Software ID and 6-digit PIN InvyoX issued for this store.'}
        </p>
        {!configured
          ? <div className="alert-banner info">This installation is not set up to connect to InvyoX Cloud (INVYOX_CLOUD_URL), so codes can't be applied here. Please contact InvyoX.</div>
          : (
            <div className="support-compose" style={{ marginTop: 0 }}>
              <input className="form-input support-enroll-input" style={{ maxWidth: 'none' }} value={code} maxLength={connector.activated ? 20 : 9} placeholder={connector.activated ? 'XXXX-XXXX-XXXX' : 'IX48213'} aria-label={connector.activated ? 'InvyoX plan code' : 'Software ID'}
                onChange={e => setCode(e.target.value.toUpperCase())} onKeyDown={e => { if (e.key === 'Enter' && code.trim() && (connector.activated || pin.length === 6)) apply(); }} />
              {!connector.activated && (
                <input className="form-input support-enroll-input" style={{ maxWidth: 130 }} value={pin} maxLength={6} placeholder="PIN" inputMode="numeric" aria-label="PIN"
                  onChange={e => setPin(e.target.value.replace(/\D/g, ''))} onKeyDown={e => { if (e.key === 'Enter' && code.trim() && pin.length === 6) apply(); }} />
              )}
              <button className="btn btn-primary" disabled={busy || !code.trim() || (!connector.activated && pin.length !== 6)} onClick={apply}>{connector.activated ? 'Apply code' : 'Activate'}</button>
            </div>
          )}
      </div>
      {consents && <PermissionsCard consents={consents} onDone={onDone} />}
    </div>
  );
}

/** What the owner allowed in setup; diagnostics and add-ons can be switched here (audited, undoable). */
function PermissionsCard({ consents, onDone }: { consents: Consents; onDone: () => void }) {
  const toggle = async (key: 'diagnostics' | 'addons', value: boolean) => {
    try { await supportAPI.updateConsents({ [key]: value }); toast.success('Saved'); onDone(); } catch (err) { toast.error(apiError(err)); }
  };
  const device = (v: string) => ({ granted: 'Allowed on the setup computer', denied: 'Blocked on the setup computer', unavailable: 'Not available on the setup computer' } as Record<string, string>)[v] || 'Not asked yet — the browser asks on first use';
  return (
    <div className="chart-card">
      <h3>Permissions</h3>
      <div className="support-ticket-top support-row"><span>InvyoX connection & licence terms</span><strong style={{ color: 'var(--text-primary)' }}>{consents.accepted_at ? `Accepted ${when(consents.accepted_at)}` : 'Accepted'}</strong></div>
      <label className="perm-row" style={{ marginTop: 10 }}>
        <input type="checkbox" checked={consents.diagnostics} onChange={e => toggle('diagnostics', e.target.checked)} />
        <span><strong>Diagnostic reports</strong> — InvyoX may collect a software report during a support session you start.</span>
      </label>
      <label className="perm-row">
        <input type="checkbox" checked={consents.addons} onChange={e => toggle('addons', e.target.checked)} />
        <span><strong>Add-ons</strong> — InvyoX may offer features built for your store (you approve each one).</span>
      </label>
      <div className="support-ticket-top support-row"><span>Camera</span><span>{device(consents.camera)}</span></div>
      <div className="support-ticket-top support-row"><span>Microphone</span><span>{device(consents.microphone)}</span></div>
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
