import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus, RotateCcw, Trash2, Check, ArrowUp, ArrowDown } from 'lucide-react';
import { Field } from '../StoreForm';
import InvoiceDocument from '../InvoiceDocument';
import TagCard from '../TagCard';
import { SAMPLE_INVOICE, SAMPLE_TAG } from '../../utils/invoice';
import { applyTheme } from '../../utils/theme';
import type { StoreFormState } from '../storeFormUtils';
import { formatINR, DEFAULT_ITEM_TYPES, HSN_CHOICES } from '../../utils/business';
import type { ItemType } from '../../utils/business';
import { PAYMENT_MODES } from '../../utils/payments';

type SetField = (key: string, value: any) => void;
interface Props { form: StoreFormState; set: SetField }

const Toggle = ({ checked, onChange, children, hint }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; hint?: ReactNode }) => (
  <label className="toggle-row">
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
    <span className="toggle-switch" aria-hidden />
    <span className="toggle-text">{children}{hint && <small>{hint}</small>}</span>
  </label>
);

const Choice = <T extends string | number>({ value, options, onChange }: { value: T; options: { id: T; label: ReactNode; hint?: string }[]; onChange: (v: T) => void }) => (
  <div className="choice-grid">
    {options.map(o => (
      <button type="button" key={String(o.id)} className={`choice-card ${value === o.id ? 'active' : ''}`} onClick={() => onChange(o.id)}>
        <strong>{o.label}</strong>
        {o.hint && <span>{o.hint}</span>}
        {value === o.id && <Check size={14} className="choice-check" />}
      </button>
    ))}
  </div>
);

