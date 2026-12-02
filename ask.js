// "Ask the farm" for the Profit Index: the page's question bar calls claude.use("sample"),
// which the portal shim turns into calls to POST /api/ask. This endpoint passes the
// conversation and the page's tool definitions to the Claude API and streams the reply back.
// The tools themselves (field_detail, hybrid_performance, ...) run in the page; the shim sends
// their results back here on the next call. The API key lives only in the server env.
import express from 'express';
import Anthropic from '@anthropic-ai/sdk';

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const LIMIT = { calls: 120, windowMs: 60 * 60 * 1000 }; // per person per hour (each tool round is a call)

export function askEnabled() { return !!process.env.ANTHROPIC_API_KEY; }

// Checks the request body and returns { messages, tools } shaped for the API, or an error string.
export function cleanAsk(body) {
  const { messages, tools = [] } = body || {};
  if (!Array.isArray(messages) || !messages.length || messages.length > 80) return 'bad_messages';
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return 'bad_messages';
    if (typeof m.content !== 'string' && !Array.isArray(m.content)) return 'bad_messages';
  }
  if (messages[0].role !== 'user') return 'bad_messages';
  if (!Array.isArray(tools) || tools.length > 16) return 'bad_tools';
  const out = [];
  for (const t of tools) {
    if (!t || !TOOL_NAME.test(t.name || '') || typeof t.description !== 'string' || t.description.length > 4000) return 'bad_tools';
    const s = t.input_schema;
    if (!s || typeof s !== 'object' || s.type !== 'object') return 'bad_tools';
    out.push({ name: t.name, description: t.description, input_schema: s });
  }
  return { messages: messages.map(m => ({ role: m.role, content: m.content })), tools: out };
}

function errCode(e) {
  if (e instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return 'sampling_disabled';
  if (e instanceof Anthropic.BadRequestError) return 'bad_request';
  if (e instanceof Anthropic.APIUserAbortError) return 'cancelled';
  if (e instanceof Anthropic.APIError) return 'api_error';
  return 'error';
}

export function registerAsk(app, { requireUser, allowed = () => true, audit = async () => {}, client: injected } = {}) {
  const model = process.env.ASK_MODEL || 'claude-opus-5-5';
  const effort = process.env.ASK_EFFORT || 'medium';
  let client = injected || null;
  const recent = new Map(); // email -> call times

  app.post('/api/ask', requireUser({ api: true }), express.json({ limit: '6mb' }), async (req, res) => {
    if (!allowed(req.user)) return res.status(403).json({ error: 'not_granted' });
    if (!client) {
      if (!askEnabled()) return res.status(503).json({ error: 'sampling_disabled' });
      client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    const now = Date.now(), who = req.user.email;
    const times = (recent.get(who) || []).filter(t => now - t < LIMIT.windowMs);
    if (times.length >= LIMIT.calls) return res.status(429).json({ error: 'rate_limited' });
    times.push(now); recent.set(who, times);

    const clean = cleanAsk(req.body);
    if (typeof clean === 'string') return res.status(400).json({ error: clean });
    if (clean.messages.length === 1) audit(who, 'ask', 'profit-index', null).catch(() => {});

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.status(200).type('application/x-ndjson').set('Cache-Control', 'no-store');
    const send = o => res.write(JSON.stringify(o) + '\n');
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort },
        cache_control: { type: 'ephemeral' },
        messages: clean.messages,
        ...(clean.tools.length ? { tools: clean.tools } : {}),
      }, { signal: ac.signal });
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') send({ t: ev.delta.text });
      }
      const m = await stream.finalMessage();
      send({ m: { content: m.content, stop_reason: m.stop_reason, stop_details: m.stop_details || null } });
    } catch (e) {
      const code = errCode(e);
      if (code !== 'cancelled') console.error('ask failed', code, e.status || '', e.message);
      if (!res.writableEnded) send({ e: code });
    }
    res.end();
  });
}
