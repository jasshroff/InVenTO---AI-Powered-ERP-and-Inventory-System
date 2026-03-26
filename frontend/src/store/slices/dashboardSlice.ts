import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

interface DashboardState {
  stats: any;
  recentActivity: any[];
  monthlySales: any[];
  loading: boolean;
}

const dashboardSlice = createSlice({
  name: 'dashboard',
  initialState: { stats: null, recentActivity: [], monthlySales: [], loading: false } as DashboardState,
  reducers: {
    setLoading(state, action: PayloadAction<boolean>) { state.loading = action.payload; },
    setDashboardData(state, action: PayloadAction<{ stats: any; recent_activity: any[] }>) {
      state.stats = action.payload.stats;
      state.recentActivity = action.payload.recent_activity;
      state.loading = false;
    },
    setMonthlySales(state, action: PayloadAction<any[]>) { state.monthlySales = action.payload; },
  },
});

export const { setLoading, setDashboardData, setMonthlySales } = dashboardSlice.actions;
export default dashboardSlice.reducer;
