import mongoose from 'mongoose';
import Journal, { CHART, IJournalLine, VoucherType } from '../models/Journal';
import Invoice, { IInvoice, IInvoicePayment } from '../models/Invoice';
import { IOldMetal, IPurchase } from '../models/Purchase';
import { nextSequence } from '../models/Counter';
import { financialYear } from '../utils/validation';

const r2 = (n: number) => Math.round((n || 0) * 100) / 100;

export interface Actor { id?: string; full_name?: string }

/** Cash stays in the cash book; UPI, card, bank transfer and cheques settle to the bank. */
export const modeAccount = (mode: string) => (mode === 'cash' ? 'CASH' : 'BANK');

/** Voucher number in a per-financial-year series, e.g. RCPT/2026-27/0007. */
export const nextVoucherNo = async (series: string, date = new Date()): Promise<string> => {
  const fy = financialYear(date);
  const seq = await nextSequence(`voucher:${series}:${fy}`);
  return `${series}/${fy}/${String(seq).padStart(4, '0')}`;
};

interface PostInput {
  date?: Date;
  voucher_type: VoucherType;
  voucher_no: string;
  narration: string;
  lines: IJournalLine[];
  reference_type?: string;
  reference_id?: mongoose.Types.ObjectId | string;
  actor?: Actor;
}

/** Write one balanced journal voucher. Zero lines are dropped; debits must equal credits. */
export const postJournal = async (input: PostInput) => {
  const lines = input.lines
    .map(l => ({ ...l, debit: r2(l.debit), credit: r2(l.credit) }))
    .filter(l => l.debit > 0 || l.credit > 0);

  for (const l of lines) {
    if (!CHART[l.account]) throw new Error(`Unknown ledger account ${l.account}`);
    if (l.debit < 0 || l.credit < 0) throw new Error('Ledger amounts cannot be negative');
  }
  const dr = r2(lines.reduce((s, l) => s + l.debit, 0));
  const cr = r2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(dr - cr) > 0.01) throw new Error(`Unbalanced voucher ${input.voucher_no}: Dr ${dr} ≠ Cr ${cr}`);
  if (lines.length < 2) throw new Error(`Voucher ${input.voucher_no} needs at least two lines`);

  return Journal.create({
    date: input.date || new Date(),
    voucher_type: input.voucher_type,
    voucher_no: input.voucher_no,
    narration: input.narration,
    lines,
    total: dr,
    reference_type: input.reference_type || 'manual',
    reference_id: input.reference_id,
    created_by: input.actor?.id,
    created_by_name: input.actor?.full_name || 'System',
  });
};

const customerParty = (inv: IInvoice) => ({
  party_type: 'customer' as const,
  party_id: inv.customer_id,
  party_name: inv.customer_name || 'Walk-in Customer',
});

/** Output GST credit lines for an invoice (CGST+SGST or IGST). */
const gstLines = (inv: IInvoice, side: 'debit' | 'credit'): IJournalLine[] => {
  const mk = (account: string, amt: number): IJournalLine =>
    ({ account, debit: side === 'debit' ? amt : 0, credit: side === 'credit' ? amt : 0 });
  return [mk('GST_OUT_CGST', inv.cgst_amount), mk('GST_OUT_SGST', inv.sgst_amount), mk('GST_OUT_IGST', inv.igst_amount || 0)];
};

const roundOffLine = (roundOff: number, reverse = false): IJournalLine => {
  // Positive round-off means the customer paid slightly more → income
  const income = reverse ? -roundOff : roundOff;
  return income >= 0 ? { account: 'ROUND_OFF', debit: 0, credit: income } : { account: 'ROUND_OFF', debit: -income, credit: 0 };
};

/**
 * Ledger lines for how a bill was settled. `side` = debit when the sale is booked,
 * credit when it is reversed (credit note). Money refunds on reversal go to `refundMode`.
 */
