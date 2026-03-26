import mongoose, { Schema, Document } from 'mongoose';

export interface IAccount extends Document {
  date: Date;
  type: 'sale' | 'purchase' | 'expense' | 'receipt' | 'payment' | 'adjustment';
  category: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
  payment_mode: string;
  reference_type: 'invoice' | 'manual' | 'expense' | 'purchase';
  reference_id: mongoose.Types.ObjectId;
  customer_id: mongoose.Types.ObjectId;
  customer_name: string;
  created_by: mongoose.Types.ObjectId;
  created_by_name: string;
  notes: string;
}

const AccountSchema = new Schema<IAccount>({
  date: { type: Date, default: Date.now },
  type: { type: String, enum: ['sale', 'purchase', 'expense', 'receipt', 'payment', 'adjustment'], required: true },
  category: { type: String, default: 'general' },
  description: { type: String, required: true },
  debit: { type: Number, default: 0 },
  credit: { type: Number, default: 0 },
  balance: { type: Number, default: 0 },
  payment_mode: { type: String, default: 'cash' },
  reference_type: { type: String, enum: ['invoice', 'manual', 'expense', 'purchase'], default: 'manual' },
  reference_id: { type: Schema.Types.ObjectId },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer' },
  customer_name: { type: String, default: '' },
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
  created_by_name: { type: String, default: '' },
  notes: { type: String, default: '' },
}, { timestamps: true });

AccountSchema.index({ date: -1 });
AccountSchema.index({ type: 1 });
AccountSchema.index({ reference_id: 1 });

export default mongoose.model<IAccount>('Account', AccountSchema);
