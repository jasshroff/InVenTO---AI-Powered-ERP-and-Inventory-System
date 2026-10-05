import { buildHash } from './router.mjs';

/**
 * Console building blocks. Every value that came from a store or a person (names, messages, notes) is
 * untrusted: the DOM is built with textContent only — never innerHTML — and styles are applied through
 * the CSSOM so the strict Content-Security-Policy needs no 'unsafe-inline'.
 */

export const state = { agent: null, perms: new Set(), csrf: '', meta: null, features: {}, directory: null };

export const $ = s => document.querySelector(s);

export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else if (k === 'selected') el.selected = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
};

/** A container whose append/replaceChildren accept nested arrays and skip null/false, like h(). */
export const box = (tag = 'div', attrs = {}) => {
  const el = h(tag, attrs);
  const clean = xs => xs.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false);
  const append = Element.prototype.append;
  const replace = Element.prototype.replaceChildren;
  el.append = (...xs) => append.apply(el, clean(xs));
  el.replaceChildren = (...xs) => replace.apply(el, clean(xs));
  return el;
};

export const can = (...perms) => perms.some(p => state.perms.has(p));
export const go = (name, params, query) => { location.hash = buildHash(name, params, query); };
export const href = (name, params, query) => buildHash(name, params, query);
export const link = (text, name, params, query) => h('a', { href: buildHash(name, params, query) }, text);

// ───────────── formatting ─────────────

export const when = d => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const day = d => (d ? new Date(d).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—');
export const ago = d => {
  if (!d) return 'never';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) return `in ${mins(-s / 60)}`;
  return s < 90 ? `${s}s ago` : `${mins(s / 60)} ago`;
};
export const mins = m => (m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`);
export const titleCase = v => String(v ?? '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
export const money = (minor, currency = 'INR') => {
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format((minor || 0) / 100); } catch { return `${(minor || 0) / 100} ${currency}`; }
};

const CLS = {
  active: 'ok', succeeded: 'ok', resolved: 'ok', closed: 'muted', open: 'warn', in_progress: 'warn', pending: 'warn', delivered: 'warn',
  queued: 'warn', awaiting_approval: 'warn', waiting_on_owner: 'info', disabled: 'bad', failed: 'bad', rejected: 'bad', revoked: 'bad',
  urgent: 'bad', high: 'warn', normal: 'muted', low: 'muted', breached: 'bad', at_risk: 'warn', ok: 'ok', met: 'ok', done: 'ok', completed: 'ok',
  blocked: 'bad', won: 'ok', lost: 'bad', dead: 'bad', connected: 'ok', rolling_out: 'warn', paused: 'bad', draft: 'muted', withdrawn: 'muted',
  new: 'info', accepted: 'info', planned: 'warn', shipped: 'ok', verified: 'ok', fixed: 'ok', prospect: 'muted', trial: 'info', onboarding: 'warn', churned: 'bad',
  overdue: 'bad', upcoming: 'info', renewed: 'ok', online: 'ok', offline: 'muted', installed: 'ok', offered: 'info', p1: 'bad', p2: 'warn',
};
export const pill = (text, cls) => h('span', { class: `pill ${cls || CLS[text] || 'muted'}` }, titleCase(text));

// ───────────── API ─────────────

export class ApiErr extends Error {
  constructor(status, code, message, requestId, fields) { super(message); this.status = status; this.code = code; this.requestId = requestId; this.fields = fields; }
}

let onUnauthenticated = () => {};
export const setUnauthenticatedHandler = fn => { onUnauthenticated = fn; };

/** Cookie-authenticated call; mutations carry the CSRF token. */
export const api = async (method, path, body, extraHeaders = {}) => {
  const res = await fetch(`/v1/console${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' && state.csrf ? { 'X-CSRF-Token': state.csrf } : {}), ...extraHeaders },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/login')) { onUnauthenticated(); throw new ApiErr(401, 'unauthenticated', data.message || 'Signed out', data.request_id); }
  if (!res.ok) throw new ApiErr(res.status, data.code, data.message || data.error || `Error ${res.status}`, data.request_id, data.fields);
  return data;
};

