// POST /api/ask against a stand-in Claude client: checks input cleaning, streaming and errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerAsk, cleanAsk } from '../ask.js';

test('cleanAsk keeps only what the API needs', () => {
  assert.equal(cleanAsk({}), 'bad_messages');
  assert.equal(cleanAsk({ messages: [{ role: 'assistant', content: 'x' }] }), 'bad_messages');
  assert.equal(cleanAsk({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'bad name', description: '', input_schema: { type: 'object' } }] }), 'bad_tools');
  const ok = cleanAsk({ messages: [{ role: 'user', content: 'hi', extra: 1 }], tools: [{ name: 'field_detail', description: 'd', input_schema: { type: 'object' }, execute: 'x' }] });
  assert.deepEqual(ok, { messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'field_detail', description: 'd', input_schema: { type: 'object' } }] });
});

test('/api/ask streams text then the final message', async () => {
  let params;
  const client = { beta: { messages: { stream(p) {
    params = p;
    const events = [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } }];
    return { async *[Symbol.asyncIterator]() { yield* events; }, async finalMessage() { return { content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn' }; } };
  } } } };
  const app = express();
  let who = { email: 'a@x.com', role: 'owner' };
  const requireUser = () => (q, r, n) => { if (!who) return r.status(401).json({ error: 'signed_out' }); q.user = who; n(); };
  registerAsk(app, { requireUser, allowed: u => u.role === 'owner', client });
  const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api/ask`;
  const post = body => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const r = await post({ messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 't', description: 'd', input_schema: { type: 'object' } }] });
    assert.equal(r.status, 200);
    const lines = (await r.text()).trim().split('\n').map(JSON.parse);
    assert.deepEqual(lines.slice(0, 2), [{ t: 'Hel' }, { t: 'lo' }]);
    assert.equal(lines[2].m.stop_reason, 'end_turn');
    assert.equal(params.model, 'claude-opus-5-5');
    assert.equal(params.tools[0].name, 't');
    assert.equal((await post({ messages: [] })).status, 400);
    who = { email: 'l@x.com', role: 'landlord' };
    assert.equal((await post({ messages: [{ role: 'user', content: 'hi' }] })).status, 403);
    who = null;
    assert.equal((await post({ messages: [{ role: 'user', content: 'hi' }] })).status, 401);
  } finally { srv.close(); }
});

test('/api/ask without a key says Claude is off', async () => {
  const saved = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  const app = express();
  registerAsk(app, { requireUser: () => (q, r, n) => { q.user = { email: 'a@x.com' }; n(); } });
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"messages":[{"role":"user","content":"x"}]}' });
    assert.equal(r.status, 503); assert.equal((await r.json()).error, 'sampling_disabled');
  } finally { srv.close(); if (saved) process.env.ANTHROPIC_API_KEY = saved; }
});
