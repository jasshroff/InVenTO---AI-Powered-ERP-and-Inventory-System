import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

export type LiveTopic = 'inventory' | 'billing' | 'accounts' | 'settings' | 'schemes' | 'orders' | 'audit' | 'support' | 'plugins';

export interface OnlineUser { id: string; name: string; role: string }

interface LiveState {
  versions: Record<LiveTopic, number>;
  online: OnlineUser[];
  connected: boolean;
}

const initialState: LiveState = {
  versions: { inventory: 0, billing: 0, accounts: 0, settings: 0, schemes: 0, orders: 0, audit: 0, support: 0, plugins: 0 },
  online: [],
  connected: false,
};

/** Bumped when another screen changes data, so open pages reload themselves. */
const liveSlice = createSlice({
  name: 'live',
  initialState,
  reducers: {
    bump(state, action: PayloadAction<LiveTopic[]>) {
      for (const t of action.payload) state.versions[t]++;
    },
    setOnline(state, action: PayloadAction<OnlineUser[]>) { state.online = action.payload; },
    setConnected(state, action: PayloadAction<boolean>) { state.connected = action.payload; },
  },
});

export const { bump, setOnline, setConnected } = liveSlice.actions;
export default liveSlice.reducer;
