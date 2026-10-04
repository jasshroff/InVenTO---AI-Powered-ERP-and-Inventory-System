import { useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Gem, Store, Pill, UtensilsCrossed, Check, ArrowLeft, ArrowRight, Rocket, Building2, MapPin,
  Sparkles, Landmark, ShieldCheck, LogOut, KeyRound, Camera, Mic, CheckCircle2,
} from 'lucide-react';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { settingsAPI, apiError } from '../services/api';
import { loginSuccess, logout } from '../store/slices/authSlice';
import { fullLoaded } from '../store/slices/settingsSlice';
import { useSettingsLoader } from '../hooks/useSettings';
import {
  AddressTaxSection, BusinessSection, Field, InvoiceBankSection, JewellerySection,
} from '../components/StoreForm';
import { toPayload, validateSection } from '../components/storeFormUtils';
import type { FormErrors, Section, StoreFormState } from '../components/storeFormUtils';
import { CATEGORY_LABELS, EMAIL_RE, formatINR, initialsOf, rateFieldsFor, storeAddressLines } from '../utils/business';

const EDITIONS = [
  { id: 'jewellery', name: 'InVenTO for Jewellery Store', icon: Gem, available: true,
    blurb: 'Hallmark/HUID tracking, daily gold & silver rates, weight-based billing with GST, approval notes, tags and more.' },
  { id: 'retail', name: 'InVenTO for Retail', icon: Store, available: false, blurb: 'General merchandise and grocery.' },
  { id: 'pharmacy', name: 'InVenTO for Pharmacy', icon: Pill, available: false, blurb: 'Batches, expiry and schedules.' },
  { id: 'restaurant', name: 'InVenTO for Restaurants', icon: UtensilsCrossed, available: false, blurb: 'Tables, KOTs and recipes.' },
];

type StepId = 'activate' | 'edition' | Section | 'permissions' | 'admin' | 'review';

const STEP_META: Record<StepId, { title: string; subtitle: string; icon: any }> = {
  activate: { title: 'Software ID', subtitle: 'Enter the Software ID and PIN you received from InvyoX. Setup continues once they are verified.', icon: KeyRound },
  permissions: { title: 'Permissions', subtitle: 'Everything InVenTO needs is asked here, once.', icon: ShieldCheck },
  edition: { title: 'Choose your edition', subtitle: 'InVenTO tailors itself to the kind of business you run.', icon: Sparkles },
  business: { title: 'Your store', subtitle: 'How your business appears on invoices, tags and messages.', icon: Building2 },
  address: { title: 'Address & tax', subtitle: 'Needed for GST-compliant tax invoices.', icon: MapPin },
  jewellery: { title: 'Jewellery setup', subtitle: 'What you sell, today\'s rates and how documents are numbered.', icon: Gem },
  invoice: { title: 'Invoice & bank', subtitle: 'Payment details and terms printed on every invoice. You can skip this for now.', icon: Landmark },
  admin: { title: 'Admin account', subtitle: 'The owner login with full access. You can add staff later.', icon: ShieldCheck },
  review: { title: 'Review & launch', subtitle: 'Check everything looks right — you can change it any time in Settings.', icon: Rocket },
};

type DeviceState = 'granted' | 'denied' | 'unavailable' | 'skipped';

const defaultTerms = (city: string) => [
  'Goods once sold will not be taken back or exchanged without the original invoice.',
  'Gold / silver rates applicable are as on the date of purchase.',
  'Hallmarked jewellery is certified by BIS; HUID is printed against each item.',
  'Making charges and GST are non-refundable.',
  `Subject to ${city || 'local'} jurisdiction only.`,
].join('\n');

