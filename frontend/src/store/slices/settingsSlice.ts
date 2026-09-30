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
  categories: string[];
  metal_rates: MetalRates;
  loyalty_amount_per_point: number;
  invoice_prefix: string;
  approval_prefix: string;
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
}

export interface PublicSettings {
  setup_completed: boolean;
  business_type: string;
  business_name: string;
  tagline: string;
  logo: string;
  city: string;
  state: string;
}

interface SettingsState {
  public: PublicSettings | null;
  full: StoreSettings | null;
  hasUsers: boolean;
  states: Record<string, string>;
  status: 'idle' | 'loading' | 'ready' | 'error';
}

const initialState: SettingsState = {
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
    publicLoaded(state, action: PayloadAction<{ settings: PublicSettings; has_users: boolean; states: Record<string, string> }>) {
      state.public = action.payload.settings;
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
