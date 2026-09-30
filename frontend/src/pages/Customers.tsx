import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import { customerAPI, reportsAPI, apiError } from '../services/api';
import { useLiveVersion } from '../hooks/useLive';
import { useNavigate } from 'react-router-dom';
import type { RootState } from '../store';
import { useSettings, useCan } from '../hooks/useSettings';
import { EMAIL_RE, GSTIN_RE, PHONE_RE, formatINR, normalizePhone } from '../utils/business';
import { Search, Plus, Edit, Download, Upload, UserCheck, Phone, MapPin, FileSpreadsheet, Trash2, FileText } from 'lucide-react';

const EMPTY = {
  full_name: '', phone: '', email: '', address: '', city: '', state: '', pincode: '',
  gst_number: '', pan_number: '', aadhar_number: '', date_of_birth: '', anniversary: '', notes: '',
};

export default function Customers() {
  const settings = useSettings()!;
  const can = useCan();
  const states = useSelector((s: RootState) => s.settings.states);
  const stateNames = Object.values(states).sort();
  const [saving, setSaving] = useState(false);
  const [debounced, setDebounced] = useState('');
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editCustomer, setEditCustomer] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({ ...EMPTY });

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const billingVersion = useLiveVersion('billing');
  const navigate = useNavigate();
  const [statement, setStatement] = useState<any>(null);
  useEffect(() => { loadCustomers(); }, [debounced, billingVersion]);

  const openStatement = async (c: any) => {
    try { setStatement((await reportsAPI.customerStatement(c.id)).data); }
    catch (err) { toast.error(apiError(err, 'Could not load statement.')); }
  };

  const loadCustomers = async () => {
    setLoading(true);
    try {
      const res = await customerAPI.list({ search: debounced, limit: 500 });
      setCustomers(res.data.customers);
    } catch (err) {
      toast.error(apiError(err, 'Could not load customers.'));
      setCustomers([]);
    } finally { setLoading(false); }
  };

  const handleSave = async () => {
    const phone = normalizePhone(form.phone);
    if (!form.full_name.trim()) { toast.error('Enter the customer name'); return; }
    if (!PHONE_RE.test(phone)) { toast.error('Enter a valid 10-digit mobile number'); return; }
    if (form.email && !EMAIL_RE.test(form.email)) { toast.error('Email address is not valid'); return; }
    if (form.gst_number && !GSTIN_RE.test(form.gst_number.toUpperCase())) { toast.error('Customer GSTIN is not valid'); return; }
    setSaving(true);
    try {
      const payload = { ...form, phone };
      if (editCustomer) {
        await customerAPI.update(editCustomer.id, payload);
        toast.success('Customer updated');
      } else {
        const res = await customerAPI.create(payload);
        toast.success(`Added ${res.data.customer.customer_code}`);
      }
      setShowModal(false);
      loadCustomers();
    } catch (err) {
      toast.error(apiError(err, 'Could not save the customer.'));
    } finally { setSaving(false); }
  };

  const handleDelete = async (c: any) => {
    if (!confirm(`Remove ${c.full_name} (${c.customer_code}) from your customer list?`)) return;
    try {
      await customerAPI.delete(c.id);
      toast.success('Customer removed');
      loadCustomers();
    } catch (err) { toast.error(apiError(err, 'Could not remove the customer.')); }
  };

  const handleCityBlur = async () => {
    if (!form.city) return;
    try {
      const res = await fetch(`https://api.postalpincode.in/postoffice/${encodeURIComponent(form.city)}`);
      const data = await res.json();
      if (data && data[0].Status === 'Success' && data[0].PostOffice && data[0].PostOffice.length > 0) {
        const po = data[0].PostOffice[0];
        setForm(prev => ({
          ...prev,
          state: !prev.state && stateNames.includes(po.State) ? po.State : prev.state,
          pincode: prev.pincode || po.Pincode
        }));
      }
    } catch { /* safe to ignore */ }
  };

  const handlePincodeBlur = async () => {
    if (!form.pincode || form.pincode.length !== 6) return;
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${form.pincode}`);
      const data = await res.json();
      if (data && data[0].Status === 'Success' && data[0].PostOffice && data[0].PostOffice.length > 0) {
        const po = data[0].PostOffice[0];
        setForm(prev => ({
          ...prev,
          city: prev.city || po.District,
          state: !prev.state && stateNames.includes(po.State) ? po.State : prev.state
        }));
      }
    } catch { /* safe to ignore */ }
  };

  const handleExport = async () => {
    try {
      const res = await customerAPI.exportExcel();
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `InVenTO_Customers_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) { toast.error(apiError(err, 'Could not export customers.')); }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportResult(null);
    try {
      const res = await customerAPI.importExcel(file);
      setImportResult(res.data);
      loadCustomers();
    } catch (err) { toast.error(apiError(err, 'Import failed.')); }
    finally { setImporting(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const formatCurrency = (val: number) => `₹${Number(val).toLocaleString('en-IN')}`;

  const openNew = () => {
    setEditCustomer(null);
    setForm({ ...EMPTY, state: settings.state, city: settings.city });
    setShowModal(true);
  };

  const openEdit = (c: any) => {
    setEditCustomer(c);
    setForm({
      full_name: c.full_name, phone: c.phone, email: c.email || '',
      address: c.address || '', city: c.city || '', state: c.state || '', pincode: c.pincode || '',
      gst_number: c.gst_number || '', pan_number: c.pan_number || '', aadhar_number: c.aadhar_number || '',
      date_of_birth: c.date_of_birth || '', anniversary: c.anniversary || '', notes: c.notes || '',
    });
    setShowModal(true);
  };

  return (
    <>
      <Topbar title="Customers" />
      <div className="page-container">
        <div className="filter-bar">
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" placeholder="Search customers..." style={{ paddingLeft: 32, width: 280 }} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div style={{ flex: 1 }} />
          <button className="btn btn-secondary" onClick={handleExport}><Download size={14} /> Export Excel</button>
          {can('customer_import') && (
            <label className="btn btn-secondary" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Upload size={14} /> {importing ? 'Importing...' : 'Import Excel'}
              <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={handleImport} style={{ display: 'none' }} />
            </label>
          )}
          <button className="btn btn-primary" onClick={openNew}><Plus size={16} /> Add Customer</button>
        </div>

        {importResult && (
          <div className="alert-banner" style={{ padding: '12px 16px', marginBottom: 16, background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8, color: 'var(--success)' }}>
            <FileSpreadsheet size={18} />
            <span>Imported <strong>{importResult.imported}</strong> customers, skipped <strong>{importResult.skipped}</strong> (duplicates/missing data).</span>
            <button className="btn btn-ghost btn-sm" onClick={() => setImportResult(null)}>✕</button>
          </div>
        )}

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr><th>Code</th><th>Name</th><th>Phone</th><th>Email</th><th>City</th><th>Purchases</th><th>Due</th><th>Points</th><th>Birthday</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={10}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
              )) : customers.length === 0 ? (
                <tr><td colSpan={10}>
                  <div className="empty-state"><UserCheck className="empty-icon" /><h3>No Customers</h3><p>Add or import customers</p></div>
                </td></tr>
              ) : customers.map(c => (
                <tr key={c.id}>
                  <td style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-gold)' }}>{c.customer_code}</td>
                  <td style={{ fontWeight: 600 }}>{c.full_name}</td>
                  <td><span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><Phone size={12} /> {c.phone}</span></td>
                  <td>{c.email || '—'}</td>
                  <td><span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><MapPin size={12} /> {c.city || '—'}</span></td>
                  <td style={{ fontWeight: 600 }}>{formatCurrency(c.total_purchases || 0)}</td>
                  <td style={{ fontWeight: 600, color: c.balance_due > 0 ? 'var(--warning)' : 'var(--text-muted)' }}>{c.balance_due > 0 ? formatCurrency(c.balance_due) : '—'}</td>
                  <td><span className="badge badge-gold">⭐ {c.loyalty_points}</span></td>
                  <td style={{ fontSize: '0.82rem' }}>{c.date_of_birth ? new Date(c.date_of_birth).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Statement" onClick={() => openStatement(c)}><FileText size={14} /></button>
                      <button className="btn btn-ghost btn-sm btn-icon" title="Edit" onClick={() => openEdit(c)}><Edit size={14} /></button>
                      {can('customer_delete') && <button className="btn btn-ghost btn-sm btn-icon" title="Remove" onClick={() => handleDelete(c)} style={{ color: 'var(--error)' }}><Trash2 size={14} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {statement && createPortal(
          <div className="modal-overlay" onClick={() => setStatement(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 760, width: '95%', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>{statement.customer.full_name} <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{statement.customer.customer_code} · {statement.customer.phone}</span></h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setStatement(null)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                <div className="kpi-grid" style={{ marginBottom: 16 }}>
                  <div className="rate-pill"><span className="rate-label">Lifetime purchases</span><span className="rate-value">{formatINR(statement.summary.purchases, 0)}</span></div>
                  <div className="rate-pill"><span className="rate-label">Visits</span><span className="rate-value">{statement.summary.visits}</span></div>
                  <div className="rate-pill"><span className="rate-label">Balance due</span><span className="rate-value" style={{ color: statement.summary.due > 0 ? 'var(--warning)' : undefined }}>{formatINR(statement.summary.due, 0)}</span></div>
                  <div className="rate-pill"><span className="rate-label">PAN</span><span className="rate-value" style={{ fontSize: '0.95rem' }}>{statement.customer.pan_number || '—'}</span></div>
                </div>
                <div className="data-table-container">
                  <table className="data-table">
                    <thead><tr><th>Bill</th><th>Date</th><th>Type</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Paid</th><th style={{ textAlign: 'right' }}>Due</th></tr></thead>
                    <tbody>
                      {statement.invoices.length === 0 && <tr><td colSpan={6}><div className="empty-state" style={{ padding: 20 }}><p>No bills yet</p></div></td></tr>}
                      {statement.invoices.map((i: any) => (
                        <tr key={i.id} style={{ cursor: 'pointer', opacity: i.status === 'cancelled' ? 0.5 : 1 }} onClick={() => navigate(`/invoice/${i.id}`)}>
                          <td style={{ fontFamily: 'monospace', color: 'var(--text-gold)' }}>{i.invoice_number}</td>
                          <td>{new Date(i.date).toLocaleDateString('en-IN')}</td>
                          <td>{i.status === 'cancelled' ? 'Cancelled' : i.billing_type === 'approval' ? `Approval (${i.approval_status})` : 'Sale'}</td>
                          <td style={{ textAlign: 'right' }}>{formatINR(i.total, 0)}</td>
                          <td style={{ textAlign: 'right' }}>{formatINR(i.paid + i.old_gold, 0)}</td>
                          <td style={{ textAlign: 'right', color: i.due > 0 ? 'var(--warning)' : 'var(--text-muted)' }}>{i.due > 0 ? formatINR(i.due, 0) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="modal-footer">
                {statement.summary.due > 0 && <button className="btn btn-primary" onClick={() => navigate('/billing?filter=due')}>Collect payment →</button>}
                <button className="btn btn-secondary" onClick={() => setStatement(null)}>Close</button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {showModal && createPortal(
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 650 }}>
              <div className="modal-header">
                <h2>{editCustomer ? 'Edit Customer' : 'Add Customer'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Customer code</label><input className="form-input" value={editCustomer ? editCustomer.customer_code : 'Generated on save'} disabled style={{ fontFamily: 'monospace' }} /></div>
                  <div className="form-group"><label className="form-label">Full Name *</label><input className="form-input" value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} /></div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Phone *</label><input className="form-input" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
                  <div className="form-group"><label className="form-label">Email</label><input className="form-input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
                </div>
                <div className="form-group"><label className="form-label">Address</label><input className="form-input" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></div>
                <div className="form-row form-grid-3">
                  <div className="form-group"><label className="form-label">City</label><input className="form-input" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} onBlur={handleCityBlur} /></div>
                  <div className="form-group"><label className="form-label">State</label>
                    <select className="form-select" value={form.state} onChange={e => setForm({ ...form, state: e.target.value })}>
                      <option value="">—</option>
                      {stateNames.map(st => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </div>
                  <div className="form-group"><label className="form-label">Pincode</label><input className="form-input" value={form.pincode} onChange={e => setForm({ ...form, pincode: e.target.value })} onBlur={handlePincodeBlur} /></div>
                </div>
                <div className="form-row form-grid-3">
                  <div className="form-group"><label className="form-label">GSTIN (B2B)</label><input className="form-input" value={form.gst_number} maxLength={15} onChange={e => setForm({ ...form, gst_number: e.target.value.toUpperCase() })} /></div>
                  <div className="form-group"><label className="form-label">PAN</label><input className="form-input" value={form.pan_number} maxLength={10} onChange={e => setForm({ ...form, pan_number: e.target.value.toUpperCase() })} /></div>
                  <div className="form-group"><label className="form-label">Aadhar</label><input className="form-input" value={form.aadhar_number} onChange={e => setForm({ ...form, aadhar_number: e.target.value })} /></div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Date of Birth</label><input className="form-input" type="date" value={form.date_of_birth} onChange={e => setForm({ ...form, date_of_birth: e.target.value })} /></div>
                  <div className="form-group"><label className="form-label">Anniversary</label><input className="form-input" type="date" value={form.anniversary} onChange={e => setForm({ ...form, anniversary: e.target.value })} /></div>
                </div>
                <div className="form-group"><label className="form-label">Notes</label><textarea className="form-textarea" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSave} disabled={!form.full_name || !form.phone || saving}>
                  <UserCheck size={16} /> {editCustomer ? 'Update Customer' : 'Add Customer'}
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