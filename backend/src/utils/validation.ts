import { Router } from 'express';
import mongoose from 'mongoose';

// GST state codes (first two digits of a GSTIN)
export const INDIAN_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

export const stateCodeFor = (state: string): string => {
  const needle = (state || '').trim().toLowerCase();
  if (!needle) return '';
  const entry = Object.entries(INDIAN_STATES).find(([, name]) => name.toLowerCase() === needle);
  return entry ? entry[0] : '';
};

export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
export const PHONE_RE = /^[6-9]\d{9}$/;
export const PINCODE_RE = /^[1-9]\d{5}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** IFSC's 5th character is always zero — the letter O is a common (and printed-alike) typo. */
export const normalizeIfsc = (v: string): string => {
  const s = String(v || '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === 11 && s[4] === 'O' ? `${s.slice(0, 4)}0${s.slice(5)}` : s;
};

/** "07325-254921, 94259 50004 / 9977720099" → checked list "07325-254921, 9425950004, 9977720099". */
export const phoneList = (v: string): { ok: boolean; value: string } => {
  const parts = String(v || '').split(/[,;/|]+/).map(p => p.trim()).filter(Boolean);
  const cleaned = parts.map(p => p.replace(/[^\d-]/g, '').replace(/^-+|-+$/g, ''));
  const ok = cleaned.every(p => { const d = p.replace(/-/g, ''); return d.length >= 6 && d.length <= 13; });
  return { ok, value: cleaned.join(', ') };
};

/** Strip spaces, +91 / leading 0 so "+91 98765 43210" validates as a mobile number. */
export const normalizePhone = (phone: string): string => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
};

export const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Reject malformed :id params with 400 instead of letting Mongoose throw a CastError (500). */
export const guardObjectIdParam = (router: Router): void => {
  router.param('id', (_req, res, next, id) => {
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid id.' });
      return;
    }
    next();
  });
};

/** Copy only the listed keys that are actually present in `body`. */
export const pick = <T extends string>(body: any, keys: readonly T[]): Partial<Record<T, any>> => {
  const out: Partial<Record<T, any>> = {};
  for (const key of keys) {
    if (body && body[key] !== undefined) out[key] = body[key];
  }
  return out;
};

export const toNumber = (value: any, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** Indian financial year label for a date, e.g. 2026-27 for any date between Apr 2026 and Mar 2027. */
export const financialYear = (date = new Date()): string => {
  const year = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
};

export const TIMEZONE = process.env.TZ || 'Asia/Kolkata';
