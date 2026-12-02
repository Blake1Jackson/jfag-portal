import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.dirname(new URL(import.meta.url).pathname);

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const ROLES = {
  owner:      { label: 'Full access', write: true,  team: true,  money: true },
  manager:    { label: 'Manager',     write: true,  team: false, money: true },
  agronomist: { label: 'Agronomist',  write: true,  team: false, money: false },
  insurance:  { label: 'Insurance',   write: true,  team: false, money: false },
  landlord:   { label: 'Landlord',    write: false, team: false, money: false },
  viewer:     { label: 'View only',   write: false, team: false, money: true },
};

export const FILE_KINDS = ['Land contract', 'Lease', 'Insurance policy', 'Soil report', 'FSA map', 'Fertilizer record', 'Spray record', 'Other'];

// Tiny CSV reader (handles quoted fields).
export function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur); rows.push(out);
  }
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

export const FIELDS = readCsv(path.join(ROOT, 'data', 'fields_master.csv'))
  .map(r => ({ name: r.field, farm: r.farm, county: r.county, state: r.state, entity: r.client, acres: +r.acres || null, lat: +r.lat || null, lon: +r.lon || null }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const normEmail = e => String(e || '').trim().toLowerCase();
export const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Same folders as the Profit Index side menu; Profit Index pages link to /#page.
const NAV = [
  ['/#dashboard', 'Dashboard'],
  { k: 'fields', t: 'Fields', items: [['/#fields', 'Fields'], ['/#map', 'Field map'], ['/#trends', 'Yield trends']] },
  { k: 'agro', t: 'Agronomy', items: [['/#varieties', 'Hybrids'], ['/#fert', 'Fertilizer'], ['/#weather', 'Weather']] },
  { k: 'money', t: 'Money', items: [['/#rent', 'Rent or drop'], ['/#assumptions', 'Costs &amp; assumptions']] },
  { k: 'mkt', t: 'Marketing', items: [['/#markets', 'Markets'], ['/#triggers', 'Triggers &amp; targets'], ['/grain', 'Contracts', 'grain'], ['/bins', 'Bins', 'bins']] },
  { k: 'plan', t: 'Planning', items: [['/#plan', '2027 plan'], ['/#opps', 'New opportunities'], ['/plan', 'Crop plan', 'plan']] },
  { k: 'admin', t: 'Admin', items: [['/documents', 'Documents', 'documents'], ['/team', 'Team', 'team']] },
  'sep',
  ['/#seed', 'Seed sales'],
  ['/#add', 'Add data'],
];

function sideNav(user, active) {
  const a = ([href, text, key]) => (key === 'team' && !ROLES[user.role]?.team) ? '' : `<a href="${href}"${key && key === active ? ' class="on"' : ''}>${text}</a>`;
  const body = NAV.map(n => {
    if (n === 'sep') return '<div class="nsep"></div>';
    if (Array.isArray(n)) return a(n);
    const has = n.items.some(i => i[2] && i[2] === active);
    return `<div class="nf${has ? ' open has' : ''}" data-nf="${n.k}"><button type="button" class="nfh" aria-expanded="${has}">${n.t}</button><div class="nfi">${n.items.map(a).join('')}</div></div>`;
  }).join('');
  return `<nav class="side" aria-label="Pages"><a class="brand" href="/">Jackson Family Ag</a>${body}
<div class="who"><div class="nsep"></div><span>${esc(user.name || user.email)}</span><form method="post" action="/auth/logout"><button class="link">Sign out</button></form></div></nav>
<script>(function(){var k='jfag-nav',o=[];try{o=JSON.parse(localStorage.getItem(k)||'[]')}catch(e){}
document.querySelectorAll('.side .nf').forEach(function(f){var b=f.querySelector('.nfh');if(o.indexOf(f.dataset.nf)>=0){f.classList.add('open');b.setAttribute('aria-expanded',true)}
b.addEventListener('click',function(){var x=!f.classList.contains('open');f.classList.toggle('open',x);b.setAttribute('aria-expanded',x);
try{var a=JSON.parse(localStorage.getItem(k)||'[]').filter(function(y){return y!==f.dataset.nf});if(x)a.push(f.dataset.nf);localStorage.setItem(k,JSON.stringify(a))}catch(e){}})})})();</script>`;
}

export function page({ title, user, body, active }) {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Jackson Family Ag</title><link rel="icon" href="/logo.svg"><link rel="stylesheet" href="/portal.css"></head>`;
  if (!user) return `${head}<body><main>${body}</main></body></html>`;
  return `${head}<body><div class="app">${sideNav(user, active)}<main>${body}</main></div></body></html>`;
}
