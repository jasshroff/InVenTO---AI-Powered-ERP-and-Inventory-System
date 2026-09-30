import mongoose, { Schema, Document } from 'mongoose';

/**
 * Gold savings schemes. Two kinds are common in Indian jewellery retail:
 *  - amount:  fixed monthly instalment; at maturity the store adds a bonus
 *             (e.g. "pay 11, we pay the 12th") and the total is redeemed on jewellery.
 *  - weight:  each instalment buys gold grams at that day's 22K rate; at maturity the
 *             accumulated grams are redeemed at the current rate (protection against price rise).
 * Schemes are capped at 12 months so they are not treated as public deposits.
 */
export interface ISchemePlan extends Document {
  name: string;
  scheme_type: 'amount' | 'weight';
  installment_amount: number;
  duration_months: number;
  bonus_type: 'installments' | 'percent' | 'none';
  bonus_value: number;
  description: string;
  is_active: boolean;
}

const SchemePlanSchema = new Schema<ISchemePlan>({
  name: { type: String, required: true, trim: true },
  scheme_type: { type: String, enum: ['amount', 'weight'], default: 'amount' },
  installment_amount: { type: Number, required: true, min: 100 },
  duration_months: { type: Number, required: true, min: 1, max: 12 },
  bonus_type: { type: String, enum: ['installments', 'percent', 'none'], default: 'installments' },
  bonus_value: { type: Number, default: 1, min: 0 },
  description: { type: String, default: '' },
  is_active: { type: Boolean, default: true },
}, { timestamps: true });

export const SchemePlan = mongoose.model<ISchemePlan>('SchemePlan', SchemePlanSchema);

export interface ISchemeInstallment {
  number: number;
  date: Date;
  amount: number;
  mode: string;
  reference: string;
  gold_rate: number;   // 22K rate on the day (weight schemes)
  grams: number;       // grams credited (weight schemes)
  receipt_no: string;
  received_by: string;
}

export interface ISchemeEnrollment extends Document {
  enrollment_no: string;
  plan_id: mongoose.Types.ObjectId;
  plan_name: string;
  scheme_type: 'amount' | 'weight';
  installment_amount: number;
  duration_months: number;
  bonus_type: string;
  bonus_value: number;
  customer_id: mongoose.Types.ObjectId;
  customer_name: string;
  customer_phone: string;
  nominee: string;
  start_date: Date;
  maturity_date: Date;
  installments: ISchemeInstallment[];
  total_paid: number;
  total_grams: number;
  status: 'active' | 'matured' | 'redeemed' | 'closed';
  redeemed_invoice_id?: mongoose.Types.ObjectId;
  redeemed_invoice_number: string;
  redeemed_value: number;
  redeemed_at?: Date;
  closed_at?: Date;
  close_reason: string;
  created_by_name: string;
}

const SchemeEnrollmentSchema = new Schema<ISchemeEnrollment>({
  enrollment_no: { type: String, required: true, unique: true },
  plan_id: { type: Schema.Types.ObjectId, ref: 'SchemePlan', required: true },
  plan_name: { type: String, required: true },
  scheme_type: { type: String, enum: ['amount', 'weight'], required: true },
  installment_amount: { type: Number, required: true },
  duration_months: { type: Number, required: true },
  bonus_type: { type: String, default: 'none' },
  bonus_value: { type: Number, default: 0 },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
  customer_name: { type: String, required: true },
  customer_phone: { type: String, default: '' },
  nominee: { type: String, default: '' },
  start_date: { type: Date, default: Date.now },
  maturity_date: { type: Date, required: true },
  installments: [{
    number: Number, date: Date, amount: Number, mode: String, reference: { type: String, default: '' },
    gold_rate: { type: Number, default: 0 }, grams: { type: Number, default: 0 },
    receipt_no: String, received_by: String, _id: false,
  }],
  total_paid: { type: Number, default: 0 },
  total_grams: { type: Number, default: 0 },
  status: { type: String, enum: ['active', 'matured', 'redeemed', 'closed'], default: 'active' },
  redeemed_invoice_id: { type: Schema.Types.ObjectId, ref: 'Invoice' },
  redeemed_invoice_number: { type: String, default: '' },
  redeemed_value: { type: Number, default: 0 },
  redeemed_at: { type: Date },
  closed_at: { type: Date },
  close_reason: { type: String, default: '' },
  created_by_name: { type: String, default: '' },
}, { timestamps: true });

SchemeEnrollmentSchema.index({ customer_id: 1, status: 1 });
SchemeEnrollmentSchema.index({ status: 1 });

export const SchemeEnrollment = mongoose.model<ISchemeEnrollment>('SchemeEnrollment', SchemeEnrollmentSchema);
