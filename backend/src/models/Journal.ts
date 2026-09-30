import mongoose, { Schema, Document } from 'mongoose';

/**
 * Chart of accounts for a jewellery store. Codes are stable identifiers used by the
 * automatic postings; names are what the owner sees in the books.
 */
export type AccountGroup = 'asset' | 'liability' | 'income' | 'expense' | 'equity';

export const CHART: Record<string, { name: string; group: AccountGroup; book?: 'cash' | 'bank' }> = {
  CASH: { name: 'Cash in Hand', group: 'asset', book: 'cash' },
  BANK: { name: 'Bank / UPI / Card', group: 'asset', book: 'bank' },
  DEBTORS: { name: 'Sundry Debtors (Customers)', group: 'asset' },
  GST_IN_CGST: { name: 'CGST Input Credit', group: 'asset' },
  GST_IN_SGST: { name: 'SGST Input Credit', group: 'asset' },
  GST_IN_IGST: { name: 'IGST Input Credit', group: 'asset' },

  CREDITORS: { name: 'Sundry Creditors (Suppliers)', group: 'liability' },
  GST_OUT_CGST: { name: 'CGST Output Payable', group: 'liability' },
  GST_OUT_SGST: { name: 'SGST Output Payable', group: 'liability' },
  GST_OUT_IGST: { name: 'IGST Output Payable', group: 'liability' },
  SCHEME_DEPOSITS: { name: 'Gold Scheme Deposits (Customers)', group: 'liability' },
  CUSTOMER_ADVANCES: { name: 'Customer Advances (Orders & Repairs)', group: 'liability' },
  CAPITAL: { name: "Owner's Capital", group: 'equity' },

  SALES: { name: 'Sales – Jewellery', group: 'income' },
  REPAIR_INCOME: { name: 'Repair & Job-work Charges', group: 'income' },
  ROUND_OFF: { name: 'Round Off', group: 'income' },

  PURCHASES: { name: 'Purchases – Bullion & Jewellery', group: 'expense' },
  OLD_GOLD_PURCHASE: { name: 'Purchases – Old Gold/Silver (URD)', group: 'expense' },
  SCHEME_BONUS: { name: 'Gold Scheme Bonus & Rate Benefit', group: 'expense' },
  EXP_SALARY: { name: 'Salaries & Wages', group: 'expense' },
  EXP_RENT: { name: 'Rent', group: 'expense' },
  EXP_ELECTRICITY: { name: 'Electricity & Utilities', group: 'expense' },
  EXP_KARIGAR: { name: 'Karigar / Labour Charges', group: 'expense' },
  EXP_HALLMARKING: { name: 'Hallmarking Charges', group: 'expense' },
  EXP_BANK: { name: 'Bank & Card Charges', group: 'expense' },
  EXP_MARKETING: { name: 'Advertising & Marketing', group: 'expense' },
  EXP_REPAIRS: { name: 'Repairs & Maintenance', group: 'expense' },
  EXP_GENERAL: { name: 'General Expenses', group: 'expense' },
};

export const EXPENSE_ACCOUNTS = Object.entries(CHART)
  .filter(([code]) => code.startsWith('EXP_'))
  .map(([code, a]) => ({ code, name: a.name }));

export type VoucherType =
  'sale' | 'receipt' | 'purchase' | 'payment' | 'old_gold' | 'expense' | 'contra' | 'journal' | 'sales_return'
  | 'scheme_installment' | 'scheme_refund' | 'order_advance' | 'advance_refund' | 'repair_invoice';

export interface IJournalLine {
  account: string;
  debit: number;
  credit: number;
  party_type?: 'customer' | 'supplier';
  party_id?: mongoose.Types.ObjectId;
  party_name?: string;
}

export interface IJournal extends Document {
  date: Date;
  voucher_type: VoucherType;
  voucher_no: string;
  narration: string;
  lines: IJournalLine[];
  total: number;
  reference_type: string;
  reference_id?: mongoose.Types.ObjectId;
  created_by?: mongoose.Types.ObjectId;
  created_by_name: string;
}

const LineSchema = new Schema<IJournalLine>({
  account: { type: String, required: true },
  debit: { type: Number, default: 0 },
  credit: { type: Number, default: 0 },
  party_type: { type: String, enum: ['customer', 'supplier'] },
  party_id: { type: Schema.Types.ObjectId },
  party_name: { type: String, default: '' },
}, { _id: false });

const JournalSchema = new Schema<IJournal>({
  date: { type: Date, default: Date.now },
  voucher_type: { type: String, required: true },
  voucher_no: { type: String, required: true },
  narration: { type: String, default: '' },
  lines: { type: [LineSchema], validate: (v: IJournalLine[]) => v.length >= 2 },
  total: { type: Number, default: 0 },
  reference_type: { type: String, default: 'manual' },
  reference_id: { type: Schema.Types.ObjectId },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

JournalSchema.index({ date: -1 });
JournalSchema.index({ 'lines.account': 1, date: 1 });
JournalSchema.index({ 'lines.party_id': 1 });
JournalSchema.index({ reference_type: 1, reference_id: 1 });

export default mongoose.model<IJournal>('Journal', JournalSchema);
