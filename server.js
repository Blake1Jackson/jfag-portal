// Jackson Family Ag portal server.
// Serves the Profit Index and the documents/team pages behind a sign-in.
// All data access goes through this server with the Supabase service key;
// the browser never talks to the database directly.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { createClient } from '@supabase/supabase-js';
import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';
import { ROOT, ROLES, FIELDS, FILE_KINDS, esc, page, normEmail, isEmail } from './lib.js';
import { register as registerFarm } from './farm.js';
import { registerAsk, askEnabled } from './ask.js';

const env = k => process.env[k] || '';
const SUPABASE_URL = env('SUPABASE_URL');
const ANON = env('SUPABASE_ANON_KEY');
const SERVICE = env('SUPABASE_SERVICE_ROLE_KEY');
const SITE_URL = (env('SITE_URL') || 'http://localhost:10000').replace(/\/$/, '');
const SERVICE_TOKEN = env('SERVICE_TOKEN'); // lets scheduled jobs write market prices
const BUCKET = 'farm-docs';
const PORT = +env('PORT') || 10000;

if (!SUPABASE_URL || !ANON || !SERVICE) console.warn('Supabase env vars missing: sign-in will not work until they are set.');
const admin = SUPABASE_URL && SERVICE ? createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

const app = express();
// Express 4 does not catch rejected promises from async handlers; without this a
// database or storage error would hang the request and crash the process.
for (const m of ['get', 'post', 'put', 'delete']) {
  const orig = app[m].bind(app);
  app[m] = (route, ...hs) => (hs.length ? orig(route, ...hs.map(h => typeof h === 'function' && h.length < 4 ? (req, res, next) => { try { const r = h(req, res, next); if (r && typeof r.catch === 'function') r.catch(next); } catch (e) { next(e); } } : h)) : orig(route));
}
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  if (SITE_URL.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use(express.static(path.join(ROOT, 'public'), { index: false, maxAge: '1h' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// ---------- auth ----------
function sb(req, res) {
  return createServerClient(SUPABASE_URL, ANON, {
    cookies: {
      getAll: () => parseCookieHeader(req.headers.cookie ?? ''),
      setAll: list => list.forEach(({ name, value, options }) =>
        res.append('Set-Cookie', serializeCookieHeader(name, value, { ...options, httpOnly: true, secure: SITE_URL.startsWith('https://'), sameSite: 'lax', path: '/' }))),
    },
  });
}

async function audit(email, action, target, detail) {
  try { await admin.from('audit_log').insert({ email, action, target, detail: detail ?? null }); } catch { /* never block on logging */ }
}

async function member(email) {
  const { data } = await admin.from('members').select('*').eq('email', normEmail(email)).maybeSingle();
  return data && data.active ? data : null;
}

async function currentUser(req, res) {
  if (!admin) return null;
  const { data } = await sb(req, res).auth.getUser();
  const email = data?.user?.email;
  if (!email) return null;
  const m = await member(email);
  if (!m) return null;
  if (!m.last_seen || Date.now() - new Date(m.last_seen).getTime() > 3600e3)
    admin.from('members').update({ last_seen: new Date().toISOString() }).eq('email', m.email).then(() => {}, () => {});
  return m;
}

function requireUser({ api = false } = {}) {
  return async (req, res, next) => {
    // Scheduled jobs (price updates) authenticate with a bearer token instead of a session.
    const auth = req.headers.authorization || '';
    if (api && SERVICE_TOKEN && auth === `Bearer ${SERVICE_TOKEN}`) { req.user = { email: 'scheduled-job', role: 'owner', service: true }; return next(); }
    try {
      const u = await currentUser(req, res);
      if (u) { req.user = u; return next(); }
    } catch (e) { console.error('auth', e.message); }
    if (api) return res.status(401).json({ error: 'signed_out' });
    res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  };
}
const can = (u, what) => !!ROLES[u?.role]?.[what];
const safeNext = n => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//')) ? n : '/';

function loginPage({ msg = '', err = '', email = '', step = 'email', next = '/' } = {}) {
  const body = `<div class="login card"><img src="/logo.svg" alt="">
  <h1 style="text-align:center">Sign in</h1>
  ${err ? `<p class="err">${esc(err)}</p>` : ''}${msg ? `<p class="ok">${esc(msg)}</p>` : ''}
  ${step === 'email' ? `<form method="post" action="/auth/login"><input type="hidden" name="next" value="${esc(next)}">
    <label>Email<input name="email" type="email" required autocomplete="email" autofocus value="${esc(email)}"></label>
    <p><button style="width:100%">Email me a sign-in link</button></p></form>
    <p class="small mute">No password. We email you a link and a 6-digit code.</p>`
  : `<form method="post" action="/auth/verify"><input type="hidden" name="email" value="${esc(email)}"><input type="hidden" name="next" value="${esc(next)}">
    <label>6-digit code from the email<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,8}" required autofocus></label>
    <p><button style="width:100%">Sign in</button></p></form>
    <p class="small mute">Or just tap the link in the email on this device. <a href="/login">Use a different email</a></p>`}
  </div>`;
  return page({ title: 'Sign in', body });
}

app.get('/login', (req, res) => res.send(loginPage({ next: safeNext(req.query.next) })));

app.post('/auth/login', async (req, res) => {
  const email = normEmail(req.body.email), next = safeNext(req.body.next);
  if (!isEmail(email)) return res.send(loginPage({ err: 'Enter a valid email.', email, next }));
  if (!admin) return res.send(loginPage({ err: 'The portal is not connected to its database yet.', email, next }));
  const m = await member(email);
  if (!m) { await audit(email, 'login_refused', null); return res.send(loginPage({ err: 'That email is not on the access list. Ask Blake or Reed to add you.', email, next })); }
  const { error } = await sb(req, res).auth.signInWithOtp({
    email, options: { shouldCreateUser: true, emailRedirectTo: `${SITE_URL}/auth/callback?next=${encodeURIComponent(next)}` },
  });
  if (error) return res.send(loginPage({ err: `Couldn't send the email: ${error.message}`, email, next }));
  res.send(loginPage({ step: 'code', email, next, msg: `Check ${email} for your sign-in link and code.` }));
});

app.post('/auth/verify', async (req, res) => {
  const email = normEmail(req.body.email), next = safeNext(req.body.next);
  if (!admin) return res.send(loginPage({ err: 'The portal is not connected to its database yet.', email, next }));
  const { error } = await sb(req, res).auth.verifyOtp({ email, token: String(req.body.code || '').trim(), type: 'email' });
  if (error) return res.send(loginPage({ step: 'code', email, next, err: 'That code did not work. Try again or request a new email.' }));
  await audit(email, 'login', null);
  res.redirect(next);
});

app.get('/auth/callback', async (req, res) => {
  const next = safeNext(req.query.next);
  if (!admin) return res.send(loginPage({ err: 'The portal is not connected to its database yet.', next }));
  const client = sb(req, res);
  let error = null;
  if (req.query.code) ({ error } = await client.auth.exchangeCodeForSession(String(req.query.code)));
  else if (req.query.token_hash) ({ error } = await client.auth.verifyOtp({ token_hash: String(req.query.token_hash), type: String(req.query.type || 'email') }));
  else {
    // Invite links put the session in the URL fragment, which only the browser can read.
    return res.send(`<!doctype html><meta charset="utf-8"><p>Signing you in…</p><script>
      const h=new URLSearchParams(location.hash.slice(1));
      if(h.get('access_token')){fetch('/auth/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({access_token:h.get('access_token'),refresh_token:h.get('refresh_token')})}).then(r=>location.replace(r.ok?${JSON.stringify(next).replace(/</g, '\\u003c')}:'/login'))}
      else location.replace('/login');</script>`);
  }
  if (error) return res.send(loginPage({ err: 'That sign-in link has expired or was already used. Request a new one.', next }));
  const { data } = await client.auth.getUser();
  if (data?.user?.email) await audit(data.user.email, 'login', null);
  res.redirect(next);
});

app.post('/auth/session', express.json(), async (req, res) => {
  if (!admin) return res.status(503).end();
  const { access_token, refresh_token } = req.body || {};
  const { data, error } = await sb(req, res).auth.setSession({ access_token, refresh_token });
  if (error || !data?.user || !(await member(data.user.email))) return res.status(401).end();
  await audit(data.user.email, 'login', 'invite');
  res.status(204).end();
});

app.post('/auth/logout', async (req, res) => {
  try { if (admin) await sb(req, res).auth.signOut(); } catch { /* already signed out */ }
  res.redirect('/login');
});

// ---------- Profit Index ----------
// The Profit Index is a single HTML page built in Claude. Here it runs unchanged:
// a small shim stands in for its storage and file upload, backed by this server.
const PI_FILE = path.join(ROOT, 'profit-index', 'index.html');
let piCache = null;
function profitIndexHtml() {
  if (piCache) return piCache;
  let h = fs.readFileSync(PI_FILE, 'utf8');
  h = h.replace(/<head>/i, '<head><script src="/claude-shim.js"></script><link rel="stylesheet" href="/portal-bar.css">');
  piCache = h;
  return h;
}
function profitIndexAllowed(u) { return can(u, 'money') && !u.fields; }

app.get('/', requireUser(), (req, res) => {
  if (!profitIndexAllowed(req.user)) return res.redirect('/documents');
  res.set('Cache-Control', 'no-store');
  res.type('html').send(profitIndexHtml());
});

app.get('/api/me', requireUser({ api: true }), (req, res) => {
  const u = req.user;
  res.json({ email: u.email, name: u.name, role: u.role, write: can(u, 'write'), team: can(u, 'team'), ask: askEnabled() && profitIndexAllowed(u) });
});

// Shared records, addressed the way Profit Index pages address them:
// doc("settings/main"), doc("uploads/u123"), collection("seedsales_orders").doc(id).
const NAME = /^[a-z][a-z0-9_]{0,40}$/;
const DOC_ID = /^[A-Za-z0-9_.-]{1,120}$/;
function splitPath(p) {
  const [c, id, extra] = String(p).split('/');
  return extra === undefined && NAME.test(c || '') && DOC_ID.test(id || '') ? [c, id] : null;
}
// The scheduled price job may only write market prices.
const serviceOk = (u, c) => !u.service || c === 'market';

app.get('/api/doc/*', requireUser({ api: true }), async (req, res) => {
  const k = splitPath(req.params[0]);
  if (!k) return res.status(400).json({ error: 'bad_path' });
  const { data, error } = await admin.from('coll_docs').select('data, updated_at').eq('collection', k[0]).eq('id', k[1]).maybeSingle();
  if (error) return res.status(500).json({ error: 'db' });
  res.set('Cache-Control', 'no-store').json(data ? { exists: true, ...data } : { exists: false });
});

app.put('/api/doc/*', requireUser({ api: true }), express.json({ limit: '8mb' }), async (req, res) => {
  const k = splitPath(req.params[0]);
  if (!k) return res.status(400).json({ error: 'bad_path' });
  if (!can(req.user, 'write') || !serviceOk(req.user, k[0])) return res.status(403).json({ error: 'not_granted' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'bad_body' });
  const row = { collection: k[0], id: k[1], data: req.body, updated_at: new Date().toISOString(), updated_by: req.user.email };
  const { error } = await admin.from('coll_docs').upsert(row);
  if (error) return res.status(500).json({ error: 'db' });
  res.json({ ok: true, updated_at: row.updated_at });
});

app.delete('/api/doc/*', requireUser({ api: true }), async (req, res) => {
  const k = splitPath(req.params[0]);
  if (!k) return res.status(400).json({ error: 'bad_path' });
  if (!can(req.user, 'write') || !serviceOk(req.user, k[0])) return res.status(403).json({ error: 'not_granted' });
  const { error } = await admin.from('coll_docs').delete().eq('collection', k[0]).eq('id', k[1]);
  if (error) return res.status(500).json({ error: 'db' });
  await audit(req.user.email, 'record_deleted', k.join('/'));
  res.json({ ok: true });
});

// Whole collection. Pass ?stamp= from the last read to get {same:true} when nothing changed.
app.get('/api/col/:name', requireUser({ api: true }), async (req, res) => {
  const c = req.params.name;
  if (!NAME.test(c)) return res.status(400).json({ error: 'bad_path' });
  res.set('Cache-Control', 'no-store');
  const head = await admin.from('coll_docs').select('updated_at', { count: 'exact' }).eq('collection', c).order('updated_at', { ascending: false }).limit(1);
  if (head.error) return res.status(500).json({ error: 'db' });
  const stamp = `${head.count || 0}:${head.data?.[0]?.updated_at || ''}`;
  if (req.query.stamp === stamp) return res.json({ same: true, stamp });
  const { data, error } = await admin.from('coll_docs').select('id, data').eq('collection', c).limit(20000);
  if (error) return res.status(500).json({ error: 'db' });
  res.json({ stamp, docs: data });
});

// ---------- files ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 20 } });
const safeName = n => String(n || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';

async function storeFile(user, f, meta) {
  const id = crypto.randomUUID();
  const storage_path = `${meta.scope}/${id}/${safeName(f.originalname)}`;
  const { error } = await admin.storage.from(BUCKET).upload(storage_path, f.buffer, { contentType: f.mimetype || 'application/octet-stream', upsert: false });
  if (error) throw new Error(error.message);
  const row = { id, storage_path, name: f.originalname, content_type: f.mimetype, size_bytes: f.size, uploaded_by: user.email, ...meta };
  const { error: e2 } = await admin.from('files').insert(row);
  if (e2) { await admin.storage.from(BUCKET).remove([storage_path]); throw new Error(e2.message); }
  await audit(user.email, 'file_uploaded', id, { name: f.originalname, ...meta });
  return row;
}

async function removeFile(user, id) {
  const { data } = await admin.from('files').select('storage_path, name').eq('id', id).maybeSingle();
  if (!data) return false;
  const { error } = await admin.from('files').update({ deleted_at: new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
  // Keep the stored object for 30 days in case it was removed by mistake; a cleanup job can purge later.
  await audit(user.email, 'file_removed', id, { name: data.name });
  return true;
}

async function fileAllowed(user, id) {
  const { data } = await admin.from('files').select('*').eq('id', id).is('deleted_at', null).maybeSingle();
  if (!data) return null;
  if (user.fields && !(data.scope === 'field' && user.fields.includes(data.field))) return null;
  if (!can(user, 'money') && data.scope === 'opp') return null;
  return data;
}

// Used by the Profit Index shim (opportunity documents).
app.post('/api/assets', requireUser({ api: true }), upload.single('file'), async (req, res) => {
  if (!can(req.user, 'write')) return res.status(403).json({ error: 'not_granted' });
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  try {
    const r = await storeFile(req.user, req.file, { scope: 'opp' });
    res.json({ id: r.id, sizeBytes: r.size_bytes, contentType: r.content_type, name: r.name });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/assets/:id', requireUser({ api: true }), async (req, res) => {
  if (!can(req.user, 'write')) return res.status(403).json({ error: 'not_granted' });
  const f = /^[0-9a-f-]{36}$/i.test(req.params.id) ? await fileAllowed(req.user, req.params.id) : null;
  if (!f || f.scope !== 'opp') return res.status(404).json({ error: 'not_found' });
  res.json({ ok: await removeFile(req.user, f.id) });
});

// Opens a file through a link that expires in 5 minutes.
app.get('/_blob/:id', requireUser(), async (req, res) => {
  const f = /^[0-9a-f-]{36}$/i.test(req.params.id) ? await fileAllowed(req.user, req.params.id) : null;
  if (!f) return res.status(404).send(page({ title: 'Not found', user: req.user, body: '<h1>File not found</h1><p class="mute">It may have been removed, or you may not have access to it.</p>' }));
  const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(f.storage_path, 300, req.query.dl ? { download: f.name } : undefined);
  if (error) return res.status(500).send('Could not open the file.');
  await audit(req.user.email, 'file_opened', f.id);
  res.redirect(data.signedUrl);
});

// ---------- documents by field ----------
const fieldsFor = u => u.fields ? FIELDS.filter(f => u.fields.includes(f.name)) : FIELDS;
const fmtDate = d => d ? new Date(d + (String(d).length === 10 ? 'T12:00:00' : '')).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const daysTo = d => Math.round((new Date(d + 'T12:00:00') - Date.now()) / 864e5);

app.get('/documents', requireUser(), async (req, res) => {
  const u = req.user, fl = fieldsFor(u), names = fl.map(f => f.name);
  const [{ data: files }, { data: cons }] = await Promise.all([
    admin.from('files').select('field').eq('scope', 'field').is('deleted_at', null).in('field', names),
    admin.from('contracts').select('*').in('field', names),
  ]);
  const count = {}; (files || []).forEach(f => { count[f.field] = (count[f.field] || 0) + 1; });
  const byField = {}; (cons || []).forEach(c => { (byField[c.field] = byField[c.field] || []).push(c); });
  const soon = (cons || []).flatMap(c => [['Notice due', c.notice_by], ['Lease ends', c.ends_on]].filter(([, d]) => d && daysTo(d) <= 180 && daysTo(d) >= -30).map(([what, d]) => ({ c, what, d })))
    .sort((a, b) => a.d.localeCompare(b.d));
  const body = `<h1>Documents</h1>
  ${soon.length ? `<div class="card"><h2>Coming up</h2><table>${soon.map(s => `<tr><td>${esc(fmtDate(s.d))}</td><td>${s.what}</td><td><a href="/documents/${encodeURIComponent(s.c.field)}">${esc(s.c.field)}</a></td><td class="mute">${esc(s.c.landlord || '')}</td><td class="${daysTo(s.d) < 60 ? 'err' : 'warn'}">${daysTo(s.d) < 0 ? 'past' : daysTo(s.d) + ' days'}</td></tr>`).join('')}</table></div>` : ''}
  <div class="card"><input id="q" type="search" aria-label="Find a field" placeholder="Find a field" oninput="for(const r of document.querySelectorAll('tbody tr'))r.hidden=!r.dataset.n.includes(this.value.toLowerCase())" style="margin-bottom:10px">
  <div class="wrap"><table><thead><tr><th>Field</th><th>Farm</th><th>County</th><th>Acres</th><th>Contract</th><th>Files</th></tr></thead><tbody>
  ${fl.map(f => { const c = (byField[f.name] || [])[0]; return `<tr data-n="${esc((f.name + ' ' + f.farm + ' ' + f.county).toLowerCase())}"><td><a href="/documents/${encodeURIComponent(f.name)}">${esc(f.name)}</a></td><td>${esc(f.farm)}</td><td>${esc(f.county)}, ${esc(f.state)}</td><td>${f.acres?.toFixed(1) ?? ''}</td><td>${c ? esc(c.landlord || c.kind) + (c.ends_on ? ` <span class="mute small">to ${esc(fmtDate(c.ends_on))}</span>` : '') : '<span class="mute">–</span>'}</td><td>${count[f.name] || ''}</td></tr>`; }).join('')}
  </tbody></table></div></div>`;
  res.send(page({ title: 'Documents', user: u, body, active: 'documents' }));
});

function fieldOr404(req, res) {
  const f = fieldsFor(req.user).find(x => x.name === req.params.field);
  if (!f) res.status(404).send(page({ title: 'Not found', user: req.user, body: '<h1>Field not found</h1><p><a href="/documents">All fields</a></p>' }));
  return f;
}

app.get('/documents/:field', requireUser(), async (req, res) => {
  const f = fieldOr404(req, res); if (!f) return;
  const u = req.user, w = can(u, 'write'), money = can(u, 'money');
  const [{ data: files }, { data: cons }] = await Promise.all([
    admin.from('files').select('*').eq('scope', 'field').eq('field', f.name).is('deleted_at', null).order('created_at', { ascending: false }),
    admin.from('contracts').select('*').eq('field', f.name).order('ends_on', { ascending: false, nullsFirst: true }),
  ]);
  const conForm = (c = {}) => `<form method="post" action="/documents/${encodeURIComponent(f.name)}/contract" class="grid">
    <input type="hidden" name="id" value="${esc(c.id || '')}">
    <label>Landlord<input name="landlord" value="${esc(c.landlord || '')}"></label>
    <label>Type<select name="kind">${['cash rent', 'crop share', 'flex', 'owned', 'custom', 'other'].map(k => `<option${c.kind === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
    <label>Acres<input name="acres" type="number" step="0.1" value="${esc(c.acres ?? f.acres ?? '')}"></label>
    ${money ? `<label>Rent $/ac<input name="rent_per_ac" type="number" step="0.01" value="${esc(c.rent_per_ac ?? '')}"></label>` : ''}
    <label>Starts<input name="starts_on" type="date" value="${esc(c.starts_on || '')}"></label>
    <label>Ends<input name="ends_on" type="date" value="${esc(c.ends_on || '')}"></label>
    <label>Notice due by<input name="notice_by" type="date" value="${esc(c.notice_by || '')}"></label>
    <label>Signed copy<select name="file_id"><option value="">–</option>${(files || []).map(x => `<option value="${x.id}"${c.file_id === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    <label style="grid-column:1/-1">Notes<textarea name="note" rows="2">${esc(c.note || '')}</textarea></label>
    <div><button>${c.id ? 'Save contract' : 'Add contract'}</button></div></form>`;
  const body = `<p class="small"><a href="/documents">← All fields</a></p>
  <h1>${esc(f.name)}</h1><p class="mute">${esc(f.farm)} · ${esc(f.county)} County, ${esc(f.state)} · ${f.acres?.toFixed(1) ?? '?'} ac · ${esc(f.entity)}${f.lat ? ` · <a href="https://www.google.com/maps?q=${f.lat},${f.lon}" target="_blank" rel="noopener">Map</a>` : ''}</p>
  <div class="card"><h2>Land contract</h2>
   ${(cons || []).map(c => `<details${(cons || []).length === 1 ? '' : ''}><summary><b>${esc(c.landlord || c.kind)}</b> <span class="mute">${esc(c.kind)}${money && c.rent_per_ac != null ? ` · $${(+c.rent_per_ac).toFixed(2)}/ac` : ''}${c.ends_on ? ` · ends ${esc(fmtDate(c.ends_on))}` : ''}${c.notice_by ? ` · notice by ${esc(fmtDate(c.notice_by))}` : ''}</span>${c.file_id ? ` · <a href="/_blob/${c.file_id}" target="_blank">signed copy</a>` : ''}</summary>
     ${w ? conForm(c) + `<form method="post" action="/contracts/${c.id}/delete" onsubmit="return confirm('Delete this contract record? The uploaded file stays.')"><button class="danger" style="margin-top:8px">Delete contract record</button></form>` : `<p>${esc(c.note || '')}</p>`}</details>`).join('') || '<p class="mute">No contract on file yet.</p>'}
   ${w ? `<details${(cons || []).length ? '' : ' open'} style="margin-top:10px"><summary>+ Add a contract</summary>${conForm()}</details>` : ''}
  </div>
  <div class="card"><h2>Files</h2>
   ${(files || []).length ? `<div class="wrap"><table><tr><th>File</th><th>Type</th><th>Size</th><th>Added</th><th></th></tr>${files.map(x => `<tr><td><a href="/_blob/${x.id}" target="_blank" rel="noopener">${esc(x.name)}</a>${x.note ? `<div class="small mute">${esc(x.note)}</div>` : ''}</td><td>${esc(x.kind || '')}</td><td>${kb(+x.size_bytes || 0)}</td><td>${esc(fmtDate(x.created_at.slice(0, 10)))} <span class="small mute">${esc((x.uploaded_by || '').split('@')[0])}</span></td><td>${w ? `<form method="post" action="/files/${x.id}/delete" onsubmit="return confirm('Remove ${esc(String(x.name).replace(/['"\\]/g, ''))}?')"><button class="link">Remove</button></form>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="mute">No files yet.</p>'}
   ${w ? `<form method="post" action="/documents/${encodeURIComponent(f.name)}/upload" enctype="multipart/form-data" class="row" style="margin-top:12px">
     <label>File(s)<input type="file" name="files" multiple required></label>
     <label>Type<select name="kind">${FILE_KINDS.map(k => `<option>${k}</option>`).join('')}</select></label>
     <label>Note<input name="note" placeholder="optional"></label><button>Upload</button></form><p class="small mute">PDFs, photos, spreadsheets. Up to 50 MB each.</p>` : ''}
  </div>`;
  res.send(page({ title: f.name, user: u, body, active: 'documents' }));
});

app.post('/documents/:field/upload', requireUser(), upload.array('files', 20), async (req, res) => {
  const f = fieldOr404(req, res); if (!f) return;
  if (!can(req.user, 'write')) return res.status(403).send('View only');
  const kind = FILE_KINDS.includes(req.body.kind) ? req.body.kind : 'Other';
  for (const file of req.files || []) await storeFile(req.user, file, { scope: 'field', field: f.name, kind, note: String(req.body.note || '').slice(0, 500) || null });
  res.redirect(`/documents/${encodeURIComponent(f.name)}`);
});

app.post('/documents/:field/contract', requireUser(), async (req, res) => {
  const f = fieldOr404(req, res); if (!f) return;
  if (!can(req.user, 'write')) return res.status(403).send('View only');
  const b = req.body, num = v => v === '' || v == null ? null : +v, dt = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null;
  const row = { field: f.name, landlord: b.landlord || null, kind: b.kind || 'cash rent', acres: num(b.acres), starts_on: dt(b.starts_on), ends_on: dt(b.ends_on), notice_by: dt(b.notice_by), file_id: /^[0-9a-f-]{36}$/i.test(b.file_id || '') ? b.file_id : null, note: b.note || null, updated_by: req.user.email, updated_at: new Date().toISOString() };
  if (can(req.user, 'money')) row.rent_per_ac = num(b.rent_per_ac);
  const { error } = b.id ? await admin.from('contracts').update(row).eq('id', b.id).eq('field', f.name) : await admin.from('contracts').insert(row);
  if (error) throw new Error('contract save failed: ' + error.message);
  await audit(req.user.email, 'contract_saved', f.name, { landlord: row.landlord });
  res.redirect(`/documents/${encodeURIComponent(f.name)}`);
});

app.post('/contracts/:id/delete', requireUser(), async (req, res) => {
  if (!can(req.user, 'write')) return res.status(403).send('View only');
  const { data } = await admin.from('contracts').select('field').eq('id', req.params.id).maybeSingle();
  if (data && fieldsFor(req.user).some(f => f.name === data.field)) {
    const { error } = await admin.from('contracts').delete().eq('id', req.params.id);
    if (error) throw new Error('contract delete failed: ' + error.message);
    await audit(req.user.email, 'contract_deleted', data.field);
  }
  res.redirect(data ? `/documents/${encodeURIComponent(data.field)}` : '/documents');
});

app.post('/files/:id/delete', requireUser(), async (req, res) => {
  if (!can(req.user, 'write')) return res.status(403).send('View only');
  const f = await fileAllowed(req.user, req.params.id);
  if (f) await removeFile(req.user, f.id);
  res.redirect(f?.field ? `/documents/${encodeURIComponent(f.field)}` : '/documents');
});

// ---------- team ----------
app.get('/team', requireUser(), async (req, res) => {
  if (!can(req.user, 'team')) return res.redirect('/');
  const [{ data: ms }, { data: log }] = await Promise.all([
    admin.from('members').select('*').order('invited_at'),
    admin.from('audit_log').select('*').order('at', { ascending: false }).limit(40),
  ]);
  const roleSel = (r, name = 'role') => `<select name="${name}">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}"${r === k ? ' selected' : ''}>${v.label}</option>`).join('')}</select>`;
  const body = `<h1>Team</h1>
  <div class="card"><h2>Who has access</h2><div class="wrap"><table><tr><th>Name</th><th>Email</th><th>Access</th><th>Last seen</th><th></th></tr>
  ${(ms || []).map(m => `<tr${m.active ? '' : ' class="mute"'}><td>${esc(m.name)}</td><td>${esc(m.email)}</td><td>
    <form method="post" action="/team/role" class="row" style="gap:4px"><input type="hidden" name="email" value="${esc(m.email)}">${roleSel(m.role)}<button class="ghost">Save</button></form></td>
    <td class="small">${m.last_seen ? esc(new Date(m.last_seen).toLocaleString('en-US', { timeZone: 'America/Chicago' })) : '<span class="mute">never</span>'}</td>
    <td>${m.email === req.user.email ? '<span class="mute small">you</span>' : `<form method="post" action="/team/${m.active ? 'remove' : 'restore'}"><input type="hidden" name="email" value="${esc(m.email)}"><button class="${m.active ? 'danger' : 'ghost'}">${m.active ? 'Remove' : 'Restore'}</button></form>`}</td></tr>`).join('')}
  </table></div></div>
  <div class="card"><h2>Add someone</h2><form method="post" action="/team/invite" class="row">
   <label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Access${roleSel('owner')}</label><button>Add and email invite</button></form>
   <p class="small mute">They get an email to sign in. Removing someone cuts off access right away.</p></div>
  <div class="card"><h2>Recent activity</h2><div class="wrap"><table>${(log || []).map(l => `<tr><td class="small">${esc(new Date(l.at).toLocaleString('en-US', { timeZone: 'America/Chicago' }))}</td><td>${esc(l.email || '')}</td><td>${esc(l.action.replace(/_/g, ' '))}</td><td class="small mute">${esc(l.detail?.name || l.target || '')}</td></tr>`).join('')}</table></div></div>`;
  res.send(page({ title: 'Team', user: req.user, body, active: 'team' }));
});

app.post('/team/invite', requireUser(), async (req, res) => {
  if (!can(req.user, 'team')) return res.redirect('/');
  const email = normEmail(req.body.email), role = ROLES[req.body.role] ? req.body.role : 'viewer';
  if (!isEmail(email)) return res.redirect('/team');
  const { error: e1 } = await admin.from('members').upsert({ email, name: String(req.body.name || '').slice(0, 80), role, active: true, invited_by: req.user.email });
  if (e1) throw new Error('member save failed: ' + e1.message);
  const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${SITE_URL}/auth/callback` });
  // Already has a login: nothing to send; they can sign in from the login page.
  await audit(req.user.email, 'member_added', email, { role, invite: error ? error.message : 'sent' });
  res.redirect('/team');
});

app.post('/team/role', requireUser(), async (req, res) => {
  if (!can(req.user, 'team') || !ROLES[req.body.role]) return res.redirect('/team');
  const email = normEmail(req.body.email);
  if (email === req.user.email && req.body.role !== 'owner') return res.redirect('/team'); // can't lock yourself out
  const { error } = await admin.from('members').update({ role: req.body.role }).eq('email', email);
  if (error) throw new Error('role save failed: ' + error.message);
  await audit(req.user.email, 'member_role', email, { role: req.body.role });
  res.redirect('/team');
});

for (const [action, active] of [['remove', false], ['restore', true]]) {
  app.post(`/team/${action}`, requireUser(), async (req, res) => {
    if (!can(req.user, 'team')) return res.redirect('/');
    const email = normEmail(req.body.email);
    if (email !== req.user.email) {
      const { error } = await admin.from('members').update({ active }).eq('email', email);
      if (error) throw new Error('member update failed: ' + error.message);
      // Every request re-checks the access list, so removal takes effect on their next click.
      await audit(req.user.email, active ? 'member_restored' : 'member_removed', email);
    }
    res.redirect('/team');
  });
}

// ---------- crop plans, grain contracts, bins (farm.js) ----------
// They live in the same record store as the Profit Index, so its pages can read them.
const store = {
  async list(c) { const { data, error } = await admin.from('coll_docs').select('id, data').eq('collection', c).limit(20000); if (error) throw new Error(error.message); return data; },
  async get(c, id) { const { data, error } = await admin.from('coll_docs').select('data').eq('collection', c).eq('id', id).maybeSingle(); if (error) throw new Error(error.message); return data?.data ?? null; },
  async put(c, id, data, user) { const { error } = await admin.from('coll_docs').upsert({ collection: c, id, data, updated_at: new Date().toISOString(), updated_by: user?.email || null }); if (error) throw new Error(error.message); },
  async del(c, id) { const { error } = await admin.from('coll_docs').delete().eq('collection', c).eq('id', id); if (error) throw new Error(error.message); },
};
registerFarm(app, { store, requireUser, can, audit });
registerAsk(app, { requireUser, allowed: profitIndexAllowed, audit });

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  const big = err.code === 'LIMIT_FILE_SIZE';
  if (req.path.startsWith('/api/')) return res.status(big ? 413 : 500).json({ error: big ? 'too_large' : 'server_error' });
  res.status(big ? 413 : 500).send(page({ title: 'Not saved', body: `<h1>Not saved</h1><p>${big ? 'That file is over 50 MB.' : 'Something went wrong and nothing was saved. Go back and try again.'}</p><p><a href="javascript:history.back()">Go back</a></p>` }));
});

if (process.env.NODE_ENV !== 'test') app.listen(PORT, () => console.log(`JFAG portal on :${PORT}`));
export default app;
