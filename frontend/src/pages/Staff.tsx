import { useEffect, useState } from 'react';
import Topbar from '../components/Layout/Topbar';
import { staffAPI, authAPI } from '../services/api';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { Plus, Edit, Shield, ShieldCheck, ShieldAlert, UserCog } from 'lucide-react';

export default function Staff() {
  const [staff, setStaff] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [isNewUser, setIsNewUser] = useState(false);
  const [editStaff, setEditStaff] = useState<any>(null);
  const [form, setForm] = useState({ employee_id: '', full_name: '', email: '', phone: '', role: 'salesperson', password: '' });
  const user = useSelector((state: RootState) => state.auth.user);

  useEffect(() => { loadStaff(); }, []);

  const loadStaff = async () => {
    setLoading(true);
    try {
      const res = await staffAPI.list();
      setStaff(res.data.staff);
    } catch {
      setStaff([
        { id: '1', employee_id: 'EMP001', full_name: 'Admin User', email: 'admin@invento.com', phone: '9876543210', role: 'admin', is_active: true, last_login: '2026-03-15T10:30:00Z' },
        { id: '2', employee_id: 'EMP002', full_name: 'Rajesh Manager', email: 'rajesh@invento.com', phone: '9876543211', role: 'manager', is_active: true, last_login: '2026-03-15T09:00:00Z' },
        { id: '3', employee_id: 'EMP003', full_name: 'Priya Sales', email: 'priya@invento.com', phone: '9876543212', role: 'salesperson', is_active: true, last_login: '2026-03-14T18:00:00Z' },
      ]);
    } finally { setLoading(false); }
  };

  const handleSave = async () => {
    try {
      if (isNewUser) { await authAPI.register(form); }
      else if (editStaff) { await staffAPI.update(editStaff.id, form); }
      setShowModal(false); loadStaff();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed to save'); }
  };

  const roleIcon = (role: string) => {
    switch(role) {
      case 'admin': return <ShieldAlert size={14} />;
      case 'manager': return <ShieldCheck size={14} />;
      default: return <Shield size={14} />;
    }
  };

  const roleColor = (role: string) => {
    switch(role) {
      case 'admin': return 'badge-error';
      case 'manager': return 'badge-warning';
      default: return 'badge-info';
    }
  };

  return (
    <>
      <Topbar title="Staff Management" />
      <div className="page-container">
        <div className="filter-bar">
          <div style={{ flex: 1 }} />
          {user?.role === 'admin' && (
            <button className="btn btn-primary" onClick={() => { setIsNewUser(true); setEditStaff(null); setForm({ employee_id: '', full_name: '', email: '', phone: '', role: 'salesperson', password: '' }); setShowModal(true); }}>
              <Plus size={16} /> Add Staff
            </button>
          )}
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr><th>Employee ID</th><th>Name</th><th>Email</th><th>Phone</th><th>Role</th><th>Status</th><th>Last Login</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={8}><div className="skeleton" style={{ height: 20 }} /></td></tr>
              )) : staff.length === 0 ? (
                <tr><td colSpan={8}>
                  <div className="empty-state"><UserCog className="empty-icon" /><h3>No Staff</h3></div>
                </td></tr>
              ) : staff.map(s => (
                <tr key={s.id}>
                  <td style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-gold)' }}>{s.employee_id}</td>
                  <td style={{ fontWeight: 600 }}>{s.full_name}</td>
                  <td>{s.email}</td>
                  <td>{s.phone}</td>
                  <td><span className={`badge ${roleColor(s.role)}`} style={{ display: 'flex', alignItems: 'center', gap: 4, width: 'fit-content' }}>{roleIcon(s.role)} {s.role}</span></td>
                  <td>{s.is_active ? <span className="badge badge-success">Active</span> : <span className="badge badge-error">Inactive</span>}</td>
                  <td>{s.last_login ? new Date(s.last_login).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : 'Never'}</td>
                  <td>
                    {user?.role === 'admin' && (
                      <button className="btn btn-ghost btn-sm btn-icon" onClick={() => { setIsNewUser(false); setEditStaff(s); setForm({ employee_id: s.employee_id, full_name: s.full_name, email: s.email, phone: s.phone || '', role: s.role, password: '' }); setShowModal(true); }}>
                        <Edit size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {showModal && (
          <div className="modal-overlay" onClick={() => setShowModal(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 540 }}>
              <div className="modal-header">
                <h2>{isNewUser ? 'Add Staff Member' : 'Edit Staff'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowModal(false)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Employee ID *</label><input className="form-input" value={form.employee_id} onChange={e => setForm({...form, employee_id: e.target.value})} disabled={!isNewUser} /></div>
                  <div className="form-group"><label className="form-label">Full Name *</label><input className="form-input" value={form.full_name} onChange={e => setForm({...form, full_name: e.target.value})} /></div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group"><label className="form-label">Email *</label><input className="form-input" type="email" value={form.email} onChange={e => setForm({...form, email: e.target.value})} /></div>
                  <div className="form-group"><label className="form-label">Phone</label><input className="form-input" value={form.phone} onChange={e => setForm({...form, phone: e.target.value})} /></div>
                </div>
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Role *</label>
                    <select className="form-select" value={form.role} onChange={e => setForm({...form, role: e.target.value})}>
                      <option value="admin">Admin</option><option value="manager">Manager</option><option value="salesperson">Salesperson</option>
                    </select>
                  </div>
                  {isNewUser && (
                    <div className="form-group"><label className="form-label">Password *</label><input className="form-input" type="password" value={form.password} onChange={e => setForm({...form, password: e.target.value})} /></div>
                  )}
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSave}>{isNewUser ? 'Create' : 'Update'}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
