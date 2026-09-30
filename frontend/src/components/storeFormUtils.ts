import { EMAIL_RE, GSTIN_RE, IFSC_RE, PAN_RE, PHONE_RE, PINCODE_RE, normalizeIfsc, normalizePhone, phoneListOk } from '../utils/business';

export type StoreFormState = Record<string, any>;
export type FormErrors = Record<string, string>;

/** Turn saved settings into editable form state (rates & terms as editable strings). */
export const toFormState = (s: any): StoreFormState => ({
  ...s,
  invoice_terms: (s.invoice_terms || []).join('\n'),
  metal_rates: Object.fromEntries(
    Object.entries(s.metal_rates || {}).filter(([k]) => k !== 'updated_at').map(([k, v]) => [k, v ? String(v) : '']),
  ),
});

/** Form state → API payload. */
export const toPayload = (form: StoreFormState) => {
  const out: Record<string, any> = { ...form };
  delete out.metal_rates;
  delete out.updated_at;
  delete out.createdAt;
  delete out._id;
  delete out.id;
  delete out.key;
  delete out.setup_completed;
  out.phone = normalizePhone(form.phone);
  out.gstin = (form.gstin || '').toUpperCase().trim();
  out.pan = (form.pan || '').toUpperCase().trim();
  out.bank_ifsc = normalizeIfsc(form.bank_ifsc || '');
  out.invoice_terms = String(form.invoice_terms || '').split('\n').map((t: string) => t.trim()).filter(Boolean);
  out.metal_rates = Object.fromEntries(
    Object.entries(form.metal_rates || {}).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, Number(v)]),
  );
  return out;
};

export type Section = 'business' | 'address' | 'jewellery' | 'invoice';

export const validateSection = (section: Section, form: StoreFormState): FormErrors => {
  const e: FormErrors = {};
  if (section === 'business') {
    if (!form.business_name?.trim()) e.business_name = 'Enter your store name';
    if (!PHONE_RE.test(normalizePhone(form.phone))) e.phone = 'Enter a valid 10-digit mobile number';
    if (form.alt_phone && !phoneListOk(form.alt_phone)) e.alt_phone = 'Separate numbers with commas, e.g. 94259 50004, 99777 20099';
    if (form.landline && !phoneListOk(form.landline)) e.landline = 'Include the STD code, e.g. 07325-254921';
    if (form.email && !EMAIL_RE.test(form.email)) e.email = 'Not a valid email';
  }
  if (section === 'address') {
    if (!form.address_line1?.trim()) e.address_line1 = 'Enter the shop address';
    if (!form.city?.trim()) e.city = 'Enter the city';
    if (!form.state) e.state = 'Choose the state';
    if (!PINCODE_RE.test(form.pincode || '')) e.pincode = 'Pincode must be 6 digits';
    const gstin = (form.gstin || '').toUpperCase();
    if (gstin && !GSTIN_RE.test(gstin)) e.gstin = 'GSTIN should look like 24ABCDE1234F1Z5';
    if (form.pan && !PAN_RE.test(String(form.pan).toUpperCase())) e.pan = 'PAN should look like ABCDE1234F';
    const rate = Number(form.gst_rate);
    if (!(rate >= 0 && rate <= 28)) e.gst_rate = 'Between 0 and 28';
  }
  if (section === 'jewellery') {
    if (!form.categories?.length) e.categories = 'Choose at least one';
    for (const k of ['max_discount_pct_salesperson', 'max_discount_pct_manager']) {
      if (form[k] !== undefined && form[k] !== '' && !(Number(form[k]) >= 0 && Number(form[k]) <= 100)) e[k] = 'Between 0 and 100';
    }
    for (const [k, v] of Object.entries(form.metal_rates || {})) {
      if (v !== '' && !(Number(v) >= 0)) e[`rate_${k}`] = 'Invalid rate';
    }
  }
  if (section === 'invoice') {
    if (form.bank_ifsc && !IFSC_RE.test(normalizeIfsc(form.bank_ifsc))) e.bank_ifsc = 'IFSC is 11 characters: 4 letters, a zero, then 6 letters/digits (e.g. BARB0BURHAN)';
  }
  return e;
};