/** Download a file the API returns (CSV export, attachment) without exposing tokens in a URL. */
export const download = async (path, filename) => {
  const res = await fetch(`/v1/console${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiErr(res.status, d.code, d.message || `Error ${res.status}`, d.request_id); }
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

// ───────────── feedback ─────────────

export const toast = (text, bad) => {
  const t = $('#toast');
  t.textContent = text;
  t.className = `show${bad ? ' bad' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, 4500);
};

/** Run an action; report errors as a toast (with the request id for support). */
export const act = async (fn, okText) => {
  try { const r = await fn(); if (okText) toast(okText); return r; } catch (e) { toast(errorText(e), true); return undefined; }
};
export const errorText = e => `${e.message}${e.requestId ? ` (ref ${String(e.requestId).slice(0, 8)})` : ''}`;

/** A full-page state for a view that could not load. */
export const stateView = (err, back) => {
  const kind = err?.status === 404 ? (err.code === 'expired_or_missing' ? 'expired' : 'not_found') : err?.status === 403 ? 'forbidden' : err?.status === 503 ? 'disabled' : 'error';
  const text = {
    not_found: ['Not found', 'This record does not exist, was deleted by retention, or is not visible to your role.'],
    expired: ['No longer available', err?.message || 'This report was deleted automatically after its retention period.'],
    forbidden: ['Not allowed', 'Your role does not include this. Ask an admin if you need access.'],
    disabled: ['Switched off', err?.message || 'This module is switched off on this InvyoX Cloud.'],
    error: ['Something went wrong', errorText(err || new Error('Unknown error'))],
  }[kind];
  return h('div', { class: `panel state state-${kind}`, role: 'alert' },
    h('h2', {}, text[0]), h('p', { class: 'muted' }, text[1]),
    back ? h('p', {}, h('a', { href: back[1] }, `← ${back[0]}`)) : null);
};

export const loading = () => h('p', { class: 'muted', role: 'status' }, 'Loading…');
export const empty = text => h('p', { class: 'muted empty' }, text);

// ───────────── layout & forms ─────────────

export const panel = (title, ...kids) => h('section', { class: 'panel' }, title ? h('h2', {}, title) : null, ...kids);
export const row = (...kids) => h('div', { class: 'row' }, ...kids);
export const grid = (...kids) => h('div', { class: 'grid' }, ...kids);
export const facts = list => h('dl', { class: 'facts' }, list.filter(Boolean).map(([k, v, cls]) => h('div', { class: 'fact' }, h('dt', {}, k), h('dd', { class: cls || '' }, v ?? '—'))));

export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('small', { class: 'muted' }, hint) : null);
export const input = (attrs = {}) => h('input', attrs);
export const textarea = (attrs = {}) => h('textarea', { rows: 3, ...attrs });
export const select = (options, value, attrs = {}) => h('select', attrs,
  options.map(o => (Array.isArray(o) ? h('option', { value: o[0], selected: String(o[0]) === String(value ?? '') }, o[1]) : h('option', { value: o, selected: String(o) === String(value ?? '') }, titleCase(o) || '—'))));
export const button = (text, onclick, cls = '', attrs = {}) => h('button', { type: 'button', class: cls, onclick, ...attrs }, text);

/** A table; rows with `href` are keyboard-focusable links. */
export const table = (columns, rows, opts = {}) => {
  if (!rows.length) return empty(opts.empty || 'Nothing here yet.');
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, columns.map(c => h('th', { scope: 'col' }, c[0])))),
    h('tbody', {}, rows.map(r => {
      const target = opts.href ? opts.href(r) : null;
      const tr = h('tr', target ? { class: 'click', tabindex: 0, 'data-href': target } : {}, columns.map(c => h('td', {}, c[1](r))));
      if (target) {
        tr.addEventListener('click', e => { if (!e.target.closest('a,button,input,select')) location.hash = target; });
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') location.hash = target; });
      }
      return tr;
    }))));
};

/**
 * A server-paginated list. `load(cursor)` returns { items, next_cursor }; "Load more" follows the cursor.
 */
export const pagedList = (columns, load, opts = {}) => {
  const box = h('div', {}, loading());
  let cursor = null;
  let rows = [];
  const more = h('button', { type: 'button', class: 'hidden' }, 'Load more');
  const render = () => box.replaceChildren(table(columns, rows, opts), more);
  const next = async () => {
    try {
      const r = await load(cursor);
      rows = rows.concat(r.items);
      cursor = r.next_cursor;
      more.classList.toggle('hidden', !cursor);
      render();
    } catch (e) { box.replaceChildren(stateView(e)); }
  };
  more.addEventListener('click', next);
  next();
  return box;
};

/** Build a query string from an object, skipping empty values. */
export const qs = obj => {
  const s = new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s ? `?${s}` : '';
};

/** Filters bound to the URL query, so back/forward and refresh restore them. */
export const filterBar = (route, query, defs) => h('div', { class: 'row filters' }, defs.map(d => {
  const update = v => { const q = { ...query, [d.key]: v || undefined }; delete q.cursor; go(route, {}, q); };
  if (d.options) return select([['', d.label], ...d.options.map(o => (Array.isArray(o) ? o : [o, titleCase(o)]))], query[d.key], { 'aria-label': d.label, onchange: e => update(e.target.value) });
  return input({ placeholder: d.label, value: query[d.key] || '', 'aria-label': d.label, onchange: e => update(e.target.value.trim()) });
}));

export const agentsDirectory = async () => {
  if (!state.directory) state.directory = (await api('GET', '/agents/directory')).agents;
  return state.directory;
};
