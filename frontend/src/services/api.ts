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

console.log("🚀 API Base URL:", API_BASE);

// Attach token to every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('invento_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Handle 401
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('invento_token');
      localStorage.removeItem('invento_user');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

/** * API Objects 
 */

export const authAPI = {
  login: (email: string, password: string) => api.post('/auth/login', { email, password }),
  getMe: () => api.get('/auth/me'),
  register: (data: any) => api.post('/auth/register', data),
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

// Fixed AI API to use the logic-processed AI_BASE
export const aiAPI = {
  salesTrends: () => axios.get(`${AI_BASE}/ai/sales-trends`),
  inventoryInsights: () => axios.get(`${AI_BASE}/ai/inventory-insights`),
  revenueForecast: () => axios.get(`${AI_BASE}/ai/revenue-forecast`),
  customerInsights: () => axios.get(`${AI_BASE}/ai/customer-insights`),
  seasonalDemand: () => axios.get(`${AI_BASE}/ai/seasonal-demand`),
  recommendations: () => axios.get(`${AI_BASE}/ai/recommendations`),
};

export default api;