import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { pathToFileURL } from 'url';

// The console router is a browser ES module; load it natively (ts-node would turn import() into require()).
const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
const routerUrl = pathToFileURL(path.resolve(__dirname, '../public/js/router.mjs')).href;

describe('console hash routes', () => {
  test('record links parse and round-trip (refresh/share/back keep the record)', async () => {
    const { parseRoute, buildHash } = await load(routerUrl);
    for (const [name, params, query] of [
      ['account', { id: 'acc_123abc' }, {}], ['store', { id: 'IX48213' }, {}], ['ticket', { id: 'tk_abc123' }, { tab: 'notes' }],
      ['diagnostic', { id: 'dg_0011' }, {}], ['inbox', {}, { view: 'mine', tag: 'gst' }], ['settings_section', { section: 'security' }, {}],
    ] as const) {
      const hash = buildHash(name, params, query);
      assert.deepEqual(parseRoute(hash), { name, params, query }, hash);
    }
    assert.equal(parseRoute('').name, 'overview');
    assert.equal(parseRoute('#/').name, 'overview');
    assert.equal(parseRoute('#/accounts/acc_1/').name, 'account', 'trailing slash');
  });

  test('unknown paths and malformed ids are not found, never passed to the API', async () => {
    const { parseRoute } = await load(routerUrl);
    for (const h of ['#/nope', '#/tickets/a/b', '#/tickets/%E0%A4', '#/tickets/..%2F..%2Fadmin', '#/accounts/<script>', `#/tickets/${'x'.repeat(101)}`]) {
      assert.equal(parseRoute(h).name, 'not_found', h);
    }
    assert.deepEqual(parseRoute('#/inbox?view=mine&__proto__=x&BAD=1').query, { view: 'mine' }, 'only simple query keys');
  });

  test('global search: Software IDs any way they are typed, ticket numbers, text', async () => {
    const { interpretSearch } = await load(routerUrl);
    assert.deepEqual(interpretSearch('ix 48213'), { kind: 'store', id: 'IX48213' });
    assert.deepEqual(interpretSearch('IX-48213'), { kind: 'store', id: 'IX48213' });
    assert.deepEqual(interpretSearch('#42'), { kind: 'ticket_number', number: 42 });
    assert.deepEqual(interpretSearch('printer'), { kind: 'text', q: 'printer' });
    assert.deepEqual(interpretSearch('  '), { kind: 'empty' });
  });
});
