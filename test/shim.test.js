// Runs the real Profit Index with the portal shim against an in-memory API,
// to prove saves, live updates and opportunity uploads work outside Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

test('Profit Index runs on the portal shim', async () => {
  const docs = {}, files = {};
  const app = express();
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  app.get('/', (q, r) => r.type('html').send(fs.readFileSync(path.join(ROOT, 'profit-index/index.html'), 'utf8').replace(/<head>/i, '<head><script src="/claude-shim.js"></script><link rel="stylesheet" href="/portal-bar.css">')));
  app.get('/api/me', (q, r) => r.json({ email: 't@x.com', name: 'Tester', role: 'owner', write: true, team: true }));
  app.get('/api/doc/*', (q, r) => r.json(docs[q.params[0]] ? { exists: true, ...docs[q.params[0]] } : { exists: false }));
  app.put('/api/doc/*', express.json({ limit: '8mb' }), (q, r) => { const u = new Date().toISOString() + Math.random(); docs[q.params[0]] = { data: q.body, updated_at: u }; r.json({ ok: true, updated_at: u }); });
  const cols = {};
  app.get('/api/col/:n', (q, r) => { const c = cols[q.params.n] || {}; r.json({ stamp: JSON.stringify(c), docs: Object.entries(c).map(([id, data]) => ({ id, data })) }); });
  app.put('/api/col/:n/:id', express.json(), (q, r) => { (cols[q.params.n] = cols[q.params.n] || {})[q.params.id] = q.body; r.json({ ok: true }); });
  app.delete('/api/col/:n/:id', (q, r) => { delete (cols[q.params.n] || {})[q.params.id]; r.json({ ok: true }); });
  app.post('/api/assets', multer().single('file'), (q, r) => { const id = '00000000-0000-4000-8000-' + String(Object.keys(files).length).padStart(12, '0'); files[id] = q.file.originalname; r.json({ id, sizeBytes: q.file.size, contentType: q.file.mimetype }); });
  app.delete('/api/assets/:id', (q, r) => { delete files[q.params.id]; r.json({ ok: true }); });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  const { chromium } = require('playwright');
  const b = await chromium.launch(); const pg = await b.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  try {
    await pg.goto(base + '/#opps');
    await pg.waitForSelector('#portalBar');
    assert.match(await pg.textContent('#portalBar'), /Tester/);
    await pg.waitForFunction(() => /Shared|Saved/.test(document.getElementById('savestate')?.textContent || ''));
    await pg.click('#oppNew');
    await pg.fill('[data-ok="name"]', 'Test 80');
    await pg.press('[data-ok="name"]', 'Tab');
    await pg.waitForSelector('#oppFile', { state: 'attached' });
    fs.writeFileSync('/tmp/soil.txt', 'pH 6.4');
    await pg.setInputFiles('#oppFile', '/tmp/soil.txt');
    await pg.waitForFunction(() => /Uploaded 1/.test(document.getElementById('oppUp')?.textContent || ''));
    await pg.waitForFunction(() => document.getElementById('savestate').textContent === 'Saved and shared', null, { timeout: 5000 });
    const saved = docs['settings/main']?.data;
    assert.ok(saved, 'settings saved');
    const opp = saved.prospects.find(p => p.name === 'Test 80');
    assert.ok(opp, 'opportunity saved');
    assert.equal(opp.docs.length, 1);
    assert.equal(files[opp.docs[0].id], 'soil.txt');
    const seen = await pg.evaluate(async () => {
      const db = await window.claude.use('db'); const c = db.collection('seedsales_orders');
      const got = []; c.onSnapshot(s => got.push(s.docs.map(d => d.id + ':' + d.data().stage).join(',')));
      await c.doc('o1').set({ stage: 'booked' }); await new Promise(r => setTimeout(r, 300));
      await c.doc('o1').delete(); await new Promise(r => setTimeout(r, 300));
      return got;
    });
    assert.ok(seen.includes('o1:booked'), 'collection set seen: ' + JSON.stringify(seen));
    assert.equal(seen.at(-1), '', 'delete seen');
    const add = await pg.evaluate(async () => {
      const db = await window.claude.use('db'), user = await window.claude.use('user');
      const got = []; db.collection('prices').onSnapshot(s => got.push(s.docs.map(d => d.id).join(',')));
      await db.doc('prices/2026-uan-28').set({ product: 'UAN 28', price: 312.5 });
      await new Promise(r => setTimeout(r, 300));
      const one = await db.doc('prices/2026-uan-28').get();
      return { me: await user.id(), seen: got.at(-1), price: one.exists && one.data().price };
    });
    assert.equal(add.me, 't@x.com');
    assert.equal(add.seen, '2026-uan-28', 'Add data price saved to the prices collection');
    assert.equal(add.price, 312.5);
    assert.deepEqual(errs, []);
  } finally { await b.close(); srv.close(); }
});
