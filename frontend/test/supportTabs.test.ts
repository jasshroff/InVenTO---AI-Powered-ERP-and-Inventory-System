import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsUrlFix, resolveSupportTab, tabParam } from '../src/utils/supportTabs.ts';

test('known tabs open for the owner; case and spaces are tolerated', () => {
  for (const t of ['chat', 'session', 'history', 'preferences', 'licence'] as const) assert.equal(resolveSupportTab(t, true), t);
  assert.equal(resolveSupportTab(' Licence ', true), 'licence');
});

test('unknown, empty and hostile tab values fall back to chat', () => {
  for (const t of [null, undefined, '', 'admin', '__proto__', 'constructor', 'licence<script>', '../session']) assert.equal(resolveSupportTab(t as string | null | undefined, true), 'chat');
});

test('managers never get owner-only tabs from a link', () => {
  for (const t of ['session', 'history', 'preferences', 'licence']) assert.equal(resolveSupportTab(t, false), 'chat');
  assert.equal(resolveSupportTab('chat', false), 'chat');
});

test('the URL is rewritten only when it does not match the tab shown', () => {
  assert.equal(tabParam('chat'), null);
  assert.equal(tabParam('licence'), 'licence');
  assert.equal(needsUrlFix(null, 'chat'), false);
  assert.equal(needsUrlFix('licence', 'licence'), false);
  assert.equal(needsUrlFix('bogus', 'chat'), true);
  assert.equal(needsUrlFix('chat', 'chat'), true, '?tab=chat is normalised to /support');
  assert.equal(needsUrlFix('licence', 'chat'), true, 'a manager following an owner link');
});
