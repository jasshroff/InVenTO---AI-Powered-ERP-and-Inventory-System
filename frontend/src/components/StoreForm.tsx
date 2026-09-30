import { cloneElement, isValidElement, useId } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Upload, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { CATEGORY_LABELS, GSTIN_RE, PINCODE_RE, initialsOf, normalizeIfsc, rateFieldsFor, resizeImage } from '../utils/business';
import type { FormErrors, StoreFormState } from './storeFormUtils';

type SetField = (key: string, value: any) => void;

/** Labelled form field; a single input/select/textarea child is linked to its label for screen readers. */
export const Field = ({ label, required, hint, error, children, span }: {
  label: string; required?: boolean; hint?: ReactNode; error?: string; children: ReactNode; span?: number;
}) => {
  const autoId = useId();
  const control = isValidElement(children) && ['input', 'select', 'textarea'].includes(children.type as string) ? children as ReactElement<any> : null;
  const id = control ? control.props.id || autoId : undefined;
  return (
    <div className="form-group" style={span ? { gridColumn: `span ${span}` } : undefined}>
      <label className="form-label" htmlFor={id}>{label}{required && <span style={{ color: 'var(--gold-400)' }}> *</span>}</label>
      {control ? cloneElement(control, { id, 'aria-invalid': error ? true : undefined }) : children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
};

const input = (form: StoreFormState, set: SetField, key: string, props: any = {}) => (
  <input className="form-input" value={form[key] ?? ''} onChange={e => set(key, e.target.value)} {...props} />
);

// ---------------------------------------------------------------------------

export function BusinessSection({ form, set, errors }: { form: StoreFormState; set: SetField; errors: FormErrors }) {
  const onLogo = async (file?: File) => {
    if (!file) return;
    try {
      set('logo', await resizeImage(file));
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="form-grid-12">
      <Field label="Store name" required span={7} error={errors.business_name} hint="Shown on invoices, tags, the sidebar and customer messages">
        {input(form, set, 'business_name', { placeholder: 'e.g. Shree Gopaldas Vallabhdas Jewellers', autoFocus: true })}
      </Field>
      <Field label="Owner / proprietor" span={5}>
        {input(form, set, 'owner_name', { placeholder: 'Full name' })}
      </Field>
      <Field label="Legal / registered name" span={7} hint="As on your GST certificate, if different">
        {input(form, set, 'legal_name', { placeholder: form.business_name || 'Registered business name' })}
      </Field>
      <Field label="Tagline" span={5}>
        {input(form, set, 'tagline', { placeholder: 'e.g. Trusted since 1965' })}
      </Field>

      <Field label="Store phone (mobile)" required span={4} error={errors.phone}>
        {input(form, set, 'phone', { placeholder: 'e.g. 91795 59000', inputMode: 'tel' })}
      </Field>
      <Field label="Other mobile numbers" span={4} error={errors.alt_phone} hint="Separate with commas">
        {input(form, set, 'alt_phone', { placeholder: 'e.g. 94259 50004, 99777 20099', inputMode: 'tel' })}
      </Field>
      <Field label="Landline (with STD code)" span={4} error={errors.landline}>
        {input(form, set, 'landline', { placeholder: 'e.g. 07325-254921', inputMode: 'tel' })}
      </Field>
      <Field label="Email" span={6} error={errors.email}>
        {input(form, set, 'email', { placeholder: 'store@example.com', type: 'email' })}
      </Field>
      <Field label="Website" span={6}>
        {input(form, set, 'website', { placeholder: 'www.example.com' })}
      </Field>

      <Field label="Hallmark / certification logo" span={6} hint="e.g. your BIS hallmark mark — printed on invoices">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="logo-preview" style={{ background: '#fff' }}>
            {form.hallmark_logo ? <img src={form.hallmark_logo} alt="Hallmark logo" /> : <span style={{ fontSize: '0.7rem', color: '#999' }}>BIS</span>}
          </div>
          <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
            <Upload size={14} /> {form.hallmark_logo ? 'Change' : 'Upload'}
            <input type="file" accept="image/*" hidden onChange={async e => {
              const file = e.target.files?.[0];
              if (!file) return;
              try { set('hallmark_logo', await resizeImage(file)); } catch (err: any) { toast.error(err.message); }
            }} />
          </label>
          {form.hallmark_logo && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('hallmark_logo', '')}><X size={14} /> Remove</button>
          )}
        </div>
      </Field>

      <Field label="Logo" span={6} hint="PNG or JPG — resized automatically">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="logo-preview">
            {form.logo ? <img src={form.logo} alt="Store logo" /> : <span>{initialsOf(form.business_name)}</span>}
          </div>
          <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
            <Upload size={14} /> {form.logo ? 'Change' : 'Upload'}
            <input type="file" accept="image/*" hidden onChange={e => onLogo(e.target.files?.[0])} />
          </label>
          {form.logo && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('logo', '')}><X size={14} /> Remove</button>
          )}
        </div>
      </Field>
    </div>
  );
}

