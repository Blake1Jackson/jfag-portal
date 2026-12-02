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
  app.get('/api/me', (q, r) => r.json({ email: 't@x.com', name: 'Tester', role: 'owner', write: true, team: true, ask: true }));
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
  // Stand-in for POST /api/ask: first asks for a tool, then answers from the tool result.
  const asks = [];
  app.post('/api/ask', express.json({ limit: '6mb' }), (q, r) => {
    asks.push(q.body); r.type('application/x-ndjson');
    const last = q.body.messages.at(-1);
    if (typeof last.content === 'string') {
      r.write(JSON.stringify({ t: 'Checking 2025.' }) + '\n');
      r.end(JSON.stringify({ m: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Checking 2025.' }, { type: 'tool_use', id: 'tu1', name: 'profit_by_year', input: { year: '2025', group: 'farm' } }] } }) + '\n');
    } else {
      const res = JSON.parse(last.content[0].content);
      const txt = `**${res.groups} farms** made money data for ${res.year}.`;
      r.write(JSON.stringify({ t: txt }) + '\n');
      r.end(JSON.stringify({ m: { stop_reason: 'end_turn', content: [{ type: 'text', text: txt }] } }) + '\n');
    }
  });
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
    // A question the page answers itself never reaches the server.
    await pg.fill('#askIn', 'What if corn is $4.00 next year?');
    await pg.click('#askBtn');
    await pg.waitForFunction(() => (document.getElementById('askThread')?.textContent || '').length > 40, null, { timeout: 10000 });
    assert.equal(asks.length, 0, 'built-in answer used, no API call');
    await pg.click('#askNew');
    // Ask the farm runs through the portal: page tool executes, answer renders.
    await pg.fill('#askIn', 'Write a short poem about the bins');
    await pg.click('#askBtn');
    await pg.waitForFunction(() => /farms\b/.test(document.getElementById('askThread')?.textContent || '') && document.getElementById('askBtn').textContent === 'Ask', null, { timeout: 15000 });
    assert.equal(asks.length, 2, 'two rounds');
    assert.equal(asks[0].tools.map(t => t.name).join(','), 'field_detail,hybrid_performance,scenario,profit_by_year');
    assert.ok(asks[0].tools.every(t => t.input_schema && t.input_schema.type === 'object'));
    const tr = asks[1].messages.at(-1).content[0];
    assert.equal(tr.type, 'tool_result'); assert.equal(tr.tool_use_id, 'tu1'); assert.ok(!tr.is_error, tr.content);
    assert.ok(JSON.parse(tr.content).groups > 0, 'tool ran on real farm data');
    assert.match(await pg.textContent('#askThread'), /Checking 2025\.[\s\S]*farms made money/);
    await pg.goto(base + '/#add'); await pg.waitForTimeout(800);
    assert.deepEqual(errs, []);
  } finally { await b.close(); srv.close(); }
});
