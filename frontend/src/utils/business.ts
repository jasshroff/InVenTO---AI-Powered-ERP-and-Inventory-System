import type { MetalRates, StoreSettings } from '../store/slices/settingsSlice';

export const CATEGORY_LABELS: Record<string, string> = {
  gold: 'Gold', silver: 'Silver', diamond: 'Diamond', platinum: 'Platinum',
};

export const PURITY_OPTIONS: Record<string, string[]> = {
  gold: ['24K', '22K', '18K', '14K'],
  silver: ['999', '925', '900', '800'],
  platinum: ['950', '900'],
  diamond: ['18K', '14K', '22K'],
};

export const DEFAULT_PURITY: Record<string, string> = { gold: '22K', silver: '925', diamond: '18K', platinum: '950' };

export const SUB_CATEGORIES = [
  'necklace', 'ring', 'bangle', 'bracelet', 'earring', 'pendant', 'chain',
  'mangalsutra', 'anklet', 'nose pin', 'gold coin', 'idol / article', 'other',
];

/** An item type the owner manages in Settings → Item types; stock stores the `id`. */
export interface ItemType { id: string; name: string; hsn: string }

export const HSN_CHOICES: Record<string, string> = {
  '7113': 'Jewellery of precious metal',
  '7114': "Goldsmiths' / silversmiths' wares (idols, utensils, articles)",
  '7116': 'Articles of pearls / precious stones',
  '7117': 'Imitation jewellery',
  '7118': 'Coins',
};

const pretty = (id: string) => (id ? id.charAt(0).toUpperCase() + id.slice(1) : '—');

/** Built-in types, used until the store's own list loads. */
export const DEFAULT_ITEM_TYPES: ItemType[] = SUB_CATEGORIES.map(id => ({
  id, name: pretty(id), hsn: id.includes('coin') ? '7118' : id.includes('idol') ? '7114' : '7113',
}));

/** Display name for a stored type id (types deleted later still show their old name nicely). */
export const typeLabel = (types: ItemType[] | undefined, id?: string) =>
  (types || DEFAULT_ITEM_TYPES).find(t => t.id === id)?.name || pretty(String(id || ''));

export const RATE_FIELDS: { key: keyof MetalRates; label: string; category: string }[] = [
  { key: 'gold_24k', label: 'Gold 24K (999)', category: 'gold' },
  { key: 'gold_22k', label: 'Gold 22K (916)', category: 'gold' },
  { key: 'gold_18k', label: 'Gold 18K (750)', category: 'gold' },
  { key: 'gold_14k', label: 'Gold 14K (585)', category: 'gold' },
  { key: 'silver', label: 'Silver (999)', category: 'silver' },
  { key: 'platinum', label: 'Platinum (950)', category: 'platinum' },
];

/** Rate fields relevant to the store's categories (diamond jewellery is priced on gold). */
export const rateFieldsFor = (categories: string[]) =>
  RATE_FIELDS.filter(f => categories.includes(f.category) || (f.category === 'gold' && categories.includes('diamond')));

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Mirror of the backend's per-gram rate lookup (backend remains authoritative). */
export const rateFor = (rates: MetalRates | undefined, category: string, purity: string): number => {
  if (!rates) return 0;
  const p = String(purity || '').toUpperCase().replace(/\s/g, '');
  if (category === 'silver') {
    const f = parseInt(p, 10);
    if (!rates.silver) return 0;
    return f > 0 && f < 999 ? round2(rates.silver * f / 999) : rates.silver;
  }
  if (category === 'platinum') {
    const f = parseInt(p, 10);
    if (!rates.platinum) return 0;
    return f > 0 && f < 950 ? round2(rates.platinum * f / 950) : rates.platinum;
  }
  const k = parseInt(p, 10);
  const explicit: Record<number, number> = { 24: rates.gold_24k, 22: rates.gold_22k, 18: rates.gold_18k, 14: rates.gold_14k };
  if (explicit[k]) return explicit[k];
  if (rates.gold_24k && k > 0 && k <= 24) return round2(rates.gold_24k * k / 24);
  return rates.gold_22k || 0;
};

/** Making charge in ₹ for an item definition at a given metal value. */
export const makingFor = (item: any, metalValue: number): number => {
  const charge = Number(item.making_charge) || 0;
  switch (item.making_charge_type) {
    case 'fixed': return round2(charge);
    case 'percentage': return round2(metalValue * charge / 100);
    default: return round2(charge * (Number(item.net_weight) || 0));
  }
};

/** Intra-state → CGST+SGST, inter-state → IGST (place of supply = customer's state). */
export const splitGst = (taxable: number, settings: StoreSettings | null, customer: any | null) => {
  const rate = settings?.gst_rate ?? 3;
  const storeCode = settings?.state_code || '';
  const customerCode = customer?.gst_number ? String(customer.gst_number).slice(0, 2) : '';
  const byName = customer?.state && settings ? stateCodeByName(customer.state) : '';
  const place = customerCode || byName || storeCode;
  const inter = Boolean(storeCode && place && place !== storeCode);
  if (inter) {
    const igst = round2(taxable * rate / 100);
    return { inter, rate, cgst: 0, sgst: 0, igst, total: igst };
  }
  const half = round2(taxable * rate / 200);
  return { inter, rate, cgst: half, sgst: half, igst: 0, total: round2(half * 2) };
};

let statesCache: Record<string, string> = {};
export const setStates = (states: Record<string, string>) => { statesCache = states || {}; };
export const stateCodeByName = (name: string): string => {
  const n = (name || '').trim().toLowerCase();
  return Object.entries(statesCache).find(([, v]) => v.toLowerCase() === n)?.[0] || '';
};

/** GST state code for a state name ("Madhya Pradesh" → "23"). */
export const stateCodeOf = (name?: string) => (name ? stateCodeByName(name) : '');

export const formatINR = (val: number, decimals = 2) =>
  `₹${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;

/** Whole-rupee amount in full, Indian grouping: ₹71,800 · ₹12,45,300 (never shortened to K / L / Cr). */
export const formatCompactINR = (val: number) => `₹${Math.round(Number(val || 0)).toLocaleString('en-IN')}`;

export const initialsOf = (name: string, max = 4) =>
  (name || '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, max) || 'IV';

export const storeAddressLines = (s: Partial<StoreSettings> | null) => {
  if (!s) return [];
  const cityLine = [s.city, s.state].filter(Boolean).join(', ') + (s.pincode ? ` - ${s.pincode}` : '');
  return [s.address_line1, s.address_line2, cityLine].filter(Boolean) as string[];
};

/** Downscale an uploaded logo to a small PNG data URL so it can live in settings. */
export const resizeImage = (file: File, maxSize = 256): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) { reject(new Error('Please choose an image file.')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read the image.'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });

// Client-side format checks (the backend validates again)
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
export const PHONE_RE = /^[6-9]\d{9}$/;
export const PINCODE_RE = /^[1-9]\d{5}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** IFSC's 5th character is always zero; "BARBOBURHAN" (letter O) is read as "BARB0BURHAN". */
export const normalizeIfsc = (v: string) => {
  const s = String(v || '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === 11 && s[4] === 'O' ? `${s.slice(0, 4)}0${s.slice(5)}` : s;
};

/** A comma-separated list of phone numbers (landline with STD code, or mobiles). */
export const phoneListOk = (v: string) => String(v || '').split(/[,;/|]+/).map(p => p.replace(/[^\d]/g, '')).filter(Boolean)
  .every(d => d.length >= 6 && d.length <= 13);

export const normalizePhone = (phone: string) => {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return d;
};