export function AddressTaxSection({ form, set, errors, states }: {
  form: StoreFormState; set: SetField; errors: FormErrors; states: Record<string, string>;
}) {
  const stateNames = Object.values(states).sort();

  const onGstin = (value: string) => {
    const gstin = value.toUpperCase().replace(/\s/g, '');
    set('gstin', gstin);
    if (GSTIN_RE.test(gstin)) {
      const st = states[gstin.slice(0, 2)];
      if (st) set('state', st);
      if (!form.pan) set('pan', gstin.slice(2, 12));
    }
  };

  const lookupPincode = async () => {
    if (!PINCODE_RE.test(form.pincode || '')) return;
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${form.pincode}`);
      const data = await res.json();
      const po = data?.[0]?.Status === 'Success' ? data[0].PostOffice?.[0] : null;
      if (po) {
        if (!form.city) set('city', po.District);
        if (!form.state && stateNames.includes(po.State)) set('state', po.State);
      }
    } catch { /* offline — user fills manually */ }
  };

  const gstState = GSTIN_RE.test(form.gstin || '') ? states[form.gstin.slice(0, 2)] : '';

  return (
    <div className="form-grid-12">
      <Field label="Shop address" required span={12} error={errors.address_line1}>
        {input(form, set, 'address_line1', { placeholder: 'Shop no., building, street' })}
      </Field>
      <Field label="Area / landmark" span={12}>
        {input(form, set, 'address_line2', { placeholder: 'Market, area, landmark' })}
      </Field>
      <Field label="Pincode" required span={3} error={errors.pincode}>
        {input(form, set, 'pincode', { placeholder: '380001', inputMode: 'numeric', maxLength: 6, onBlur: lookupPincode })}
      </Field>
      <Field label="City" required span={4} error={errors.city}>
        {input(form, set, 'city', { placeholder: 'Ahmedabad' })}
      </Field>
      <Field label="State" required span={5} error={errors.state} hint="Decides CGST+SGST vs IGST on invoices">
        <select className="form-select" value={form.state || ''} onChange={e => set('state', e.target.value)}>
          <option value="">Select state…</option>
          {stateNames.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </Field>

      <Field label="GSTIN" span={5} error={errors.gstin}
        hint={gstState ? `Registered in ${gstState}${gstState !== form.state && form.state ? ' — does not match the state above' : ''}` : 'Printed on every tax invoice'}>
        <input className="form-input" value={form.gstin || ''} onChange={e => onGstin(e.target.value)} placeholder="24ABCDE1234F1Z5" maxLength={15} style={{ textTransform: 'uppercase', fontFamily: 'monospace' }} />
      </Field>
      <Field label="PAN" span={3} error={errors.pan}>
        <input className="form-input" value={form.pan || ''} onChange={e => set('pan', e.target.value.toUpperCase())} placeholder="ABCDE1234F" maxLength={10} style={{ fontFamily: 'monospace' }} />
      </Field>
      <Field label="GST on jewellery (%)" span={4} error={errors.gst_rate} hint="3% for gold, silver & diamond jewellery">
        {input(form, set, 'gst_rate', { type: 'number', step: '0.01', min: 0, max: 28 })}
      </Field>
      <Field label="GST on repairs / job work (%)" span={4} hint="Service charge on repairs (SAC 998729)">
        {input(form, set, 'repair_gst_rate', { type: 'number', step: '0.01', min: 0, max: 28 })}
      </Field>
      <Field label="BIS hallmarking registration no." span={8} hint="Optional — printed on invoices for hallmarked jewellery">
        {input(form, set, 'bis_license', { placeholder: 'HM/C-XXXXXXXXXX' })}
      </Field>
    </div>
  );
}

export function JewellerySection({ form, set, errors, showPrefixes = true, showCounterRules = true }: {
  form: StoreFormState; set: SetField; errors: FormErrors; showPrefixes?: boolean; showCounterRules?: boolean;
}) {
  const categories: string[] = form.categories || [];
  const sellsBoth = categories.includes('silver') && categories.some(c => c !== 'silver');
  // Silver bills get their own series; blank = "<gold prefix>-S" (mirrors the server)
  const silverPrefix = (own: string, gold: string) => (own || `${gold.slice(0, 6)}-S`).toUpperCase();
  const toggle = (c: string) => set('categories', categories.includes(c) ? categories.filter(x => x !== c) : [...categories, c]);
  const setRate = (key: string, value: string) => set('metal_rates', { ...(form.metal_rates || {}), [key]: value });
  const fy = (() => {
    const d = new Date();
    const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
  })();

  return (
    <>
      <div className="form-group">
        <label className="form-label">What do you sell? <span style={{ color: 'var(--gold-400)' }}>*</span></label>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {Object.entries(CATEGORY_LABELS).map(([key, lbl]) => (
            <button type="button" key={key} className={`choice-chip ${categories.includes(key) ? 'active' : ''}`} onClick={() => toggle(key)}>
              <span className={`dot ${key}`} /> {lbl}
            </button>
          ))}
        </div>
        {errors.categories && <div className="field-error">{errors.categories}</div>}
      </div>

      <div className="form-group">
        <label className="form-label">Today's rates (₹ per gram)</label>
        <div className="form-grid-12">
          {rateFieldsFor(categories).map(f => (
            <Field key={f.key} label={f.label} span={4} error={errors[`rate_${f.key}`]}>
              <input className="form-input" type="number" min={0} step="0.01" placeholder="0" value={form.metal_rates?.[f.key] ?? ''} onChange={e => setRate(f.key, e.target.value)} />
            </Field>
          ))}
        </div>
        <div className="field-hint">Used to price items at billing and on tags. You can update rates daily from the dashboard.</div>
      </div>

      {showCounterRules && (
      <div className="form-grid-12">
        <Field label="Loyalty: ₹ spent per point" span={4} hint="0 turns loyalty points off">
          {input(form, set, 'loyalty_amount_per_point', { type: 'number', min: 0 })}
        </Field>
        <Field label="Max discount — salesperson %" span={4} hint="Above this needs a manager">
          {input(form, set, 'max_discount_pct_salesperson', { type: 'number', min: 0, max: 100, step: '0.5' })}
        </Field>
        <Field label="Max discount — manager %" span={4} hint="Above this needs the owner">
          {input(form, set, 'max_discount_pct_manager', { type: 'number', min: 0, max: 100, step: '0.5' })}
        </Field>
        <Field label="Counter rules" span={12}>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
            <label className="check-row">
              <input type="checkbox" checked={form.enforce_cash_limit !== false} onChange={e => set('enforce_cash_limit', e.target.checked)} />
              Block cash of ₹2,00,000 or more per bill (Income-tax Sec 269ST)
            </label>
            <label className="check-row">
              <input type="checkbox" checked={form.allow_credit_sales !== false} onChange={e => set('allow_credit_sales', e.target.checked)} />
              Allow credit / part payment (udhaar) for registered customers
            </label>
          </div>
        </Field>
      </div>
      )}

      {showPrefixes && (
        <div className="form-group">
          <label className="form-label">Numbering</label>
          <div className="form-grid-12">
            <Field label={sellsBoth ? 'Gold invoice prefix' : 'Invoice prefix'} span={4} hint={`${form.invoice_prefix || 'INV'}/${fy}/0001`}>
              {input(form, set, 'invoice_prefix', { maxLength: 8, style: { textTransform: 'uppercase' } })}
            </Field>
            <Field label={sellsBoth ? 'Gold approval note prefix' : 'Approval note prefix'} span={4} hint={`${form.approval_prefix || 'APR'}/${fy}/0001`}>
              {input(form, set, 'approval_prefix', { maxLength: 8, style: { textTransform: 'uppercase' } })}
            </Field>
            {sellsBoth && (
              <>
                <Field label="Silver invoice prefix" span={4} hint={`${silverPrefix(form.silver_invoice_prefix, form.invoice_prefix || 'INV')}/${fy}/0001`}>
                  {input(form, set, 'silver_invoice_prefix', { maxLength: 8, placeholder: silverPrefix('', form.invoice_prefix || 'INV'), style: { textTransform: 'uppercase' } })}
                </Field>
                <Field label="Silver approval note prefix" span={4} hint={`${silverPrefix(form.silver_approval_prefix, form.approval_prefix || 'APR')}/${fy}/0001`}>
                  {input(form, set, 'silver_approval_prefix', { maxLength: 8, placeholder: silverPrefix('', form.approval_prefix || 'APR'), style: { textTransform: 'uppercase' } })}
                </Field>
              </>
            )}
            <Field label="Item code prefix" span={4} hint={`${form.item_code_prefix || 'IT'}GO000001`}>
              {input(form, set, 'item_code_prefix', { maxLength: 8, style: { textTransform: 'uppercase' } })}
            </Field>
            <Field label="Customer code prefix" span={4} hint={`${form.customer_code_prefix || 'CUST'}-00001`}>
              {input(form, set, 'customer_code_prefix', { maxLength: 8, style: { textTransform: 'uppercase' } })}
            </Field>
            <Field label="Tag prefix" span={4} hint={`${form.tag_prefix || 'TAG'}-GO-000001`}>
              {input(form, set, 'tag_prefix', { maxLength: 8, style: { textTransform: 'uppercase' } })}
            </Field>
          </div>
        </div>
      )}
    </>
  );
}

export function InvoiceBankSection({ form, set, errors }: { form: StoreFormState; set: SetField; errors: FormErrors }) {
  return (
    <>
      <div className="form-grid-12">
        <Field label="Bank name" span={6}>{input(form, set, 'bank_name', { placeholder: 'e.g. State Bank of India' })}</Field>
        <Field label="Branch" span={6}>{input(form, set, 'bank_branch', { placeholder: 'e.g. Main Branch' })}</Field>
        <Field label="Account holder name" span={6}>{input(form, set, 'bank_account_name', { placeholder: form.legal_name || form.business_name })}</Field>
        <Field label="Account number" span={6}>{input(form, set, 'bank_account_number', { inputMode: 'numeric', placeholder: 'Account number' })}</Field>
        <Field label="IFSC" span={6} error={errors.bank_ifsc} hint="11 characters — the 5th is always zero (0), e.g. BARB0BURHAN">
          <input className="form-input" value={form.bank_ifsc || ''} onChange={e => set('bank_ifsc', normalizeIfsc(e.target.value).slice(0, 11))} placeholder="e.g. SBIN0001234" style={{ fontFamily: 'monospace' }} />
        </Field>
        <Field label="UPI ID" span={6}>{input(form, set, 'upi_id', { placeholder: 'e.g. yourstore@okicici' })}</Field>
      </div>
      <div className="form-grid-12">
        <Field label="Jurisdiction (city)" span={6} hint="“Subject to … jurisdiction”">
          {input(form, set, 'jurisdiction', { placeholder: form.city || 'City' })}
        </Field>
        <Field label="Invoice footer note" span={6}>
          {input(form, set, 'invoice_footer', { placeholder: 'e.g. Thank you for shopping with us!' })}
        </Field>
        <Field label="Terms & conditions (one per line)" span={12}>
          <textarea className="form-textarea" rows={5} value={form.invoice_terms || ''} onChange={e => set('invoice_terms', e.target.value)} />
        </Field>
      </div>
    </>
  );
}