const Section = ({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) => (
  <section className="cfg-section">
    <h3>{title}</h3>
    {hint && <p className="field-hint" style={{ marginTop: -6, marginBottom: 12 }}>{hint}</p>}
    {children}
  </section>
);

/** Shows a fixed-width page scaled down to fit its column, like a print preview. */
const FitToWidth = ({ width, children }: { width: number; children: ReactNode }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setScale(Math.min(1, el.clientWidth / width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  return (
    <div ref={ref} className="fit-width">
      <div style={{ width, zoom: scale }}>{children}</div>
    </div>
  );
};

/** Store fields as they would print right now (unsaved edits included). */
const previewStore = (form: StoreFormState) => ({
  ...form,
  invoice_terms: String(form.invoice_terms || '').split('\n').map((t: string) => t.trim()).filter(Boolean),
}) as any;

// ───────────────────────────── Invoice design ─────────────────────────────

const COLUMN_OPTIONS: [string, string][] = [
  ['type', 'Type (G / S / D / P)'], ['item_code', 'Item code (own column)'], ['hsn', 'HSN code'], ['huid', 'HUID'], ['purity', 'Metal / purity'],
  ['gross_wt', 'Gross weight'], ['net_wt', 'Net weight'], ['pcs', 'Pieces'], ['va', 'Wastage / VA %'], ['rate', 'Rate per gram'],
  ['metal_value', 'Metal value'], ['stone_wt', 'Diamond / stone (ct)'], ['making', 'Making charge'], ['stone', 'Diamond / stone value'],
];
const SECTION_OPTIONS: [string, string][] = [
  ['logo', 'Logo'], ['hallmark_logo', 'Hallmark / BIS logo'], ['watermark', 'Logo watermark in the background'], ['tagline', 'Tagline'],
  ['contact', 'Phones / email / website'], ['tax_ids', 'GSTIN & PAN'], ['bis', 'BIS registration no.'], ['payment_type', 'Cash / UPI / Cheque / Credit / Advance marks'],
  ['customer_address', "Customer's address"], ['customer_phone', "Customer's phone"], ['state_code', "Customer's state & code"], ['place_of_supply', 'Place of supply'],
  ['billed_by', 'Billed by (staff name)'], ['weight_totals', 'Total row with gold / silver weight'], ['making_rate', 'Making rate (% or per gram) under the amount'],
  ['tax_breakup', 'CGST / SGST split (off = one GST line)'], ['amount_words', 'Amount in words'], ['payments', 'Payments received'], ['old_gold', 'Old gold exchange'],
  ['notes', 'Bill notes'], ['bank', 'Bank details'], ['upi_qr', 'UPI QR code to pay'], ['terms', 'Terms & conditions'], ['eoe', 'E.&O.E.'],
  ['customer_signature', "Customer's signature line"], ['footer', 'Footer note'],
];
const ACCENTS = ['#6d430d', '#8a1c1c', '#9d1c4f', '#1d4e89', '#0f5b3f', '#5b2a86', '#111111', '#b8860b'];
const PAPERS: [string, string][] = [['#ffffff', 'White'], ['#fdf2f6', 'Pink'], ['#fff8e7', 'Cream'], ['#f0f7ff', 'Blue'], ['#f2fbf4', 'Green']];

export function InvoiceDesignSection({ form, set }: Props) {
  const f = form.invoice_format;
  const setF = (key: string, value: any) => set('invoice_format', { ...f, [key]: value });
  const setMap = (group: 'columns' | 'show', key: string, value: boolean) => setF(group, { ...f[group], [key]: value });

  return (
    <div className="designer">
      <div className="designer-controls">
        <Section title="Layout">
          <Choice value={f.template} onChange={v => setF('template', v)} options={[
            { id: 'classic', label: 'Classic', hint: 'Traditional, bordered' },
            { id: 'modern', label: 'Modern', hint: 'Coloured header band' },
            { id: 'minimal', label: 'Minimal', hint: 'Black & white, saves ink' },
            { id: 'thermal', label: 'Receipt', hint: '80 mm thermal printer' },
          ]} />
          {f.template !== 'thermal' && (
            <Field label="Paper size">
              <Choice value={f.paper} onChange={v => setF('paper', v)} options={[
                { id: 'A4', label: 'A4' }, { id: 'A5', label: 'A5 (half page)' },
              ]} />
            </Field>
          )}
          <div className="form-grid-12">
            <Field label="Colour" span={12}>
              <div className="swatches">
                {ACCENTS.map(c => <button type="button" key={c} className={`swatch ${f.accent_color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setF('accent_color', c)} title={c} />)}
                <input type="color" value={f.accent_color} onChange={e => setF('accent_color', e.target.value)} title="Pick any colour" />
              </div>
            </Field>
            <Field label="Paper" span={12} hint="Like coloured bill books — prints when “Background graphics” is on in the print dialog">
              <div className="swatches">
                {PAPERS.map(([c, name]) => <button type="button" key={c} className={`swatch ${(f.paper_color || '#ffffff') === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setF('paper_color', c)} title={name} aria-label={`${name} paper`} />)}
                <input type="color" value={f.paper_color || '#ffffff'} onChange={e => setF('paper_color', e.target.value)} title="Pick any paper colour" />
              </div>
            </Field>
            <Field label="Making charge shown as" span={12}>
              <select className="form-select" value={f.making_style || 'percent'} onChange={e => setF('making_style', e.target.value)}>
                <option value="percent">Amount with % of metal value (₹9,740 @ 5.29%)</option>
                <option value="per_gram">Amount with rate per gram (₹9,740 @ ₹400/g)</option>
              </select>
            </Field>
            <Field label="Store name font" span={6}>
              <select className="form-select" value={f.font} onChange={e => setF('font', e.target.value)}>
                <option value="serif">Elegant (serif)</option><option value="sans">Clean (sans)</option>
              </select>
            </Field>
            <Field label="Header" span={6}>
              <select className="form-select" value={f.header_align} onChange={e => setF('header_align', e.target.value)}>
                <option value="left">Name left, logo right</option><option value="logo-left">Logo left, name beside it</option><option value="center">Centred</option>
              </select>
            </Field>
          </div>
        </Section>

        <Section title="Text on the bill">
          <div className="form-grid-12">
            <Field label="Top line" span={12} hint="Printed above your store name, e.g. a blessing">
              <input className="form-input" maxLength={120} value={f.header_note} placeholder="e.g. || Shree Ganeshay Namah ||" onChange={e => setF('header_note', e.target.value)} />
            </Field>
            <Field label="Invoice title" span={6}>
              <input className="form-input" maxLength={60} value={f.title_sale} onChange={e => setF('title_sale', e.target.value)} />
            </Field>
            <Field label="Approval note title" span={6}>
              <input className="form-input" maxLength={60} value={f.title_approval} onChange={e => setF('title_approval', e.target.value)} />
            </Field>
            <Field label="Signature label" span={6}>
              <input className="form-input" maxLength={60} value={f.signature_label} onChange={e => setF('signature_label', e.target.value)} />
            </Field>
            <Field label="Customer signature label" span={6}>
              <input className="form-input" maxLength={60} value={f.customer_signature_label} onChange={e => setF('customer_signature_label', e.target.value)} />
            </Field>
            <Field label="Declaration" span={12} hint="Optional — printed under the terms">
              <textarea className="form-textarea" rows={2} maxLength={600} value={f.declaration} placeholder="e.g. I have received the above jewellery in good condition and checked its weight." onChange={e => setF('declaration', e.target.value)} />
            </Field>
            <Field label="Weights shown with" span={4}>
              <select className="form-select" value={f.weight_decimals} onChange={e => setF('weight_decimals', Number(e.target.value))}>
                <option value={3}>3 decimals (12.345 g)</option><option value={2}>2 decimals (12.35 g)</option>
              </select>
            </Field>
            <Field label="Copies per print" span={4}>
              <select className="form-select" value={f.copies} onChange={e => setF('copies', Number(e.target.value))}>
                <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
              </select>
            </Field>
            {f.copies > 1 && [0, 1, 2].slice(0, f.copies).map(i => (
              <Field key={i} label={`Copy ${i + 1} label`} span={4}>
                <input className="form-input" maxLength={40} value={f.copy_labels[i] || ''} onChange={e => setF('copy_labels', f.copy_labels.map((l: string, j: number) => (j === i ? e.target.value : l)))} />
              </Field>
            ))}
          </div>
        </Section>

        <Section title="Columns in the item table" hint="Empty columns (e.g. VA when no piece has wastage) hide automatically.">
          <div className="check-grid">
            {COLUMN_OPTIONS.map(([k, label]) => (
              <label key={k} className="check-row"><input type="checkbox" checked={f.columns[k] !== false} onChange={e => setMap('columns', k, e.target.checked)} /> {label}</label>
            ))}
          </div>
        </Section>

        <Section title="What to show">
          <div className="check-grid">
            {SECTION_OPTIONS.map(([k, label]) => (
              <label key={k} className="check-row"><input type="checkbox" checked={f.show[k] !== false} onChange={e => setMap('show', k, e.target.checked)} /> {label}</label>
            ))}
          </div>
          {f.show.upi_qr && !form.upi_id && <p className="field-error">Add your UPI ID under “Invoice & bank” for the QR code to print.</p>}
        </Section>
      </div>

      <div className="designer-preview">
        <div className="designer-preview-label">Live preview · sample bill</div>
        <FitToWidth width={f.template === 'thermal' ? 330 : f.paper === 'A5' ? 620 : 900}>
          <InvoiceDocument invoice={SAMPLE_INVOICE} store={previewStore(form)} format={f} copyLabel={f.copies > 1 ? f.copy_labels[0] : undefined} />
        </FitToWidth>
      </div>
    </div>
  );
}

// ───────────────────────────── Billing rules ─────────────────────────────

export function BillingRulesSection({ form, set }: Props) {
  const r = form.billing_rules;
  const setR = (key: string, value: any) => set('billing_rules', { ...r, [key]: value });
  const modes: string[] = r.payment_modes || [];
  const toggleMode = (m: string) => setR('payment_modes', modes.includes(m) ? modes.filter(x => x !== m) : [...modes, m]);

  return (
    <>
      <Section title="Rounding">
        <Choice value={r.round_off} onChange={v => setR('round_off', v)} options={[
          { id: 'rupee', label: 'Nearest ₹1', hint: '₹1,23,456.40 → ₹1,23,456' },
          { id: 'ten', label: 'Nearest ₹10', hint: '₹1,23,456 → ₹1,23,460' },
          { id: 'none', label: 'No rounding', hint: 'Keep paise' },
        ]} />
      </Section>

      <Section title="Gold & silver bills">
        <Toggle checked={r.separate_metal_bills !== false} onChange={v => setR('separate_metal_bills', v)}
          hint="Gold (with diamond & platinum) and silver are billed separately, each with its own invoice series and heading. Set the silver prefixes under Metals & numbering.">
          Separate bills for gold and silver
        </Toggle>
      </Section>

      <Section title="Discounts & credit">
        <div className="form-grid-12">
          <Field label="Max discount — salesperson %" span={4} hint="Above this needs a manager">
            <input className="form-input" type="number" min={0} max={100} step="0.5" value={form.max_discount_pct_salesperson ?? ''} onChange={e => set('max_discount_pct_salesperson', e.target.value)} />
          </Field>
          <Field label="Max discount — manager %" span={4} hint="Above this needs the owner">
            <input className="form-input" type="number" min={0} max={100} step="0.5" value={form.max_discount_pct_manager ?? ''} onChange={e => set('max_discount_pct_manager', e.target.value)} />
          </Field>
          <Field label="Loyalty: ₹ spent per point" span={4} hint="0 turns points off">
            <input className="form-input" type="number" min={0} value={form.loyalty_amount_per_point ?? ''} onChange={e => set('loyalty_amount_per_point', e.target.value)} />
          </Field>
          <Field label="Walk-in bill limit (₹)" span={4} hint="Above this, customer details are required · 0 = no limit">
            <input className="form-input" type="number" min={0} value={r.walk_in_limit} onChange={e => setR('walk_in_limit', Number(e.target.value))} />
          </Field>
        </div>
        <Toggle checked={form.allow_credit_sales !== false} onChange={v => set('allow_credit_sales', v)} hint="Registered customers can pay part now and the rest later">
          Allow credit / part payment (udhaar)
        </Toggle>
      </Section>

      <Section title="Payment modes accepted">
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {PAYMENT_MODES.map(m => (
            <button type="button" key={m.id} className={`choice-chip ${modes.includes(m.id) ? 'active' : ''}`} onClick={() => toggleMode(m.id)}>
              {modes.includes(m.id) && <Check size={14} />} {m.label}
            </button>
          ))}
        </div>
        {modes.length === 0 && <p className="field-error">Keep at least one payment mode.</p>}
      </Section>

      <Section title="Compliance" hint="The law sets both limits at ₹2,00,000 — you can be stricter, not looser.">
        <Toggle checked={form.enforce_cash_limit !== false} onChange={v => set('enforce_cash_limit', v)} hint="Income-tax Sec 269ST">
          Refuse large cash payments on one bill
        </Toggle>
        <div className="form-grid-12" style={{ marginTop: 12 }}>
          <Field label="Refuse cash of (₹) or more" span={6} hint={`Currently ${formatINR(r.cash_limit, 0)}`}>
            <input className="form-input" type="number" min={1000} max={200000} disabled={form.enforce_cash_limit === false} value={r.cash_limit} onChange={e => setR('cash_limit', Number(e.target.value))} />
          </Field>
          <Field label="PAN required above (₹)" span={6} hint="Income-tax Rule 114B">
            <input className="form-input" type="number" min={1000} max={200000} value={r.pan_threshold} onChange={e => setR('pan_threshold', Number(e.target.value))} />
          </Field>
        </div>
        <Toggle checked={Boolean(r.require_huid)} onChange={v => setR('require_huid', v)} hint="Off: bill with a warning · On: gold without HUID can't be billed">
          Block billing of gold without HUID
        </Toggle>
      </Section>

      <Section title="Old gold exchange defaults">
        <div className="form-grid-12">
          <Field label="Default purity / touch %" span={6} hint="91.6 = 22K">
            <input className="form-input" type="number" min={1} max={100} step="0.1" value={r.default_old_gold_purity} onChange={e => setR('default_old_gold_purity', Number(e.target.value))} />
          </Field>
          <Field label="Default melting deduction %" span={6}>
            <input className="form-input" type="number" min={0} max={99} step="0.5" value={r.default_old_gold_deduction} onChange={e => setR('default_old_gold_deduction', Number(e.target.value))} />
          </Field>
        </div>
      </Section>
    </>
  );
}

// ───────────────────────────── Roles & permissions ─────────────────────────────

export function RolesSection({ form, set, catalog }: Props & { catalog: { id: string; label: string; group: string }[] }) {
  const perms = form.role_permissions || { manager: [], salesperson: [] };
  const toggle = (role: 'manager' | 'salesperson', id: string) => {
    const list: string[] = perms[role] || [];
    set('role_permissions', { ...perms, [role]: list.includes(id) ? list.filter(x => x !== id) : [...list, id] });
  };
  const groups = [...new Set(catalog.map(p => p.group))];

  return (
    <>
      <p className="field-hint" style={{ marginBottom: 16 }}>
        Choose what managers and salespeople may do. The owner can always do everything. Billing, customers, schemes and orders are open to all staff;
        discount limits are under <strong>Billing rules</strong>. Changes apply at every counter within seconds.
      </p>
      <div className="table-container">
        <table className="data-table perm-table">
          <thead><tr><th>Action</th><th>Owner</th><th>Manager</th><th>Salesperson</th></tr></thead>
          <tbody>
            {groups.map(g => (
              <FragmentRows key={g} title={g}>
                {catalog.filter(p => p.group === g).map(p => (
                  <tr key={p.id}>
                    <td>{p.label}</td>
                    <td><input type="checkbox" checked disabled aria-label="Owner" /></td>
                    <td><input type="checkbox" checked={(perms.manager || []).includes(p.id)} onChange={() => toggle('manager', p.id)} aria-label={`Manager: ${p.label}`} /></td>
                    <td><input type="checkbox" checked={(perms.salesperson || []).includes(p.id)} onChange={() => toggle('salesperson', p.id)} aria-label={`Salesperson: ${p.label}`} /></td>
                  </tr>
                ))}
              </FragmentRows>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
const FragmentRows = ({ title, children }: { title: string; children: ReactNode }) => (
  <>
    <tr className="perm-group"><td colSpan={4}>{title}</td></tr>
    {children}
  </>
);

// ───────────────────────────── Features ─────────────────────────────

const FEATURES: [string, string, string][] = [
  ['schemes', 'Gold savings schemes', 'Monthly instalment plans with bonus and redemption at billing'],
  ['orders', 'Orders & repairs', 'Repair job sheets and custom orders with advances'],
  ['purchases', 'Purchases & old gold', 'Supplier bills, URD old-gold buying and melting'],
  ['tags', 'Tag printing', 'Barcode price tags for pieces'],
  ['audit', 'Stock count', 'Scan every piece to find what is missing'],
  ['messaging', 'Customer messaging', 'SMS / WhatsApp campaigns, reminders and wishes'],
  ['reports', 'Reports', 'Sales register, stock valuation, staff performance'],
  ['analytics', 'AI analytics', 'Trends, forecasts and recommendations'],
  ['assistant', 'Voice assistant', 'Ask InVenTO by voice or text'],
  ['loyalty', 'Loyalty points', 'Customers earn points on purchases'],
];

export function FeaturesSection({ form, set }: Props) {
  const m = form.modules || {};
  return (
    <>
      <p className="field-hint" style={{ marginBottom: 16 }}>Switch off what your store doesn't use — it disappears from the menu for everyone. Data already recorded is kept.</p>
      <div className="feature-grid">
        {FEATURES.map(([k, title, hint]) => (
          <div key={k} className={`feature-card ${m[k] !== false ? 'on' : ''}`}>
            <Toggle checked={m[k] !== false} onChange={v => set('modules', { ...m, [k]: v })} hint={hint}>{title}</Toggle>
          </div>
        ))}
      </div>
    </>
  );
}

// ───────────────────────────── Tags ─────────────────────────────

const TAG_FIELD_OPTIONS: [string, string][] = [
  ['item', 'Item name'], ['code', 'Item code'], ['purity', 'Purity'], ['gross_wt', 'Gross weight'], ['net_wt', 'Net weight'],
  ['stone_wt', 'Stone weight'], ['huid', 'HUID'], ['price', "Price at today's rate"], ['barcode', 'Barcode'], ['phone', 'Store phone'],
];

export function TagsSection({ form, set }: Props) {
  const t = form.tag_format;
  const setT = (key: string, value: any) => set('tag_format', { ...t, [key]: value });
  return (
    <div className="designer">
      <div className="designer-controls">
        <Section title="Tag size & sheet">
          <Choice value={t.size} onChange={v => setT('size', v)} options={[
            { id: 'small', label: 'Small', hint: 'Rings, earrings' }, { id: 'standard', label: 'Standard' }, { id: 'large', label: 'Large', hint: 'Necklaces, sets' },
          ]} />
          <div className="form-grid-12">
            <Field label="Tags per row when printing" span={6}>
              <select className="form-select" value={t.per_row} onChange={e => setT('per_row', Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
            <Field label="Brand on tag" span={6}>
              <select className="form-select" value={t.brand} onChange={e => setT('brand', e.target.value)}>
                <option value="initials">Initials</option><option value="name">Full store name</option><option value="logo">Logo</option>
              </select>
            </Field>
            <Field label="Footer text" span={12} hint="Leave blank to show the store phone">
              <input className="form-input" maxLength={80} value={t.footer} placeholder="e.g. BIS hallmarked · Lifetime exchange" onChange={e => setT('footer', e.target.value)} />
            </Field>
          </div>
        </Section>
        <Section title="Printed on the tag">
          <div className="check-grid">
            {TAG_FIELD_OPTIONS.map(([k, label]) => (
              <label key={k} className="check-row"><input type="checkbox" checked={t.fields[k] !== false} onChange={e => setT('fields', { ...t.fields, [k]: e.target.checked })} /> {label}</label>
            ))}
          </div>
        </Section>
      </div>
      <div className="designer-preview">
        <div className="designer-preview-label">Preview</div>
        <div style={{ maxWidth: 320 }}><TagCard tag={SAMPLE_TAG} store={previewStore(form)} format={t} /></div>
      </div>
    </div>
  );
}

// ───────────────────────────── Message templates ─────────────────────────────

export function MessagesSection({ form, set, defaults }: Props & { defaults: { id: string; name: string; body: string }[] }) {
  const list: { id: string; name: string; body: string }[] = form.message_templates || [];
  const update = (i: number, key: string, value: string) => set('message_templates', list.map((t, j) => (j === i ? { ...t, [key]: value } : t)));
  return (
    <>
      <p className="field-hint" style={{ marginBottom: 16 }}>
        Placeholders: <code>{'{name}'}</code> customer · <code>{'{store}'}</code> · <code>{'{phone}'}</code> · <code>{'{city}'}</code> · <code>{'{gold_rate}'}</code> 22K · <code>{'{gold24_rate}'}</code> · <code>{'{silver_rate}'}</code>
      </p>
      <div className="tpl-list">
        {list.map((t, i) => (
          <div key={t.id + i} className="tpl-card">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input className="form-input" style={{ fontWeight: 600 }} maxLength={40} value={t.name} onChange={e => update(i, 'name', e.target.value)} placeholder="Template name" />
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Delete template" style={{ color: 'var(--error)' }} onClick={() => set('message_templates', list.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
            </div>
            <textarea className="form-textarea" rows={3} maxLength={1000} value={t.body} onChange={e => update(i, 'body', e.target.value)} placeholder="Message text" />
            <small className="field-hint">{t.body.length} characters{t.body.length > 160 ? ' · longer than one SMS' : ''}</small>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => set('message_templates', [...list, { id: `custom_${Date.now()}`, name: 'New template', body: 'Dear {name}, ' }])}><Plus size={14} /> Add template</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (confirm('Replace all templates with the built-in ones?')) set('message_templates', defaults); }}><RotateCcw size={14} /> Reset to built-in</button>
      </div>
    </>
  );
}

// ───────────────────────────── Item types ─────────────────────────────

/** Add, rename, reorder and delete the item types used for stock (e.g. Kada, Toe ring, Silver utensil). */
export function ItemTypesSection({ form, set }: Props) {
  const list: ItemType[] = form.item_types?.length ? form.item_types : DEFAULT_ITEM_TYPES;
  const save = (next: ItemType[]) => set('item_types', next);
  const update = (i: number, key: keyof ItemType, value: string) => save(list.map((t, j) => (j === i ? { ...t, [key]: value } : t)));
  const move = (i: number, by: number) => {
    const next = [...list];
    const [t] = next.splice(i, 1);
    next.splice(i + by, 0, t);
    save(next);
  };
  const remove = (i: number) => {
    if (list.length === 1) return;
    if (!confirm(`Delete "${list[i].name}"? Stock already of this type keeps it until you change it; it just won't be offered for new items.`)) return;
    save(list.filter((_, j) => j !== i));
  };
  return (
    <>
      <p className="field-hint" style={{ marginBottom: 16 }}>
        Types appear when adding stock and orders, in that order. Renaming a type relabels the stock that already uses it.
        The HSN code is printed on tax invoices and used in GSTR-1; bills already made keep the code they were made with.
      </p>
      <div className="type-list">
        {list.map((t, i) => (
          <div key={t.id || i} className="type-row">
            <input className="form-input" maxLength={40} value={t.name} placeholder="Type name, e.g. Kada" aria-label="Type name"
              onChange={e => update(i, 'name', e.target.value)} />
            <select className="form-select" value={t.hsn} aria-label="HSN code" onChange={e => update(i, 'hsn', e.target.value)}>
              {Object.entries(HSN_CHOICES).map(([code, label]) => <option key={code} value={code}>{code} — {label}</option>)}
            </select>
            <div className="type-actions">
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Delete type" style={{ color: 'var(--error)' }} disabled={list.length === 1} onClick={() => remove(i)}><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
        {/* New types get their id from the name when saved */}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => save([...list, { id: '', name: '', hsn: '7113' }])}><Plus size={14} /> Add type</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (confirm('Replace your item types with the built-in list?')) save(DEFAULT_ITEM_TYPES); }}><RotateCcw size={14} /> Reset to built-in</button>
      </div>
    </>
  );
}

// ───────────────────────────── Appearance ─────────────────────────────

const PALETTES: [string, string, string][] = [
  ['gold', 'Gold', '#F4BA26'], ['rose', 'Rose gold', '#EC8E96'], ['emerald', 'Emerald', '#34D399'],
  ['sapphire', 'Sapphire', '#60A5FA'], ['ruby', 'Ruby', '#F87171'], ['silver', 'Platinum', '#CBD5E1'],
];

export function AppearanceSection({ form, set }: Props) {
  const a = form.appearance || { palette: 'gold', compact: false };
  const setA = (key: string, value: any) => {
    const next = { ...a, [key]: value };
    set('appearance', next);
    applyTheme(next); // live preview before saving
  };
  return (
    <>
      <Section title="Colour theme" hint="Changes the app's accent colour on every counter. Invoices have their own colour under Invoice design.">
        <div className="palette-grid">
          {PALETTES.map(([id, label, color]) => (
            <button type="button" key={id} className={`palette-card ${a.palette === id ? 'active' : ''}`} onClick={() => setA('palette', id)}>
              <span className="palette-dot" style={{ background: color }} />
              {label}
              {a.palette === id && <Check size={14} />}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Density">
        <Toggle checked={Boolean(a.compact)} onChange={v => setA('compact', v)} hint="Tighter spacing so more rows fit on small counter screens">Compact layout</Toggle>
      </Section>
    </>
  );
}
