// Crop plans, grain contracts and bins: the pieces that replace Harvest Profit.
// Everything is stored in the shared record store (coll_docs), so the Profit Index
// can read the same records: crop_plans, grain_contracts, bins, bin_moves, prices.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, FIELDS, esc, page } from './lib.js';

export const CROPS = [['corn', 'Corn'], ['soy', 'Soybeans'], ['wheat', 'Wheat'], ['cover', 'Cover crops']];
const CROP = Object.fromEntries(CROPS);
const GRAIN = CROPS.filter(([k]) => k !== 'cover');
const SEED_UNIT = { corn: 80000, soy: 140000 };          // seeds per bag/unit
const RATE_UNITS = ['gal/ac', 'qt/ac', 'pt/ac', 'floz/ac', 'lb/ac', 'oz/ac', 'ton/ac', 'unit/ac'];
const PRICE_PER = ['gal', 'qt', 'pt', 'fl oz', 'tote (250 gal)', 'tote (275 gal)', 'lb', 'cwt', 'ton', 'unit'];
// Rate unit -> [base, multiplier to base]; price "per" -> multiplier from per-unit price to per-base price.
const RATE_BASE = { 'gal/ac': ['gal', 1], 'qt/ac': ['gal', 0.25], 'pt/ac': ['gal', 0.125], 'floz/ac': ['gal', 1 / 128], 'lb/ac': ['lb', 1], 'oz/ac': ['lb', 1 / 16], 'ton/ac': ['lb', 2000], 'unit/ac': ['unit', 1] };
const PER_BASE = { gal: { gal: 1, qt: 4, pt: 8, 'fl oz': 128, oz: 128, 'tote (250 gal)': 1 / 250, 'tote (275 gal)': 1 / 275 }, lb: { lb: 1, ton: 1 / 2000, cwt: 1 / 100, oz: 16 }, unit: { unit: 1 } };
const BUYERS = ['CGB Mount Vernon', 'Valero Mount Vernon'];
const CTYPES = ['Cash', 'Forward', 'HTA', 'Basis', 'Min price', 'Delayed price', 'Other'];

