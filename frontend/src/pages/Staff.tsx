import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Topbar from '../components/Layout/Topbar';
import toast from 'react-hot-toast';
import { staffAPI, authAPI, apiError } from '../services/api';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { Plus, Edit, Shield, ShieldCheck, ShieldAlert, UserCog, KeyRound, UserX, UserCheck } from 'lucide-react';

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
    } catch (err) {
      toast.error(apiError(err, 'Could not load staff.'));
      setStaff([]);
    } finally { setLoading(false); }
  };

  const handleSave = async () => {
    if (!form.full_name.trim() || !form.email.trim() || (isNewUser && (!form.employee_id.trim() || form.password.length < 6))) {
      toast.error(isNewUser ? 'Fill employee ID, name, email and a password of 6+ characters' : 'Name and email are required');
      return;
    }
    try {
      if (isNewUser) {
        await authAPI.register(form);
        toast.success(`${form.full_name} can now sign in with ${form.email}`);
      } else if (editStaff) {
        const { full_name, email, phone, role } = form;
        await staffAPI.update(editStaff.id, { full_name, email, phone, role });
        toast.success('Staff updated');
      }
      setShowModal(false); loadStaff();
    } catch (err) { toast.error(apiError(err, 'Could not save.')); }
  };

  const toggleActive = async (s: any) => {
    if (s.is_active && !confirm(`Deactivate ${s.full_name}? They will no longer be able to sign in.`)) return;
    try {
      if (s.is_active) await staffAPI.delete(s.id);
      else await staffAPI.update(s.id, { is_active: true });
      toast.success(s.is_active ? 'Staff deactivated' : 'Staff re-activated');
      loadStaff();
    } catch (err) { toast.error(apiError(err, 'Could not update staff.')); }
  };

  const resetPassword = async (s: any) => {
    const pw = prompt(`New password for ${s.full_name} (min 6 characters):`);
    if (pw === null) return;
    if (pw.length < 6) { toast.error('Password must be at least 6 characters'); return; }
    try {
      await staffAPI.resetPassword(s.id, pw);
      toast.success(`Password reset for ${s.full_name}`);
    } catch (err) { toast.error(apiError(err, 'Could not reset password.')); }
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
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button className="btn btn-ghost btn-sm btn-icon" title="Edit" onClick={() => { setIsNewUser(false); setEditStaff(s); setForm({ employee_id: s.employee_id, full_name: s.full_name, email: s.email, phone: s.phone || '', role: s.role, password: '' }); setShowModal(true); }}>
                          <Edit size={14} />
                        </button>
                        <button className="btn btn-ghost btn-sm btn-icon" title="Reset password" onClick={() => resetPassword(s)}><KeyRound size={14} /></button>
                        {s.id !== user.id && (
                          <button className="btn btn-ghost btn-sm btn-icon" title={s.is_active ? 'Deactivate' : 'Re-activate'} onClick={() => toggleActive(s)} style={{ color: s.is_active ? 'var(--error)' : 'var(--success)' }}>
                            {s.is_active ? <UserX size={14} /> : <UserCheck size={14} />}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {showModal && createPortal(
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
                    <select className="form-select" value={form.role} onChange={e => setForm({...form, role: e.target.value})} disabled={!isNewUser && editStaff?.id === user?.id}>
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
          </div>,
          document.body
        )}
      </div>
    </>
  );
}