import { useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Save, KeyRound, Undo2 } from 'lucide-react';
import Topbar from '../components/Layout/Topbar';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { authAPI, settingsAPI, apiError } from '../services/api';
import { fullLoaded, ratesUpdated } from '../store/slices/settingsSlice';
import { setToken } from '../store/slices/authSlice';
import { useSettings, useCurrentUser, useCan } from '../hooks/useSettings';
import {
  AddressTaxSection, BusinessSection, Field, InvoiceBankSection, JewellerySection,
} from '../components/StoreForm';
import {
  AppearanceSection, BillingRulesSection, FeaturesSection, InvoiceDesignSection, ItemTypesSection, MessagesSection, RolesSection, TagsSection,
} from '../components/settings/CustomizeSections';
import { toFormState, toPayload, validateSection } from '../components/storeFormUtils';
import type { FormErrors, Section, StoreFormState } from '../components/storeFormUtils';
import { rateFieldsFor } from '../utils/business';
import { applyTheme } from '../utils/theme';

type Tab = Section | 'design' | 'billing' | 'roles' | 'features' | 'tags' | 'types' | 'messages' | 'appearance' | 'rates' | 'account';

/** Tabs that save one customisation block instead of the store profile. */
const BLOCK_FIELDS: Partial<Record<Tab, string[]>> = {
  design: ['invoice_format'],
  billing: ['billing_rules', 'max_discount_pct_salesperson', 'max_discount_pct_manager', 'loyalty_amount_per_point', 'allow_credit_sales', 'enforce_cash_limit'],
  roles: ['role_permissions'],
  features: ['modules'],
  tags: ['tag_format'],
  types: ['item_types'],
  messages: ['message_templates'],
  appearance: ['appearance'],
};

