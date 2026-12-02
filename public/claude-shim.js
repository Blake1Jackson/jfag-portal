// Stands in for the Claude artifact runtime so the Profit Index runs unchanged in the portal.
// window.claude.use("db")     -> shared records in the portal database
//     db.doc("coll/id").get/set/delete/onSnapshot
//     db.collection("coll").get/onSnapshot, .doc(id).get/set/delete/onSnapshot
// window.claude.use("assets") -> uploads to the portal's private file storage (upload, delete)
// window.claude.use("user")   -> the signed-in person (id, name, email)
// window.claude.use("sample") -> Claude answers with page tools, through POST /api/ask
// Also adds the portal-only pages to the Profit Index side menu folders.
(function () {
  const POLL_MS = 20000;
  async function api(method, url, body) {
    const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash); throw Object.assign(new Error('signed out'), { code: 'signed_out' }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { code: j.error || 'error' });
    return j;
  }
  const enc = p => p.split('/').map(encodeURIComponent).join('/');
  const docSnap = (id, j) => ({ id, exists: !!j.exists, data: () => j.data, metadata: { hasPendingWrites: false } });

  // One poller per path, shared by every listener; a write anywhere refreshes the matching collection.
  const colls = {};
  function poller(fetchFn) {
    const subs = new Set(); let timer = null;
    const p = {
      last: null,
      async refresh(force) {
        try { const s = await fetchFn(force); if (s) subs.forEach(x => x.next(s)); }
        catch (e) { subs.forEach(x => x.error && x.error(e)); }
      },
      listen(next, error) {
        const s = { next, error }; subs.add(s);
        if (!timer) { p.refresh(true); timer = setInterval(() => { if (!document.hidden) p.refresh(); }, POLL_MS); }
        else p.refresh(true);
        return () => subs.delete(s);
      },
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && timer) p.refresh(); });
    return p;
  }

  function collection(name) {
    if (colls[name]) return colls[name].api;
    const base = '/api/col/' + encodeURIComponent(name);
    let stamp = null, cache = null;
    const qsnap = docs => { const d = docs.map(x => ({ id: x.id, exists: true, data: () => x.data })); return { docs: d, size: d.length, empty: !d.length, forEach: f => d.forEach(f), metadata: { hasPendingWrites: false } }; };
    const pl = poller(async force => {
      const j = await api('GET', base + (stamp && !force ? '?stamp=' + encodeURIComponent(stamp) : ''));
      if (j.same) return null;
      const changed = j.stamp !== stamp; stamp = j.stamp; cache = j.docs;
      return changed || force ? qsnap(cache) : null;
    });
    const apiObj = {
      id: name,
      onSnapshot: (next, error) => pl.listen(next, error),
      async get() { const j = await api('GET', base); return qsnap(j.docs); },
      doc: id => doc(name + '/' + id),
    };
    colls[name] = { api: apiObj, refresh: () => pl.refresh() };
    return apiObj;
  }

  const docs = {};
  function doc(path) {
    if (docs[path]) return docs[path];
    const url = '/api/doc/' + enc(path), [coll, id] = path.split('/');
    let last;
    const touched = () => { if (colls[coll]) colls[coll].refresh(); };
    const pl = poller(async force => {
      const j = await api('GET', url);
      const s = j.exists ? j.updated_at : 'none';
      if (!force && s === last) return null;
      last = s; return docSnap(id, j);
    });
    return (docs[path] = {
      id,
      onSnapshot: (next, error) => pl.listen(next, error),
      async get() { return docSnap(id, await api('GET', url)); },
      async set(data) { const j = await api('PUT', url, data); last = j.updated_at; touched(); return j; },
      async delete() { const j = await api('DELETE', url); last = 'none'; touched(); return j; },
    });
  }

  const assets = {
    async upload(file, opts) {
      const fd = new FormData(); fd.append('file', file, file.name);
      const r = await fetch('/api/assets', { method: 'POST', body: fd, credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(j.error || 'upload failed'), { code: j.error });
      return j;
    },
    async delete(id) { return api('DELETE', '/api/assets/' + encodeURIComponent(id)); },
  };

  // use("sample"): the Profit Index "Ask the farm" bar. Runs the tool loop here in the page:
  // the server streams Claude's reply, the page's own tool functions run on tool_use, and their
  // results go back on the next call. Same call shape as the Claude artifact runtime.
  const askErr = (code, text) => Object.assign(new Error(code), { code, text: text || '' });
  async function askRound(body, signal, onDelta) {
    let r;
    try { r = await fetch('/api/ask', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }); }
    catch (e) { throw askErr(e && e.name === 'AbortError' ? 'cancelled' : 'network'); }
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash); throw askErr('session_expired'); }
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw askErr(j.error || 'error'); }
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = '', msg = null;
    const line = l => { if (!l.trim()) return; const o = JSON.parse(l); if (o.t) onDelta(o.t); else if (o.m) msg = o.m; else if (o.e) throw askErr(o.e); };
    try {
      for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); } }
      line(buf);
    } catch (e) { if (e && e.code) throw e; throw askErr(e && e.name === 'AbortError' ? 'cancelled' : 'network'); }
    if (!msg) throw askErr('empty_completion');
    return msg;
  }
  async function sample(turns, opts = {}) {
    const tools = opts.tools || [], byName = {};
    tools.forEach(t => { byName[t.name] = t; });
    const defs = tools.map(t => ({ name: t.name, description: t.description || '', input_schema: t.inputSchema || t.input_schema || { type: 'object', properties: {} } }));
    const messages = (Array.isArray(turns) ? turns : [{ role: 'user', content: String(turns) }]).map(t => ({ role: t.role, content: t.content }));
    const parts = [];
    for (let round = 0; round < 12; round++) {
      let cur = '';
      const msg = await askRound({ messages, tools: defs }, opts.signal, d => { cur += d; if (opts.onText) opts.onText({ text: parts.concat(cur).filter(Boolean).join('\n\n') }); });
      if (cur) parts.push(cur);
      const text = parts.join('\n\n');
      if (msg.stop_reason === 'refusal') throw askErr('refused', text);
      if (msg.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: msg.content }); continue; }
      if (msg.stop_reason !== 'tool_use') return { text, truncated: msg.stop_reason === 'max_tokens' };
      messages.push({ role: 'assistant', content: msg.content });
      const results = await Promise.all(msg.content.filter(b => b.type === 'tool_use').map(async b => {
        const t = byName[b.name];
        try {
          if (!t || typeof t.execute !== 'function') throw new Error('Unknown tool ' + b.name);
          const out = await t.execute(b.input || {});
          let s = typeof out === 'string' ? out : JSON.stringify(out);
          if (s === undefined) s = 'null';
          if (s.length > 150000) s = s.slice(0, 150000) + '\n[cut short]';
          return { type: 'tool_result', tool_use_id: b.id, content: s };
        } catch (e) {
          return { type: 'tool_result', tool_use_id: b.id, content: String((e && e.message) || e), is_error: true };
        }
      }));
      if (opts.signal && opts.signal.aborted) throw askErr('cancelled', text);
      messages.push({ role: 'user', content: results });
    }
    throw askErr('empty_completion', parts.join('\n\n'));
  }

  const meP = api('GET', '/api/me').catch(() => null);
  const user = { id: async () => (await meP)?.email || null, name: async () => { const m = await meP; return m ? (m.name || m.email) : null; }, email: async () => (await meP)?.email || null };
  window.claude = window.claude || {};
  window.claude.use = async function (cap) {
    const m = await meP;
    if (!m) return null;
    if (cap === 'db') return { doc, collection };
    if (cap === 'assets') return m.write ? assets : null;
    if (cap === 'user') return user;
    if (cap === 'sample') return m.ask ? sample : null;
    return null;
  };

  // Portal pages slot into the Profit Index side menu, in the same folders.
  const PORTAL_LINKS = { mkt: [['/grain', 'Contracts'], ['/bins', 'Bins']], plan: [['/plan', 'Crop plan']] };
  document.addEventListener('DOMContentLoaded', async () => {
    const m = await meP;
    const side = document.querySelector('nav.side');
    if (!side || !m) return;
    const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.textContent = text; a.dataset.portal = ''; return a; };
    for (const [k, list] of Object.entries(PORTAL_LINKS)) {
      const box = side.querySelector('.nf[data-nf="' + k + '"] .nfi');
      if (box) list.forEach(([h, t]) => box.append(link(h, t)));
    }
    const admin = document.createElement('div');
    admin.className = 'nf'; admin.dataset.nf = 'admin';
    admin.innerHTML = '<button type="button" class="nfh" aria-expanded="false">Admin</button><div class="nfi"></div>';
    const items = admin.querySelector('.nfi');
    items.append(link('/documents', 'Documents'));
    if (m.team) items.append(link('/team', 'Team'));
    const planGroup = side.querySelector('.nf[data-nf="plan"]');
    if (planGroup) planGroup.after(admin); else side.append(admin);
    let open = []; try { open = JSON.parse(localStorage.getItem('jfag-nav') || '[]'); } catch (e) {}
    const setOpen = o => { admin.classList.toggle('open', o); admin.firstChild.setAttribute('aria-expanded', o); };
    setOpen(open.includes('admin'));
    admin.firstChild.addEventListener('click', () => {
      const o = !admin.classList.contains('open'); setOpen(o);
      try { let a = JSON.parse(localStorage.getItem('jfag-nav') || '[]').filter(x => x !== 'admin'); if (o) a.push('admin'); localStorage.setItem('jfag-nav', JSON.stringify(a)); } catch (e) {}
    });
    const who = document.createElement('div');
    who.id = 'portalWho';
    who.innerHTML = '<div class="nsep"></div><span class="w"></span><form method="post" action="/auth/logout"><button>Sign out</button></form>';
    who.querySelector('.w').textContent = m.name || m.email;
    side.append(who);
  });
})();
