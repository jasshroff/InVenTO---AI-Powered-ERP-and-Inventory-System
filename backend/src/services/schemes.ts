import { ISchemeEnrollment } from '../models/Scheme';
import { IMetalRates } from '../models/Settings';

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Due date of instalment `n` (1-based): same day of month as the start date. */
export const dueDate = (start: Date, n: number) => {
  const d = new Date(start);
  d.setMonth(d.getMonth() + (n - 1));
  return d;
};

/** Next instalment due (null once all are paid) and whether it is overdue. */
export const nextDue = (e: ISchemeEnrollment) => {
  const paid = e.installments.length;
  if (paid >= e.duration_months || e.status !== 'active') return { number: null, date: null, overdue: false, months_behind: 0 };
  const date = dueDate(e.start_date, paid + 1);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // months elapsed since start (inclusive of the current month's instalment)
  const elapsed = (today.getFullYear() - e.start_date.getFullYear()) * 12 + today.getMonth() - new Date(e.start_date).getMonth()
    + (today.getDate() >= new Date(e.start_date).getDate() ? 1 : 0);
  const behind = Math.max(0, Math.min(e.duration_months, elapsed) - paid);
  return { number: paid + 1, date, overdue: date < today, months_behind: behind };
};

/**
 * What the enrollment is worth against a purchase today.
 * Matured schemes earn the plan bonus; early (pre-closure) redemption gets deposits / grams only.
 */
export const redemptionValue = (e: ISchemeEnrollment, rates: IMetalRates | undefined) => {
  const matured = e.status === 'matured' || e.installments.length >= e.duration_months;
  const deposits = r2(e.total_paid);
  let base = deposits;
  if (e.scheme_type === 'weight') {
    const rate = rates?.gold_22k || 0;
    base = rate ? Math.round(e.total_grams * rate) : deposits;
  }
  let bonus = 0;
  if (matured) {
    if (e.bonus_type === 'installments') bonus = r2(e.installment_amount * e.bonus_value);
    else if (e.bonus_type === 'percent') bonus = r2(base * e.bonus_value / 100);
  }
  return {
    matured,
    deposits,
    base,
    bonus,
    value: Math.round(base + bonus),
    rate_benefit: r2(base - deposits),
  };
};