const settlementLines = (inv: IInvoice, side: 'debit' | 'credit', refundMode?: string): IJournalLine[] => {
  const party = customerParty(inv);
  const put = (account: string, amt: number, extra: Partial<IJournalLine> = {}): IJournalLine =>
    (side === 'debit' ? { account, debit: amt, credit: 0, ...extra } : { account, debit: 0, credit: amt, ...extra });
  const lines: IJournalLine[] = [];
  for (const p of (inv.payments || []).filter(x => x.amount > 0)) {
    if (p.mode === 'scheme') {
      // Customer's own deposits + store bonus / gold-rate benefit on the scheme
      const deposit = r2(p.deposit_amount ?? p.amount);
      const benefit = r2(p.amount - deposit);
      lines.push(put('SCHEME_DEPOSITS', deposit, party));
      if (benefit > 0) lines.push(put('SCHEME_BONUS', benefit));
      if (benefit < 0) lines.push(side === 'debit' ? { account: 'SCHEME_BONUS', debit: 0, credit: -benefit } : { account: 'SCHEME_BONUS', debit: -benefit, credit: 0 });
    } else if (p.mode === 'advance') {
      lines.push(put('CUSTOMER_ADVANCES', p.amount, party));
    } else {
      lines.push(put(side === 'debit' ? modeAccount(p.mode) : modeAccount(refundMode || p.mode), p.amount));
    }
  }
  // Old gold taken in exchange: a purchase when booked; refunded in money if the bill is reversed
  if (inv.old_gold_value) {
    lines.push(side === 'debit' ? put('OLD_GOLD_PURCHASE', inv.old_gold_value) : put(modeAccount(refundMode || 'cash'), inv.old_gold_value));
  }
  if (inv.balance_due) lines.push(put('DEBTORS', inv.balance_due, party));
  return lines;
};

/**
 * Sale invoice:
 *   Dr Cash/Bank · Dr Scheme deposits (+ bonus) · Dr Customer advances · Dr Old-gold purchases · Dr Debtors (due)
 *   Cr Sales (taxable value) · Cr CGST/SGST or IGST output · Cr/Dr Round off
 */
export const postSaleInvoice = async (inv: IInvoice, actor?: Actor) => {
  const party = customerParty(inv);
  const lines: IJournalLine[] = [
    ...settlementLines(inv, 'debit'),
    { account: 'SALES', debit: 0, credit: inv.taxable_amount },
    ...gstLines(inv, 'credit'),
    roundOffLine(inv.round_off || 0),
  ];
  return postJournal({
    date: inv.invoice_date,
    voucher_type: 'sale',
    voucher_no: inv.invoice_number,
    narration: `Sale to ${party.party_name}${inv.old_gold_value ? ` (old gold exchange ₹${inv.old_gold_value})` : ''}`,
    lines,
    reference_type: 'invoice',
    reference_id: inv._id as any,
    actor,
  });
};

/** Customer pays (part of) an outstanding invoice: Dr Cash/Bank, Cr Debtors. */
export const postInvoiceReceipt = async (inv: IInvoice, payment: IInvoicePayment, actor?: Actor) => {
  const voucher_no = await nextVoucherNo('RCPT');
  await postJournal({
    date: payment.date,
    voucher_type: 'receipt',
    voucher_no,
    narration: `Received against ${inv.invoice_number} from ${inv.customer_name}`,
    lines: [
      { account: modeAccount(payment.mode), debit: payment.amount, credit: 0 },
      { account: 'DEBTORS', debit: 0, credit: payment.amount, ...customerParty(inv) },
    ],
    reference_type: 'invoice_receipt',
    reference_id: inv._id as any,
    actor,
  });
  return voucher_no;
};

/**
 * Cancellation / full sales return (credit note): reverses sales and output tax, clears any
 * balance due, restores scheme deposits / order advances, and refunds money paid (and the
 * old-gold value) in `refundMode`.
 */
