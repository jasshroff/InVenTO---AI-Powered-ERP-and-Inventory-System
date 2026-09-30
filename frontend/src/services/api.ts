import axios from 'axios';

const getDynamicUrl = (port: string, pathPrefix: string) => {
  if (typeof window === 'undefined') return `http://localhost:${port}/api`;
  return `http://${window.location.hostname}:${port}${pathPrefix}`;
};

const API_BASE = getDynamicUrl('5001', '/api');
const AI_BASE = getDynamicUrl('8000', '/api');

const api = axios.create({
  baseURL: API_BASE,
  withCredentials: true, // Crucial for cross-origin requests
  headers: {
    'Content-Type': 'application/json',
  },
});

const ai = axios.create({ baseURL: AI_BASE });

// Attach token to every request (main API and AI service share the same login)
const attachToken = (config: any) => {
  const token = localStorage.getItem('invento_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
};
api.interceptors.request.use(attachToken);
ai.interceptors.request.use(attachToken);

// Expired/invalid session → back to login
const handleUnauthorized = (error: any) => {
  if (error.response?.status === 401 && localStorage.getItem('invento_token')) {
    localStorage.removeItem('invento_token');
    localStorage.removeItem('invento_user');
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
  }
  return Promise.reject(error);
};
api.interceptors.response.use((response) => response, handleUnauthorized);
ai.interceptors.response.use((response) => response, handleUnauthorized);

/** Human-readable message from an API error. */
export const apiError = (err: any, fallback = 'Something went wrong. Please try again.'): string => {
  if (!err?.response) return 'Cannot reach the server. Check that InVenTO is running.';
  return err.response.data?.error || err.response.data?.detail || fallback;
};

/** * API Objects 
 */

export const authAPI = {
  login: (email: string, password: string) => api.post('/auth/login', { email, password }),
  getMe: () => api.get('/auth/me'),
  register: (data: any) => api.post('/auth/register', data),
  changePassword: (current_password: string, new_password: string) => api.put('/auth/password', { current_password, new_password }),
};

export const settingsAPI = {
  getPublic: () => api.get('/settings/public'),
  get: () => api.get('/settings'),
  setup: (data: any) => api.post('/settings/setup', data),
  update: (data: any) => api.put('/settings', data),
  updateRates: (rates: any) => api.put('/settings/rates', rates),
};

export const inventoryAPI = {
  list: (params?: any) => api.get('/inventory', { params }),
  get: (id: string) => api.get(`/inventory/${id}`),
  create: (data: any) => api.post('/inventory', data),
  update: (id: string, data: any) => api.put(`/inventory/${id}`, data),
  delete: (id: string) => api.delete(`/inventory/${id}`),
  alerts: () => api.get('/inventory/alerts/active'),
  barcode: (id: string) => `${API_BASE}/inventory/${id}/barcode`,
};

export const customerAPI = {
  list: (params?: any) => api.get('/customers', { params }),
  get: (id: string) => api.get(`/customers/${id}`),
  create: (data: any) => api.post('/customers', data),
  update: (id: string, data: any) => api.put(`/customers/${id}`, data),
  delete: (id: string) => api.delete(`/customers/${id}`),
  exportExcel: () => api.get('/customers/export', { responseType: 'blob' }),
  importExcel: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/customers/import', form, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
};

export const billingAPI = {
  list: (params?: any) => api.get('/billing', { params }),
  get: (id: string) => api.get(`/billing/${id}`),
  create: (data: any) => api.post('/billing', data),
  convert: (id: string, data?: any) => api.put(`/billing/${id}/convert`, data || {}),
  returnApproval: (id: string) => api.put(`/billing/${id}/return`),
};

export const staffAPI = {
  list: () => api.get('/staff'),
  get: (id: string) => api.get(`/staff/${id}`),
  update: (id: string, data: any) => api.put(`/staff/${id}`, data),
  resetPassword: (id: string, password: string) => api.put(`/staff/${id}/password`, { password }),
  delete: (id: string) => api.delete(`/staff/${id}`),
};

export const tagAPI = {
  list: (params?: any) => api.get('/tags', { params }),
  generate: (inventory_ids: string[]) => api.post('/tags/generate', { inventory_ids }),
  markPrinted: (id: string) => api.put(`/tags/${id}/print`),
  markManyPrinted: (ids: string[]) => api.put('/tags/print', { ids }),
  delete: (id: string) => api.delete(`/tags/${id}`),
};

export const dashboardAPI = {
  stats: () => api.get('/dashboard/stats'),
  monthlySales: () => api.get('/dashboard/monthly-sales'),
};

export const accountingAPI = {
  list: (params?: any) => api.get('/accounting', { params }),
  daybook: () => api.get('/accounting/daybook'),
  cashbook: (params?: any) => api.get('/accounting/cashbook', { params }),
  pnl: (params?: any) => api.get('/accounting/pnl', { params }),
  create: (data: any) => api.post('/accounting', data),
  delete: (id: string) => api.delete(`/accounting/${id}`),
};

export const messagingAPI = {
  list: () => api.get('/messaging'),
  get: (id: string) => api.get(`/messaging/${id}`),
  segments: () => api.get('/messaging/segments/list'),
  templates: () => api.get('/messaging/templates/list'),
  create: (data: any) => api.post('/messaging', data),
};

export const aiAPI = {
  salesTrends: () => ai.get('/ai/sales-trends'),
  inventoryInsights: () => ai.get('/ai/inventory-insights'),
  revenueForecast: () => ai.get('/ai/revenue-forecast'),
  customerInsights: () => ai.get('/ai/customer-insights'),
  seasonalDemand: () => ai.get('/ai/seasonal-demand'),
  recommendations: () => ai.get('/ai/recommendations'),
};

export default api;