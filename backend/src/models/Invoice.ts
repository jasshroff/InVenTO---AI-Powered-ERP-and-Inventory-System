import mongoose, { Schema, Document } from 'mongoose';

export interface IInvoiceItem {
  inventory_id: mongoose.Types.ObjectId;
  item_code: string;
  item_name: string;
  category: string;
  sub_category: string;
  huid: string;
  purity: string;
  gross_weight: number;
  net_weight: number;
  stone_weight: number;
  stone_value: number;
  metal_rate: number;
  metal_value: number;
  making_charge_pct: number;
  making_charge: number;
  cost_price: number;
  selling_price: number;
  item_total: number;
}

export interface IInvoice extends Document {
  invoice_number: string;
  invoice_date: Date;
  billing_type: 'sale' | 'approval';
  customer_id: mongoose.Types.ObjectId;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  customer_city: string;
  customer_state: string;
  customer_pincode: string;
  customer_gst: string;
  items: IInvoiceItem[];
  gold_subtotal: number;
  silver_subtotal: number;
  subtotal: number;
  discount: number;
  taxable_amount: number;
  cgst_rate: number;
  cgst_amount: number;
  sgst_rate: number;
  sgst_amount: number;
  igst_rate: number;
  igst_amount: number;
  place_of_supply: string;
  total_tax: number;
  round_off: number;
  grand_total: number;
  amount_paid: number;
  payment_mode: 'cash' | 'card' | 'upi' | 'bank_transfer' | 'cheque' | 'mixed';
  payment_status: 'paid' | 'partial' | 'unpaid' | 'approval';
  approval_status: 'pending' | 'approved' | 'returned' | 'converted';
  approval_date: Date;
  approval_return_date: Date;
  created_by: mongoose.Types.ObjectId;
  created_by_name: string;
  notes: string;
}

const InvoiceItemSchema = new Schema<IInvoiceItem>({
  inventory_id: { type: Schema.Types.ObjectId, ref: 'Inventory' },
  item_code: String,
  item_name: String,
  category: String,
  sub_category: String,
  huid: String,
  purity: String,
  gross_weight: Number,
  net_weight: Number,
  stone_weight: { type: Number, default: 0 },
  stone_value: { type: Number, default: 0 },
  metal_rate: Number,
  metal_value: Number,
  making_charge_pct: { type: Number, default: 0 },
  making_charge: Number,
  cost_price: { type: Number, default: 0 },
  selling_price: { type: Number, default: 0 },
  item_total: Number,
}, { _id: false });

const InvoiceSchema = new Schema<IInvoice>({
  invoice_number: { type: String, required: true, unique: true },
  invoice_date: { type: Date, default: Date.now },
  billing_type: { type: String, enum: ['sale', 'approval'], default: 'sale' },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer' },
  customer_name: { type: String, default: 'Walk-in Customer' },
  customer_phone: { type: String, default: '' },
  customer_address: { type: String, default: '' },
  customer_city: { type: String, default: '' },
  customer_state: { type: String, default: '' },
  customer_pincode: { type: String, default: '' },
  customer_gst: { type: String, default: '' },
  items: [InvoiceItemSchema],
  gold_subtotal: { type: Number, default: 0 },
  silver_subtotal: { type: Number, default: 0 },
  subtotal: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  taxable_amount: { type: Number, default: 0 },
  cgst_rate: { type: Number, default: 1.5 },
  cgst_amount: { type: Number, default: 0 },
  sgst_rate: { type: Number, default: 1.5 },
  sgst_amount: { type: Number, default: 0 },
  igst_rate: { type: Number, default: 0 },
  igst_amount: { type: Number, default: 0 },
  place_of_supply: { type: String, default: '' },
  total_tax: { type: Number, default: 0 },
  round_off: { type: Number, default: 0 },
  grand_total: { type: Number, default: 0 },
  amount_paid: { type: Number, default: 0 },
  payment_mode: { type: String, enum: ['cash', 'card', 'upi', 'bank_transfer', 'cheque', 'mixed'], default: 'cash' },
  payment_status: { type: String, enum: ['paid', 'partial', 'unpaid', 'approval'], default: 'paid' },
  approval_status: { type: String, enum: ['pending', 'approved', 'returned', 'converted'], default: 'pending' },
  approval_date: { type: Date },
  approval_return_date: { type: Date },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
  notes: { type: String, default: '' },
}, { timestamps: true });

InvoiceSchema.index({ customer_id: 1 });
InvoiceSchema.index({ createdAt: -1 });
InvoiceSchema.index({ billing_type: 1 });
InvoiceSchema.index({ invoice_date: -1 });
InvoiceSchema.index({ payment_status: 1 });

export default mongoose.model<IInvoice>('Invoice', InvoiceSchema);