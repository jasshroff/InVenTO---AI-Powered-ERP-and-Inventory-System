import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';

/**
 * Shared HTTP conventions for the console API: request ids, the error contract, input validation,
 * signed cursors, rate limits, a structured logger and in-process metrics.
 *
 * Error bodies are always `{ code, message, error, fields?, request_id }` (`error` repeats `message`
 * for older console builds). Stack traces and secret values never leave the process.
 */

// ───────────── errors ─────────────

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}

const DEFAULT_CODES: Record<number, string> = {
  400: 'invalid_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found', 409: 'conflict',
  413: 'payload_too_large', 429: 'rate_limited', 503: 'unavailable', 500: 'internal_error',
};

export const requestIdOf = (req: Request): string => (req as any).request_id || '';

/** Give every request an id (a well-formed incoming X-Request-Id is kept), echo it, and normalise error bodies. */
export const requestContext = (metrics?: Metrics, logger?: Logger) => (req: Request, res: Response, next: NextFunction) => {
  const incoming = String(req.headers['x-request-id'] || '');
  const id = /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  (req as any).request_id = id;
  res.setHeader('X-Request-Id', id);
  const json = res.json.bind(res);
  res.json = (body?: any) => {
    if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
      const message = body.message || body.error || 'Request failed.';
      body = { ...body, code: body.code || DEFAULT_CODES[res.statusCode] || 'error', message, error: body.error || message, request_id: id };
    }
    return json(body);
  };
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const route = routeLabel(req);
    metrics?.observe(route, res.statusCode, ms);
    if (res.statusCode >= 500 || (logger && logger.level === 'debug')) {
      logger?.log(res.statusCode >= 500 ? 'error' : 'debug', 'request', { request_id: id, method: req.method, route, status: res.statusCode, ms: Math.round(ms) });
    }
  });
  next();
};

/** "GET /v1/console/tickets/:id" — the matched route pattern, never raw ids (keeps metrics bounded). */
const routeLabel = (req: Request) => {
  const pattern = (req as any).route_pattern || (req.route?.path ? `${req.baseUrl}${req.route.path}` : req.baseUrl || '(unmatched)');
  return `${req.method} ${pattern}`;
};

export const errorHandler = (logger: Logger) => (err: any, req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  if (err instanceof ApiError) { res.status(err.status).json({ code: err.code, error: err.message, ...(err.fields ? { fields: err.fields } : {}) }); return; }
  if (err?.type === 'entity.parse.failed') { res.status(400).json({ code: 'invalid_json', error: 'Request body is not valid JSON.' }); return; }
  if (err?.type === 'entity.too.large') { res.status(413).json({ code: 'payload_too_large', error: 'Request is too large.' }); return; }
  if (err?.name === 'CastError') { res.status(400).json({ code: 'invalid_request', error: 'A value has the wrong format.' }); return; }
  if (err?.name === 'ValidationError') { res.status(400).json({ code: 'invalid_request', error: 'Some fields are not valid.' }); return; }
  if (err?.code === 11000) { res.status(409).json({ code: 'conflict', error: 'That record already exists.' }); return; }
  logger.log('error', 'unhandled error', { request_id: requestIdOf(req), name: err?.name, message: String(err?.message || err).slice(0, 300) });
  res.status(500).json({ code: 'internal_error', error: 'Internal server error.' });
};

/**
 * A Router whose async handlers forward rejections to the error handler (Express 4 does not), so a
 * thrown ApiError becomes its status and anything else a 500 — never an unhandled rejection.
 */
export const asyncRouter = () => {
  const router = Router();
  const wrap = (fn: any) => (typeof fn === 'function' && fn.length < 4 && !fn.stack
    ? function wrapped(req: Request, res: Response, next: NextFunction) {
      try { const p = fn(req, res, next); if (p && typeof p.catch === 'function') p.catch(next); } catch (err) { next(err); }
    }
    : fn);
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'use', 'all'] as const) {
    const original = (router as any)[method].bind(router);
    (router as any)[method] = (...args: any[]) => original(...args.map(wrap));
  }
  return router;
};

