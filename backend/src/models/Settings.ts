import mongoose, { Schema, Document } from 'mongoose';

export type BusinessType = 'jewellery';

export interface IMetalRates {
  gold_24k: number;
  gold_22k: number;
  gold_18k: number;
  gold_14k: number;
  silver: number;
  platinum: number;
  updated_at?: Date;
}

export interface ISettings extends Document {
  key: string;
  setup_completed: boolean;
  business_type: BusinessType;

  // Identity
  business_name: string;
  legal_name: string;
  tagline: string;
  logo: string; // small data URL
  owner_name: string;

  // Contact
  phone: string;
  alt_phone: string;
  email: string;
  website: string;

  // Address
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  state_code: string; // GST state code, e.g. "24" for Gujarat
  pincode: string;

  // Tax & compliance
  gstin: string;
  pan: string;
  bis_license: string; // BIS hallmarking registration
  gst_rate: number;    // total GST % on jewellery (3% in India)

  // Jewellery configuration
  categories: string[]; // enabled metal categories
  metal_rates: IMetalRates;
  loyalty_amount_per_point: number; // ₹ spent per loyalty point (0 disables)

  // Numbering
  invoice_prefix: string;
  approval_prefix: string;
  item_code_prefix: string;
  customer_code_prefix: string;
  tag_prefix: string;

  // Banking
  bank_name: string;
  bank_account_name: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_branch: string;
  upi_id: string;

  // Invoice text
  invoice_terms: string[];
  jurisdiction: string;
  invoice_footer: string;
}

const MetalRatesSchema = new Schema<IMetalRates>({
  gold_24k: { type: Number, default: 0, min: 0 },
  gold_22k: { type: Number, default: 0, min: 0 },
  gold_18k: { type: Number, default: 0, min: 0 },
  gold_14k: { type: Number, default: 0, min: 0 },
  silver: { type: Number, default: 0, min: 0 },
  platinum: { type: Number, default: 0, min: 0 },
  updated_at: { type: Date },
}, { _id: false });

const SettingsSchema = new Schema<ISettings>({
  key: { type: String, required: true, unique: true, default: 'store' },
  setup_completed: { type: Boolean, default: false },
  business_type: { type: String, enum: ['jewellery'], default: 'jewellery' },

  business_name: { type: String, default: '' },
  legal_name: { type: String, default: '' },
  tagline: { type: String, default: '' },
  logo: { type: String, default: '' },
  owner_name: { type: String, default: '' },

  phone: { type: String, default: '' },
  alt_phone: { type: String, default: '' },
  email: { type: String, default: '' },
  website: { type: String, default: '' },

  address_line1: { type: String, default: '' },
  address_line2: { type: String, default: '' },
  city: { type: String, default: '' },
  state: { type: String, default: '' },
  state_code: { type: String, default: '' },
  pincode: { type: String, default: '' },

  gstin: { type: String, default: '' },
  pan: { type: String, default: '' },
  bis_license: { type: String, default: '' },
  gst_rate: { type: Number, default: 3, min: 0, max: 28 },

  categories: { type: [String], default: ['gold', 'silver', 'diamond', 'platinum'] },
  metal_rates: { type: MetalRatesSchema, default: () => ({}) },
  loyalty_amount_per_point: { type: Number, default: 1000, min: 0 },

  invoice_prefix: { type: String, default: 'INV' },
  approval_prefix: { type: String, default: 'APR' },
  item_code_prefix: { type: String, default: 'IT' },
  customer_code_prefix: { type: String, default: 'CUST' },
  tag_prefix: { type: String, default: 'TAG' },

  bank_name: { type: String, default: '' },
  bank_account_name: { type: String, default: '' },
  bank_account_number: { type: String, default: '' },
  bank_ifsc: { type: String, default: '' },
  bank_branch: { type: String, default: '' },
  upi_id: { type: String, default: '' },

  invoice_terms: { type: [String], default: [] },
  jurisdiction: { type: String, default: '' },
  invoice_footer: { type: String, default: '' },
}, { timestamps: true });

export default mongoose.model<ISettings>('Settings', SettingsSchema);
