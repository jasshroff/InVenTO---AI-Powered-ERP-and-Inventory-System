import axios from 'axios';

// Same-origin: the web server (nginx in Docker, Vite in development) forwards /api to the
// backend and /api/ai to the AI service, so every device on the shop network can use the app.
const API_BASE = import.meta.env.VITE_API_BASE || '/api';
const AI_BASE = import.meta.env.VITE_AI_BASE || '/api';

const api = axios.create({
  baseURL: API_BASE,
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

// Expired/invalid session → back to login. Store suspended by InvyoX (423) → the app shows why.
const handleUnauthorized = (error: any) => {
  if (error.response?.status === 423) window.dispatchEvent(new Event('invento:suspended'));
  const isSessionCheck = error.config?.url === '/auth/me';
  if (error.response?.status === 401 && localStorage.getItem('invento_token') && !isSessionCheck) {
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
  /** Lock screen: check in with InvyoX now (e.g. after a re-enable). */
  recheck: () => api.post('/settings/public/recheck'),
  get: () => api.get('/settings'),
  setup: (data: any) => api.post('/settings/setup', data),
  /** First setup step: claim the Software ID InvyoX issued for this store. */
  claimSoftwareId: (software_id: string, pin: string) => api.post('/settings/setup/software-id', { software_id, pin }),
  update: (data: any) => api.put('/settings', data),
  updateRates: (rates: any) => api.put('/settings/rates', rates),
};

export const inventoryAPI = {
  list: (params?: any) => api.get('/inventory', { params }),
  get: (id: string) => api.get(`/inventory/${id}`),
  /** What a scanned barcode / item code / HUID / tag number is, and whether it can be sold. */
  lookup: (code: string) => api.get('/inventory/lookup', { params: { code } }),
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
  receivePayment: (id: string, data: { mode: string; amount: number; reference?: string }) => api.post(`/billing/${id}/payments`, data),
  cancel: (id: string, data: { reason: string; refund_mode: string }) => api.put(`/billing/${id}/cancel`, data),
};

export const purchasesAPI = {
  suppliers: (params?: any) => api.get('/purchases/suppliers', { params }),
  createSupplier: (data: any) => api.post('/purchases/suppliers', data),
  updateSupplier: (id: string, data: any) => api.put(`/purchases/suppliers/${id}`, data),
  bills: (params?: any) => api.get('/purchases/bills', { params }),
  createBill: (data: any) => api.post('/purchases/bills', data),
  payBill: (id: string, data: any) => api.post(`/purchases/bills/${id}/payments`, data),
  oldMetal: (params?: any) => api.get('/purchases/old-metal', { params }),
  buyOldMetal: (data: any) => api.post('/purchases/old-metal', data),
  setOldMetalStatus: (id: string, status: string) => api.put(`/purchases/old-metal/${id}/status`, { status }),
};

export const schemesAPI = {
  plans: () => api.get('/schemes/plans'),
  createPlan: (data: any) => api.post('/schemes/plans', data),
  updatePlan: (id: string, data: any) => api.put(`/schemes/plans/${id}`, data),
  enrollments: (params?: any) => api.get('/schemes/enrollments', { params }),
  enrollment: (id: string) => api.get(`/schemes/enrollments/${id}`),
  enroll: (data: any) => api.post('/schemes/enrollments', data),
  payInstallment: (id: string, data: any) => api.post(`/schemes/enrollments/${id}/installments`, data),
  close: (id: string, data: any) => api.post(`/schemes/enrollments/${id}/close`, data),
};

export const ordersAPI = {
  list: (params?: any) => api.get('/orders', { params }),
  get: (id: string) => api.get(`/orders/${id}`),
  create: (data: any) => api.post('/orders', data),
  advance: (id: string, data: any) => api.post(`/orders/${id}/advance`, data),
  setStatus: (id: string, data: any) => api.put(`/orders/${id}/status`, data),
  deliver: (id: string, data: any) => api.post(`/orders/${id}/deliver`, data),
  cancel: (id: string, data: any) => api.post(`/orders/${id}/cancel`, data),
  toStock: (id: string, data: any) => api.post(`/orders/${id}/stock`, data),
};

export const assistantAPI = {
  status: () => api.get('/assistant/status'),
  query: (data: { text: string; last_intent?: any; force_intent?: string }) => api.post('/assistant/query', data),
  feedback: (data: { text: string; intent: string; predicted?: string }) => api.post('/assistant/feedback', data),
};

export const reportsAPI = {
  salesRegister: (params?: any) => api.get('/reports/sales-register', { params }),
  salesRegisterCsv: (params?: any) => api.get('/reports/sales-register', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  stockValuation: () => api.get('/reports/stock-valuation'),
  staffPerformance: (params?: any) => api.get('/reports/staff-performance', { params }),
  customerStatement: (id: string) => api.get(`/reports/customer-statement/${id}`),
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
  meta: () => api.get('/accounting/meta'),
  position: () => api.get('/accounting/position'),
  daybook: (date?: string) => api.get('/accounting/daybook', { params: { date } }),
  ledger: (account: string, params?: any) => api.get(`/accounting/ledger/${account}`, { params }),
  trialBalance: (params?: any) => api.get('/accounting/trial-balance', { params }),
  pnl: (params?: any) => api.get('/accounting/pnl', { params }),
  outstanding: () => api.get('/accounting/outstanding'),
  vouchers: (params?: any) => api.get('/accounting/vouchers', { params }),
  expense: (data: any) => api.post('/accounting/expense', data),
  contra: (data: any) => api.post('/accounting/contra', data),
  capital: (data: any) => api.post('/accounting/capital', data),
  deleteVoucher: (id: string) => api.delete(`/accounting/vouchers/${id}`),
  gstr1: (month: string) => api.get('/accounting/gst/gstr1', { params: { month } }),
  gstr3b: (month: string) => api.get('/accounting/gst/gstr3b', { params: { month } }),
  gstr1Csv: (month: string, section: string) => api.get('/accounting/gst/gstr1.csv', { params: { month, section }, responseType: 'blob' }),
};

/** Save a blob response as a file download. */
export const auditAPI = {
  list: () => api.get('/audits'),
  start: (data: { name?: string; category?: string; location?: string }) => api.post('/audits', data),
  get: (id: string) => api.get(`/audits/${id}`),
  scan: (id: string, code: string) => api.post(`/audits/${id}/scan`, { code }),
  undo: (id: string, scanId: string) => api.delete(`/audits/${id}/scans/${scanId}`),
  complete: (id: string, notes: string) => api.post(`/audits/${id}/complete`, { notes }),
  cancel: (id: string) => api.post(`/audits/${id}/cancel`),
  exportCsv: (id: string) => api.get(`/audits/${id}/export.csv`, { responseType: 'blob' }),
};

export const downloadBlob = (data: Blob, filename: string) => {
  const url = window.URL.createObjectURL(new Blob([data]));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.URL.revokeObjectURL(url);
};

export { API_BASE };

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

/** InvyoX support: chat & tickets, owner-approved Support Sessions, approvals, audit & rollback. */
export const supportAPI = {
  status: () => api.get('/support/status'),
  connect: () => api.post('/support/connect'),
  enroll: (code: string, pin?: string) => api.post('/support/enroll', { code, pin }),
  tickets: () => api.get('/support/tickets'),
  sendMessage: (data: { body: string; ticket_id?: string; page?: string; device_id?: string }) => api.post('/support/tickets/messages', data),
  attach: (ticketId: string, data: { filename: string; content_type: string; data_base64: string; consent: boolean }) => api.post(`/support/tickets/${ticketId}/attachments`, data),
  help: (q: string) => api.get('/support/help', { params: { q } }),
  device: (data: Record<string, unknown>) => api.post('/support/device', data),
  clientError: (data: { message: string; page: string }) => api.post('/support/client-errors', data),
  sessions: () => api.get('/support/sessions'),
  startSession: (data: { scopes: string[]; duration_minutes: number; reason: string }) => api.post('/support/sessions', data),
  revokeSession: (id: string) => api.post(`/support/sessions/${id}/revoke`),
  commands: () => api.get('/support/commands'),
  approve: (id: string) => api.post(`/support/commands/${id}/approve`),
  reject: (id: string) => api.post(`/support/commands/${id}/reject`),
  audit: () => api.get('/support/audit'),
  rollback: (id: string) => api.post(`/support/audit/${id}/rollback`),
  updatePreferences: (data: any) => api.put('/support/preferences', data),
  updateConsents: (data: { diagnostics?: boolean; addons?: boolean }) => api.put('/support/consents', data),
};

/** Add-ons InvyoX built for this store (run in a sandbox on the store's server). */
export const pluginsAPI = {
  list: () => api.get('/plugins'),
  widgets: () => api.get('/plugins/widgets'),
  runReport: (pluginId: string, reportId: string, params: Record<string, string>) => api.post(`/plugins/${pluginId}/reports/${reportId}`, { params }),
  setEnabled: (pluginId: string, enabled: boolean) => api.post(`/plugins/${pluginId}/enabled`, { enabled }),
  remove: (pluginId: string) => api.delete(`/plugins/${pluginId}`),
};

export default api;