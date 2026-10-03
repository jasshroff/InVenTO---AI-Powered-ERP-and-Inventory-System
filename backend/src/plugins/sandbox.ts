import { getQuickJS, shouldInterruptAfterDeadline, QuickJSWASMModule } from 'quickjs-emscripten';

/**
 * Runs add-on code in QuickJS (a separate JavaScript engine compiled to WebAssembly). The add-on
 * sees only plain JavaScript: no require/import, no files, network, timers, process or database.
 * Each run gets a fresh engine with memory, stack and time limits; data goes in and comes out as JSON.
 */

const MEMORY_LIMIT = 64 * 1024 * 1024;
const STACK_LIMIT = 512 * 1024;
const TIME_LIMIT_MS = 3000;
const OUTPUT_LIMIT = 4 * 1024 * 1024;

let engine: Promise<QuickJSWASMModule> | null = null;
const quickjs = () => (engine ??= getQuickJS());

export class PluginError extends Error {}

type Kind = 'reports' | 'widgets';

const withContext = async <T>(code: string, fn: (ctx: any) => T): Promise<T> => {
  const runtime = (await quickjs()).newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT);
  runtime.setMaxStackSize(STACK_LIMIT);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + TIME_LIMIT_MS));
  const ctx = runtime.newContext();
  try {
    const loaded = ctx.evalCode(code, 'addon.js');
    if (loaded.error) {
      const err = ctx.dump(loaded.error);
      loaded.error.dispose();
      throw new PluginError(`Add-on code failed to load: ${err?.message || err}`);
    }
    loaded.value.dispose();
    return fn(ctx);
  } finally {
    ctx.dispose();
    runtime.dispose();
  }
};

const evalJson = (ctx: any, source: string) => {
  const r = ctx.evalCode(source, 'host.js');
  if (r.error) {
    const err = ctx.dump(r.error);
    r.error.dispose();
    const msg = String(err?.message || err);
    throw new PluginError(/interrupted/i.test(msg) ? 'The add-on took too long.' : /out of memory/i.test(msg) ? 'The add-on used too much memory.' : `The add-on failed: ${msg}`);
  }
  const text = ctx.getString(r.value);
  r.value.dispose();
  if (text.length > OUTPUT_LIMIT) throw new PluginError('The add-on returned too much data.');
  return JSON.parse(text);
};

/** Which report and widget functions the code defines (used to check it matches its manifest). */
export const inspectPlugin = (code: string): Promise<{ reports: string[]; widgets: string[] }> =>
  withContext(code, ctx => evalJson(ctx, `JSON.stringify((function () {
    var p = typeof plugin === 'object' && plugin ? plugin : {};
    var fns = function (o) { return Object.keys(o || {}).filter(function (k) { return typeof o[k] === 'function'; }); };
    return { reports: fns(p.reports), widgets: fns(p.widgets) };
  })())`));

/** Call plugin[kind][id](data, params) inside the sandbox and return its JSON result. */
export const runPlugin = (code: string, kind: Kind, id: string, data: unknown, params: unknown): Promise<unknown> =>
  withContext(code, ctx => {
    const input = ctx.newString(JSON.stringify({ data, params }));
    ctx.setProp(ctx.global, '__input', input);
    input.dispose();
    return evalJson(ctx, `(function () {
      var fn = typeof plugin === 'object' && plugin && plugin[${JSON.stringify(kind)}] && plugin[${JSON.stringify(kind)}][${JSON.stringify(id)}];
      if (typeof fn !== 'function') throw new Error('missing function ${kind}.' + ${JSON.stringify(id)});
      var input = JSON.parse(__input);
      var out = fn(input.data, input.params || {});
      return JSON.stringify(out === undefined ? null : out);
    })()`);
  });
