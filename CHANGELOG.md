# Change log

Newest first. Each entry says what changed, how it was checked, and what is still open, so the next session can pick up here.

## 2026-12-02 · Crop plan, grain contracts, bins (replacing Harvest Profit)

**Added**
- `/plan`: per-field plans by year, corn, soybeans, wheat and cover crops on separate tables. Hybrids with acres and seeding rate; fertilizer and chemical with rate, unit, passes and price; expected yield; input $/ac. Prices typed here write to the shared `prices` records, the same ones the Profit Index's Add data page uses. "Load 2026 from John Deere records" seeds 84 field-crop plans (corn 3,403.3 ac, soybeans 3,359.5 ac, wheat 1,019.8 ac, cover 1,075.1 ac) from the seeding, application and harvest records. "Copy 2026 into 2027" starts next year's plan.
- `/grain`: contracts with buyer (CGB and Valero suggested), type, delivery month, bushels, futures, basis, price; summary per crop of contracted, average price, delivered, left to deliver, in bins and unsold in bins.
- `/bins`: bins with capacity; grain in and out with harvest, hauled against a contract (counts as delivered), transfers between bins, counts and shrink.
- `farm.js` holds these routes; `test/farm.test.js` drives them in a browser against an in-memory store and checks the cost math.

**Open**
- Bin list and capacities, opening bin counts and existing contracts must come from the farm.
- 2026 expected yield is set to the actual 2026 yield from the yield monitor. Several 2026 records are slivers (e.g. Aldredge East corn 0.8 ac) to clean up with Jordan.
- Profit Index v65 (included) reads grain_contracts, bin_moves and 2027 crop_plans, falling back to its own settings when they are empty.

## 2026-12-02 · QA pass (portal + Profit Index v62/v63)

**Checked**
- Profit Index v62 (live), all 14 pages plus a field page, at desktop (1366 px) and phone (375 px) width, with the real shared settings and market data: no console errors, no sideways scroll, no "NaN/undefined" text, no duplicate ids, no dead links, all images labelled.
- Numbers agree across pages: the two companies on the dashboard ($619,587 + $488,805 on 4,234 + 2,528 ac) add up to the Fields page total ($1,108,392 on 6,762 ac). Cash prices are exact (CGB corn $4.39 = Z26 $4.46 − 7¢; beans $12.92 = F27 $12.71 + 21¢; Wabash shows $4.285 unrounded).
- 2027 plan covers 7,355 ac versus 6,762 harvested in 2026 because it includes fields with no 2026 harvest record (Brad's 110, Damm 33, Jim's 20, Jim's 150 Cross). Expected, not a bug.
- Portal: no secrets in the repo or its history; `.env` ignored; only `public/` is served without sign-in; every page and API checks the access list on each request; `npm audit` clean.

**Fixed in the Profit Index (published as v63 on top of v62)**
- Field page header and map panel showed acres to two decimals (e.g. "51.93 ac"); now one decimal.
- About 500 table inputs (Fields, 2027 plan, Add data prices, today's bids) had no name for screen readers; a small script now labels each from its row and column.

**Fixed in the portal**
- Add data page support (`uploads`, `imports`, `prices`, `claude.use("user")`) came from the inventory thread's generic record store, merged into this branch. This branch keeps that store and adds the fixes below.
- Database errors on contract, team and file changes were ignored and the page acted as if it saved. They now show a "Not saved" page.
- Any error inside a page handler would hang the request and could crash the server (Express 4 doesn't catch async errors). All routes now pass errors to the error page.
- The sign-in callback put `?next=` into a script without escaping it, so a crafted link could run script. Escaped.
- A file name containing a quote could break or inject into the "Remove file?" prompt. Quotes are stripped.
- Removing an opportunity file through the Profit Index didn't check that the person could see that file. It does now, and only opportunity files can be removed that way.
- Sign-in routes no longer error before Supabase is configured.
- "Find a field" box has a label.
- New `test/server.test.js`: signed-out pages redirect, APIs return 401, source/config/data files are not served, callback escaping. `test/shim.test.js` (from main) covers the Add data upload record.

**Still to deploy / open**
- Portal is not live: waiting on the domain (Cloudflare), Supabase Pro, Render "Jackson Family Ag" workspace and Resend sign-ups. Then set the env vars listed in README.
- After deploy: sign in from a phone and a laptop, upload one test file to a field, save one contract, add and remove a test team member, and confirm each shows up after a refresh.
- `profit-index/index.html` is v63. Copy the newest artifact over it before each deploy.
- Data gaps that show in the tool (not bugs): 24 fields have no rent on file; bin inventory and contracts still to come from the farm.

## Grouped menu (12/2)
- Portal pages use the same folder menu as Profit Index v69 (Fields, Agronomy, Money, Marketing, Planning, Admin). Profit Index items link to /#page.
- Inside the Profit Index, Contracts and Bins sit under Marketing, Crop plan under Planning, and Documents and Team under a new Admin folder. The top bar is gone; name and Sign out sit at the bottom of the menu.
- profit-index/index.html updated to v69.

## Ask the farm (12/2)
- `use("sample")` in the shim: the Profit Index question bar works in the portal. The tool loop runs in the page; `POST /api/ask` streams Claude's reply (key in `ANTHROPIC_API_KEY`, never sent to the browser).
- Profit Index updated to v76 (built-in answers first, Claude only when nothing matches).
