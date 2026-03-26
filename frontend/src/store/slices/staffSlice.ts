import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

interface StaffState {
  staff: any[];
  loading: boolean;
}

const staffSlice = createSlice({
  name: 'staff',
  initialState: { staff: [], loading: false } as StaffState,
  reducers: {
    setLoading(state, action: PayloadAction<boolean>) { state.loading = action.payload; },
    setStaff(state, action: PayloadAction<any[]>) { state.staff = action.payload; state.loading = false; },
    updateStaffMember(state, action: PayloadAction<any>) {
      const idx = state.staff.findIndex(s => s.id === action.payload.id);
      if (idx !== -1) state.staff[idx] = action.payload;
    },
  },
});

export const { setLoading, setStaff, updateStaffMember } = staffSlice.actions;
export default staffSlice.reducer;
