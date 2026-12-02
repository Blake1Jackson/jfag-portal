# Jackson Family Ag portal

The farm's decision tool behind a sign-in. It hosts the Profit Index (built in Claude) unchanged,
plus field documents, land contracts and team access.

- **App:** Node/Express on Render (`render.yaml`)
- **Sign-in, database, files:** Supabase (email link or 6-digit code; Postgres; private `farm-docs` bucket)
- **Who can sign in:** only emails on the Team page (`members` table). Every request re-checks it.

## Pages
| Path | What |
| --- | --- |
| `/` | Profit Index. Its shared settings and opportunity uploads are stored through `public/claude-shim.js`. |
| `/plan` | Crop plan by year and field: crop, acres, hybrids and seeding rate, fertilizer and chemical with rates and prices, expected yield, input $/ac. 2026 loads from the John Deere records (`data/plan_seed_2026.json`, rebuilt with `node scripts/build-plan-seed.js`). |
| `/grain` | Grain contracts: buyer, type, delivery month, bushels, futures, basis, price; delivered vs open |
| `/bins` | Bins with capacity, grain in and out (harvest, hauled against a contract, transfers, counts) |
| `/documents` | Every field, its land contract terms, uploaded files, and contracts coming due |
| `/documents/:field` | One field's contracts and files |
| `/team` | Add, remove and change access; recent activity log |

## Updating the Profit Index
Copy the latest `index.html` from the Profit Index artifact over `profit-index/index.html` and push.
It runs as is. The shim (`public/claude-shim.js`) provides `window.claude.use("db")` for any doc path `coll/id` and any collection (get, set, delete, onSnapshot; no queries or batches), `use("assets")` (upload, delete; files open at `/_blob/<id>`) and `use("user")` (id, name, email). New collections need no portal change; a new runtime capability or query method does.

See CHANGELOG.md for what changed and what is left to deploy.

## Environment (Render)
`SITE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`
(use the Supabase **session pooler** string; Render can't reach the IPv6-only direct host),
`OWNER_EMAILS`, `SERVICE_TOKEN` (generated; lets the scheduled price job `PUT /api/doc/market/latest`).

## Ask the farm (Claude)
The Profit Index question bar calls `claude.use("sample")`. In the portal the shim runs that tool loop against `POST /api/ask`, which calls the Claude API (`claude-opus-5-5`, effort `medium`, refusal fallback on) for signed-in people who can see the Profit Index. The page's own tools (field_detail, hybrid_performance, scenario, profit_by_year) run in the browser; only their results go to the server. Set `ANTHROPIC_API_KEY` in Render (create it at console.anthropic.com, Settings, API keys). Without it the bar falls back to the page's built-in answers. Optional: `ASK_MODEL`, `ASK_EFFORT`. Each person is capped at 120 calls an hour.

## Supabase settings
- Authentication > URL Configuration: Site URL = `SITE_URL`; add `SITE_URL/auth/callback` to Redirect URLs.
- Authentication > Emails > SMTP: Resend (`smtp.resend.com`, port 465, user `resend`, password = Resend API key), sender `portal@<domain>`.
- Magic Link and Invite templates: include `{{ .Token }}` so people can type the code on a phone.

## Develop
`npm install`, then `npm test` (needs Playwright). Migrations in `db/` run on each deploy.

## Shared records the Profit Index can read
All in the record store (`coll_docs`), readable with `db.collection(name)`:
- `crop_plans`, id `YEAR-field-slug-crop`: `{year, field, crop (corn|soy|wheat|cover), acres, exp_yield, varieties:[{name, acres, rate}], inputs:[{type (fert|chem|other), product, rate, unit, passes}], other_cost_ac, notes}`
- `prices`, id `slug(YEAR-product)` (seed is `Seed: <hybrid>`): `{product, year, price, per}`; shared with Add data
- `grain_contracts`: `{crop, crop_year, buyer, number, type, date, delivery (YYYY-MM), bushels, futures, basis, cash, delivered_manual, notes}`; price = cash, else futures + basis
- `bins`: `{name, capacity, note}`; `bin_moves`: `{date, bin, crop, dir (in|out), bu, kind, contract, note}`; delivered on a contract = `delivered_manual` + its `out` moves
