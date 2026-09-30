import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
// Use 'import type' specifically for types to fix the Vite SyntaxError
import type { TypedUseSelectorHook } from 'react-redux';

import authReducer from './slices/authSlice';
import inventoryReducer from './slices/inventorySlice';
import customerReducer from './slices/customerSlice';
import billingReducer from './slices/billingSlice';
import staffReducer from './slices/staffSlice';
import dashboardReducer from './slices/dashboardSlice';
import settingsReducer from './slices/settingsSlice';
import liveReducer from './slices/liveSlice';

export const store = configureStore({
  reducer: {
    auth: authReducer,
    inventory: inventoryReducer,
    customers: customerReducer,
    billing: billingReducer,
    staff: staffReducer,
    dashboard: dashboardReducer,
    settings: settingsReducer,
    live: liveReducer,
  },
  // Middleware config to prevent errors with non-serializable data (like Dates or large arrays)
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: false,
    }),
});

// Infer the `RootState` and `AppDispatch` types from the store itself
export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

/**
 * Custom hooks for use throughout the app.
 * Using these instead of plain useDispatch/useSelector ensures type safety 
 * for your global state and thunk actions.
 */
export const useAppDispatch = () => useDispatch<AppDispatch>();
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;