import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import mongoose from 'mongoose';
import { startMongo, mongodAvailable, TestMongo } from '../../test-support/mongod';
import '../src/config/db';
import Settings from '../src/models/Settings';
import User from '../src/models/User';
import Invoice from '../src/models/Invoice';
import { signToken } from '../src/middleware/auth';
import { invalidateSettings } from '../src/utils/settings';
import { DEFAULT_ITEM_TYPES, hsnForType, itemTypesOf, sanitizeItemTypes } from '../src/utils/storeConfig';
import settingsRoutes from '../src/routes/settings';
import { buildGstr1 } from '../src/routes/accounting';

describe('item types (owner-customisable)', () => {
  test('built-in list until the owner saves their own', () => {
    assert.deepEqual(itemTypesOf({}), DEFAULT_ITEM_TYPES);
    assert.equal(itemTypesOf({ item_types: [{ id: 'kada', name: 'Kada', hsn: '7113' }] })[0].name, 'Kada');
  });

  test('renaming keeps the id (stock keeps its type); new types get an id from the name', () => {
    const errors: string[] = [];
    const out = sanitizeItemTypes([
      { id: 'bangle', name: 'Kada / Bangle', hsn: '7113' },
      { name: 'Silver Utensil!', hsn: '7114' },
      { id: '', name: 'Toe ring', hsn: '7113' },
    ], errors);
    assert.deepEqual(errors, []);
    assert.deepEqual(out.map(t => t.id), ['bangle', 'silver utensil', 'toe ring']);
    assert.equal(out[0].name, 'Kada / Bangle');
  });

  test('rejects empty lists, blank or duplicate names and unknown HSN codes', () => {
    const errs = (input: unknown) => { const e: string[] = []; sanitizeItemTypes(input, e); return e; };
    assert.match(errs([])[0], /at least one/);
    assert.match(errs('ring')[0], /must be a list/);
    assert.match(errs([{ name: '' }])[0], /needs a name/);
    assert.match(errs([{ name: 'Ring' }, { name: 'ring' }])[0], /listed twice/);
    assert.match(errs([{ name: 'Ring', hsn: '9999' }])[0], /HSN/);
  });

  test("HSN comes from the store's type, with the old name rule for legacy stock", () => {
    const s = { item_types: [{ id: 'silver utensil', name: 'Silver utensil', hsn: '7114' }, { id: 'kada', name: 'Kada', hsn: '7113' }] };
    assert.equal(hsnForType(s, 'silver utensil'), '7114');
    assert.equal(hsnForType(s, 'Silver Utensil'), '7114', 'matches the name too');
    assert.equal(hsnForType(s, 'gold coin'), '7118', 'type no longer in the list → name rule');
    assert.equal(hsnForType({}, 'idol / article'), '7114');
    assert.equal(hsnForType({}, 'necklace'), '7113');
  });
});

const skip = !mongodAvailable() && 'mongod not installed';
let mongo: TestMongo;

describe('item types in settings and GST reports', { skip }, () => {
  let server: http.Server;
  let base = '';
  let token = '';
  before(async () => {
    mongo = await startMongo();
    await mongoose.connect(mongo.uri('invento_item_types_test'));
    const app = express();
    app.use(express.json());
    app.use('/api/settings', settingsRoutes);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as any).port}/api/settings`;
  });
  after(async () => { server?.close(); await mongoose.disconnect(); await mongo?.stop(); });
  beforeEach(async () => {
    await Promise.all([Settings.deleteMany({}), User.deleteMany({}), Invoice.deleteMany({})]);
    await Settings.create({ key: 'store', setup_completed: true, business_name: 'Aurum', phone: '9876543210', address_line1: 'MI Road', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' });
    invalidateSettings();
    token = signToken(await User.create({ employee_id: 'E1', full_name: 'Owner', email: 'o@a.test', password_hash: 'x', role: 'admin' }));
  });
  const put = async (body: unknown) => {
    const res = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  };

  test('the owner saves custom types through Settings', async () => {
    const r = await put({ item_types: [{ id: 'necklace', name: 'Haar', hsn: '7113' }, { name: 'Silver utensil', hsn: '7114' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.settings.item_types.map((t: any) => `${t.id}:${t.name}:${t.hsn}`), ['necklace:Haar:7113', 'silver utensil:Silver utensil:7114']);
    assert.equal((await put({ item_types: [] })).status, 400, 'at least one type');
  });

  test('GSTR-1 HSN summary uses the HSN saved on the bill and the real weights', async () => {
    await put({ item_types: [{ id: 'silver utensil', name: 'Silver utensil', hsn: '7114' }, { id: 'ring', name: 'Ring', hsn: '7113' }] });
    const now = new Date();
    const bill = (no: string, items: any[]) => ({
      invoice_number: no, invoice_date: now, billing_type: 'sale', status: 'active', customer_state: 'Rajasthan', place_of_supply: '08',
      items, subtotal: items.reduce((s, i) => s + i.item_total, 0), discount: 0, cgst_amount: 0, sgst_amount: 0, igst_amount: 0,
      taxable_amount: items.reduce((s, i) => s + i.item_total, 0), grand_total: items.reduce((s, i) => s + i.item_total, 0),
    });
    await Invoice.collection.insertMany([
      // Billed while "ring" was mapped to 7116: the bill keeps 7116 even though the type says 7113 today
      bill('AJ/1', [{ item_name: 'Ring', sub_category: 'ring', hsn: '7116', net_weight: 4.25, item_total: 30000 }]),
      bill('AJ/2', [{ item_name: 'Kalash', sub_category: 'silver utensil', net_weight: 120, item_total: 15000 }]),
      bill('AJ/3', [{ item_name: 'Coin', sub_category: 'gold coin', net_weight: 10, item_total: 70000 }]),
    ]);
    const report: any = await buildGstr1(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
    const byHsn = Object.fromEntries(report.hsn.map((h: any) => [h.hsn, h]));
    assert.equal(byHsn['7116']?.quantity, 4.25, 'frozen HSN, real weight (was 0 g before)');
    assert.equal(byHsn['7114']?.quantity, 120, "custom type's HSN");
    assert.equal(byHsn['7118']?.quantity, 10, 'coins reported as 7118 (were all 7113 before)');
    assert.equal(byHsn['7113'], undefined);
  });
});
