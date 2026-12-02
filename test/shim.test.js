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
  const files = {};
  const app = express();
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  app.get('/', (q, r) => r.type('html').send(fs.readFileSync(path.join(ROOT, 'profit-index/index.html'), 'utf8').replace(/<head>/i, '<head><script src="/claude-shim.js"></script><link rel="stylesheet" href="/portal-bar.css">')));
  app.get('/api/me', (q, r) => r.json({ email: 't@x.com', name: 'Tester', role: 'owner', write: true, team: true }));
  const store = {}; // "coll/id" -> {data, updated_at}
  let tick = 0;
  app.get('/api/doc/*', (q, r) => { const d = store[q.params[0]]; r.json(d ? { exists: true, ...d } : { exists: false }); });
  app.put('/api/doc/*', express.json({ limit: '8mb' }), (q, r) => { const u = String(++tick).padStart(8, '0'); store[q.params[0]] = { data: q.body, updated_at: u }; r.json({ ok: true, updated_at: u }); });
  app.delete('/api/doc/*', (q, r) => { delete store[q.params[0]]; tick++; r.json({ ok: true }); });
  app.get('/api/col/:n', (q, r) => {
    const pre = q.params.n + '/', rows = Object.entries(store).filter(([k]) => k.startsWith(pre));
    const stamp = rows.length + ':' + tick;
    if (q.query.stamp === stamp) return r.json({ same: true, stamp });
    r.json({ stamp, docs: rows.map(([k, v]) => ({ id: k.slice(pre.length), data: v.data })) });
  });
  app.post('/api/assets', multer().single('file'), (q, r) => { const id = '00000000-0000-4000-8000-' + String(Object.keys(files).length).padStart(12, '0'); files[id] = q.file.originalname; r.json({ id, sizeBytes: q.file.size, contentType: q.file.mimetype }); });
  app.delete('/api/assets/:id', (q, r) => { delete files[q.params.id]; r.json({ ok: true }); });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  const { chromium } = require('playwright');
  const b = await chromium.launch(); const pg = await b.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  try {
    await pg.goto(base + '/#opps');
    await pg.waitForSelector('#portalWho');
    assert.match(await pg.textContent('#portalWho'), /Tester/);
    assert.equal(await pg.textContent('.nf[data-nf="mkt"] a[href="/grain"]'), 'Contracts');
    assert.equal(await pg.textContent('.nf[data-nf="plan"] a[href="/plan"]'), 'Crop plan');
    assert.match(await pg.textContent('.nf[data-nf="admin"]'), /Documents.*Team/);
    await pg.click('.nf[data-nf="admin"] .nfh');
    assert.ok(await pg.isVisible('a[href="/team"]'), 'Admin folder opens');
    await pg.waitForFunction(() => /Shared|Saved/.test(document.getElementById('savestate')?.textContent || ''));
    await pg.click('#oppNew');
    await pg.fill('[data-ok="name"]', 'Test 80');
    await pg.press('[data-ok="name"]', 'Tab');
    await pg.waitForSelector('#oppFile', { state: 'attached' });
    fs.writeFileSync('/tmp/soil.txt', 'pH 6.4');
    await pg.setInputFiles('#oppFile', '/tmp/soil.txt');
    await pg.waitForFunction(() => /Uploaded 1/.test(document.getElementById('oppUp')?.textContent || ''));
    await pg.waitForFunction(() => document.getElementById('savestate').textContent === 'Saved and shared', null, { timeout: 5000 });
    const saved = store['settings/main']?.data;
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
    const more = await pg.evaluate(async () => {
      const db = await window.claude.use('db'), user = await window.claude.use('user');
      const got = []; db.collection('uploads').onSnapshot(s => got.push(s.docs.map(d => d.data().name).join(',')));
      await db.doc('uploads/u1').set({ id: 'u1', name: 'ticket.pdf' }); await new Promise(r => setTimeout(r, 300));
      return { got, me: await user.id() };
    });
    assert.ok(more.got.includes('ticket.pdf'), 'doc write shows in its collection: ' + JSON.stringify(more.got));
    assert.equal(more.me, 't@x.com');
    await pg.goto(base + '/#add'); await pg.waitForTimeout(800);
    assert.deepEqual(errs, []);
  } finally { await b.close(); srv.close(); }
});
