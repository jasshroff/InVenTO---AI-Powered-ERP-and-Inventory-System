import mongoose, { Schema, Document } from 'mongoose';

/**
 * Customer orders taken at the counter:
 *  - repair: customer's own piece received for repair / polish / resizing. Weight in and out
 *            are recorded; delivery raises a repair (service) tax invoice.
 *  - custom: a new piece made to order, often with an advance and a locked gold rate.
 *            When ready it is added to stock and billed as a normal sale, adjusting the advance.
 */
export const ORDER_STATUSES = ['received', 'at_karigar', 'in_progress', 'ready', 'delivered', 'cancelled'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];

export interface IOrderPayment {
  date: Date;
  mode: string;
  amount: number;
  reference: string;
  receipt_no: string;
  received_by: string;
}

export interface IOrder extends Document {
  order_no: string;
  order_type: 'repair' | 'custom';
  customer_id: mongoose.Types.ObjectId;
  customer_name: string;
  customer_phone: string;
  customer_state: string;
  customer_gst: string;

  item_description: string;
  work_description: string;
  metal: string;
  purity: string;
  pieces: number;
  gross_weight_in: number;   // repair: weight received
  gross_weight_out: number;  // repair: weight returned
  estimated_weight: number;  // custom: approx. weight of new piece
  rate_locked: number;       // custom: booked gold rate per gram (0 = today's rate at billing)
  estimated_cost: number;
  karigar_name: string;
  promised_date?: Date;
  status: OrderStatus;
  status_history: { status: string; at: Date; by: string; note: string }[];

  advances: IOrderPayment[];
  advance_total: number;
  advance_used: number;
  advance_refunded: number;

  // Repair delivery invoice
  invoice_number: string;
  service_charge: number;
  material_weight: number;
  material_rate: number;
  material_value: number;
  service_gst_rate: number;
  service_tax: number;
  material_tax: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  round_off: number;
  grand_total: number;
  delivery_payments: IOrderPayment[];
  delivered_at?: Date;
  place_of_supply: string;

  // Custom order → sale
  inventory_id?: mongoose.Types.ObjectId;
  sale_invoice_id?: mongoose.Types.ObjectId;
  sale_invoice_number: string;

  notes: string;
  created_by_name: string;
}

const PaymentSchema = {
  date: Date, mode: String, amount: Number, reference: { type: String, default: '' },
  receipt_no: { type: String, default: '' }, received_by: { type: String, default: '' }, _id: false,
};

const OrderSchema = new Schema<IOrder>({
  order_no: { type: String, required: true, unique: true },
  order_type: { type: String, enum: ['repair', 'custom'], required: true },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
  customer_name: { type: String, required: true },
  customer_phone: { type: String, default: '' },
  customer_state: { type: String, default: '' },
  customer_gst: { type: String, default: '' },

  item_description: { type: String, required: true },
  work_description: { type: String, default: '' },
  metal: { type: String, default: 'gold' },
  purity: { type: String, default: '' },
  pieces: { type: Number, default: 1 },
  gross_weight_in: { type: Number, default: 0 },
  gross_weight_out: { type: Number, default: 0 },
  estimated_weight: { type: Number, default: 0 },
  rate_locked: { type: Number, default: 0 },
  estimated_cost: { type: Number, default: 0 },
  karigar_name: { type: String, default: '' },
  promised_date: { type: Date },
  status: { type: String, enum: ORDER_STATUSES, default: 'received' },
  status_history: [{ status: String, at: Date, by: String, note: { type: String, default: '' }, _id: false }],

  advances: [PaymentSchema],
  advance_total: { type: Number, default: 0 },
  advance_used: { type: Number, default: 0 },
  advance_refunded: { type: Number, default: 0 },

  invoice_number: { type: String, default: '' },
  service_charge: { type: Number, default: 0 },
  material_weight: { type: Number, default: 0 },
  material_rate: { type: Number, default: 0 },
  material_value: { type: Number, default: 0 },
  service_gst_rate: { type: Number, default: 0 },
  service_tax: { type: Number, default: 0 },
  material_tax: { type: Number, default: 0 },
  taxable_amount: { type: Number, default: 0 },
  cgst_amount: { type: Number, default: 0 },
  sgst_amount: { type: Number, default: 0 },
  igst_amount: { type: Number, default: 0 },
  total_tax: { type: Number, default: 0 },
  round_off: { type: Number, default: 0 },
  grand_total: { type: Number, default: 0 },
  delivery_payments: [PaymentSchema],
  delivered_at: { type: Date },
  place_of_supply: { type: String, default: '' },

  inventory_id: { type: Schema.Types.ObjectId, ref: 'Inventory' },
  sale_invoice_id: { type: Schema.Types.ObjectId, ref: 'Invoice' },
  sale_invoice_number: { type: String, default: '' },

  notes: { type: String, default: '' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

OrderSchema.index({ status: 1, promised_date: 1 });
OrderSchema.index({ customer_id: 1 });

export default mongoose.model<IOrder>('Order', OrderSchema);