// ───────────── input validation ─────────────

export type FieldSpec =
  | { type: 'string'; max: number; min?: number; required?: boolean; pattern?: RegExp; trim?: boolean; lower?: boolean }
  | { type: 'text'; max: number; required?: boolean }
  | { type: 'int'; min?: number; max?: number; required?: boolean; nullable?: boolean }
  | { type: 'number'; min?: number; max?: number; required?: boolean }
  | { type: 'boolean'; required?: boolean }
  | { type: 'date'; required?: boolean; nullable?: boolean }
  | { type: 'enum'; values: readonly string[]; required?: boolean; nullable?: boolean }
  | { type: 'strings'; max: number; maxItems: number; pattern?: RegExp; required?: boolean }
  | { type: 'email'; required?: boolean; nullable?: boolean }
  | { type: 'phone'; required?: boolean; nullable?: boolean }
  | { type: 'url'; required?: boolean }
  | { type: 'id'; prefix?: string; required?: boolean; nullable?: boolean }
  | { type: 'object'; required?: boolean; maxKeys?: number; fields?: Record<string, FieldSpec> }
  | { type: 'list'; required?: boolean; maxItems: number; item: Record<string, FieldSpec> };

export type Spec = Record<string, FieldSpec>;

const isPlainObject = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** True if any key at any depth could be read as a MongoDB operator or path. */
export const hasOperatorKeys = (v: unknown, depth = 0): boolean => {
  if (depth > 8) return true;
  if (Array.isArray(v)) return v.some(x => hasOperatorKeys(x, depth + 1));
  if (!isPlainObject(v)) return false;
  return Object.keys(v).some(k => k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || hasOperatorKeys(v[k], depth + 1));
};

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const coerce = (key: string, spec: FieldSpec, raw: unknown, errors: Record<string, string>): unknown => {
  const nullable = (spec as any).nullable;
  if (raw === null && nullable) return null;
  switch (spec.type) {
    case 'string': case 'text': {
      if (typeof raw !== 'string' && typeof raw !== 'number') { errors[key] = 'must be text'; return undefined; }
      let v = String(raw);
      if (spec.type === 'string' && spec.trim !== false) v = v.trim();
      if (spec.type === 'string' && spec.lower) v = v.toLowerCase();
      if (v.length > spec.max) { errors[key] = `must be at most ${spec.max} characters`; return undefined; }
      if (spec.type === 'string' && spec.min && v.length < spec.min) { errors[key] = `must be at least ${spec.min} characters`; return undefined; }
      if (spec.type === 'string' && spec.pattern && v && !spec.pattern.test(v)) { errors[key] = 'has the wrong format'; return undefined; }
      if (spec.required && !v) { errors[key] = 'is required'; return undefined; }
      return v;
    }
    case 'int': case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      if (!Number.isFinite(n) || (spec.type === 'int' && !Number.isInteger(n))) { errors[key] = spec.type === 'int' ? 'must be a whole number' : 'must be a number'; return undefined; }
      if (spec.min !== undefined && n < spec.min) { errors[key] = `must be at least ${spec.min}`; return undefined; }
      if (spec.max !== undefined && n > spec.max) { errors[key] = `must be at most ${spec.max}`; return undefined; }
      return n;
    }
    case 'boolean':
      if (typeof raw !== 'boolean') { errors[key] = 'must be true or false'; return undefined; }
      return raw;
    case 'date': {
      const d = typeof raw === 'string' || typeof raw === 'number' ? new Date(raw) : null;
      if (!d || Number.isNaN(d.getTime()) || d.getFullYear() < 2000 || d.getFullYear() > 2200) { errors[key] = 'must be a date'; return undefined; }
      return d;
    }
    case 'enum':
      if (typeof raw !== 'string' || !spec.values.includes(raw)) { errors[key] = `must be one of: ${spec.values.join(', ')}`; return undefined; }
      return raw;
    case 'strings': {
      if (!Array.isArray(raw) || raw.length > spec.maxItems) { errors[key] = `must be a list of at most ${spec.maxItems}`; return undefined; }
      const out: string[] = [];
      for (const x of raw) {
        if (typeof x !== 'string' || x.trim().length > spec.max || (spec.pattern && !spec.pattern.test(x.trim()))) { errors[key] = 'contains an invalid value'; return undefined; }
        if (x.trim() && !out.includes(x.trim())) out.push(x.trim());
      }
      return out;
    }
    case 'email': {
      const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      if (v === '' && !spec.required) return '';
      if (v.length > 254 || !EMAIL_RE.test(v)) { errors[key] = 'must be an email address'; return undefined; }
      return v;
    }
    case 'phone': {
      const v = typeof raw === 'string' ? raw.trim() : '';
      if (v === '' && !spec.required) return '';
      if (!/^\+?[0-9 ()-]{6,24}$/.test(v) || v.replace(/\D/g, '').length < 6) { errors[key] = 'must be a phone number'; return undefined; }
      return v;
    }
    case 'url': {
      try {
        const u = new URL(String(raw));
        if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw new Error('bad');
        if (String(raw).length > 500) throw new Error('long');
        return u.toString();
      } catch { errors[key] = 'must be an http(s) link without credentials'; return undefined; }
    }
    case 'id': {
      const v = typeof raw === 'string' ? raw.trim() : '';
      if (!/^[a-z]{2,6}_[A-Za-z0-9]{6,64}$/.test(v) || (spec.prefix && !v.startsWith(`${spec.prefix}_`))) { errors[key] = 'is not a valid id'; return undefined; }
      return v;
    }
    case 'object': {
      if (!isPlainObject(raw)) { errors[key] = 'must be an object'; return undefined; }
      if (spec.fields) {
        const sub: Record<string, string> = {};
        const v = parseFields(raw, spec.fields, { partial: false }, sub);
        for (const [k, msg] of Object.entries(sub)) errors[`${key}.${k}`] = msg;
        return v;
      }
      if (Object.keys(raw).length > (spec.maxKeys ?? 20)) { errors[key] = 'has too many keys'; return undefined; }
      return raw;
    }
    case 'list': {
      if (!Array.isArray(raw) || raw.length > spec.maxItems) { errors[key] = `must be a list of at most ${spec.maxItems}`; return undefined; }
      return raw.map((item, i) => {
        if (!isPlainObject(item)) { errors[`${key}[${i}]`] = 'must be an object'; return undefined; }
        const sub: Record<string, string> = {};
        const v = parseFields(item, spec.item, { partial: false }, sub);
        for (const [k, msg] of Object.entries(sub)) errors[`${key}[${i}].${k}`] = msg;
        return v;
      });
    }
  }
};