export const postSalesReturn = async (inv: IInvoice, creditNoteNo: string, refundMode: string, actor?: Actor) => {
  const lines: IJournalLine[] = [
    { account: 'SALES', debit: inv.taxable_amount, credit: 0 },
    ...gstLines(inv, 'debit'),
    roundOffLine(inv.round_off || 0, true),
    ...settlementLines(inv, 'credit', refundMode),
  ];
  return postJournal({
    voucher_type: 'sales_return',
    voucher_no: creditNoteNo,
    narration: `Credit note against ${inv.invoice_number} — ${inv.cancel_reason || 'invoice cancelled'}`,
    lines,
    reference_type: 'invoice_cancel',
    reference_id: inv._id as any,
    actor,
  });
};

/** Money received from a customer into a liability (scheme instalment / order advance). */
export const postCustomerDeposit = async (opts: {
  kind: 'scheme' | 'advance'; amount: number; mode: string; date?: Date; customerId: any; customerName: string;
  narration: string; referenceType: string; referenceId: any; actor?: Actor; voucherNo?: string;
}) => {
  const voucher_no = opts.voucherNo || await nextVoucherNo(opts.kind === 'scheme' ? 'SCH-R' : 'ADV');
  await postJournal({
    date: opts.date,
    voucher_type: opts.kind === 'scheme' ? 'scheme_installment' : 'order_advance',
    voucher_no,
    narration: opts.narration,
    lines: [
      { account: modeAccount(opts.mode), debit: opts.amount, credit: 0 },
      { account: opts.kind === 'scheme' ? 'SCHEME_DEPOSITS' : 'CUSTOMER_ADVANCES', debit: 0, credit: opts.amount,
        party_type: 'customer', party_id: opts.customerId, party_name: opts.customerName },
    ],
    reference_type: opts.referenceType,
    reference_id: opts.referenceId,
    actor: opts.actor,
  });
  return voucher_no;
};

/** Refund of a scheme's deposits or an order advance back to the customer. */
export const postCustomerRefund = async (opts: {
  kind: 'scheme' | 'advance'; amount: number; mode: string; customerId: any; customerName: string;
  narration: string; referenceType: string; referenceId: any; actor?: Actor;
}) => {
  const voucher_no = await nextVoucherNo(opts.kind === 'scheme' ? 'SCH-P' : 'ADV-P');
  await postJournal({
    voucher_type: opts.kind === 'scheme' ? 'scheme_refund' : 'advance_refund',
    voucher_no,
    narration: opts.narration,
    lines: [
      { account: opts.kind === 'scheme' ? 'SCHEME_DEPOSITS' : 'CUSTOMER_ADVANCES', debit: opts.amount, credit: 0,
        party_type: 'customer', party_id: opts.customerId, party_name: opts.customerName },
      { account: modeAccount(opts.mode), debit: 0, credit: opts.amount },
    ],
    reference_type: opts.referenceType,
    reference_id: opts.referenceId,
    actor: opts.actor,
  });
  return voucher_no;
};

/** Repair delivery invoice: service charge + any metal added, settled by advance and payments. */
export const postRepairInvoice = async (order: any, actor?: Actor) => {
  const party = { party_type: 'customer' as const, party_id: order.customer_id, party_name: order.customer_name };
  const lines: IJournalLine[] = [
    ...(order.delivery_payments || []).filter((p: any) => p.amount > 0)
      .map((p: any) => ({ account: modeAccount(p.mode), debit: p.amount, credit: 0 })),
    { account: 'CUSTOMER_ADVANCES', debit: order.advance_used || 0, credit: 0, ...party },
    { account: 'REPAIR_INCOME', debit: 0, credit: order.service_charge },
    { account: 'SALES', debit: 0, credit: order.material_value || 0 },
    { account: 'GST_OUT_CGST', debit: 0, credit: order.cgst_amount },
    { account: 'GST_OUT_SGST', debit: 0, credit: order.sgst_amount },
    { account: 'GST_OUT_IGST', debit: 0, credit: order.igst_amount },
    roundOffLine(order.round_off || 0),
  ];
  return postJournal({
    date: order.delivered_at,
    voucher_type: 'repair_invoice',
    voucher_no: order.invoice_number,
    narration: `Repair delivered to ${order.customer_name} — ${order.item_description} (${order.order_no})`,
    lines,
    reference_type: 'order',
    reference_id: order._id,
    actor,
  });
};

