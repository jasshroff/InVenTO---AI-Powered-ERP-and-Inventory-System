import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

interface CustomerState {
  customers: any[];
  loading: boolean;
}

const customerSlice = createSlice({
  name: 'customers',
  initialState: { customers: [], loading: false } as CustomerState,
  reducers: {
    setLoading(state, action: PayloadAction<boolean>) { state.loading = action.payload; },
    setCustomers(state, action: PayloadAction<any[]>) { state.customers = action.payload; state.loading = false; },
    addCustomer(state, action: PayloadAction<any>) { state.customers.unshift(action.payload); },
    updateCustomer(state, action: PayloadAction<any>) {
      const idx = state.customers.findIndex(c => c.id === action.payload.id);
      if (idx !== -1) state.customers[idx] = action.payload;
    },
    removeCustomer(state, action: PayloadAction<string>) { state.customers = state.customers.filter(c => c.id !== action.payload); },
  },
});

export const { setLoading, setCustomers, addCustomer, updateCustomer, removeCustomer } = customerSlice.actions;
export default customerSlice.reducer;