const parseFields = (body: Record<string, any>, spec: Spec, opts: { partial: boolean; allow?: string[] }, errors: Record<string, string>) => {
  const out: Record<string, any> = {};
  for (const key of Object.keys(body)) {
    if (!(key in spec) && !(opts.allow || []).includes(key)) errors[key] = 'is not a field you can set';
  }
  for (const [key, fs] of Object.entries(spec)) {
    const raw = body[key];
    if (raw === undefined) {
      if ((fs as any).required && !opts.partial) errors[key] = 'is required';
      continue;
    }
    const v = coerce(key, fs, raw, errors);
    if (v !== undefined) out[key] = v;
  }
  return out;
};

/**
 * Validate a JSON body against an explicit field list. Unknown fields, MongoDB operators and
 * wrong types are rejected with per-field messages — nothing a client sends reaches a query unchecked.
 */
export const parseBody = (body: unknown, spec: Spec, opts: { partial?: boolean; allow?: string[] } = {}) => {
  if (body === undefined || body === null) body = {};
  if (!isPlainObject(body)) throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  if (hasOperatorKeys(body)) throw new ApiError(400, 'invalid_request', 'Field names cannot start with "$" or contain ".".');
  const errors: Record<string, string> = {};
  const value = parseFields(body as Record<string, any>, spec, { partial: Boolean(opts.partial), allow: opts.allow }, errors);
  if (Object.keys(errors).length) {
    const [first, msg] = Object.entries(errors)[0];
    throw new ApiError(400, 'invalid_request', `${first} ${msg}.`, errors);
  }
  return value;
};

