import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

export interface MetalRates {
  gold_24k: number;
  gold_22k: number;
  gold_18k: number;
  gold_14k: number;
  silver: number;
  platinum: number;
  updated_at?: string;
}

export interface StoreSettings {
  setup_completed: boolean;
  business_type: 'jewellery';
  business_name: string;
  legal_name: string;
  tagline: string;
  logo: string;
  owner_name: string;
  phone: string;
  alt_phone: string;
  landline: string;
  hallmark_logo: string;
  email: string;
  website: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  state_code: string;
  pincode: string;
  gstin: string;
  pan: string;
  bis_license: string;
  gst_rate: number;
  repair_gst_rate: number;
  categories: string[];
  metal_rates: MetalRates;
  loyalty_amount_per_point: number;
  max_discount_pct_salesperson: number;
  max_discount_pct_manager: number;
  enforce_cash_limit: boolean;
  allow_credit_sales: boolean;
  invoice_prefix: string;
  approval_prefix: string;
  silver_invoice_prefix: string;
  silver_approval_prefix: string;
  item_code_prefix: string;
  customer_code_prefix: string;
  tag_prefix: string;
  bank_name: string;
  bank_account_name: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_branch: string;
  upi_id: string;
  invoice_terms: string[];
  jurisdiction: string;
  invoice_footer: string;

  // Owner customisation (resolved over defaults by the server)
  invoice_format: InvoiceFormat;
  billing_rules: BillingRules;
  modules: Modules;
  role_permissions: { manager: string[]; salesperson: string[] };
  tag_format: TagFormat;
  appearance: Appearance;
  message_templates: { id: string; name: string; body: string }[];
  permission_catalog: { id: string; label: string; group: string }[];
  message_template_defaults: { id: string; name: string; body: string }[];
}

export interface InvoiceFormat {
  template: 'classic' | 'modern' | 'minimal' | 'thermal';
  paper: 'A4' | 'A5' | 'thermal80';
  accent_color: string;
  font: 'serif' | 'sans';
  header_align: 'left' | 'center' | 'logo-left';
  paper_color: string;
  making_style: 'percent' | 'per_gram';
  header_note: string;
  title_sale: string;
  title_approval: string;
  weight_decimals: number;
  copies: number;
  copy_labels: string[];
  signature_label: string;
  customer_signature_label: string;
  declaration: string;
  columns: Record<string, boolean>;
  show: Record<string, boolean>;
}

export interface BillingRules {
  round_off: 'none' | 'rupee' | 'ten';
  cash_limit: number;
  pan_threshold: number;
  require_huid: boolean;
  payment_modes: string[];
  default_old_gold_purity: number;
  default_old_gold_deduction: number;
  walk_in_limit: number;
  separate_metal_bills: boolean;
}

export interface Modules {
  schemes: boolean; orders: boolean; purchases: boolean; tags: boolean; audit: boolean; messaging: boolean;
  reports: boolean; analytics: boolean; assistant: boolean; loyalty: boolean;
}

export interface TagFormat {
  size: 'small' | 'standard' | 'large';
  per_row: number;
  brand: 'initials' | 'name' | 'logo';
  fields: Record<string, boolean>;
  footer: string;
}

export interface Appearance { palette: string; compact: boolean }

export interface PublicSettings {
  setup_completed: boolean;
  business_type: string;
  business_name: string;
  tagline: string;
  logo: string;
  city: string;
  state: string;
  appearance?: Appearance;
}

/** Set when InvyoX has suspended the store or its licence lease ran out (only sign-in and Support work). */
export interface Suspension { suspended: boolean; reason: string | null; message: string }

interface SettingsState {
  suspension: Suspension | null;
  softwareId: string;   // e.g. IX48213, issued by InvyoX
  public: PublicSettings | null;
  full: StoreSettings | null;
  hasUsers: boolean;
  states: Record<string, string>;
  status: 'idle' | 'loading' | 'ready' | 'error';
}

const initialState: SettingsState = {
  suspension: null,
  softwareId: '',
  public: null,
  full: null,
  hasUsers: true,
  states: {},
  status: 'idle',
};

const settingsSlice = createSlice({
  name: 'settings',
  initialState,
  reducers: {
    publicLoading(state) {
      if (state.status !== 'ready') state.status = 'loading';
    },
    publicLoaded(state, action: PayloadAction<{ settings: PublicSettings; has_users: boolean; states: Record<string, string>; suspension?: Suspension; software_id?: string }>) {
      state.public = action.payload.settings;
      state.suspension = action.payload.suspension?.suspended ? action.payload.suspension : null;
      state.softwareId = action.payload.software_id || '';
      state.hasUsers = action.payload.has_users;
      state.states = action.payload.states;
      state.status = 'ready';
    },
    publicFailed(state) {
      state.status = 'error';
    },
    fullLoaded(state, action: PayloadAction<StoreSettings>) {
      state.full = action.payload;
      state.public = {
        setup_completed: action.payload.setup_completed,
        business_type: action.payload.business_type,
        business_name: action.payload.business_name,
        tagline: action.payload.tagline,
        logo: action.payload.logo,
        city: action.payload.city,
        state: action.payload.state,
        appearance: action.payload.appearance,
      };
      if (action.payload.setup_completed) state.hasUsers = true;
    },
    ratesUpdated(state, action: PayloadAction<MetalRates>) {
      if (state.full) state.full.metal_rates = action.payload;
    },
  },
});

export const { publicLoading, publicLoaded, publicFailed, fullLoaded, ratesUpdated } = settingsSlice.actions;
export default settingsSlice.reducer;
