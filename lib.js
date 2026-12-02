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

export function page({ title, user, body, active }) {
  const nav = user ? `<nav class="top"><a class="brand" href="/">Jackson Family Ag</a>
    <a href="/"${active === 'index' ? ' class="on"' : ''}>Profit Index</a>
    <a href="/plan"${active === 'plan' ? ' class="on"' : ''}>Crop plan</a>
    <a href="/grain"${active === 'grain' ? ' class="on"' : ''}>Contracts</a>
    <a href="/bins"${active === 'bins' ? ' class="on"' : ''}>Bins</a>
    <a href="/documents"${active === 'documents' ? ' class="on"' : ''}>Documents</a>
    ${ROLES[user.role]?.team ? `<a href="/team"${active === 'team' ? ' class="on"' : ''}>Team</a>` : ''}
    <span class="sp"></span><span class="who">${esc(user.name || user.email)}</span>
    <form method="post" action="/auth/logout"><button class="link">Sign out</button></form></nav>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Jackson Family Ag</title><link rel="icon" href="/logo.svg"><link rel="stylesheet" href="/portal.css"></head>
<body>${nav}<main>${body}</main></body></html>`;
}
