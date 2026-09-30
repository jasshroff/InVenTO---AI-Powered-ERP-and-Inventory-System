/**
 * UPI payment link (the text inside a "scan to pay" QR). With the amount included, the customer's
 * app (GPay, PhonePe, Paytm, BHIM…) opens with the amount already filled in — no typing.
 */
export const upiLink = (vpa: string, payeeName: string, amount: number, note: string) => {
  // A UPI ID is only letters, digits, . - _ and one @; keep the @ as-is (some apps don't decode %40)
  const id = vpa.trim().replace(/[^A-Za-z0-9.\-_@]/g, '');
  if (!id.includes('@')) return '';
  const params = [
    `pa=${id}`,
    `pn=${encodeURIComponent(payeeName.slice(0, 50))}`,
    amount > 0 ? `am=${(Math.round(amount * 100) / 100).toFixed(2)}` : '',
    'cu=INR',
    note ? `tn=${encodeURIComponent(note.slice(0, 60))}` : '',
  ].filter(Boolean);
  return `upi://pay?${params.join('&')}`;
};

/**
 * Amount the printed bill's QR should ask for: what's still due, otherwise what was (or is to be)
 * paid by UPI on this bill, otherwise the bill total.
 */
export const qrAmountForInvoice = (inv: any): number => {
  const due = inv.status === 'cancelled' ? 0 : Number(inv.balance_due) || 0;
  if (due > 0) return due;
  const upi = (inv.payments || []).filter((p: any) => p.mode === 'upi').reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0);
  return upi > 0 ? upi : Number(inv.grand_total) || 0;
};
