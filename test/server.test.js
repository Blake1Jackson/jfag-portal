// Server checks that run without Supabase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
// Fake project: nothing here makes a network call (no session cookie means no lookup).
Object.assign(process.env, { SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' });
const { default: app } = await import('../server.js');

test('server basics without a database', async () => {
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(base + '/healthz')).status, 200);
    // Signed out: pages redirect to sign-in, APIs say 401, files are never public.
    for (const p of ['/', '/documents', '/team', '/_blob/00000000-0000-4000-8000-000000000000']) {
      const r = await fetch(base + p, { redirect: 'manual' });
      assert.equal(r.status, 302, p); assert.match(r.headers.get('location'), /^\/login/);
    }
    assert.equal((await fetch(base + '/api/doc/settings/main')).status, 401);
    assert.equal((await fetch(base + '/api/col/uploads')).status, 401);
    // Source, data and config files are not served.
    for (const p of ['/server.js', '/.env', '/package.json', '/data/fields_master.csv', '/profit-index/index.html', '/render.yaml'])
      assert.notEqual((await fetch(base + p, { redirect: 'manual' })).status, 200, p);
    // The sign-in callback can't be used to inject script through ?next=
    const h = await (await fetch(base + '/auth/callback?next=' + encodeURIComponent('/</script><script>alert(1)</script>'))).text();
    assert.match(h, /Signing you in/);
    assert.ok(!h.includes('</script><script>alert'), 'next is escaped');
    assert.equal((await fetch(base + '/auth/callback?next=//evil.com')).status, 200);
    const h2 = await (await fetch(base + '/auth/callback?next=//evil.com')).text();
    assert.ok(!h2.includes('evil.com'), 'off-site next is dropped');
  } finally { srv.close(); }
});
