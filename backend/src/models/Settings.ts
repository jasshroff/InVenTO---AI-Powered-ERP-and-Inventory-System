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
  alt_phone: string;      // more mobile numbers, comma separated
  landline: string;       // e.g. 07325-254921
  hallmark_logo: string;  // e.g. the store's BIS hallmark mark (small data URL), printed on invoices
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
  repair_gst_rate: number; // GST % on repair / job-work service charges

  // Jewellery configuration
  categories: string[]; // enabled metal categories
  metal_rates: IMetalRates;
  loyalty_amount_per_point: number; // ₹ spent per loyalty point (0 disables)

  // Counter policies
  max_discount_pct_salesperson: number;
  max_discount_pct_manager: number;
  enforce_cash_limit: boolean; // Income-tax Sec 269ST: no cash receipt of ₹2 lakh or more
  allow_credit_sales: boolean; // udhaar / part payment

  // Numbering
  invoice_prefix: string;
  approval_prefix: string;
  silver_invoice_prefix: string;  // '' = "<invoice_prefix>-S"
  silver_approval_prefix: string;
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

  // Owner customisation (see utils/storeConfig.ts for shapes and defaults)
  invoice_format: any;
  billing_rules: any;
  modules: any;
  role_permissions: any;
  tag_format: any;
  appearance: any;
  message_templates: any[];
  support_preferences: any;
  consents: any;
  item_types: any[];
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
  landline: { type: String, default: '' },
  hallmark_logo: { type: String, default: '' },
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
  repair_gst_rate: { type: Number, default: 18, min: 0, max: 28 },

  categories: { type: [String], default: ['gold', 'silver', 'diamond', 'platinum'] },
  metal_rates: { type: MetalRatesSchema, default: () => ({}) },
  loyalty_amount_per_point: { type: Number, default: 1000, min: 0 },

  max_discount_pct_salesperson: { type: Number, default: 2, min: 0, max: 100 },
  max_discount_pct_manager: { type: Number, default: 5, min: 0, max: 100 },
  enforce_cash_limit: { type: Boolean, default: true },
  allow_credit_sales: { type: Boolean, default: true },

  invoice_prefix: { type: String, default: 'INV' },
  approval_prefix: { type: String, default: 'APR' },
  silver_invoice_prefix: { type: String, default: '' },
  silver_approval_prefix: { type: String, default: '' },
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

  invoice_format: { type: Schema.Types.Mixed, default: () => ({}) },
  billing_rules: { type: Schema.Types.Mixed, default: () => ({}) },
  modules: { type: Schema.Types.Mixed, default: () => ({}) },
  role_permissions: { type: Schema.Types.Mixed, default: () => ({}) },
  tag_format: { type: Schema.Types.Mixed, default: () => ({}) },
  appearance: { type: Schema.Types.Mixed, default: () => ({}) },
  message_templates: { type: Schema.Types.Mixed, default: () => [] },
  support_preferences: { type: Schema.Types.Mixed, default: () => ({}) },
  consents: { type: Schema.Types.Mixed, default: () => ({}) },
  item_types: { type: Schema.Types.Mixed, default: () => [] },
}, { timestamps: true, minimize: false });

export default mongoose.model<ISettings>('Settings', SettingsSchema);