export default function Settings() {
  const dispatch = useAppDispatch();
  const settings = useSettings();
  const user = useCurrentUser();
  const can = useCan();
  const states = useSelector((s: RootState) => s.settings.states);
  const isAdmin = user?.role === 'admin';

  const tabs: { id: Tab; label: string }[] = [
    ...(isAdmin ? [
      { id: 'business' as Tab, label: 'Store profile' },
      { id: 'address' as Tab, label: 'Address & tax' },
      { id: 'jewellery' as Tab, label: 'Metals & numbering' },
      { id: 'invoice' as Tab, label: 'Invoice & bank' },
      { id: 'design' as Tab, label: 'Invoice design' },
      { id: 'billing' as Tab, label: 'Billing rules' },
      { id: 'roles' as Tab, label: 'Roles & permissions' },
      { id: 'features' as Tab, label: 'Features' },
      { id: 'tags' as Tab, label: 'Tags' },
      { id: 'types' as Tab, label: 'Item types' },
      { id: 'messages' as Tab, label: 'Messages' },
      { id: 'appearance' as Tab, label: 'Appearance' },
    ] : can('update_rates') ? [{ id: 'rates' as Tab, label: "Today's rates" }] : []),
    { id: 'account', label: 'My account' },
  ];

  // /settings?tab=types opens a tab directly (e.g. "Manage types" in the add-item form)
  const [search] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => tabs.find(t => t.id === search.get('tab'))?.id ?? tabs[0].id);
  const [form, setForm] = useState<StoreFormState | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  // Rates as they were when the form was filled — so saving other fields never reverts a newer rate
  const loadedRates = useRef('');

  const fill = (s: any) => {
    const next = toFormState(s);
    loadedRates.current = JSON.stringify(next.metal_rates);
    setForm(next);
  };

  // Take fresh settings (e.g. rates changed at another counter) — but never wipe unsaved edits
  useEffect(() => {
    if (settings && !dirtyRef.current) fill(settings);
  }, [settings]);

  // Leaving with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Restore the saved theme if an unsaved appearance preview is abandoned
  useEffect(() => () => {
    if (!settings) return;
    applyTheme(settings.appearance);
  }, [settings]);

  const set = (key: string, value: any) => {
    setForm(prev => ({ ...prev!, [key]: value }));
    setDirty(true);
    if (errors[key]) setErrors(e => ({ ...e, [key]: '' }));
  };

  const discard = () => {
    if (!settings) return;
    fill(settings);
    setDirty(false);
    setErrors({});
    applyTheme(settings.appearance);
  };

  const saved = (s: any) => {
    setDirty(false);
    dispatch(fullLoaded(s));
    fill(s);
    toast.success('Settings saved');
  };

  const saveProfile = async () => {
    if (!form) return;
    const block = BLOCK_FIELDS[tab];
    setSaving(true);
    try {
      if (block) {
        if (tab === 'billing') {
          for (const k of ['max_discount_pct_salesperson', 'max_discount_pct_manager']) {
            const n = Number(form[k]);
            if (!(n >= 0 && n <= 100)) { toast.error('Discount limits must be between 0 and 100%'); return; }
          }
          if (!form.billing_rules.payment_modes?.length) { toast.error('Keep at least one payment mode'); return; }
        }
        const payload = Object.fromEntries(block.map(k => [k, form[k]]));
        const res = await settingsAPI.update(payload);
        saved(res.data.settings);
        return;
      }
      const e = validateSection(tab as Section, form);
      setErrors(e);
      const first = Object.values(e).find(Boolean);
      if (first) { toast.error(first); return; }
      const payload = toPayload(form);
      // Rates are sent only when edited here, so a rate changed meanwhile at another counter isn't reverted
      if (tab !== 'jewellery' || JSON.stringify(form.metal_rates) === loadedRates.current) delete payload.metal_rates;
      // Customisation blocks are saved from their own tabs
      for (const k of ['invoice_format', 'billing_rules', 'role_permissions', 'modules', 'tag_format', 'message_templates', 'item_types', 'appearance', 'permission_catalog', 'message_template_defaults']) delete payload[k];
      const res = await settingsAPI.update(payload);
      saved(res.data.settings);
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
      setDirty(false);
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
      const res = await authAPI.changePassword(pw.current, pw.next);
      if (res.data.token) dispatch(setToken(res.data.token)); // other devices are signed out; this one stays in
      setPw({ current: '', next: '', confirm: '' });
      toast.success('Password changed — other devices have been signed out');
    } catch (err) {
      toast.error(apiError(err, 'Could not change password.'));
    } finally {
      setSaving(false);
    }
  };

  const switchTab = (id: Tab) => { setTab(id); setErrors({}); };

  if (!form || !settings) {
    return (<><Topbar title="Settings" /><div className="page-container"><div className="skeleton" style={{ height: 300, borderRadius: 16 }} /></div></>);
  }

  const wide = tab === 'design' || tab === 'tags';

  return (
    <>
      <Topbar title="Settings" />
      <div className="page-container">
        <div className="filter-bar settings-tabs">
          {tabs.map(t => (
            <button key={t.id} className={`filter-chip ${tab === t.id ? 'active' : ''}`} onClick={() => switchTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>

        <div className={`chart-card settings-panel ${wide ? 'wide' : ''}`}>
          {tab === 'business' && <BusinessSection form={form} set={set} errors={errors} />}
          {tab === 'address' && <AddressTaxSection form={form} set={set} errors={errors} states={states} />}
          {tab === 'jewellery' && <JewellerySection form={form} set={set} errors={errors} showCounterRules={false} />}
          {tab === 'invoice' && <InvoiceBankSection form={form} set={set} errors={errors} />}
          {tab === 'design' && <InvoiceDesignSection form={form} set={set} />}
          {tab === 'billing' && <BillingRulesSection form={form} set={set} />}
          {tab === 'roles' && <RolesSection form={form} set={set} catalog={settings.permission_catalog || []} />}
          {tab === 'features' && <FeaturesSection form={form} set={set} />}
          {tab === 'tags' && <TagsSection form={form} set={set} />}
          {tab === 'types' && <ItemTypesSection form={form} set={set} />}
          {tab === 'messages' && <MessagesSection form={form} set={set} defaults={settings.message_template_defaults || []} />}
          {tab === 'appearance' && <AppearanceSection form={form} set={set} />}

          {tab === 'rates' && (
            <div className="form-grid-12">
              {rateFieldsFor(settings.categories).map(f => (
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
                <div style={{ color: 'var(--text-primary)' }}>{user?.full_name} · {user?.email} · <span style={{ textTransform: 'capitalize' }}>{user?.role === 'admin' ? 'owner' : user?.role}</span></div>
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

          <div className="settings-actions">
            {dirty && tab !== 'account' && <span className="unsaved-note">Unsaved changes</span>}
            {tab === 'account' ? (
              <button className="btn btn-primary" onClick={changePassword} disabled={saving || !pw.current}><KeyRound size={16} /> Change password</button>
            ) : tab === 'rates' ? (
              <button className="btn btn-primary" onClick={saveRates} disabled={saving}><Save size={16} /> {saving ? 'Saving…' : 'Update rates'}</button>
            ) : (
              <>
                {dirty && <button className="btn btn-ghost" onClick={discard} disabled={saving}><Undo2 size={16} /> Discard</button>}
                <button className="btn btn-primary" onClick={saveProfile} disabled={saving}><Save size={16} /> {saving ? 'Saving…' : 'Save changes'}</button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