/** A required, matching `version` for optimistic concurrency on PATCH. */
export const requireVersion = (body: any): number => {
  const v = body?.version;
  if (!Number.isInteger(v) || v < 0) throw new ApiError(400, 'version_required', 'Send the record\'s current "version" with every change.', { version: 'is required' });
  return v;
};

export const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────── cursor pagination ─────────────

const b64 = (s: string) => Buffer.from(s).toString('base64url');

/** An opaque cursor, HMAC-signed so clients cannot forge one into an arbitrary query. */
export const encodeCursor = (secret: string, data: object) => {
  const body = b64(JSON.stringify(data));
  const mac = crypto.createHmac('sha256', secret).update(`cursor:${body}`).digest('base64url').slice(0, 22);
  return `${body}.${mac}`;
};

export const decodeCursor = (secret: string, cursor: string): any => {
  const [body, mac] = String(cursor).split('.');
  const want = body ? crypto.createHmac('sha256', secret).update(`cursor:${body}`).digest('base64url').slice(0, 22) : '';
  if (!body || !mac || mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) {
    throw new ApiError(400, 'invalid_cursor', 'That page link is not valid. Start from the first page.');
  }
  try { return JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { throw new ApiError(400, 'invalid_cursor', 'That page link is not valid.'); }
};

export const limitOf = (q: any, def = 25, max = 100) => {
  if (q?.limit === undefined || q.limit === '') return def;
  const n = Number(q.limit);
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, 'invalid_request', 'limit must be a whole number from 1.', { limit: 'is invalid' });
  return Math.min(n, max);
};

const encodeSortValue = (v: any) => (v instanceof Date ? { d: v.toISOString() } : { v: v ?? null });
const decodeSortValue = (x: any) => (x && typeof x.d === 'string' ? new Date(x.d) : x?.v ?? null);

/**
 * Keyset pagination: `{ items, next_cursor }`. Sorted by one allow-listed field (descending by default,
 * `sort=field` ascending, `sort=-field` descending) and `_id` as a tie-breaker.
 */
export const paginate = async <T = any>(
  model: any, filter: Record<string, any>,
  opts: { secret: string; query: any; sortable: string[]; defaultSort: string; select?: string | Record<string, any>; lean?: boolean; maxLimit?: number },
): Promise<{ items: T[]; next_cursor: string | null }> => {
  const limit = limitOf(opts.query, 25, opts.maxLimit ?? 100);
  const rawSort = str(opts.query?.sort, 40) || opts.defaultSort;
  const desc = rawSort.startsWith('-');
  const field = rawSort.replace(/^-/, '');
  if (!opts.sortable.includes(field)) throw new ApiError(400, 'invalid_request', `sort must be one of: ${opts.sortable.join(', ')}.`, { sort: 'is not allowed' });
  const dir = desc ? -1 : 1;
  let q: Record<string, any> = filter;
  if (opts.query?.cursor) {
    const c = decodeCursor(opts.secret, String(opts.query.cursor));
    if (c.s !== rawSort) throw new ApiError(400, 'invalid_cursor', 'That page link was made for a different sort order.');
    const value = decodeSortValue(c.k);
    const cmp = desc ? '$lt' : '$gt';
    const idCmp = { [cmp]: c.i };
    q = { $and: [filter, { $or: [{ [field]: { [cmp]: value } }, { [field]: value, _id: idCmp }] }] };
  }
  let query = model.find(q).sort({ [field]: dir, _id: dir }).limit(limit + 1);
  if (opts.select) query = query.select(opts.select);
  const rows = await (opts.lean === false ? query : query.lean());
  const more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last: any = items[items.length - 1];
  return {
    items,
    next_cursor: more && last ? encodeCursor(opts.secret, { s: rawSort, k: encodeSortValue(last[field]), i: String(last._id) }) : null,
  };
};

