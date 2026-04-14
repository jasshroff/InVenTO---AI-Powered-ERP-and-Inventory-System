import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

// Refined interface to match backend schema strictly
export interface InventoryItem {
  id: string;
  item_code: string;
  category: 'gold' | 'silver' | 'diamond' | 'platinum' | string;
  sub_category: string;
  item_name: string;
  huid?: string;
  purity: string;
  gross_weight: number;
  net_weight: number;
  stone_weight?: number;
  stone_value?: number;
  making_charge_type: 'per_gram' | 'fixed' | 'percentage';
  making_charge: number;
  metal_rate?: number;
  cost_price?: number;
  selling_price?: number;
  quantity: number;
  min_stock_level: number;
  location?: string;
  supplier?: string;
  is_sold: boolean;
  is_active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

interface InventoryState {
  items: InventoryItem[];
  total: number;
  loading: boolean;
  filter: string;
  error: string | null;
}

const initialState: InventoryState = {
  items: [],
  total: 0,
  loading: false,
  filter: 'all',
  error: null,
};

const inventorySlice = createSlice({
  name: 'inventory',
  initialState,
  reducers: {
    setLoading(state, action: PayloadAction<boolean>) { state.loading = action.payload; },
    setItems(state, action: PayloadAction<{ items: InventoryItem[]; total: number }>) {
      state.items = action.payload.items;
      state.total = action.payload.total;
      state.loading = false;
    },
    addItem(state, action: PayloadAction<InventoryItem>) { 
      state.items.unshift(action.payload); 
      state.total++; 
    },
    updateItem(state, action: PayloadAction<InventoryItem>) {
      const idx = state.items.findIndex(i => i.id === action.payload.id);
      if (idx !== -1) state.items[idx] = action.payload;
    },
    removeItem(state, action: PayloadAction<string>) {
      state.items = state.items.filter(i => i.id !== action.payload);
      state.total--;
    },
    setFilter(state, action: PayloadAction<string>) {
      state.filter = action.payload;
    },
    setError(state, action: PayloadAction<string | null>) {
      state.error = action.payload;
      state.loading = false;
    }
  },
});

export const { 
  setLoading, 
  setItems, 
  addItem, 
  updateItem, 
  removeItem, 
  setFilter, 
  setError 
} = inventorySlice.actions;

export default inventorySlice.reducer;