// Stands in for the Claude artifact runtime so the Profit Index runs unchanged in the portal.
// window.claude.use("db")     -> shared documents stored in the portal database
// window.claude.use("assets") -> file uploads stored in the portal's private file storage
(function () {
  const POLL_MS = 20000;
  async function api(method, url, body) {
    const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash); throw Object.assign(new Error('signed out'), { code: 'signed_out' }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { code: j.error || 'error' });
    return j;
  }
  const snap = (j, pending) => ({ exists: !!j.exists, data: () => j.data, metadata: { hasPendingWrites: !!pending } });

  // "uploads/x", "imports/x", "prices/x" and "seedsales_*/x" are records in a collection.
  const COLL_DOC = /^(seedsales_[a-z]+|uploads|imports|prices)\/([A-Za-z0-9_-]+)$/;
  function doc(path) {
    const cm = COLL_DOC.exec(path);
    if (cm) {
      const c = collection(cm[1]), d = c.doc(cm[2]);
      const one = s => { const x = s.docs.find(y => y.id === cm[2]); return x ? { exists: true, data: x.data, metadata: { hasPendingWrites: false } } : { exists: false, data: () => undefined, metadata: { hasPendingWrites: false } }; };
      return { id: cm[2], set: d.set, delete: d.delete, async get() { return one(await c.get()); }, onSnapshot(next, error) { return c.onSnapshot(s => next(one(s)), error); } };
    }
    const url = '/api/doc/' + path;
    let last = null; const subs = new Set(); let timer = null;
    async function refresh() {
      try {
        const j = await api('GET', url);
        const stamp = j.exists ? j.updated_at : 'none';
        if (stamp !== last) { last = stamp; subs.forEach(s => s.next(snap(j))); }
      } catch (e) { subs.forEach(s => s.error && s.error(e)); }
    }
    function start() { if (!timer) { refresh(); timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS); } }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && timer) refresh(); });
    return {
      onSnapshot(next, error) { const s = { next, error }; subs.add(s); start(); return () => subs.delete(s); },
      async get() { return snap(await api('GET', url)); },
      async set(data) { const j = await api('PUT', url, data); last = j.updated_at; return j; },
    };
  }

  const colls = {};
  function collection(name) { return colls[name] || (colls[name] = makeCollection(name)); }
  function makeCollection(name) {
    const base = '/api/col/' + encodeURIComponent(name);
    let last = null; const subs = new Set(); let timer = null;
    const qsnap = j => { const docs = j.docs.map(d => ({ id: d.id, exists: true, data: () => d.data })); return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f), metadata: { hasPendingWrites: false } }; };
    async function refresh(force) {
      try { const j = await api('GET', base); if (force || j.stamp !== last) { last = j.stamp; const s = qsnap(j); subs.forEach(x => x.next(s)); } }
      catch (e) { subs.forEach(x => x.error && x.error(e)); }
    }
    function start() { if (!timer) { refresh(); timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS); } }
    return {
      onSnapshot(next, error) { const s = { next, error }; subs.add(s); if (timer) refresh(true); else start(); return () => subs.delete(s); },
      async get() { return qsnap(await api('GET', base)); },
      doc(id) {
        const u = base + '/' + encodeURIComponent(id);
        return {
          id,
          async set(data) { const j = await api('PUT', u, data); refresh(); return j; },
          async delete() { const j = await api('DELETE', u); refresh(); return j; },
        };
      },
    };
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

  let me = null;
  const meP = api('GET', '/api/me').then(m => (me = m)).catch(() => null);
  window.claude = window.claude || {};
  window.claude.use = async function (cap) {
    const m = await meP;
    if (cap === 'db') return { doc, collection };
    if (cap === 'assets') return m && m.write ? assets : null;
    if (cap === 'user') return m ? { async id() { return m.email; }, async name() { return m.name || m.email; } } : null;
    return null;
  };

  // Portal bar across the top of the Profit Index.
  document.addEventListener('DOMContentLoaded', async () => {
    const m = await meP;
    const bar = document.createElement('div');
    bar.id = 'portalBar';
    bar.innerHTML = '<a class="b" href="/">Jackson Family Ag</a><a href="/documents">Documents</a>' + (m && m.team ? '<a href="/team">Team</a>' : '') +
      '<span class="sp"></span><span class="w"></span><form method="post" action="/auth/logout"><button>Sign out</button></form>';
    if (m) bar.querySelector('.w').textContent = m.name || m.email;
    document.body.prepend(bar);
  });
})();
