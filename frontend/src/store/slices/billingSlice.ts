import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

interface BillingState {
  invoices: any[];
  loading: boolean;
}

const billingSlice = createSlice({
  name: 'billing',
  initialState: { invoices: [], loading: false } as BillingState,
  reducers: {
    setLoading(state, action: PayloadAction<boolean>) { state.loading = action.payload; },
    setInvoices(state, action: PayloadAction<any[]>) { state.invoices = action.payload; state.loading = false; },
    addInvoice(state, action: PayloadAction<any>) { state.invoices.unshift(action.payload); },
  },
});

export const { setLoading, setInvoices, addInvoice } = billingSlice.actions;
export default billingSlice.reducer;
