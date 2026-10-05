/**
 * Console hash routes (#/tickets/tk_123?tab=notes). Hash routing works with the static /console mount
 * without a server fallback, survives refresh, and supports back/forward and shareable record links.
 * Pure functions only, so they can be tested in Node.
 */

export const ROUTES = [
  ['overview', '/overview'],
  ['inbox', '/inbox'],
  ['ticket', '/tickets/:id'],
  ['tasks', '/tasks'],
  ['accounts', '/accounts'],
  ['account', '/accounts/:id'],
  ['contacts', '/contacts'],
  ['leads', '/leads'],
  ['lead', '/leads/:id'],
  ['deals', '/deals'],
  ['deal', '/deals/:id'],
  ['onboarding', '/onboarding'],
  ['onboarding_plan', '/onboarding/:id'],
  ['renewals', '/renewals'],
  ['reports', '/reports'],
  ['stores', '/stores'],
  ['store', '/stores/:id'],
  ['session', '/session'],
  ['diagnostics', '/diagnostics'],
  ['diagnostic', '/diagnostics/:id'],
  ['addons', '/addons'],
  ['plancodes', '/plan-codes'],
  ['product', '/product'],
  ['insight', '/insights/:id'],
  ['engineering', '/engineering'],
  ['issue', '/engineering/:id'],
  ['kb', '/kb'],
  ['article', '/kb/:id'],
  ['releases', '/releases'],
  ['release', '/releases/:id'],
  ['ops', '/ops'],
  ['audit', '/audit'],
  ['settings', '/settings'],
  ['settings_section', '/settings/:section'],
];

const ID_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/** "#/tickets/tk_1?tab=notes" → { name: 'ticket', params: { id: 'tk_1' }, query: { tab: 'notes' } }. */
export const parseRoute = hash => {
  const raw = String(hash || '').replace(/^#/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart.replace(/\/+$/, '') || '/overview';
  const query = {};
  for (const [k, v] of new URLSearchParams(queryPart)) if (/^[a-z_]{1,30}$/.test(k)) query[k] = v.slice(0, 200);
  const parts = path.split('/').filter(Boolean);
  for (const [name, pattern] of ROUTES) {
    const pp = pattern.split('/').filter(Boolean);
    if (pp.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < pp.length && ok; i++) {
      if (pp[i].startsWith(':')) {
        let v;
        try { v = decodeURIComponent(parts[i]); } catch { ok = false; break; }
        if (!ID_RE.test(v)) ok = false; else params[pp[i].slice(1)] = v;
      } else if (pp[i] !== parts[i]) ok = false;
    }
    if (ok) return { name, params, query };
  }
  return { name: 'not_found', params: { path: path.slice(0, 200) }, query };
};

/** buildHash('ticket', { id: 'tk_1' }, { tab: 'notes' }) → "#/tickets/tk_1?tab=notes". */
export const buildHash = (name, params = {}, query = {}) => {
  const route = ROUTES.find(([n]) => n === name);
  if (!route) throw new Error(`Unknown route ${name}`);
  const path = route[1].replace(/:([a-z_]+)/g, (_, k) => encodeURIComponent(String(params[k] ?? '')));
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return `#${path}${q ? `?${q}` : ''}`;
};

/** Software IDs typed any way ("ix 48213") → "IX48213"; ticket numbers "#42" → 42. */
export const interpretSearch = text => {
  const t = String(text || '').trim();
  const sid = t.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^[A-Z]{2}\d{5}$/.test(sid)) return { kind: 'store', id: sid };
  const num = /^#?(\d{1,7})$/.exec(t);
  if (num) return { kind: 'ticket_number', number: Number(num[1]) };
  return t ? { kind: 'text', q: t.slice(0, 80) } : { kind: 'empty' };
};
