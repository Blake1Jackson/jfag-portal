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
| `/documents` | Every field, its land contract terms, uploaded files, and contracts coming due |
| `/documents/:field` | One field's contracts and files |
| `/team` | Add, remove and change access; recent activity log |

## Updating the Profit Index
Copy the latest `index.html` from the Profit Index artifact over `profit-index/index.html` and push.
It runs as is: the shim provides `window.claude.use("db")` (doc get/set/onSnapshot for settings/*, market/*, seedsales/*; collections seedsales_*, uploads, imports and prices, read whole or as `name/id` docs), `window.claude.use("assets")` and `window.claude.use("user")`. A new doc path or collection needs adding to `DOC_PATH`/`COLL` in server.js and `COLL_DOC` in public/claude-shim.js.

See CHANGELOG.md for what changed and what is left to deploy.

## Environment (Render)
`SITE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`
(use the Supabase **session pooler** string; Render can't reach the IPv6-only direct host),
`OWNER_EMAILS`, `SERVICE_TOKEN` (generated; lets the scheduled price job `PUT /api/doc/market/latest`).

## Supabase settings
- Authentication > URL Configuration: Site URL = `SITE_URL`; add `SITE_URL/auth/callback` to Redirect URLs.
- Authentication > Emails > SMTP: Resend (`smtp.resend.com`, port 465, user `resend`, password = Resend API key), sender `portal@<domain>`.
- Magic Link and Invite templates: include `{{ .Token }}` so people can type the code on a phone.

## Develop
`npm install`, then `npm test` (needs Playwright). Migrations in `db/` run on each deploy.
