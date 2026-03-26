import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { messagingAPI } from '../services/api';
import { Send, MessageSquare, Phone, Users, CheckCircle, XCircle, Clock, Plus, Zap } from 'lucide-react';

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

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    setLoading(true);
    try {
      const [campRes, segRes, tempRes] = await Promise.all([
        messagingAPI.list(), messagingAPI.segments(), messagingAPI.templates(),
      ]);
      setCampaigns(campRes.data.campaigns);
      setSegments(segRes.data.segments);
      setTemplates(tempRes.data.templates);
    } catch {
      // Demo data
      setCampaigns([
        { _id: '1', campaign_name: 'Akshaya Tritiya Offer', channel: 'whatsapp', segment: 'all', total_recipients: 3421, sent_count: 3380, delivered_count: 3210, failed_count: 41, status: 'completed', createdAt: '2026-03-20T10:00:00Z', created_by_name: 'Admin' },
        { _id: '2', campaign_name: 'Birthday Wishes - March', channel: 'sms', segment: 'birthday', total_recipients: 45, sent_count: 45, delivered_count: 42, failed_count: 3, status: 'completed', createdAt: '2026-03-01T08:00:00Z', created_by_name: 'Admin' },
        { _id: '3', campaign_name: 'New Bridal Collection', channel: 'whatsapp', segment: 'high_value', total_recipients: 180, sent_count: 0, delivered_count: 0, failed_count: 0, status: 'draft', createdAt: '2026-03-24T14:00:00Z', created_by_name: 'Rajesh M.' },
      ]);
      setSegments([
        { id: 'all', name: 'All Customers', count: 3421 },
        { id: 'buyers', name: 'Previous Buyers', count: 2156 },
        { id: 'high_value', name: 'High Value (₹5L+)', count: 180 },
        { id: 'birthday', name: 'Birthday This Month', count: 45 },
        { id: 'anniversary', name: 'Anniversary This Month', count: 32 },
      ]);
      setTemplates([
        { id: 'festive', name: 'Festive Offer', body: '🪔 Namaste {name}! Celebrate this festive season with exclusive offers at SGVJ. Flat 20% off on making charges. Visit us today!' },
        { id: 'wedding', name: 'Wedding Season', body: '💍 Dear {name}, Wedding season is here! Explore our stunning bridal collection — Necklaces, Bangles, Mangalsutra & more.' },
        { id: 'birthday', name: 'Birthday Wishes', body: '🎂 Happy Birthday {name}! Wishing you a sparkling year ahead. Enjoy special 15% off on your birthday purchase at SGVJ.' },
        { id: 'anniversary', name: 'Anniversary Wishes', body: '💕 Happy Anniversary {name}! Celebrate your special day with a gift that lasts forever.' },
        { id: 'new_arrival', name: 'New Arrivals', body: '✨ Hi {name}! Check out our latest collection of jewellery. Fresh designs, competitive rates. Visit us!' },
        { id: 'rate_update', name: 'Gold Rate Update', body: "📊 Today's Rate — 22K Gold: ₹{gold_rate}/g | Silver 925: ₹{silver_rate}/g. Best rates at SGVJ!" },
      ]);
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
      await messagingAPI.create(form);
      setShowCreate(false);
      loadData();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed to send'); }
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
        {/* Segment KPI Cards */}
        <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(5, 1fr)', marginBottom: 24 }}>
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

        {/* Campaigns List */}
        <div className="filter-bar">
          <h3 style={{ fontFamily: 'Inter, sans-serif', letterSpacing: 0 }}>Campaign History</h3>
          <div style={{ flex: 1 }} />
          <button className="btn btn-primary" onClick={() => { setForm({ campaign_name: '', channel: 'whatsapp', segment: 'all', message_body: '', template: '' }); setSelectedTemplate(null); setShowCreate(true); }}>
            <Plus size={16} /> New Campaign
          </button>
        </div>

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
                  <div className="empty-state"><MessageSquare className="empty-icon" /><h3>No Campaigns</h3><p>Create your first campaign</p></div>
                </td></tr>
              ) : campaigns.map(c => (
                <tr key={c._id}>
                  <td style={{ fontWeight: 600 }}>{c.campaign_name}</td>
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
        {showCreate && (
          <div className="modal-overlay" onClick={() => setShowCreate(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 750, maxHeight: '90vh' }}>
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

                <div className="form-group">
                  <label className="form-label">Message Body *</label>
                  <textarea
                    className="form-textarea"
                    rows={5}
                    value={form.message_body}
                    onChange={e => setForm({ ...form, message_body: e.target.value })}
                    placeholder="Type your message... Use {name} for customer name"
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
          </div>
        )}
      </div>
    </>
  );
}
