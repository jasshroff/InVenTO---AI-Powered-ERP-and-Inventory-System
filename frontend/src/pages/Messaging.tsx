import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Topbar from '../components/Layout/Topbar';
import toast from 'react-hot-toast';
import { messagingAPI, apiError } from '../services/api';
import { Send, MessageSquare, Phone, Users, CheckCircle, XCircle, Clock, Plus, Zap, Megaphone } from 'lucide-react';

export default function Messaging() {
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [segments, setSegments] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    campaign_name: '', channel: 'whatsapp', segment: 'all', message_body: '', template: '',
  });
  const [selectedTemplate, setSelectedTemplate] = useState<any>(null);
  const [sending, setSending] = useState(false);
  const [providerConfigured, setProviderConfigured] = useState(true);

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    setLoading(true);
    try {
      const [campRes, segRes, tempRes] = await Promise.all([
        messagingAPI.list(), messagingAPI.segments(), messagingAPI.templates(),
      ]);
      setCampaigns(campRes.data.campaigns);
      setProviderConfigured(Boolean(campRes.data.provider_configured));
      setSegments(segRes.data.segments);
      setTemplates(tempRes.data.templates);
    } catch (err) {
      toast.error(apiError(err, 'Could not load campaigns.'));
      setCampaigns([]);
      setSegments([]);
      setTemplates([]);
    } finally { setLoading(false); }
  };

  const selectTemplate = (t: any) => {
    setSelectedTemplate(t);
    setForm({ ...form, message_body: t.body, template: t.id });
  };

  const handleSend = async () => {
    if (!form.campaign_name || !form.message_body) return;
    setSending(true);
    try {
      const res = await messagingAPI.create(form);
      toast.success(res.data.message);
      setShowCreate(false);
      loadData();
      setTimeout(loadData, 2500);
    } catch (err) { toast.error(apiError(err, 'Could not send the campaign.')); }
    finally { setSending(false); }
  };

  const statusIcon = (status: string) => {
    switch (status) {
      case 'completed': return <CheckCircle size={14} />;
      case 'failed': return <XCircle size={14} />;
      case 'sending': return <Clock size={14} />;
      default: return <Clock size={14} />;
    }
  };
  const statusColor = (status: string) => {
    switch (status) {
      case 'completed': return 'badge-success';
      case 'failed': return 'badge-error';
      case 'sending': return 'badge-warning';
      default: return 'badge-info';
    }
  };

  const selectedSegment = segments.find(s => s.id === form.segment);

  return (
    <>
      <Topbar title="Messaging" />
      <div className="page-container">

        {/* Segment KPI Cards — only render when data exists */}
        {segments.length > 0 && (
          <div className="kpi-grid" style={{ gridTemplateColumns: `repeat(${Math.min(segments.length, 5)}, 1fr)`, marginBottom: 28 }}>
            {segments.map(seg => (
              <div key={seg.id} className="kpi-card" style={{ cursor: 'pointer' }} onClick={() => { setForm({ ...form, segment: seg.id }); setShowCreate(true); }}>
                <div className="kpi-header">
                  <span className="kpi-label">{seg.name}</span>
                  <div className="kpi-icon gold"><Users size={16} /></div>
                </div>
                <div className="kpi-value" style={{ fontSize: '1.8rem' }}>{seg.count.toLocaleString()}</div>
                <div className="kpi-sub">
                  <span style={{ fontSize: '0.75rem', color: 'var(--gold-400)', cursor: 'pointer' }}>
                    <Send size={10} /> Send Campaign →
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {!providerConfigured && (
          <div className="alert-banner warning" style={{ marginBottom: 20 }}>
            No SMS/WhatsApp provider is configured, so campaigns are recorded as a simulation and no messages are actually sent.
            Add Twilio credentials (see .env.example) to deliver real messages.
          </div>
        )}

        {/* Action Bar */}
        <div className="filter-bar" style={{ marginBottom: 20 }}>
          <h3 style={{ fontFamily: 'Inter, sans-serif', letterSpacing: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 10 }}>
            <Megaphone size={18} style={{ color: 'var(--gold-400)' }} /> Campaign History
          </h3>
          <div style={{ flex: 1 }} />
          <button className="btn btn-primary" onClick={() => { setForm({ campaign_name: '', channel: 'whatsapp', segment: 'all', message_body: '', template: '' }); setSelectedTemplate(null); setShowCreate(true); }}>
            <Plus size={16} /> New Campaign
          </button>
        </div>

        {/* Campaigns Table */}
        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Campaign</th><th>Channel</th><th>Segment</th><th>Recipients</th>
                <th>Sent</th><th>Delivered</th><th>Failed</th><th>Status</th><th>Date</th>
              </tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={9}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
              )) : campaigns.length === 0 ? (
                <tr><td colSpan={9}>
                  <div className="empty-state" style={{ padding: '60px 20px' }}>
                    <MessageSquare className="empty-icon" style={{ width: 56, height: 56, marginBottom: 20 }} />
                    <h3>No Campaigns Yet</h3>
                    <p style={{ marginBottom: 20, maxWidth: 360 }}>Send your first WhatsApp or SMS campaign to engage customers with offers, updates, and reminders.</p>
                    <button className="btn btn-primary" onClick={() => { setForm({ campaign_name: '', channel: 'whatsapp', segment: 'all', message_body: '', template: '' }); setSelectedTemplate(null); setShowCreate(true); }}>
                      <Plus size={16} /> Create First Campaign
                    </button>
                  </div>
                </td></tr>
              ) : campaigns.map(c => (
                <tr key={c.id}>
                  <td style={{ fontWeight: 600 }}>{c.campaign_name}{c.simulated && <span className="badge badge-info" style={{ marginLeft: 8 }}>simulated</span>}</td>
                  <td>
                    <span className="badge badge-gold" style={{ display: 'flex', alignItems: 'center', gap: 4, width: 'fit-content' }}>
                      {c.channel === 'whatsapp' ? <MessageSquare size={10} /> : <Phone size={10} />}
                      {c.channel.toUpperCase()}
                    </span>
                  </td>
                  <td style={{ textTransform: 'capitalize' }}>{c.segment.replace('_', ' ')}</td>
                  <td style={{ fontWeight: 600 }}>{c.total_recipients.toLocaleString()}</td>
                  <td style={{ color: 'var(--text-gold)' }}>{c.sent_count.toLocaleString()}</td>
                  <td style={{ color: 'var(--success)' }}>{c.delivered_count.toLocaleString()}</td>
                  <td style={{ color: c.failed_count > 0 ? 'var(--error)' : 'var(--text-muted)' }}>{c.failed_count}</td>
                  <td>
                    <span className={`badge ${statusColor(c.status)}`} style={{ display: 'flex', alignItems: 'center', gap: 4, width: 'fit-content' }}>
                      {statusIcon(c.status)} {c.status}
                    </span>
                  </td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '0.82rem' }}>{new Date(c.createdAt).toLocaleDateString('en-IN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Create Campaign Modal */}
        {showCreate && createPortal(
          <div className="modal-overlay" onClick={() => setShowCreate(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 750 }}>
              <div className="modal-header">
                <h2>Create Campaign</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowCreate(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Campaign Name *</label>
                    <input className="form-input" value={form.campaign_name} onChange={e => setForm({ ...form, campaign_name: e.target.value })} placeholder="e.g. Diwali Special Offer" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Channel</label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {['whatsapp', 'sms'].map(ch => (
                        <button key={ch} className={`btn btn-sm ${form.channel === ch ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setForm({ ...form, channel: ch })}>
                          {ch === 'whatsapp' ? <><MessageSquare size={14} /> WhatsApp</> : <><Phone size={14} /> SMS</>}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {segments.length > 0 && (
                  <div className="form-group">
                    <label className="form-label">Customer Segment</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {segments.map(seg => (
                        <button key={seg.id} className={`btn btn-sm ${form.segment === seg.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setForm({ ...form, segment: seg.id })}>
                          {seg.name} ({seg.count})
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {templates.length > 0 && (
                  <div className="form-group">
                    <label className="form-label">Message Templates</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {templates.map(t => (
                        <button key={t.id} className={`btn btn-sm ${selectedTemplate?.id === t.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => selectTemplate(t)}>
                          <Zap size={12} /> {t.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">Message Body *</label>
                  <textarea
                    className="form-textarea"
                    rows={5}
                    value={form.message_body}
                    onChange={e => setForm({ ...form, message_body: e.target.value })}
                    placeholder="Type your message… {name} = customer's first name, {store} = your store name"
                    style={{ fontFamily: 'inherit', fontSize: '0.9rem', lineHeight: 1.6 }}
                  />
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 4 }}>
                    {form.message_body.length} chars · Will be sent to {selectedSegment?.count || 0} recipients
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSend} disabled={!form.campaign_name || !form.message_body || sending}>
                  <Send size={16} /> {sending ? 'Sending...' : `Send to ${selectedSegment?.count || 0} Customers`}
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