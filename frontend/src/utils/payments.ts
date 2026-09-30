export interface PaymentRow { mode: string; amount: string; reference: string }

export const PAYMENT_MODES = [
  { id: 'cash', label: 'Cash' }, { id: 'upi', label: 'UPI' }, { id: 'card', label: 'Card' },
  { id: 'bank_transfer', label: 'Bank transfer' }, { id: 'cheque', label: 'Cheque' },
];

export const CASH_LIMIT = 200000;

export const paymentsTotal = (rows: PaymentRow[]) => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
export const cashTotal = (rows: PaymentRow[]) => rows.filter(r => r.mode === 'cash').reduce((s, r) => s + (Number(r.amount) || 0), 0);

