import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

interface User {
  id: string;
  employee_id: string;
  full_name: string;
  email: string;
  role: string;
  avatar_url?: string;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  loading: boolean;
  error: string | null;
}

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const token = read('invento_token');
const storedUser = (() => { try { return JSON.parse(read('invento_user') || 'null'); } catch { return null; } })();

const initialState: AuthState = {
  user: storedUser,
  token: token,
  isAuthenticated: !!token,
  loading: false,
  error: null,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    // RESTORED: Matches the dispatch calls in Login.tsx
    loginStart: (state) => {
      state.loading = true;
      state.error = null;
    },
    loginSuccess: (state, action: PayloadAction<{ user: User; token: string }>) => {
      const { user, token } = action.payload;
      state.user = user;
      state.token = token;
      state.isAuthenticated = true;
      state.loading = false;
      state.error = null;
      localStorage.setItem('invento_token', token);
      localStorage.setItem('invento_user', JSON.stringify(user));
    },
    loginFailure: (state, action: PayloadAction<string | undefined>) => {
      state.loading = false;
      state.error = action.payload || 'Login failed';
    },
    logout: (state) => {
      state.user = null;
      state.token = null;
      state.isAuthenticated = false;
      state.error = null;
      localStorage.removeItem('invento_token');
      localStorage.removeItem('invento_user');
    },
    /** New session token after a password change (older tokens stop working). */
    setToken: (state, action: PayloadAction<string>) => {
      state.token = action.payload;
      localStorage.setItem('invento_token', action.payload);
    },
    updateUser: (state, action: PayloadAction<User>) => {
      state.user = action.payload;
      localStorage.setItem('invento_user', JSON.stringify(action.payload));
    },
  },
});

export const { 
  loginStart, 
  loginSuccess, 
  loginFailure, 
  logout,
  setToken,
  updateUser,
} = authSlice.actions;

export default authSlice.reducer;