import { INDIAN_STATES } from './validation';

/**
 * HSN codes for precious-metal goods (all 3% GST):
 *  7113 – articles of jewellery, 7114 – goldsmiths'/silversmiths' wares (idols, utensils),
 *  7118 – coins.
 */
export const hsnFor = (subCategory?: string): string => {
  const sub = (subCategory || '').toLowerCase();
  if (sub.includes('coin')) return '7118';
  if (sub.includes('idol') || sub.includes('article')) return '7114';
  return '7113';
};

export const HSN_DESCRIPTIONS: Record<string, string> = {
  '7113': 'Articles of jewellery of precious metal',
  '7114': "Articles of goldsmiths' or silversmiths' wares",
  '7116': 'Articles of natural or cultured pearls, precious or semi-precious stones',
  '7117': 'Imitation jewellery',
  '7118': 'Coins',
};

/** "23-Madhya Pradesh" style place-of-supply label used by the GST portal. */
export const placeLabel = (code: string) => (code && INDIAN_STATES[code] ? `${code}-${INDIAN_STATES[code]}` : '');

/** Month range [start, end) for "YYYY-MM" in local time. */
export const monthRange = (month?: string) => {
  const now = new Date();
  const [y, m] = (month && /^\d{4}-\d{2}$/.test(month) ? month : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
    .split('-').map(Number);
  return { start: new Date(y, m - 1, 1), end: new Date(y, m, 1), label: `${y}-${String(m).padStart(2, '0')}` };
};

export const csvEscape = (v: any) => {
  let s = v === null || v === undefined ? '' : String(v);
  // Text that Excel would run as a formula (=, +, -, @ …) is neutralised; real numbers are left alone
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const toCsv = (headers: string[], rows: any[][]) =>
  [headers, ...rows].map(r => r.map(csvEscape).join(',')).join('\n');
