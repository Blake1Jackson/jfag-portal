// Crop plan, contracts and bins pages against an in-memory record store, driven in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';
import { register, planCost, inputCostAc, seedCostAc } from '../farm.js';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

test('cost math', () => {
  assert.equal(inputCostAc({ rate: 49, unit: 'gal/ac' }, { price: 2, per: 'gal' }), 98);
  assert.equal(inputCostAc({ rate: 32, unit: 'floz/ac' }, { price: 40, per: 'gal' }), 10);
  assert.equal(inputCostAc({ rate: 1, unit: 'qt/ac' }, { price: 10, per: 'qt' }), 10);
  assert.equal(inputCostAc({ rate: 200, unit: 'lb/ac' }, { price: 600, per: 'ton' }), 60);
  assert.equal(inputCostAc({ rate: 200, unit: 'lb/ac' }, { price: 600, per: 'gal' }), null); // units don't match
  assert.equal(seedCostAc({ rate: 34000 }, 'corn', { price: 320 }), 136);
  assert.equal(seedCostAc({ rate: 140000 }, 'soy', { price: 60 }), 60);
  const c = planCost({ year: 2026, crop: 'corn', varieties: [{ name: 'A', acres: 10, rate: 32000 }], inputs: [{ type: 'fert', product: 'UAN', rate: 50, unit: 'gal/ac', passes: 2 }], other_cost_ac: 5 },
    { '2026-seed-a': { price: 300 }, '2026-uan': { price: 1, per: 'gal' } });
  assert.equal(c.seed, 120); assert.equal(c.fert, 100); assert.equal(c.total, 225);
});

test('plan, contracts and bins pages', async () => {
  const db = {};
  const store = {
    async list(c) { return Object.entries(db[c] || {}).map(([id, data]) => ({ id, data })); },
    async get(c, id) { return db[c]?.[id] ?? null; },
    async put(c, id, data) { (db[c] = db[c] || {})[id] = data; },
    async del(c, id) { if (db[c]) delete db[c][id]; },
  };
  const app = express();
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  app.use(express.urlencoded({ extended: false }));
  const user = { email: 'jordan@x.com', name: 'Jordan', role: 'owner' };
  register(app, { store, requireUser: () => (req, res, next) => { req.user = user; next(); }, can: (u, w) => true, audit: async () => {} });
  app.use((err, req, res, next) => { console.error(err); res.status(500).send(String(err.stack)); });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  const { chromium } = require('playwright');
  const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  try {
    // Crop plan: load 2026 from the John Deere records.
    await pg.goto(base + '/plan?year=2026');
    await pg.click('text=Load 2026 from John Deere records');
    await pg.waitForSelector('h2:has-text("Corn")');
    assert.ok(Object.keys(db.crop_plans).length > 60, 'plans loaded');
    const corn = await pg.textContent('.card:has(h2:has-text("Corn")) tr.tot');
    assert.match(corn, /3,40\d\.\d/, 'corn acres total about 3,403: ' + corn);
    await pg.screenshot({ path: '/tmp/claude-0/plan.png', fullPage: false });
    // Edit Key North corn: price UAN, save, cost shows.
    await pg.click('a:has-text("Key North")');
    const row = pg.locator('#it tbody tr:not(.tpl)', { has: pg.locator('input[name=i_product][value="32-0-0-UAN"]') });
    await row.locator('input[name=i_price]').fill('2.10');
    await row.locator('select[name=i_per]').selectOption('gal');
    await pg.click('button:has-text("Save plan")');
    await pg.waitForSelector('text=inputs $/ac');
    assert.equal(db.prices['2026-32-0-0-uan'].price, 2.1);
    assert.match(await pg.textContent('.card .grid'), /\$103/, 'UAN 49 gal x $2.10 = $102.90/ac');
    // Add a product row and remove one, then save.
    await pg.click('[data-addrow=it]');
    const last = pg.locator('#it tbody tr:not(.tpl)').last();
    await last.locator('input[name=i_product]').fill('Potash'); await last.locator('input[name=i_rate]').fill('150'); await last.locator('select[name=i_unit]').selectOption('lb/ac');
    await pg.click('button:has-text("Save plan")'); await pg.waitForSelector('text=inputs $/ac');
    const kn = db.crop_plans['2026-key-north-corn'];
    assert.ok(kn.inputs.some(i => i.product === 'Potash' && i.rate === 150 && i.unit === 'lb/ac'));
    // Copy 2026 into 2027.
    await pg.goto(base + '/plan?year=2027'); await pg.click('text=Copy 2026 plan into 2027'); await pg.waitForSelector('h2:has-text("Corn")');
    assert.ok(db.crop_plans['2027-key-north-corn']);

    // Bins: add two, record harvest in.
    await pg.goto(base + '/bins');
    for (const [n, c] of [['Bin 1', '60000'], ['Bin 2', '100000']]) { await pg.fill('input[name=name]', n); await pg.fill('input[name=capacity]', c); await pg.click('button:has-text("Add bin")'); await pg.waitForSelector(`td:has-text("${n}")`); }
    await pg.selectOption('select[name=bin]', { label: 'Bin 1' }); await pg.fill('input[name=bu]', '50000'); await pg.click('form[action="/bins/move"] button');
    await pg.waitForSelector('text=+50,000');

    // Contract: CGB 20,000 bu corn.
    await pg.goto(base + '/grain?year=2026');
    await pg.fill('input[name=buyer]', 'CGB Mount Vernon'); await pg.fill('input[name=bushels]', '20000'); await pg.fill('input[name=futures]', '4.4675'); await pg.fill('input[name=basis]', '-0.07');
    await pg.fill('input[name=delivery]', '2027-01');
    await pg.click('button:has-text("Add contract")');
    await pg.waitForSelector('td:has-text("CGB Mount Vernon")');
    assert.match(await pg.textContent('table'), /\$4\.40/, 'price = futures + basis');

    // Haul 15,000 out of Bin 1 against it.
    await pg.goto(base + '/bins');
    await pg.selectOption('select[name=bin]', { label: 'Bin 1' }); await pg.selectOption('select[name=dir]', 'out'); await pg.selectOption('select[name=kind]', 'Hauled to buyer');
    await pg.selectOption('select[name=contract]', { index: 1 }); await pg.fill('input[name=bu]', '15000'); await pg.click('form[action="/bins/move"] button');
    await pg.waitForSelector('text=−15,000');
    assert.match(await pg.textContent('.card'), /35,000/, 'bins total 35,000');
    await pg.screenshot({ path: '/tmp/claude-0/bins.png', fullPage: true });
    await pg.goto(base + '/grain?year=2026');
    const sum = await pg.textContent('.card table');
    assert.match(sum, /20,000/); assert.match(sum, /15,000/); assert.match(sum, /5,000/); assert.match(sum, /30,000/, 'unsold in bins = 35,000 - 5,000 open');
    await pg.screenshot({ path: '/tmp/claude-0/grain.png', fullPage: true });
    await pg.setViewportSize({ width: 375, height: 800 });
    await pg.goto(base + '/plan?year=2026');
    const sw = await pg.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= 380, 'no sideways scroll on phone: ' + sw);
    assert.deepEqual(errs, []);
  } finally { await b.close(); srv.close(); }
});
