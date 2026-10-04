import mongoose, { Schema, Document } from 'mongoose';

// ---------------------------------------------------------------------------
// Suppliers (bullion dealers, wholesalers, karigars)
// ---------------------------------------------------------------------------
export interface ISupplier extends Document {
  name: string;
  contact_person: string;
  phone: string;
  email: string;
  gstin: string;
  state: string;
  address: string;
  is_active: boolean;
}

const SupplierSchema = new Schema<ISupplier>({
  name: { type: String, required: true, trim: true },
  contact_person: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  gstin: { type: String, default: '' },
  state: { type: String, default: '' },
  address: { type: String, default: '' },
  is_active: { type: Boolean, default: true },
}, { timestamps: true });

export const Supplier = mongoose.model<ISupplier>('Supplier', SupplierSchema);

// ---------------------------------------------------------------------------
// Supplier purchase bills (with GST input credit)
// ---------------------------------------------------------------------------
export interface IPurchaseLine {
  description: string;
  metal: string;
  purity: string;
  weight: number;
  pieces: number;
  hsn: string;
  amount: number; // taxable value
}

export interface IPurchasePayment {
  date: Date;
  mode: string;
  amount: number;
  reference: string;
}

export interface IPurchase extends Document {
  voucher_no: string;
  supplier_id: mongoose.Types.ObjectId;
  supplier_name: string;
  supplier_gstin: string;
  bill_no: string;
  bill_date: Date;
  lines: IPurchaseLine[];
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  total: number;
  paid: number;
  balance_due: number;
  payments: IPurchasePayment[];
  notes: string;
  created_by: mongoose.Types.ObjectId;
  created_by_name: string;
}

const PurchaseSchema = new Schema<IPurchase>({
  voucher_no: { type: String, required: true, unique: true },
  supplier_id: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
  supplier_name: { type: String, required: true },
  supplier_gstin: { type: String, default: '' },
  bill_no: { type: String, default: '' },
  bill_date: { type: Date, default: Date.now },
  lines: [{
    description: String, metal: String, purity: String,
    weight: { type: Number, default: 0 }, pieces: { type: Number, default: 0 },
    hsn: { type: String, default: '7113' }, amount: { type: Number, default: 0 },
    _id: false,
  }],
  taxable_amount: { type: Number, default: 0 },
  cgst_amount: { type: Number, default: 0 },
  sgst_amount: { type: Number, default: 0 },
  igst_amount: { type: Number, default: 0 },
  total_tax: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  paid: { type: Number, default: 0 },
  balance_due: { type: Number, default: 0 },
  payments: [{ date: Date, mode: String, amount: Number, reference: String, _id: false }],
  notes: { type: String, default: '' },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

PurchaseSchema.index({ bill_date: -1 });
PurchaseSchema.index({ supplier_id: 1 });

export const Purchase = mongoose.model<IPurchase>('Purchase', PurchaseSchema);

// ---------------------------------------------------------------------------
// Old gold / silver received from customers (exchange against a bill or bought for cash)
// ---------------------------------------------------------------------------
export interface IOldMetal extends Document {
  voucher_no: string;
  date: Date;
  source: 'exchange' | 'purchase';
  invoice_id?: mongoose.Types.ObjectId;
  invoice_number: string;
  customer_id?: mongoose.Types.ObjectId;
  customer_name: string;
  customer_phone: string;
  metal: 'gold' | 'silver';
  description: string;
  gross_weight: number;
  purity_pct: number;   // tested fineness (touch), e.g. 91.6 for 22K
  deduction_pct: number; // melting / testing loss
  fine_weight: number;
  rate: number;          // per gram of fine (24K / 999) metal
  amount: number;
  payment_mode: string;
  status: 'in_stock' | 'melted' | 'sent_to_refinery';
  created_by: mongoose.Types.ObjectId;
  created_by_name: string;
}

const OldMetalSchema = new Schema<IOldMetal>({
  voucher_no: { type: String, required: true },
  date: { type: Date, default: Date.now },
  source: { type: String, enum: ['exchange', 'purchase'], required: true },
  invoice_id: { type: Schema.Types.ObjectId, ref: 'Invoice' },
  invoice_number: { type: String, default: '' },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer' },
  customer_name: { type: String, default: '' },
  customer_phone: { type: String, default: '' },
  metal: { type: String, enum: ['gold', 'silver'], required: true },
  description: { type: String, default: '' },
  gross_weight: { type: Number, required: true },
  purity_pct: { type: Number, required: true },
  deduction_pct: { type: Number, default: 0 },
  fine_weight: { type: Number, required: true },
  rate: { type: Number, required: true },
  amount: { type: Number, required: true },
  payment_mode: { type: String, default: 'cash' },
  status: { type: String, enum: ['in_stock', 'melted', 'sent_to_refinery'], default: 'in_stock' },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

OldMetalSchema.index({ date: -1 });
OldMetalSchema.index({ status: 1, metal: 1 });

export const OldMetal = mongoose.model<IOldMetal>('OldMetal', OldMetalSchema);
