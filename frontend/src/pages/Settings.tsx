import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Save, KeyRound } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { authAPI, settingsAPI, apiError } from '../services/api';
import { fullLoaded, ratesUpdated } from '../store/slices/settingsSlice';
import { useSettings, useCurrentUser } from '../hooks/useSettings';
import {
  AddressTaxSection, BusinessSection, Field, InvoiceBankSection, JewellerySection,
  toFormState, toPayload, validateSection,
} from '../components/StoreForm';
import type { FormErrors, Section, StoreFormState } from '../components/StoreForm';
import { rateFieldsFor } from '../utils/business';

type Tab = Section | 'rates' | 'account';

export default function Settings() {
  const dispatch = useAppDispatch();
  const settings = useSettings();
  const user = useCurrentUser();
  const states = useSelector((s: RootState) => s.settings.states);
  const isAdmin = user?.role === 'admin';
  const canRates = isAdmin || user?.role === 'manager';

  const tabs: { id: Tab; label: string }[] = [
    ...(isAdmin ? [
      { id: 'business' as Tab, label: 'Store profile' },
      { id: 'address' as Tab, label: 'Address & tax' },
      { id: 'jewellery' as Tab, label: 'Jewellery & numbering' },
      { id: 'invoice' as Tab, label: 'Invoice & bank' },
    ] : canRates ? [{ id: 'rates' as Tab, label: "Today's rates" }] : []),
    { id: 'account', label: 'My account' },
  ];

  const [tab, setTab] = useState<Tab>(tabs[0].id);
  const [form, setForm] = useState<StoreFormState | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });

  useEffect(() => { if (settings) setForm(toFormState(settings)); }, [settings]);

  const set = (key: string, value: any) => {
    setForm(prev => ({ ...prev!, [key]: value }));
    if (errors[key]) setErrors(e => ({ ...e, [key]: '' }));
  };

  const saveProfile = async () => {
    if (!form) return;
    const e = validateSection(tab as Section, form);
    setErrors(e);
    const first = Object.values(e).find(Boolean);
    if (first) { toast.error(first); return; }
    setSaving(true);
    try {
      const payload = toPayload(form);
      if (tab !== 'jewellery') delete payload.metal_rates; // rates only change from the rates form
      const res = await settingsAPI.update(payload);
      dispatch(fullLoaded(res.data.settings));
      toast.success('Settings saved');
    } catch (err) {
      toast.error(apiError(err, 'Could not save settings.'));
    } finally {
      setSaving(false);
    }
  };

  const saveRates = async () => {
    if (!form) return;
    setSaving(true);
    try {
      const rates = Object.fromEntries(Object.entries(form.metal_rates || {}).filter(([, v]) => v !== ''));
      const res = await settingsAPI.updateRates(rates);
      dispatch(ratesUpdated(res.data.metal_rates));
      toast.success("Today's rates updated");
    } catch (err) {
      toast.error(apiError(err, 'Could not update rates.'));
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async () => {
    if (pw.next.length < 6) { toast.error('New password must be at least 6 characters'); return; }
    if (pw.next !== pw.confirm) { toast.error('Passwords do not match'); return; }
    setSaving(true);
    try {
      await authAPI.changePassword(pw.current, pw.next);
      setPw({ current: '', next: '', confirm: '' });
      toast.success('Password changed');
    } catch (err) {
      toast.error(apiError(err, 'Could not change password.'));
    } finally {
      setSaving(false);
    }
  };

  if (!form) {
    return (<><Topbar title="Settings" /><div className="page-container"><div className="skeleton" style={{ height: 300, borderRadius: 16 }} /></div></>);
  }

  return (
    <>
      <Topbar title="Settings" />
      <div className="page-container">
        <div className="filter-bar">
          {tabs.map(t => (
            <button key={t.id} className={`filter-chip ${tab === t.id ? 'active' : ''}`} onClick={() => { setTab(t.id); setErrors({}); }}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="chart-card settings-panel">
          {tab === 'business' && <BusinessSection form={form} set={set} errors={errors} />}
          {tab === 'address' && <AddressTaxSection form={form} set={set} errors={errors} states={states} />}
          {tab === 'jewellery' && <JewellerySection form={form} set={set} errors={errors} />}
          {tab === 'invoice' && <InvoiceBankSection form={form} set={set} errors={errors} />}

          {tab === 'rates' && (
            <div className="form-grid-12">
              {rateFieldsFor(settings!.categories).map(f => (
                <Field key={f.key} label={`${f.label} — ₹/g`} span={4}>
                  <input className="form-input" type="number" min={0} step="0.01" value={form.metal_rates?.[f.key] ?? ''}
                    onChange={e => set('metal_rates', { ...form.metal_rates, [f.key]: e.target.value })} />
                </Field>
              ))}
            </div>
          )}

          {tab === 'account' && (
            <div className="form-grid-12" style={{ maxWidth: 560 }}>
              <Field label="Signed in as" span={12}>
                <div style={{ color: 'var(--text-primary)' }}>{user?.full_name} · {user?.email} · <span style={{ textTransform: 'capitalize' }}>{user?.role}</span></div>
              </Field>
              <Field label="Current password" span={12}>
                <input className="form-input" type="password" value={pw.current} onChange={e => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
              </Field>
              <Field label="New password" span={6}>
                <input className="form-input" type="password" value={pw.next} onChange={e => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
              </Field>
              <Field label="Confirm new password" span={6}>
                <input className="form-input" type="password" value={pw.confirm} onChange={e => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" />
              </Field>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 24 }}>
            {tab === 'account' ? (
              <button className="btn btn-primary" onClick={changePassword} disabled={saving || !pw.current}><KeyRound size={16} /> Change password</button>
            ) : tab === 'rates' ? (
              <button className="btn btn-primary" onClick={saveRates} disabled={saving}><Save size={16} /> {saving ? 'Saving…' : 'Update rates'}</button>
            ) : (
              <button className="btn btn-primary" onClick={saveProfile} disabled={saving}><Save size={16} /> {saving ? 'Saving…' : 'Save changes'}</button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