// ───────────── rate limits ─────────────

/**
 * Sliding-window limiter, in memory (one cloud process). Running several cloud instances needs a
 * shared store (Redis / MongoDB) — see docs/INVYOX_SUPPORT.md "Known gaps".
 */
export const createLimiter = (max: number, windowMs: number) => {
  const hits = new Map<string, number[]>();
  const recent = (key: string) => (hits.get(key) || []).filter(t => Date.now() - t < windowMs);
  return {
    blocked: (key: string) => recent(key).length >= max,
    hit: (key: string) => {
      const r = recent(key);
      r.push(Date.now());
      hits.set(key, r);
      if (hits.size > 10_000) hits.clear();
      return r.length <= max;
    },
    reset: (key: string) => { hits.delete(key); },
  };
};

// ───────────── logging & metrics ─────────────

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';
export interface Logger { level: LogLevel; log: (level: Exclude<LogLevel, 'silent'>, msg: string, fields?: Record<string, unknown>) => void }

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** One JSON object per line. Callers pass ids and codes, never secrets or customer text. */
export const createLogger = (level: LogLevel = (process.env.LOG_LEVEL as LogLevel) || (process.env.NODE_ENV === 'test' ? 'silent' : 'info')): Logger => ({
  level,
  log(l, msg, fields = {}) {
    if (ORDER[l] < ORDER[level]) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level: l, msg, ...fields });
    (l === 'error' || l === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
  },
});

export interface Metrics {
  observe: (route: string, status: number, ms: number) => void;
  count: (name: string, by?: number) => void;
  snapshot: () => { since: string; routes: any[]; counters: Record<string, number> };
}

export const createMetrics = (): Metrics => {
  const since = new Date().toISOString();
  const routes = new Map<string, { route: string; count: number; errors_4xx: number; errors_5xx: number; total_ms: number; max_ms: number }>();
  const counters: Record<string, number> = {};
  return {
    observe(route, status, ms) {
      if (routes.size > 500 && !routes.has(route)) return;
      const r = routes.get(route) || { route, count: 0, errors_4xx: 0, errors_5xx: 0, total_ms: 0, max_ms: 0 };
      r.count++; r.total_ms += ms; r.max_ms = Math.max(r.max_ms, ms);
      if (status >= 500) r.errors_5xx++; else if (status >= 400) r.errors_4xx++;
      routes.set(route, r);
      if (status === 403) counters['access.forbidden'] = (counters['access.forbidden'] || 0) + 1;
      if (status === 401) counters['auth.unauthenticated'] = (counters['auth.unauthenticated'] || 0) + 1;
    },
    count(name, by = 1) { counters[name] = (counters[name] || 0) + by; },
    snapshot: () => ({
      since,
      routes: [...routes.values()].map(r => ({ ...r, avg_ms: Math.round(r.total_ms / r.count), total_ms: Math.round(r.total_ms), max_ms: Math.round(r.max_ms) }))
        .sort((a, b) => b.count - a.count),
      counters: { ...counters },
    }),
  };
};

// ───────────── misc ─────────────

/** CSV with every cell quoted; cells that a spreadsheet would run as formulas are neutralised. */
export const toCsv = (columns: string[], rows: Record<string, unknown>[]) => {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return [columns.map(cell).join(','), ...rows.map(r => columns.map(c => cell(r[c])).join(','))].join('\r\n');
};

export const payloadDigest = (body: unknown) => crypto.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