/** Old gold bought for cash / bank (URD purchase): Dr Old-gold purchases, Cr Cash/Bank. */
export const postOldGoldPurchase = async (om: IOldMetal, actor?: Actor) => postJournal({
  date: om.date,
  voucher_type: 'old_gold',
  voucher_no: om.voucher_no,
  narration: `Old ${om.metal} purchased from ${om.customer_name || 'customer'} — ${om.fine_weight}g fine`,
  lines: [
    { account: 'OLD_GOLD_PURCHASE', debit: om.amount, credit: 0 },
    { account: modeAccount(om.payment_mode), debit: 0, credit: om.amount },
  ],
  reference_type: 'old_metal',
  reference_id: om._id as any,
  actor,
});

const supplierParty = (p: IPurchase) => ({ party_type: 'supplier' as const, party_id: p.supplier_id, party_name: p.supplier_name });

/** Supplier bill: Dr Purchases + GST input credit, Cr Creditors. */
export const postSupplierPurchase = async (p: IPurchase, actor?: Actor) => postJournal({
  date: p.bill_date,
  voucher_type: 'purchase',
  voucher_no: p.voucher_no,
  narration: `Purchase from ${p.supplier_name}${p.bill_no ? `, bill ${p.bill_no}` : ''}`,
  lines: [
    { account: 'PURCHASES', debit: p.taxable_amount, credit: 0 },
    { account: 'GST_IN_CGST', debit: p.cgst_amount, credit: 0 },
    { account: 'GST_IN_SGST', debit: p.sgst_amount, credit: 0 },
    { account: 'GST_IN_IGST', debit: p.igst_amount, credit: 0 },
    { account: 'CREDITORS', debit: 0, credit: p.total, ...supplierParty(p) },
  ],
  reference_type: 'purchase',
  reference_id: p._id as any,
  actor,
});

/** Paying a supplier: Dr Creditors, Cr Cash/Bank. */
export const postSupplierPayment = async (p: IPurchase, amount: number, mode: string, date: Date, actor?: Actor) => {
  const voucher_no = await nextVoucherNo('PAY');
  await postJournal({
    date,
    voucher_type: 'payment',
    voucher_no,
    narration: `Paid ${p.supplier_name} against ${p.voucher_no}${p.bill_no ? ` (bill ${p.bill_no})` : ''}`,
    lines: [
      { account: 'CREDITORS', debit: amount, credit: 0, ...supplierParty(p) },
      { account: modeAccount(mode), debit: 0, credit: amount },
    ],
    reference_type: 'purchase_payment',
    reference_id: p._id as any,
    actor,
  });
  return voucher_no;
};

/**
 * Invoices created before automatic accounting existed have no ledger entry.
 * Normalise their payment fields and post them once so the books are complete.
 */
export const backfillLegacyInvoices = async () => {
  const posted = new Set((await Journal.distinct('reference_id', { reference_type: 'invoice' })).map(String));
  const invoices = await Invoice.find({ billing_type: 'sale', status: { $ne: 'cancelled' } });
  let count = 0;
  for (const inv of invoices) {
    if (posted.has(String(inv._id))) continue;
    if (!inv.payments || inv.payments.length === 0) {
      const paid = inv.amount_paid || 0;
      if (paid > 0) {
        inv.payments = [{
          date: inv.invoice_date, mode: (['cash', 'card', 'upi', 'bank_transfer', 'cheque'].includes(inv.payment_mode) ? inv.payment_mode : 'cash') as any,
          amount: paid, reference: '', received_by: inv.created_by_name,
        }];
      }
      inv.balance_due = r2(inv.grand_total - paid - (inv.old_gold_value || 0));
      if (!inv.status) inv.status = 'active';
      await inv.save();
    }
    await postSaleInvoice(inv, { full_name: 'System (opening sync)' });
    count++;
  }
  if (count) console.log(`Ledger: posted ${count} earlier invoice(s)`);
};