export default function SetupWizard() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { hasUsers, states, softwareId: claimedId } = useSelector((s: RootState) => s.settings);
  const user = useSelector((s: RootState) => s.auth.user);
  const { loadPublic } = useSettingsLoader();

  const needsAdmin = !hasUsers;
  const steps: StepId[] = ['activate', 'edition', 'business', 'address', 'jewellery', 'invoice', 'permissions', ...(needsAdmin ? ['admin' as const] : []), 'review'];

  const [stepIdx, setStepIdx] = useState(0);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [prefixTouched, setPrefixTouched] = useState(false);
  const [termsTouched, setTermsTouched] = useState(false);
  const [admin, setAdmin] = useState({ full_name: '', email: '', phone: '', password: '', confirm: '' });
  // Software ID: already claimed (page reloaded mid-setup) or entered now
  const [softwareId, setSoftwareId] = useState(claimedId || '');
  const [pin, setPin] = useState('');
  const [verifiedId, setVerifiedId] = useState(claimedId || '');
  const [issuedFor, setIssuedFor] = useState<{ business_name?: string; city?: string; plan?: string } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [consents, setConsents] = useState({
    cloud_connection: false, licence_terms: false, diagnostics: true, addons: true,
    camera: 'skipped' as DeviceState, microphone: 'skipped' as DeviceState,
  });
  const [form, setForm] = useState<StoreFormState>({
    business_type: '',
    business_name: '', legal_name: '', owner_name: '', tagline: '', logo: '',
    phone: '', alt_phone: '', email: '', website: '',
    address_line1: '', address_line2: '', city: '', state: '', pincode: '',
    gstin: '', pan: '', bis_license: '', gst_rate: '3', repair_gst_rate: '18',
    categories: ['gold', 'silver', 'diamond'],
    metal_rates: {}, loyalty_amount_per_point: '1000',
    max_discount_pct_salesperson: '2', max_discount_pct_manager: '5', enforce_cash_limit: true, allow_credit_sales: true,
    invoice_prefix: '', approval_prefix: '', item_code_prefix: '', customer_code_prefix: 'CUST', tag_prefix: '',
    bank_name: '', bank_branch: '', bank_account_name: '', bank_account_number: '', bank_ifsc: '', upi_id: '',
    jurisdiction: '', invoice_footer: 'Thank you for shopping with us!', invoice_terms: '',
  });

  const step = steps[stepIdx];
  const meta = STEP_META[step];

  const set = (key: string, value: any) => {
    setForm(prev => {
      const next = { ...prev, [key]: value };
      // Keep auto-derived defaults in step with the store name / city until the user edits them
      if (key === 'business_name' && !prefixTouched) {
        const ini = initialsOf(value, 5);
        Object.assign(next, { invoice_prefix: ini, approval_prefix: `${ini}A`.slice(0, 8), item_code_prefix: ini, tag_prefix: ini });
      }
      if (key === 'city') {
        if (!prev.jurisdiction || prev.jurisdiction === prev.city) next.jurisdiction = value;
        if (!termsTouched) next.invoice_terms = defaultTerms(value);
      }
      return next;
    });
    if (key.endsWith('_prefix')) setPrefixTouched(true);
    if (key === 'invoice_terms') setTermsTouched(true);
    if (errors[key]) setErrors(e => ({ ...e, [key]: '' }));
  };

  const validateAdmin = (): FormErrors => {
    const e: FormErrors = {};
    if (!admin.full_name.trim()) e.full_name = 'Enter your name';
    if (!EMAIL_RE.test(admin.email)) e.email = 'Enter a valid email — you will sign in with it';
    if (admin.password.length < 8) e.password = 'At least 8 characters';
    if (admin.password !== admin.confirm) e.confirm = 'Passwords do not match';
    return e;
  };

  const verifySoftwareId = async () => {
    setVerifying(true);
    setVerifyError('');
    try {
      const res = await settingsAPI.claimSoftwareId(softwareId, pin);
      setVerifiedId(res.data.software_id);
      loadPublic();   // the store is now activated: clear the "not activated" state
      const issued = res.data.issued_for;
      if (issued) {
        setIssuedFor(issued);
        // Pre-fill what InvyoX entered when issuing the ID (still editable)
        if (issued.business_name && !form.business_name) set('business_name', issued.business_name);
        if (issued.city && !form.city) set('city', issued.city);
      }
      setErrors({});
      toast.success(`Software ID ${res.data.software_id} verified`);
    } catch (err) {
      // Shown under the button (not only as a toast) so the reason stays visible
      const reached = Boolean((err as { response?: unknown })?.response);
      setVerifyError(reached
        ? apiError(err, 'Could not verify the Software ID.')
        : "This screen can't reach the InVenTO server on this computer. Make sure InVenTO is running, then press Verify again.");
    } finally { setVerifying(false); }
  };

  /** Ask the browser for a device permission now, so staff aren't interrupted later. */
  const askDevice = async (kind: 'camera' | 'microphone') => {
    if (!navigator.mediaDevices?.getUserMedia) { setConsents(c => ({ ...c, [kind]: 'unavailable' })); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia(kind === 'camera' ? { video: true } : { audio: true });
      stream.getTracks().forEach(t => t.stop());
      setConsents(c => ({ ...c, [kind]: 'granted' }));
    } catch (err) {
      setConsents(c => ({ ...c, [kind]: (err as DOMException)?.name === 'NotFoundError' ? 'unavailable' : 'denied' }));
    }
  };

  const validateStep = (id: StepId): FormErrors => {
    if (id === 'activate') return verifiedId ? {} : { software_id: 'Enter and verify the Software ID from InvyoX to continue' };
    if (id === 'permissions') {
      if (!consents.cloud_connection) return { cloud_connection: 'Allow the connection to InvyoX to continue' };
      if (!consents.licence_terms) return { licence_terms: 'Accept the licence terms to continue' };
      return {};
    }
    if (id === 'edition') return form.business_type ? {} : { business_type: 'Choose an edition to continue' };
    if (id === 'admin') return validateAdmin();
    if (id === 'review') return {};
    return validateSection(id, form);
  };

  const next = () => {
    const e = validateStep(step);
    setErrors(e);
    if (Object.values(e).some(Boolean)) {
      toast.error(Object.values(e).find(Boolean)!);
      return;
    }
    setStepIdx(i => Math.min(i + 1, steps.length - 1));
    window.scrollTo({ top: 0 });
  };
  const back = () => { setErrors({}); setStepIdx(i => Math.max(0, i - 1)); };

  const finish = async () => {
    // Re-validate everything in case the user jumped around
    for (let i = 0; i < steps.length - 1; i++) {
      const e = validateStep(steps[i]);
      if (Object.values(e).some(Boolean)) {
        setStepIdx(i);
        setErrors(e);
        toast.error(Object.values(e).find(Boolean)!);
        return;
      }
    }
    setSaving(true);
    try {
      const payload: any = { ...toPayload(form), business_type: form.business_type };
      if (needsAdmin) payload.admin = { full_name: admin.full_name, email: admin.email, phone: admin.phone, password: admin.password };
      payload.consents = consents;
      const res = await settingsAPI.setup(payload);
      if (res.data.token) dispatch(loginSuccess({ user: res.data.user, token: res.data.token }));
      dispatch(fullLoaded(res.data.settings));
      await loadPublic();   // fresh licence state before the app opens
      toast.success(`${res.data.settings.business_name} is ready!`);
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(apiError(err, 'Could not complete setup.'));
    } finally {
      setSaving(false);
    }
  };

  const address = useMemo(() => storeAddressLines(form as any), [form]);
  const rates = rateFieldsFor(form.categories || []).filter(f => Number(form.metal_rates?.[f.key]) > 0);

  return (
    <div className="setup-shell">
      <aside className="setup-rail">
        <div className="setup-brand">
          <div className="logo-icon">IV</div>
          <div>
            <h2>InVenTO</h2>
            <p>Store setup</p>
          </div>
        </div>
        <ol className="setup-steps">
          {steps.map((id, i) => {
            const Icon = STEP_META[id].icon;
            return (
              <li key={id} className={i === stepIdx ? 'active' : i < stepIdx ? 'done' : ''}>
                <span className="step-dot">{i < stepIdx ? <Check size={14} /> : <Icon size={14} />}</span>
                <span>{STEP_META[id].title}</span>
              </li>
            );
          })}
        </ol>
        {user && (
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 'auto' }} onClick={() => { dispatch(logout()); navigate('/login'); }}>
            <LogOut size={14} /> Sign out ({user.full_name})
          </button>
        )}
      </aside>

      <main className="setup-main">
        <div className="setup-card">
          <div className="setup-progress"><div style={{ width: `${((stepIdx + 1) / steps.length) * 100}%` }} /></div>
          <div className="setup-header">
            <span className="setup-step-count">Step {stepIdx + 1} of {steps.length}</span>
            <h1>{meta.title}</h1>
            <p>{meta.subtitle}</p>
          </div>

          <div className="setup-body">
            {step === 'activate' && (
              <div className="setup-activate">
                {verifiedId ? (
                  <div className="setup-verified">
                    <CheckCircle2 size={28} />
                    <div>
                      <div className="software-id" style={{ fontSize: '1.4rem' }}>{verifiedId}</div>
                      <div className="field-hint">Verified with InvyoX{issuedFor?.business_name ? ` — issued for ${issuedFor.business_name}${issuedFor.city ? `, ${issuedFor.city}` : ''}` : ''}. This computer is now linked to this Software ID.</div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="form-grid-12">
                      <Field label="Software ID" required span={7} error={errors.software_id}>
                        <input className="form-input setup-sid-input" value={softwareId} maxLength={9} placeholder="IX48213" autoFocus autoComplete="off" spellCheck={false}
                          onChange={e => setSoftwareId(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
                      </Field>
                      <Field label="PIN" required span={5}>
                        <input className="form-input setup-sid-input setup-pin-input" value={pin} maxLength={6} placeholder="••••••" inputMode="numeric" autoComplete="one-time-code"
                          onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
                          onKeyDown={e => { if (e.key === 'Enter' && softwareId.length === 7 && pin.length === 6) verifySoftwareId(); }} />
                      </Field>
                    </div>
                    <button className="btn btn-primary" disabled={verifying || softwareId.length !== 7 || pin.length !== 6} onClick={verifySoftwareId}>
                      <KeyRound size={16} /> {verifying ? 'Checking with InvyoX…' : 'Verify Software ID'}
                    </button>
                    {verifyError && <div className="alert-banner warning" style={{ marginTop: 12 }} role="alert">{verifyError}</div>}
                    <p className="field-hint" style={{ marginTop: 12 }}>
                      The Software ID is 2 letters and 5 digits; the PIN is 6 digits and works once. Don't have them? Contact InvyoX — they issue them for your store. This computer needs an internet connection for this step.
                    </p>
                  </>
                )}
              </div>
            )}

            {step === 'permissions' && (
              <div className="setup-permissions">
                <h3>Required to use InVenTO</h3>
                <label className={`perm-row ${errors.cloud_connection ? 'error' : ''}`}>
                  <input type="checkbox" checked={consents.cloud_connection} onChange={e => setConsents({ ...consents, cloud_connection: e.target.checked })} />
                  <span><strong>Connect this store to InvyoX</strong> for licence checks, updates and support. InVenTO sends app health only (version, database status) — never your customers, stock, bills or money.</span>
                </label>
                <label className={`perm-row ${errors.licence_terms ? 'error' : ''}`}>
                  <input type="checkbox" checked={consents.licence_terms} onChange={e => setConsents({ ...consents, licence_terms: e.target.checked })} />
                  <span><strong>Licence terms.</strong> InVenTO checks its licence with InvyoX automatically. If it cannot check in for 30 days, or InvyoX suspends the licence, InVenTO locks until it is restored — sign-in and Support stay available.</span>
                </label>

                <h3>Your choice <span className="field-hint">(change any time in Support → Licence & activation)</span></h3>
                <label className="perm-row">
                  <input type="checkbox" checked={consents.diagnostics} onChange={e => setConsents({ ...consents, diagnostics: e.target.checked })} />
                  <span><strong>Diagnostic reports.</strong> During a support session you start, InvyoX may collect a report about the software (versions, health, errors with personal details removed).</span>
                </label>
                <label className="perm-row">
                  <input type="checkbox" checked={consents.addons} onChange={e => setConsents({ ...consents, addons: e.target.checked })} />
                  <span><strong>Add-ons.</strong> InvyoX may offer features built for your store. You still approve each one before it is installed.</span>
                </label>

                <h3>This device</h3>
                {([['camera', Camera, 'Camera', 'Scan barcodes and tags with the camera'], ['microphone', Mic, 'Microphone', 'Ask the voice assistant questions (it listens only while you hold the mic button)']] as const).map(([kind, Icon, label, why]) => (
                  <div key={kind} className="perm-row">
                    <Icon size={18} />
                    <span style={{ flex: 1 }}><strong>{label}</strong> — {why}</span>
                    {consents[kind] === 'granted'
                      ? <span className="badge badge-success">Allowed</span>
                      : <button type="button" className="btn btn-secondary btn-sm" onClick={() => askDevice(kind)}>{consents[kind] === 'denied' ? 'Blocked — try again' : consents[kind] === 'unavailable' ? 'Not available' : 'Allow'}</button>}
                  </div>
                ))}
                <p className="field-hint">The browser asks once per device. Other counters and phones will be asked the first time they use the camera or microphone.</p>
              </div>
            )}

            {step === 'edition' && (
              <div className="edition-grid">
                {EDITIONS.map(ed => (
                  <button
                    key={ed.id}
                    type="button"
                    disabled={!ed.available}
                    className={`edition-card ${form.business_type === ed.id ? 'selected' : ''}`}
                    onClick={() => ed.available && set('business_type', ed.id)}
                  >
                    <div className="edition-icon"><ed.icon size={22} /></div>
                    <div style={{ flex: 1 }}>
                      <div className="edition-name">{ed.name}</div>
                      <div className="edition-blurb">{ed.blurb}</div>
                    </div>
                    {ed.available
                      ? <span className={`edition-check ${form.business_type === ed.id ? 'on' : ''}`}>{form.business_type === ed.id && <Check size={14} />}</span>
                      : <span className="badge badge-info">Coming soon</span>}
                  </button>
                ))}
                {errors.business_type && <div className="field-error">{errors.business_type}</div>}
              </div>
            )}

            {step === 'business' && <BusinessSection form={form} set={set} errors={errors} />}
            {step === 'address' && <AddressTaxSection form={form} set={set} errors={errors} states={states} />}
            {step === 'jewellery' && <JewellerySection form={form} set={set} errors={errors} />}
            {step === 'invoice' && <InvoiceBankSection form={form} set={set} errors={errors} />}

            {step === 'admin' && (
              <div className="form-grid-12">
                <Field label="Your name" required span={6} error={errors.full_name}>
                  <input className="form-input" value={admin.full_name} onChange={e => setAdmin({ ...admin, full_name: e.target.value })} placeholder={form.owner_name || 'Full name'} autoFocus />
                </Field>
                <Field label="Mobile" span={6}>
                  <input className="form-input" value={admin.phone} onChange={e => setAdmin({ ...admin, phone: e.target.value })} placeholder={form.phone} />
                </Field>
                <Field label="Email (used to sign in)" required span={12} error={errors.email}>
                  <input className="form-input" type="email" value={admin.email} onChange={e => setAdmin({ ...admin, email: e.target.value })} placeholder={form.email || 'owner@example.com'} autoComplete="username" />
                </Field>
                <Field label="Password" required span={6} error={errors.password}>
                  <input className="form-input" type="password" value={admin.password} onChange={e => setAdmin({ ...admin, password: e.target.value })} autoComplete="new-password" />
                </Field>
                <Field label="Confirm password" required span={6} error={errors.confirm}>
                  <input className="form-input" type="password" value={admin.confirm} onChange={e => setAdmin({ ...admin, confirm: e.target.value })} autoComplete="new-password" />
                </Field>
              </div>
            )}

            {step === 'review' && (
              <div className="review-grid">
                <div className="review-preview">
                  <div className="review-invoice">
                    <div className="ri-head">
                      <div>
                        <div className="ri-name">{form.business_name}</div>
                        {form.tagline && <div className="ri-tag">{form.tagline}</div>}
                        {address.map(l => <div key={l}>{l}</div>)}
                        <div>Ph: {form.phone}{form.email ? ` · ${form.email}` : ''}</div>
                        {form.gstin && <div><strong>GSTIN:</strong> {form.gstin.toUpperCase()}</div>}
                      </div>
                      <div className="ri-logo">{form.logo ? <img src={form.logo} alt="" /> : initialsOf(form.business_name)}</div>
                    </div>
                    <div className="ri-title">TAX INVOICE · {form.invoice_prefix || 'INV'}/…/0001</div>
                    <div className="ri-lines">
                      <span /><span /><span />
                    </div>
                  </div>
                  <p className="field-hint" style={{ textAlign: 'center' }}>Preview of your invoice header</p>
                </div>

                <dl className="review-list">
                  <dt>Software ID</dt><dd className="software-id">{verifiedId}</dd>
                  <dt>Edition</dt><dd>InVenTO for Jewellery Store</dd>
                  <dt>Sells</dt><dd>{(form.categories || []).map((c: string) => CATEGORY_LABELS[c]).join(', ')}</dd>
                  <dt>GST</dt><dd>{form.gst_rate}% · {form.state}{form.gstin ? '' : ' · no GSTIN yet'}</dd>
                  <dt>Rates</dt><dd>{rates.length ? rates.map(f => `${f.label.split(' (')[0]} ${formatINR(Number(form.metal_rates[f.key]), 0)}/g`).join(' · ') : <span style={{ color: 'var(--warning)' }}>Not set — add them before billing</span>}</dd>
                  <dt>Bank</dt><dd>{form.bank_name ? `${form.bank_name} · ${form.bank_account_number || '—'}` : '—'}</dd>
                  {needsAdmin && (<><dt>Admin</dt><dd>{admin.full_name} ({admin.email})</dd></>)}
                </dl>
              </div>
            )}
          </div>

          <div className="setup-footer">
            <button className="btn btn-secondary" onClick={back} disabled={stepIdx === 0 || saving}><ArrowLeft size={16} /> Back</button>
            {step === 'review' ? (
              <button className="btn btn-primary" onClick={finish} disabled={saving}>
                <Rocket size={16} /> {saving ? 'Setting up your store…' : 'Launch my store'}
              </button>
            ) : (
              <button className="btn btn-primary" onClick={next}>
                {step === 'invoice' && !form.bank_name ? 'Skip for now' : 'Continue'} <ArrowRight size={16} />
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