export const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'x';
const mon = m => m ? new Date(m + '-15T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';
const nid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
const f1 = v => v == null || isNaN(v) ? '' : (+v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f0 = v => v == null || isNaN(v) ? '' : Math.round(+v).toLocaleString('en-US');
const usd = (v, d = 2) => v == null || isNaN(v) ? '' : '$' + (+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const arr = v => v == null ? [] : Array.isArray(v) ? v : [v];
const opt = (list, cur) => list.map(x => { const [v, l] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const fieldNames = FIELDS.map(f => f.name);

// ---------- cost math (shared with the Profit Index's Add data prices) ----------
export function inputCostAc(line, price) {
  if (!price || !(+price.price > 0) || !(+line.rate > 0)) return null;
  const rb = RATE_BASE[line.unit]; if (!rb) return null;
  const f = PER_BASE[rb[0]]?.[price.per || rb[0]]; if (!f) return null;
  return +line.rate * rb[1] * +price.price * f;
}
export function seedCostAc(v, crop, price) {
  if (!price || !(+price.price > 0) || !(+v.rate > 0)) return null;
  const per = +price.per || SEED_UNIT[crop] || 1;
  return +v.rate / per * +price.price;
}
export function planCost(p, prices) {
  const P = prices || {}, yr = p.year;
  const pr = name => P[slug(yr + '-' + name)];
  let seed = 0, seedAc = 0, seedPriced = 0, fert = 0, chem = 0, other = 0, n = 0, priced = 0;
  const vac = p.varieties.reduce((a, v) => a + (+v.acres || 0), 0) || 1;
  for (const v of p.varieties) { const c = seedCostAc(v, p.crop, pr('Seed: ' + v.name)); seedAc += +v.acres || 0; if (c != null) { seed += c * (+v.acres || 0); seedPriced += +v.acres || 0; } }
  seed = seed / vac;
  for (const l of p.inputs) {
    n++; const c = inputCostAc(l, pr(l.product)); if (c == null) continue; priced++;
    const t = c * (+l.passes || 1);
    if (l.type === 'fert') fert += t; else if (l.type === 'chem') chem += t; else other += t;
  }
  other += +p.other_cost_ac || 0;
  return { seed, fert, chem, other, total: seed + fert + chem + other, inputs: n, priced, seedPriced: seedAc ? seedPriced / seedAc : 1 };
}

// ---------- page pieces ----------
const css = `<style>
.tbar{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:end;margin:0 0 14px}.tbar form{margin:0}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.tot td{font-weight:600;border-top:2px solid var(--ink)}
.edt td{padding:4px}.edt input,.edt select{padding:6px}.edt .w{min-width:10em}
.fill{height:10px;background:var(--line);border-radius:5px;overflow:hidden;min-width:80px}.fill i{display:block;height:100%;background:var(--green)}
.ctab{display:flex;gap:6px;margin:0 0 10px;flex-wrap:wrap}.ctab a{padding:5px 12px;border:1px solid var(--line);border-radius:99px;color:var(--ink);text-decoration:none;font-size:14px}.ctab a.on{background:var(--ink);color:var(--bg)}
h2 small{font-weight:400;color:var(--mute);font-size:14px}
</style>`;
const yearSel = (y, base) => `<form method="get" action="${base}"><label>Year<select name="year" onchange="this.form.submit()">${opt([2025, 2026, 2027, 2028], y)}</select></label></form>`;
const addRowJs = `<script>document.addEventListener('click',e=>{const b=e.target.closest('[data-addrow]');if(!b)return;const t=document.getElementById(b.dataset.addrow),r=t.querySelector('tr.tpl');const c=r.cloneNode(true);c.classList.remove('tpl');c.hidden=false;c.querySelectorAll('input').forEach(i=>i.value='');t.querySelector('tbody').appendChild(c)});
document.addEventListener('click',e=>{const b=e.target.closest('[data-rmrow]');if(b)b.closest('tr').remove()});</script>`;

export function register(app, { store, requireUser, can, audit }) {
  const W = (req, res) => { if (can(req.user, 'write')) return true; res.status(403).send(page({ title: 'View only', user: req.user, body: '<h1>View only</h1><p>Your access can view but not change this.</p>' })); return false; };
  const pricesFor = async () => Object.fromEntries((await store.list('prices')).map(d => [d.id, d.data]));
  const back = (res, url) => res.redirect(303, url);

  // ================= Crop plan =================
  app.get('/plan', requireUser(), async (req, res) => {
    const u = req.user, year = +req.query.year || 2026, w = can(u, 'write');
    const [all, prices] = await Promise.all([store.list('crop_plans'), pricesFor()]);
    const plans = all.map(d => ({ id: d.id, ...d.data })).filter(p => +p.year === year);
    const prev = all.filter(d => +d.data.year === year - 1).length;
    const planned = new Set(plans.map(p => p.field));
    const body = `${css}<h1>Crop plan</h1>
    <div class="tbar">${yearSel(year, '/plan')}
     ${w ? `<a class="btn" href="/plan/edit?year=${year}">+ Add a field plan</a>` : ''}
     ${w && !plans.length && year === 2026 ? `<form method="post" action="/plan/load2026"><button class="ghost">Load 2026 from John Deere records</button></form>` : ''}
     ${w && !plans.length && prev ? `<form method="post" action="/plan/copy"><input type="hidden" name="year" value="${year}"><button class="ghost">Copy ${year - 1} plan into ${year}</button></form>` : ''}
    </div>
    ${!plans.length ? `<div class="card"><p class="mute">No plans for ${year} yet.</p></div>` : ''}
    ${CROPS.map(([k, label]) => {
      const rows = plans.filter(p => p.crop === k).sort((a, b) => a.field.localeCompare(b.field));
      if (!rows.length) return '';
      let ac = 0, bu = 0, cost = 0, costAc = 0, yac = 0;
      const tr = rows.map(p => {
        const c = planCost(p, prices); ac += +p.acres || 0;
        if (+p.exp_yield) { bu += p.exp_yield * p.acres; yac += +p.acres; }
        if (c.total) { cost += c.total * p.acres; costAc += +p.acres; }
        const vs = p.varieties.slice().sort((a, b) => (b.acres || 0) - (a.acres || 0));
        const rate = vs.length && vs[0].rate ? f0(vs[0].rate) : '';
        return `<tr><td><a href="/plan/edit?id=${encodeURIComponent(p.id)}">${esc(p.field)}</a></td><td class="num">${f1(p.acres)}</td>
          <td>${esc(vs.slice(0, 2).map(v => v.name).join(', '))}${vs.length > 2 ? ` <span class="mute small">+${vs.length - 2}</span>` : ''}</td><td class="num">${rate}</td>
          <td class="num">${f1(p.exp_yield)}</td><td class="num">${c.total ? usd(c.total, 0) : ''}${c.inputs ? ` <span class="small mute">${c.priced}/${c.inputs} priced</span>` : ''}</td></tr>`;
      }).join('');
      return `<div class="card"><h2>${label} <small>${f1(ac)} ac</small></h2><div class="wrap"><table>
        <tr><th>Field</th><th class="num">Acres</th><th>${k === 'cover' ? 'Seed' : 'Hybrid / variety'}</th><th class="num">${k === 'cover' ? 'Rate' : 'Seeds/ac'}</th><th class="num">Exp. bu/ac</th><th class="num">Inputs $/ac</th></tr>
        ${tr}<tr class="tot"><td>${rows.length} fields</td><td class="num">${f1(ac)}</td><td></td><td></td><td class="num">${yac ? f1(bu / yac) : ''}</td><td class="num">${costAc ? usd(cost / costAc, 0) : ''}</td></tr></table></div></div>`;
    }).join('')}
    ${plans.length ? `<div class="card"><h2>Not planned for ${year}</h2><p class="small">${FIELDS.filter(f => !planned.has(f.name)).map(f => w ? `<a href="/plan/edit?year=${year}&field=${encodeURIComponent(f.name)}">${esc(f.name)}</a>` : esc(f.name)).join(' · ') || '<span class="mute">Every field has a plan.</span>'}</p></div>` : ''}
    <p class="small mute">Input $/ac uses the prices on the Profit Index's Add data page (or typed here), times each product's rate. "Priced" counts the products that have a price.</p>`;
    res.send(page({ title: 'Crop plan', user: u, body, active: 'plan' }));
  });

  app.get('/plan/edit', requireUser(), async (req, res) => {
    const u = req.user, w = can(u, 'write');
    let p;
    if (req.query.id) { const d = await store.get('crop_plans', String(req.query.id)); if (!d) return res.status(404).send(page({ title: 'Not found', user: u, body: '<h1>Plan not found</h1><p><a href="/plan">Crop plan</a></p>' })); p = { id: req.query.id, ...d }; }
    else p = { year: +req.query.year || 2026, field: fieldNames.includes(req.query.field) ? req.query.field : '', crop: 'corn', acres: FIELDS.find(f => f.name === req.query.field)?.acres ?? null, exp_yield: null, varieties: [], inputs: [], other_cost_ac: null, notes: '' };
    const prices = await pricesFor(), pr = name => prices[slug(p.year + '-' + name)] || {};
    const c = p.id ? planCost(p, prices) : null;
    const vrow = (v = {}, tpl) => `<tr${tpl ? ' class="tpl" hidden' : ''}><td><input name="v_name" class="w" value="${esc(v.name || '')}" list="hyb"></td><td><input name="v_acres" type="number" step="0.1" value="${esc(v.acres ?? '')}"></td><td><input name="v_rate" type="number" step="1" value="${esc(v.rate ?? '')}"></td><td><input name="v_price" type="number" step="0.01" value="${esc(v.name ? pr('Seed: ' + v.name).price ?? '' : '')}"></td><td><button type="button" class="link" data-rmrow>✕</button></td></tr>`;
    const irow = (l = {}, tpl) => { const q = l.product ? pr(l.product) : {}; const def = (RATE_BASE[l.unit] || ['gal'])[0];
      return `<tr${tpl ? ' class="tpl" hidden' : ''}><td><select name="i_type">${opt([['fert', 'Fertilizer'], ['chem', 'Chemical'], ['other', 'Other']], l.type || 'fert')}</select></td><td><input name="i_product" class="w" value="${esc(l.product || '')}"></td>
        <td><input name="i_rate" type="number" step="0.01" value="${esc(l.rate ?? '')}"></td><td><select name="i_unit">${opt(RATE_UNITS, l.unit || 'gal/ac')}</select></td><td><input name="i_passes" type="number" step="1" min="1" value="${esc(l.passes || 1)}" style="width:4em"></td>
        <td><input name="i_price" type="number" step="0.01" value="${esc(q.price ?? '')}"></td><td><select name="i_per">${opt(PRICE_PER, q.per || (def === 'unit' ? 'unit' : def))}</select></td>
        <td class="num small">${l.product ? usd(inputCostAc(l, prices[slug(p.year + '-' + l.product)]) * (l.passes || 1)) : ''}</td><td><button type="button" class="link" data-rmrow>✕</button></td></tr>`; };
    const hybrids = [...new Set((await store.list('crop_plans')).flatMap(d => (d.data.varieties || []).map(v => v.name)))].sort();
    const dis = w ? '' : ' disabled';
    const body = `${css}<p class="small"><a href="/plan?year=${p.year}">← ${p.year} crop plan</a></p>
    <h1>${p.field ? esc(p.field) : 'New field plan'} <small class="mute">${p.year}${p.id ? ' · ' + CROP[p.crop] : ''}</small></h1>
    ${c ? `<div class="card"><div class="grid"><div><b>${usd(c.total, 0)}</b><div class="small mute">inputs $/ac</div></div><div><b>${usd(c.seed, 0)}</b><div class="small mute">seed</div></div><div><b>${usd(c.fert, 0)}</b><div class="small mute">fertilizer</div></div><div><b>${usd(c.chem, 0)}</b><div class="small mute">chemical</div></div><div><b>${usd(c.other, 0)}</b><div class="small mute">other</div></div></div>
      <p class="small mute" style="margin:8px 0 0">${c.priced} of ${c.inputs} products priced${c.seedPriced < 1 ? ', some seed not priced' : ''}.</p></div>` : ''}
    <form method="post" action="/plan/save"><fieldset${dis} style="border:0;padding:0;margin:0">
    <input type="hidden" name="id" value="${esc(p.id || '')}">
    <div class="card"><div class="grid">
      <label>Field<select name="field" required>${p.field ? '' : '<option value="">Pick a field</option>'}${opt(fieldNames, p.field)}</select></label>
      <label>Year<input name="year" type="number" value="${esc(p.year)}" required></label>
      <label>Crop<select name="crop">${opt(CROPS, p.crop)}</select></label>
      <label>Acres<input name="acres" type="number" step="0.1" value="${esc(p.acres ?? '')}"></label>
      <label>Expected yield bu/ac<input name="exp_yield" type="number" step="0.1" value="${esc(p.exp_yield ?? '')}"></label>
      <label>Other cost $/ac<input name="other_cost_ac" type="number" step="0.01" value="${esc(p.other_cost_ac ?? '')}" placeholder="custom work, etc."></label>
    </div><label style="margin-top:10px">Notes<textarea name="notes" rows="2">${esc(p.notes || '')}</textarea></label></div>
    <div class="card"><h2>Seed</h2><datalist id="hyb">${hybrids.map(h => `<option value="${esc(h)}">`).join('')}</datalist>
      <div class="wrap"><table class="edt" id="vt"><thead><tr><th>Hybrid / variety</th><th>Acres</th><th>Seeds/ac</th><th>$ per unit <span class="small mute">(corn 80K, beans 140K)</span></th><th></th></tr></thead><tbody>${vrow({}, true)}${p.varieties.map(v => vrow(v)).join('')}${p.varieties.length ? '' : vrow()}</tbody></table></div>
      ${w ? '<button type="button" class="ghost" data-addrow="vt">+ Add hybrid</button>' : ''}</div>
    <div class="card"><h2>Fertilizer and chemical</h2>
      <div class="wrap"><table class="edt" id="it"><thead><tr><th>Type</th><th>Product</th><th>Rate</th><th>Unit</th><th>Passes</th><th>Price</th><th>Per</th><th class="num">$/ac</th><th></th></tr></thead><tbody>${irow({}, true)}${p.inputs.map(l => irow(l)).join('')}${p.inputs.length ? '' : irow()}</tbody></table></div>
      ${w ? '<button type="button" class="ghost" data-addrow="it">+ Add product</button>' : ''}
      <p class="small mute">A price typed here is saved for every field that uses the product in ${p.year}, and shows on the Profit Index's Add data page.</p></div>
    ${w ? `<p class="row" style="justify-content:flex-start"><button>Save plan</button></p>` : ''}</fieldset></form>
    ${w && p.id ? `<form method="post" action="/plan/delete" onsubmit="return confirm('Delete this field plan?')"><input type="hidden" name="id" value="${esc(p.id)}"><button class="danger">Delete plan</button></form>` : ''}
    ${addRowJs}`;
    res.send(page({ title: p.field || 'Field plan', user: u, body, active: 'plan' }));
  });

  app.post('/plan/save', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const b = req.body, year = Math.round(+b.year) || 2026, crop = CROP[b.crop] ? b.crop : 'corn';
    if (!fieldNames.includes(b.field)) return back(res, `/plan?year=${year}`);
    const id = `${year}-${slug(b.field)}-${crop}`;
    const old = b.id ? await store.get('crop_plans', b.id) : null;
    const V = arr(b.v_name).map((name, i) => ({ name: String(name).trim(), acres: num(arr(b.v_acres)[i]), rate: num(arr(b.v_rate)[i]), price: num(arr(b.v_price)[i]) })).filter(v => v.name);
    const I = arr(b.i_product).map((product, i) => ({ type: ['fert', 'chem', 'other'].includes(arr(b.i_type)[i]) ? arr(b.i_type)[i] : 'other', product: String(product).trim(), rate: num(arr(b.i_rate)[i]), unit: RATE_UNITS.includes(arr(b.i_unit)[i]) ? arr(b.i_unit)[i] : 'gal/ac', passes: Math.max(1, Math.round(num(arr(b.i_passes)[i]) || 1)), price: num(arr(b.i_price)[i]), per: PRICE_PER.includes(arr(b.i_per)[i]) ? arr(b.i_per)[i] : null })).filter(l => l.product);
    const plan = { year, field: b.field, crop, acres: num(b.acres), exp_yield: num(b.exp_yield), other_cost_ac: num(b.other_cost_ac), notes: String(b.notes || '').slice(0, 2000),
      varieties: V.map(({ name, acres, rate }) => ({ name, acres, rate })), inputs: I.map(({ type, product, rate, unit, passes }) => ({ type, product, rate, unit, passes })),
      source: old?.source || 'entered', updated: new Date().toISOString(), by: req.user.email };
    await store.put('crop_plans', id, plan, req.user);
    if (b.id && b.id !== id) await store.del('crop_plans', b.id);
    // Prices typed on the plan go to the shared price list (same records as Add data).
    const prices = await pricesFor();
    const setPrice = async (product, price, per) => {
      const k = slug(year + '-' + product), cur = prices[k] || {};
      if (price == null && cur.price == null) return;
      if (cur.price === price && (per == null || cur.per === per)) return;
      await store.put('prices', k, { ...cur, product, year: String(year), price, ...(per != null ? { per } : {}), at: new Date().toISOString(), by: req.user.email, src: cur.src || 'Crop plan' }, req.user);
    };
    for (const v of V) await setPrice('Seed: ' + v.name, v.price, null);
    for (const l of I) await setPrice(l.product, l.price, l.per);
    await audit(req.user.email, 'plan_saved', id);
    back(res, `/plan/edit?id=${encodeURIComponent(id)}`);
  });

  app.post('/plan/delete', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const d = await store.get('crop_plans', String(req.body.id || ''));
    if (d) { await store.del('crop_plans', req.body.id); await audit(req.user.email, 'plan_deleted', req.body.id); }
    back(res, `/plan?year=${d?.year || 2026}`);
  });

  app.post('/plan/load2026', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const have = new Set((await store.list('crop_plans')).map(d => d.id));
    const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'plan_seed_2026.json'), 'utf8'));
    let n = 0;
    for (const p of seed) { const id = `${p.year}-${slug(p.field)}-${p.crop}`; if (have.has(id)) continue; await store.put('crop_plans', id, { ...p, updated: new Date().toISOString(), by: req.user.email }, req.user); n++; }
    await audit(req.user.email, 'plan_loaded', '2026', { n });
    back(res, '/plan?year=2026');
  });

  app.post('/plan/copy', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const year = Math.round(+req.body.year); if (!year) return back(res, '/plan');
    const all = await store.list('crop_plans'), have = new Set(all.map(d => d.id));
    for (const d of all.filter(d => +d.data.year === year - 1)) {
      const p = d.data, id = `${year}-${slug(p.field)}-${p.crop}`; if (have.has(id)) continue;
      await store.put('crop_plans', id, { ...p, year, source: `copied from ${year - 1}`, updated: new Date().toISOString(), by: req.user.email }, req.user);
    }
    await audit(req.user.email, 'plan_copied', String(year));
    back(res, `/plan?year=${year}`);
  });

  // ================= Bins (needed by contracts for delivered bushels) =================
  async function binState() {
    const [bins, moves] = await Promise.all([store.list('bins'), store.list('bin_moves')]);
    const B = bins.map(d => ({ id: d.id, ...d.data })).sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
    const M = moves.map(d => ({ id: d.id, ...d.data })).sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.at || '').localeCompare(String(a.at || '')));
    const inv = {}; // bin -> crop -> bu
    for (const m of M) { const s = (+m.bu || 0) * (m.dir === 'out' ? -1 : 1); inv[m.bin] = inv[m.bin] || {}; inv[m.bin][m.crop] = (inv[m.bin][m.crop] || 0) + s; }
    return { B, M, inv };
  }

  // ================= Grain contracts =================
  async function contractState() {
    const [cs, { M }] = await Promise.all([store.list('grain_contracts'), binState()]);
    const hauled = {}; M.filter(m => m.dir === 'out' && m.contract).forEach(m => { hauled[m.contract] = (hauled[m.contract] || 0) + (+m.bu || 0); });
    return cs.map(d => {
      const c = { id: d.id, ...d.data };
      c.price = c.cash != null ? +c.cash : (c.futures != null && c.basis != null ? +c.futures + +c.basis : null);
      c.delivered = (+c.delivered_manual || 0) + (hauled[c.id] || 0);
      c.open = Math.max(0, (+c.bushels || 0) - c.delivered);
      return c;
    });
  }

  app.get('/grain', requireUser(), async (req, res) => {
    const u = req.user, w = can(u, 'write'), year = +req.query.year || 2026;
    const all = await contractState(), C = all.filter(c => +c.crop_year === year).sort((a, b) => String(a.delivery || '').localeCompare(String(b.delivery || '')));
    const { inv } = await binState();
    const stored = {}; Object.values(inv).forEach(x => Object.entries(x).forEach(([k, v]) => { stored[k] = (stored[k] || 0) + v; }));
    const edit = req.query.edit ? all.find(c => c.id === req.query.edit) : null;
    const form = (c = {}) => `<form method="post" action="/grain/save" class="grid"><input type="hidden" name="id" value="${esc(c.id || '')}">
      <label>Crop<select name="crop">${opt(GRAIN, c.crop || 'corn')}</select></label><label>Crop year<input name="crop_year" type="number" value="${esc(c.crop_year || year)}"></label>
      <label>Buyer<input name="buyer" list="buyers" value="${esc(c.buyer || '')}" required></label><label>Contract #<input name="number" value="${esc(c.number || '')}"></label>
      <label>Type<select name="type">${opt(CTYPES, c.type || 'Cash')}</select></label><label>Date made<input name="date" type="date" value="${esc(c.date || '')}"></label>
      <label>Delivery month<input name="delivery" type="month" value="${esc(c.delivery || '')}"></label><label>Bushels<input name="bushels" type="number" step="1" value="${esc(c.bushels ?? '')}" required></label>
      <label>Futures $/bu<input name="futures" type="number" step="0.0025" value="${esc(c.futures ?? '')}"></label><label>Basis $/bu<input name="basis" type="number" step="0.0025" value="${esc(c.basis ?? '')}"></label>
      <label>Cash price $/bu<input name="cash" type="number" step="0.0025" value="${esc(c.cash ?? '')}" placeholder="futures + basis"></label><label>Delivered bu (not from bins)<input name="delivered_manual" type="number" step="1" value="${esc(c.delivered_manual ?? '')}"></label>
      <label style="grid-column:1/-1">Notes<input name="notes" value="${esc(c.notes || '')}"></label><div><button>${c.id ? 'Save contract' : 'Add contract'}</button>${c.id ? ` <a class="small" href="/grain?year=${year}">cancel</a>` : ''}</div></form>`;
    const sum = GRAIN.map(([k, l]) => {
      const r = C.filter(c => c.crop === k); if (!r.length && !stored[k]) return '';
      const bu = r.reduce((a, c) => a + (+c.bushels || 0), 0), del = r.reduce((a, c) => a + c.delivered, 0), open = r.reduce((a, c) => a + c.open, 0);
      const pb = r.filter(c => c.price != null), pbu = pb.reduce((a, c) => a + (+c.bushels || 0), 0);
      return `<tr><td>${l}</td><td class="num">${f0(bu)}</td><td class="num">${pbu ? usd(pb.reduce((a, c) => a + c.price * c.bushels, 0) / pbu) : ''}</td><td class="num">${f0(del)}</td><td class="num">${f0(open)}</td><td class="num">${stored[k] ? f0(stored[k]) : ''}</td><td class="num">${stored[k] ? f0(stored[k] - open) : ''}</td></tr>`;
    }).join('');
    const body = `${css}<h1>Grain contracts</h1><div class="tbar">${yearSel(year, '/grain')}</div><datalist id="buyers">${BUYERS.map(b => `<option value="${b}">`).join('')}</datalist>
    ${sum ? `<div class="card"><div class="wrap"><table><tr><th></th><th class="num">Contracted bu</th><th class="num">Avg price</th><th class="num">Delivered</th><th class="num">Left to deliver</th><th class="num">In bins now</th><th class="num">Unsold in bins</th></tr>${sum}</table></div></div>` : ''}
    <div class="card"><h2>${year} contracts</h2>${C.length ? `<div class="wrap"><table><tr><th>Crop</th><th>Buyer</th><th>Type</th><th>Delivery</th><th class="num">Bushels</th><th class="num">Futures</th><th class="num">Basis</th><th class="num">Price</th><th class="num">Delivered</th><th class="num">Open</th><th></th></tr>
      ${C.map(c => `<tr${c.open === 0 ? ' class="mute"' : ''}><td>${CROP[c.crop] || ''}</td><td>${esc(c.buyer)}${c.number ? ` <span class="small mute">#${esc(c.number)}</span>` : ''}</td><td>${esc(c.type || '')}</td><td>${esc(mon(c.delivery))}</td><td class="num">${f0(c.bushels)}</td><td class="num">${c.futures != null ? usd(c.futures, 4).replace(/0+$/, '').replace(/\.$/, '') : ''}</td><td class="num">${c.basis != null ? (c.basis < 0 ? '−' : '+') + usd(Math.abs(c.basis), 2) : ''}</td><td class="num">${c.price != null ? usd(c.price) : ''}</td><td class="num">${f0(c.delivered)}</td><td class="num">${c.open ? f0(c.open) : '✓'}</td>
        <td>${w ? `<a class="small" href="/grain?year=${year}&edit=${encodeURIComponent(c.id)}">edit</a>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="mute">No contracts for this crop year yet.</p>'}</div>
    ${w ? `<div class="card"><h2>${edit ? 'Edit contract' : 'Add a contract'}</h2>${form(edit || {})}
      ${edit ? `<form method="post" action="/grain/delete" onsubmit="return confirm('Delete this contract?')" style="margin-top:10px"><input type="hidden" name="id" value="${esc(edit.id)}"><button class="danger">Delete contract</button></form>` : ''}</div>` : ''}
    <p class="small mute">Delivered counts bushels hauled out of the bins against the contract (Bins page) plus any typed here for grain sent straight from the field.</p>`;
    res.send(page({ title: 'Grain contracts', user: u, body, active: 'grain' }));
  });

  app.post('/grain/save', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const b = req.body, id = b.id && /^[A-Za-z0-9_.-]{1,120}$/.test(b.id) ? b.id : nid('gc');
    const c = { crop: GRAIN.some(([k]) => k === b.crop) ? b.crop : 'corn', crop_year: Math.round(+b.crop_year) || 2026, buyer: String(b.buyer || '').slice(0, 80), number: String(b.number || '').slice(0, 40),
      type: CTYPES.includes(b.type) ? b.type : 'Other', date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : null, delivery: /^\d{4}-\d{2}$/.test(b.delivery || '') ? b.delivery : null,
      bushels: num(b.bushels), futures: num(b.futures), basis: num(b.basis), cash: num(b.cash), delivered_manual: num(b.delivered_manual), notes: String(b.notes || '').slice(0, 500), updated: new Date().toISOString(), by: req.user.email };
    await store.put('grain_contracts', id, c, req.user);
    await audit(req.user.email, 'contract_saved', id, { name: `${c.buyer} ${c.bushels} bu ${c.crop}` });
    back(res, `/grain?year=${c.crop_year}`);
  });

  app.post('/grain/delete', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const d = await store.get('grain_contracts', String(req.body.id || ''));
    if (d) { await store.del('grain_contracts', req.body.id); await audit(req.user.email, 'contract_deleted', req.body.id, { name: `${d.buyer} ${d.bushels} bu` }); }
    back(res, `/grain?year=${d?.crop_year || 2026}`);
  });

  // ================= Bins page =================
  app.get('/bins', requireUser(), async (req, res) => {
    const u = req.user, w = can(u, 'write');
    const [{ B, M, inv }, cs] = await Promise.all([binState(), contractState()]);
    const cap = B.reduce((a, b) => a + (+b.capacity || 0), 0);
    const tot = {}; Object.values(inv).forEach(x => Object.entries(x).forEach(([k, v]) => { tot[k] = (tot[k] || 0) + v; }));
    const used = Object.values(tot).reduce((a, v) => a + v, 0);
    const binName = Object.fromEntries(B.map(b => [b.id, b.name]));
    const open = cs.filter(c => c.open > 0);
    const editBin = req.query.bin ? B.find(b => b.id === req.query.bin) : null;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    const body = `${css}<h1>Bins</h1>
    <div class="card"><div class="wrap"><table><tr><th></th><th class="num">Bushels</th><th class="num">Share of space</th></tr>
      ${GRAIN.filter(([k]) => tot[k]).map(([k, l]) => `<tr><td>${l}</td><td class="num">${f0(tot[k])}</td><td class="num">${cap ? f1(tot[k] / cap * 100) + '%' : ''}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td class="num">${f0(used)}</td><td class="num">${cap ? `${f1(used / cap * 100)}% of ${f0(cap)} bu` : ''}</td></tr></table></div></div>
    <div class="card"><h2>Each bin</h2>${B.length ? `<div class="wrap"><table><tr><th>Bin</th><th>Crop</th><th class="num">Bushels</th><th class="num">Capacity</th><th>Full</th><th></th></tr>
      ${B.map(b => { const x = inv[b.id] || {}, n = Object.values(x).reduce((a, v) => a + v, 0), crops = Object.entries(x).filter(([, v]) => Math.abs(v) > 0.5);
        return `<tr><td>${esc(b.name)}${b.note ? ` <span class="small mute">${esc(b.note)}</span>` : ''}</td><td>${crops.map(([k]) => CROP[k] || k).join(', ') || '<span class="mute">empty</span>'}</td><td class="num">${f0(n)}</td><td class="num">${f0(b.capacity)}</td>
          <td><div class="fill"><i style="width:${b.capacity ? Math.min(100, Math.max(0, n / b.capacity * 100)) : 0}%"></i></div></td><td>${w ? `<a class="small" href="/bins?bin=${encodeURIComponent(b.id)}">edit</a>` : ''}</td></tr>`; }).join('')}</table></div>` : '<p class="mute">No bins yet. Add each bin with its capacity, then record what\'s in it.</p>'}</div>
    ${w && B.length ? `<div class="card"><h2>Record grain in or out</h2><form method="post" action="/bins/move" class="grid">
      <label>Date<input name="date" type="date" value="${today}" required></label><label>Bin<select name="bin">${opt(B.map(b => [b.id, b.name]), '')}</select></label>
      <label>Crop<select name="crop">${opt(GRAIN, 'corn')}</select></label><label>In or out<select name="dir"><option value="in">Into the bin</option><option value="out">Out of the bin</option></select></label>
      <label>Bushels<input name="bu" type="number" step="1" min="0" required></label><label>What<select name="kind">${opt(['Harvest', 'Hauled to buyer', 'Moved to another bin', 'Count / adjustment', 'Shrink', 'Other'], 'Harvest')}</select></label>
      <label>Against contract<select name="contract"><option value="">–</option>${opt(open.map(c => [c.id, `${CROP[c.crop]} · ${c.buyer} · ${f0(c.open)} bu open`]), '')}</select></label>
      <label>To bin (if moved)<select name="to"><option value="">–</option>${opt(B.map(b => [b.id, b.name]), '')}</select></label>
      <label style="grid-column:1/-1">Note<input name="note" placeholder="ticket #, truck, field"></label><div><button>Save</button></div></form>
      <p class="small mute">First time: use "Count / adjustment" into each bin with what's in it today.</p></div>` : ''}
    ${w ? `<div class="card"><h2>${editBin ? 'Edit bin' : 'Add a bin'}</h2><form method="post" action="/bins/save" class="grid"><input type="hidden" name="id" value="${esc(editBin?.id || '')}">
      <label>Name<input name="name" required value="${esc(editBin?.name || '')}" placeholder="Bin 1"></label><label>Capacity bu<input name="capacity" type="number" step="1" required value="${esc(editBin?.capacity ?? '')}"></label>
      <label>Note<input name="note" value="${esc(editBin?.note || '')}" placeholder="dryer, wet holding, etc."></label><div><button>${editBin ? 'Save bin' : 'Add bin'}</button>${editBin ? ' <a class="small" href="/bins">cancel</a>' : ''}</div></form>
      ${editBin && !inv[editBin.id] ? `<form method="post" action="/bins/delete" onsubmit="return confirm('Delete this bin?')" style="margin-top:10px"><input type="hidden" name="id" value="${esc(editBin.id)}"><button class="danger">Delete bin</button></form>` : ''}</div>` : ''}
    <div class="card"><h2>Recent moves</h2>${M.length ? `<div class="wrap"><table><tr><th>Date</th><th>Bin</th><th>Crop</th><th class="num">Bushels</th><th>What</th><th>Note</th><th></th></tr>
      ${M.slice(0, 100).map(m => `<tr><td>${esc(m.date)}</td><td>${esc(binName[m.bin] || '?')}</td><td>${CROP[m.crop] || ''}</td><td class="num">${m.dir === 'out' ? '−' : '+'}${f0(m.bu)}</td><td>${esc(m.kind || '')}${m.contract ? ` <span class="small mute">${esc(cs.find(c => c.id === m.contract)?.buyer || 'contract')}</span>` : ''}</td><td class="small">${esc(m.note || '')}</td>
        <td>${w ? `<form method="post" action="/bins/move/delete" onsubmit="return confirm('Remove this entry?')"><input type="hidden" name="id" value="${esc(m.id)}"><button class="link">✕</button></form>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="mute">Nothing recorded yet.</p>'}</div>`;
    res.send(page({ title: 'Bins', user: u, body, active: 'bins' }));
  });

  app.post('/bins/save', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const b = req.body, id = b.id && /^[A-Za-z0-9_.-]{1,120}$/.test(b.id) ? b.id : nid('bin');
    await store.put('bins', id, { name: String(b.name || 'Bin').slice(0, 40), capacity: num(b.capacity), note: String(b.note || '').slice(0, 200), updated: new Date().toISOString(), by: req.user.email }, req.user);
    await audit(req.user.email, 'bin_saved', id, { name: b.name });
    back(res, '/bins');
  });
  app.post('/bins/delete', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const { inv } = await binState();
    if (!inv[req.body.id]) { await store.del('bins', String(req.body.id || '')); await audit(req.user.email, 'bin_deleted', req.body.id); }
    back(res, '/bins');
  });
  app.post('/bins/move', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    const b = req.body, bu = Math.abs(num(b.bu) || 0); if (!bu) return back(res, '/bins');
    const base = { date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : new Date().toISOString().slice(0, 10), crop: GRAIN.some(([k]) => k === b.crop) ? b.crop : 'corn', bu, kind: String(b.kind || '').slice(0, 40), note: String(b.note || '').slice(0, 200), at: new Date().toISOString(), by: req.user.email };
    const dir = b.dir === 'out' ? 'out' : 'in';
    await store.put('bin_moves', nid('mv'), { ...base, bin: b.bin, dir, contract: dir === 'out' && b.contract ? b.contract : null }, req.user);
    if (b.kind === 'Moved to another bin' && b.to && b.to !== b.bin) await store.put('bin_moves', nid('mv'), { ...base, bin: b.to, dir: dir === 'out' ? 'in' : 'out', contract: null, note: base.note || 'transfer' }, req.user);
    await audit(req.user.email, 'bin_move', b.bin, { name: `${dir} ${bu} bu ${base.crop}` });
    back(res, '/bins');
  });
  app.post('/bins/move/delete', requireUser(), async (req, res) => {
    if (!W(req, res)) return;
    await store.del('bin_moves', String(req.body.id || ''));
    await audit(req.user.email, 'bin_move_deleted', req.body.id);
    back(res, '/bins');
  });
}
