import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import Topbar from '../components/Layout/Topbar';
import { customerAPI } from '../services/api';
import { Search, Plus, Edit, Download, Upload, UserCheck, Phone, MapPin, FileSpreadsheet } from 'lucide-react';

export default function Customers() {
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editCustomer, setEditCustomer] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({
    customer_code: '', full_name: '', phone: '', email: '', address: '', city: '', state: '', pincode: '',
    gst_number: '', pan_number: '', aadhar_number: '', date_of_birth: '', anniversary: '', notes: '',
  });

  useEffect(() => { loadCustomers(); }, [search]);

  const loadCustomers = async () => {
    setLoading(true);
    try {
      const res = await customerAPI.list({ search });
      setCustomers(res.data.customers);
    } catch {
      setCustomers([]);
    } finally { setLoading(false); }
  };

  const handleSave = async () => {
    try {
      if (editCustomer) await customerAPI.update(editCustomer._id, form);
      else await customerAPI.create(form);
      setShowModal(false);
      loadCustomers();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed'); }
  };

  const handleCityBlur = async () => {
    if (!form.city) return;
    try {
      const res = await fetch(`https://api.postalpincode.in/postoffice/${form.city}`);
      const data = await res.json();
      if (data && data[0].Status === 'Success' && data[0].PostOffice && data[0].PostOffice.length > 0) {
        const po = data[0].PostOffice[0];
        setForm(prev => ({
          ...prev,
          state: !prev.state ? po.State : prev.state,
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
          state: !prev.state ? po.State : prev.state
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
    } catch { alert('Failed to export. Backend may be offline.'); }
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
    } catch (err: any) { alert(err.response?.data?.error || 'Import failed'); }
    finally { setImporting(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const formatCurrency = (val: number) => `₹${Number(val).toLocaleString('en-IN')}`;

  const openNew = () => {
    setEditCustomer(null);
    setForm({ customer_code: `CUST-${String(customers.length + 1).padStart(3, '0')}`, full_name: '', phone: '', email: '', address: '', city: '', state: '', pincode: '', gst_number: '', pan_number: '', aadhar_number: '', date_of_birth: '', anniversary: '', notes: '' });
    setShowModal(true);
  };

  const openEdit = (c: any) => {
    setEditCustomer(c);
    setForm({
      customer_code: c.customer_code, full_name: c.full_name, phone: c.phone, email: c.email || '',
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
          <label className="btn btn-secondary" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Upload size={14} /> {importing ? 'Importing...' : 'Import Excel'}
            <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={handleImport} style={{ display: 'none' }} />
          </label>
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
              <tr><th>Code</th><th>Name</th><th>Phone</th><th>Email</th><th>City</th><th>Purchases</th><th>Points</th><th>Birthday</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={9}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
              )) : customers.length === 0 ? (
                <tr><td colSpan={9}>
                  <div className="empty-state"><UserCheck className="empty-icon" /><h3>No Customers</h3><p>Add or import customers</p></div>
                </td></tr>
              ) : customers.map(c => (
                <tr key={c._id}>
                  <td style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-gold)' }}>{c.customer_code}</td>
                  <td style={{ fontWeight: 600 }}>{c.full_name}</td>
                  <td><span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><Phone size={12} /> {c.phone}</span></td>
                  <td>{c.email || '—'}</td>
                  <td><span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><MapPin size={12} /> {c.city || '—'}</span></td>
                  <td style={{ fontWeight: 600 }}>{formatCurrency(c.total_purchases || 0)}</td>
                  <td><span className="badge badge-gold">⭐ {c.loyalty_points}</span></td>
                  <td style={{ fontSize: '0.82rem' }}>{c.date_of_birth ? new Date(c.date_of_birth).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</td>
                  <td><button className="btn btn-ghost btn-sm btn-icon" onClick={() => openEdit(c)}><Edit size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {showModal && createPortal(
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 650 }}>
              <div className="modal-header">
                <h2>{editCustomer ? 'Edit Customer' : 'Add Customer'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Customer Code *</label><input className="form-input" value={form.customer_code} onChange={e => setForm({ ...form, customer_code: e.target.value })} disabled={!!editCustomer} /></div>
                  <div className="form-group"><label className="form-label">Full Name *</label><input className="form-input" value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} /></div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Phone *</label><input className="form-input" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
                  <div className="form-group"><label className="form-label">Email</label><input className="form-input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
                </div>
                <div className="form-group"><label className="form-label">Address</label><input className="form-input" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></div>
                <div className="form-row form-grid-3">
                  <div className="form-group"><label className="form-label">City</label><input className="form-input" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} onBlur={handleCityBlur} /></div>
                  <div className="form-group"><label className="form-label">State</label><input className="form-input" value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} /></div>
                  <div className="form-group"><label className="form-label">Pincode</label><input className="form-input" value={form.pincode} onChange={e => setForm({ ...form, pincode: e.target.value })} onBlur={handlePincodeBlur} /></div>
                </div>
                <div className="form-row form-grid-3">
                  <div className="form-group"><label className="form-label">GST Number</label><input className="form-input" value={form.gst_number} onChange={e => setForm({ ...form, gst_number: e.target.value })} /></div>
                  <div className="form-group"><label className="form-label">PAN Number</label><input className="form-input" value={form.pan_number} onChange={e => setForm({ ...form, pan_number: e.target.value })} /></div>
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
                <button className="btn btn-primary" onClick={handleSave} disabled={!form.full_name || !form.phone}>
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
