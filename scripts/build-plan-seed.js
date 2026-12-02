// Pulls the 2026 per-field seeding and application records out of the Profit Index
// (FIELD_HISTORY, from John Deere Ops Center) into data/plan_seed_2026.json, which the
// Crop plan page loads when someone presses "Load 2026 from field records".
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const s = fs.readFileSync(path.join(ROOT, 'profit-index', 'index.html'), 'utf8');
const at = s.indexOf('const FIELD_HISTORY=') + 'const FIELD_HISTORY='.length;
let depth = 0, end = at, inStr = false, esc = false;
for (; end < s.length; end++) {
  const c = s[end];
  if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
  if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) { end++; break; } }
}
const FH = JSON.parse(s.slice(at, end));
const YEAR = '2026';
const cropKey = c => /^corn/i.test(c) ? 'corn' : /^soy/i.test(c) ? 'soy' : /^wheat/i.test(c) ? 'wheat' : /oat|rye|barley|cover/i.test(c) ? 'cover' : null;
const out = [];
for (const [field, h] of Object.entries(FH)) {
  const plans = {};
  const P = k => (plans[k] = plans[k] || { year: +YEAR, field, crop: k, acres: 0, exp_yield: null, varieties: [], inputs: [], other_cost_ac: null, notes: '', source: 'John Deere records 2026' });
  for (const [crop, name, ac, rate, unit] of (h.seed?.[YEAR] || [])) {
    const k = cropKey(crop); if (!k || !name || /^FieldView|^---$/.test(name) || !(+ac > 0.5)) continue;
    const p = P(k);
    p.varieties.push({ name, acres: Math.round(+ac * 10) / 10, rate: unit === 'seeds/ac' && +rate > 0 ? Math.round(+rate) : null });
    if (k === 'cover' && !p.notes.includes(crop)) p.notes = (p.notes ? p.notes + ', ' : '') + crop;
  }
  for (const [crop, ac, yld] of (h.yld?.[YEAR] || [])) {
    const k = cropKey(crop); if (!k || !(+ac > 0.5)) continue;
    const p = P(k); p.acres = Math.round(+ac * 10) / 10; if (+yld > 0) p.exp_yield = Math.round(+yld * 10) / 10;
  }
  for (const p of Object.values(plans)) if (!p.acres) p.acres = Math.round(p.varieties.reduce((a, v) => a + (+v.acres || 0), 0) * 10) / 10;
  // Applications: crop column is blank for passes that went on before planting; give those to the cash crops on the field.
  const seen = new Set();
  for (const [date, op, product, crop, ac, rate, unit] of (h.app?.[YEAR] || [])) {
    if (!product || product === '---' || !(+rate > 0)) continue;
    const cash = Object.keys(plans).filter(k => k !== 'cover');
    const ks = cropKey(crop || '') ? [cropKey(crop)] : (cash.length ? cash : Object.keys(plans));
    const type = /(fert|side|starter|uan|ats|kts|potash|dap|map|urea|lime|boron|sulf|zinc|nitrogen|stabiliz|\d+-\d+-\d+)/i.test(op + ' ' + product) ? 'fert' : 'chem';
    for (const k of ks) {
      if (!plans[k]) continue;
      const key = k + '|' + product + '|' + unit;
      if (seen.has(key)) { const l = plans[k].inputs.find(i => i.product === product && i.unit === unit); if (l) l.passes++; continue; }
      seen.add(key);
      plans[k].inputs.push({ type, product, rate: Math.round(+rate * 100) / 100, unit, date, passes: 1 });
    }
  }
  out.push(...Object.values(plans).filter(p => p.acres > 0.5 || p.varieties.length));
}
fs.writeFileSync(path.join(ROOT, 'data', 'plan_seed_2026.json'), JSON.stringify(out));
console.log(`${out.length} field-crop plans from ${Object.keys(FH).length} fields`);
const by = {}; out.forEach(p => { by[p.crop] = (by[p.crop] || 0) + p.acres; }); console.log(by);
