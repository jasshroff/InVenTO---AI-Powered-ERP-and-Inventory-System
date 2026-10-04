import mongoose, { Schema, Document } from 'mongoose';

export interface ICustomer extends Document {
  customer_code: string;
  full_name: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  gst_number: string;
  pan_number: string;
  aadhar_number: string;
  date_of_birth: string;
  anniversary: string;
  notes: string;
  total_purchases: number;
  loyalty_points: number;
  is_active: boolean;
}

const CustomerSchema = new Schema<ICustomer>({
  customer_code: { type: String, required: true, unique: true },
  full_name: { type: String, required: true },
  phone: { type: String, required: true },
  email: { type: String, default: '' },
  address: { type: String, default: '' },
  city: { type: String, default: '' },
  state: { type: String, default: '' },
  pincode: { type: String, default: '' },
  gst_number: { type: String, default: '' },
  pan_number: { type: String, default: '' },
  aadhar_number: { type: String, default: '' },
  date_of_birth: { type: String, default: '' },
  anniversary: { type: String, default: '' },
  notes: { type: String, default: '' },
  total_purchases: { type: Number, default: 0 },
  loyalty_points: { type: Number, default: 0 },
  is_active: { type: Boolean, default: true },
}, { timestamps: true });

// Removed redundant manual index for customer_code as it has unique: true
CustomerSchema.index({ phone: 1 });
CustomerSchema.index({ full_name: 'text', phone: 'text', customer_code: 'text' });

export default mongoose.model<ICustomer>('Customer', CustomerSchema);