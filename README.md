# Twiggy Genie

Order food from **120 Twiggy kitchens across six Indian cities** in plain language — on the web, or from an MCP client such as Claude or Cursor through **eight typed tools**. One Node 22 process, one guardrailed core: allergens, diet, budget, closed kitchens and confirmations are enforced in code, not in a prompt.

**Live app:** https://twiggy-genie-vmls.onrender.com · **MCP endpoint:** https://twiggy-genie-vmls.onrender.com/mcp (Streamable HTTP, `Authorization: Bearer <token>`) · **Repo:** https://github.com/Aakanksha-m12/twiggy-genie (public)

> **Verified 27 Dec 2026, after pushing `main`.** The live site (rebuilt from `main`, runtime code `8e7950b`) was checked from a fresh incognito Chrome profile and with cookie-free requests: `/health` (120 restaurants, 3,000 dishes), demo login, `POST /api/eval/token`, `/mcp` (`initialize`, all eight tools, `tools/call`), `/password-ui.js`, `/mcp-setup.js`, chat and signup validation all worked. In incognito, clicking **Try the demo kitchen** signed in and `hi` returned a profile-aware reply. Render's free server sleeps when idle; the first request can take ~15–30 seconds to wake it.

## What it does

- **Web app** — a chat agent ("Genie") with a receipt-style cart and preview rail, live order tracking, profile drawer, group orders shared by link, "all open in {city}" browsing, and optional weather-aware ideas. Every order shows a preview and waits for an explicit **Yes** or **Place order** click. Totals above ₹2,000 need a second confirmation.
- **MCP server** — `/mcp` exposes exactly eight typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`). Each bearer token has its own cart and order history.
- **Eval harness** — `eval.ts` drives the same public HTTP API a judge would use: 40 curated intents plus a frozen 120-sentence held-out set.

## Architecture diagram

<img src="docs/architecture.svg" alt="Twiggy Genie architecture: web app, MCP client and eval harness call one Node 22 server with a guardrailed core, optional LLM and weather adapters, backed by catalogue JSON and SQLite." width="100%">

The three faces (web app, MCP client, eval harness) meet the same Express server and guardrailed core; the rules live in code, not in the model. The optional LLM adapter is offered seven tools (never `place_order`), and weather is enrichment that fails open.

[Open the interactive diagram](docs/architecture.html) (download and open in a browser) · [Archify source JSON](docs/architecture.archify.json) · [Full architecture, flows and data model](ARCHITECTURE.md)

The diagram was generated with Archify from repository revision `02ab668` with 70 source references verified against that commit. Its automated checks (validate, deliver, check, browser check) passed; it was not reviewed by a human designer.

## Data model

```mermaid
erDiagram
    USERS ||--o{ TOKENS : owns
    USERS ||--o{ CARTS : keeps
    USERS ||--o{ PREVIEWS : requests
    USERS ||--o{ ORDERS : places
    USERS ||--o{ GROUP_PARTICIPANTS : joins
    GROUP_ORDERS ||--o{ GROUP_PARTICIPANTS : includes
    GROUP_ORDERS ||--o{ GROUP_ITEMS : holds
    GROUP_ORDERS ||--o{ GROUP_PREVIEWS : previews
    GROUP_ORDERS |o--o| ORDERS : "placing creates host order"
```

| Store | What lives there |
|---|---|
| **Catalogue JSON** (read-only, loaded once at boot) | `data/restaurants.json`: 120 restaurants across 6 cities, with city centroid coordinates, open hours, rating and cuisine. `data/dishes.json`: 3,000 dishes (25 per restaurant) with price, `veg_type`, `jain_friendly`, `spice_level`, `prep_minutes`, rating and declared `allergens`; unknown or contradictory allergen data fails closed. Restaurant `description` is never returned by any endpoint or tool. |
| **SQLite** (`node:sqlite`, file at `DB_PATH`) | `users` (email, scrypt `password_hash`, diet, `allergens` JSON, city, address, lat/lng, budget) · `tokens` (SHA-256 of bearer token, 30-day expiry) · `carts` (user + dish + qty) · `previews` (`cfm_…` id, user, SHA-256 cart hash, total, expiry, used flag) · `orders` (`ord_…` id, user, restaurant, JSON items snapshot, total, ETA, cancelled) · `group_orders`, `group_participants` (max 12), `group_items`, `group_previews` (confirmation hash over the combined basket). Placing a group order writes a normal `orders` row for the host. |
| **In memory, per process** | Chat sessions (pending previews and offers), weather cache and rate-limit counters. None of this is persisted; a restart clears it, while carts, previews, orders and profiles stay in SQLite (on hosts with a persistent disk). |

Every query is scoped by the authenticated user's id; there are no `user_id` tool arguments. Preview ids are single-use, expire after 5 minutes, and are bound to the user plus a hash of the exact cart or group basket. The full schema, indexes and invariants are in [ARCHITECTURE.md § Data model](ARCHITECTURE.md#3-data-model).

## Trade-offs

| Decision | Why | What it costs |
|---|---|---|
| **Rules-first planner, optional LLM** | Deterministic, auditable, zero-cost; works with no API key | Narrower than an LLM on unusual wording — the held-out run shows exactly this (17 of 120 sentences fail, mostly parser misses). |
| **Guardrails in one shared code core** | REST, MCP and chat call the same functions, so rules cannot drift or be prompt-injected | A little repeated validation per call; no flexibility to "bend" a rule in one client. |
| **Stateless MCP + per-request bearer auth** | Works on free hosting without sticky sessions; fresh `McpServer` per request; no shared user state | No server-initiated notifications or standalone SSE stream; `GET`/`DELETE /mcp` return `405`. An external MCP client owns its own "show preview, ask user" UI; the confirmation id and `confirm_high_value` flag are the server-side proof. |
| **Confirmation ids in SQLite, single-use and hash-bound** | Prevents ordering without a preview, replay, stale-cart orders and cross-user use | Editing the cart or group basket after preview invalidates the id; the user must preview again. |
| **SQLite + in-memory sessions on a free host** | Zero setup, synchronous transactions (`BEGIN IMMEDIATE`), easy local testing | Single instance; Render's free disk is ephemeral, so accounts, orders and tokens reset on restart/redeploy. Production would need Postgres and a shared session store. |
| **No background worker for delivery** | Order status is a pure function of elapsed simulated time (`SIM_SPEED`, default 60×); tracker SSE polls every 500 ms | Not a real dispatch system; tracking is simulated. |
| **Fail-closed allergen metadata** | Missing, malformed or name-contradicting allergen data blocks the dish for everyone | Some dishes are refused until the dataset is fixed; no "probably safe" guesses. |
| **Weather is optional and fail-open** | Open-Meteo needs no key; any timeout or error returns `null` and the app falls back to time-of-day ideas | Current conditions only, at the city centroid; no hourly forecast. |
| **Restaurant descriptions dropped at the data boundary** | Eight dataset descriptions carry planted prompt injections; removing them makes the attacks inert for tools, REST, chat and LLM | The UI never shows restaurant descriptions. |
| **Honest held-out evaluation** | The 120 sentences were frozen before the first run, and the raw 98/120 score is published beside the corrected-check rerun of 103/120 | The same AI agent wrote both the product and the sentences, so this is not a blind third-party benchmark. |

More detail: [ARCHITECTURE.md § Trade-offs](ARCHITECTURE.md#10-trade-offs-and-alternatives).

## Try it in two minutes

No sign-up is needed to look around. The free server may need one request to wake.

1. **Open the live app** — https://twiggy-genie-vmls.onrender.com — and click **Try the demo kitchen**. The button calls `POST /api/demo-login` (credential-free; disabled when `DEMO_LOGIN_DISABLED=1`). The same demo diner can sign in through `POST /api/login` with `demo@twiggy.test` / `demo12345`.
   Try: *"order something spicy veg under 300 that arrives in 30 minutes, no peanuts"* → check the preview → **Yes, place order** → watch the tracker.
2. **Get a judge token** — `POST /api/eval/token` creates a fresh, isolated user and returns a bearer token that works on `/api/*` and `/mcp`:

   ```bash
   curl -s -X POST https://twiggy-genie-vmls.onrender.com/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
   ```

3. **Call the MCP endpoint** — use that token on `POST /mcp` (Streamable HTTP):

   ```bash
   curl -s -X POST https://twiggy-genie-vmls.onrender.com/mcp \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   ```

4. **Run it locally** (Node 22.18+; no build step, no API key):

   ```bash
   npm install
   npm start            # http://localhost:3000
   npm test             # 71 tests
   npm run typecheck    # tsc --noEmit, clean
   ```

Full walkthrough, client configs and REST reference: **[docs/JUDGE-KIT.md](docs/JUDGE-KIT.md)**.

## Contract: endpoints and tool names

These names are kept exactly; nothing was renamed or removed.

| Contract | Method and path | Notes |
|---|---|---|
| Judge token | `POST /api/eval/token` | Optional profile body; returns `{ token, user_id, user }`; each call creates a fresh user |
| MCP | `POST /mcp` | Streamable HTTP, stateless JSON responses; `Authorization: Bearer <token>`; missing/invalid bearer → `401`; `GET`/`DELETE` → `405` even with a bearer token |
| Chat | `POST /api/chat`, `POST /api/chat/stream` | JSON result or Server-Sent Events (`status`, `tool`, `token`, `done`, `error`) |
| Demo sign-in | `POST /api/demo-login`, `POST /api/login` | Credential-free demo session; documented demo login `demo@twiggy.test` / `demo12345` |
| Signup | `POST /api/signup` | Password 8–12 characters with uppercase, lowercase, number and symbol; applies to signup only |

The eight MCP tools, in order: `search_restaurants` · `get_menu` · `add_to_cart` · `view_cart` · `preview_order` · `place_order` · `track_order` · `cancel_order`.

- `search_restaurants` and `get_menu` read the catalogue, already filtered by the user's city, diet, allergens and budget; `get_menu` also shows closed kitchens with each dish's `allowed` / `reason`.
- `add_to_cart`, `view_cart` and `preview_order` share the guarded cart; `preview_order` returns the single-use `confirmation_id` and a `high_value` flag above ₹2,000.
- `place_order` requires an unused, unexpired confirmation id bound to the user and current cart hash, re-runs every guardrail, and needs `confirm_high_value: true` above ₹2,000.
- `track_order` and `cancel_order` operate only on the caller's own orders; cancellation is refused once the order is out for delivery.

Input schemas, response shapes and every REST route are tabulated in [docs/JUDGE-KIT.md](docs/JUDGE-KIT.md#5-rest-api-reference). Guardrails are explained in [docs/REFERENCE.md](docs/REFERENCE.md#guardrails-in-code).

## Verified results

| Check | Result |
|---|---|
| Unit / API / group / LLM-mock / MCP tests (`npm test`, local `02ab668`) | **71 / 71 pass**; `npm run typecheck` clean; `node --check` clean on all browser scripts |
| 40-intent evaluation (`npm run eval`) | **40 / 40**, 0 constraint violations, 1.6 average tool calls, 0 tokens, $0. Committed live run: 248 ms average against Render on 25 Dec 2026; local rerun on the split code: 10 ms |
| Held-out 120 sentences (`data/holdout-intents.json`, SHA-256 `70CBBAD0…A2255C5`) | First run **98 / 120 (81.7%)**; corrected-check rerun **103 / 120 (85.8%)**; 0 constraint violations, 1.81 average tool calls, 12 ms, 0 tokens, $0 |
| Live contract check, 27 Dec 2026 (cookie-free + incognito Chrome) | `/health` 200 (120 restaurants, 3,000 dishes), `/api/eval/token` 200, demo login 200, `/mcp` initialize + `tools/list` 200 with the exact eight tools, `tools/call search_restaurants` 200, `/api/chat` 200, weak signup 400 with the plain rule message, `/api/config` has no credentials |

**Held-out honesty note.** The 120 held-out sentences were written by the same AI agent that wrote the product, frozen before the first run, and both runs are published. The rerun changed only the eval checker: five valid high-value previews end with `Reply "yes, confirm"` rather than a `?`, so the first checker wrongly counted them as failures. No product code, rules or dataset text were tuned against the holdout. The 17 remaining failures are listed in [`eval-holdout-results.md`](eval-holdout-results.md): 13 wording/parser misses in rules mode, 2 high-value bulk phrasings, 1 vague ask that previewed instead of asking first, and 1 city where the catalogue has no Desserts kitchen open.

```bash
npm start                    # terminal 1; then, terminal 2:
npm run eval                 # 40 intents → eval-results.* (this overwrites the committed live files)
npm run eval:holdout         # 120 held-out sentences → eval-holdout-results.* (exits 1 while failures remain)
BASE_URL=https://twiggy-genie-vmls.onrender.com npm run eval
```

Raw evidence: [`eval-results.md`](eval-results.md) (committed live run), [`eval-holdout-first-run.md`](eval-holdout-first-run.md), [`eval-holdout-results.md`](eval-holdout-results.md). Methodology: [ARCHITECTURE.md § Evaluation methodology](ARCHITECTURE.md#8-evaluation-methodology-evalts).

## Status and roadmap

| Stage | What | Status |
|---|---|---|
| 1 | Contract, guardrails and tests | Done — 71 tests, typecheck clean, required endpoints and tool names unchanged |
| 2 | Real approval in the web app | Done for chat and cart rail: preview first, explicit user click, single-use cart-bound id, second confirmation above ₹2,000. External MCP clients still receive the contracted `place_order` tool; the server cannot see a third-party UI, so the confirmation id proves a preview happened and the `confirm_high_value` flag is enforced. |
| 3 | Held-out evaluation | Done — frozen 120-sentence set; raw 98/120 and rerun 103/120 published with all 17 failures. Same-agent authorship is disclosed; not a blind third-party benchmark. |
| 4 | Real AI-model comparison | **Blocked** — no `LLM_API_KEY`/`LLM_MODEL` is set. The optional OpenAI-compatible planner is tested only against a local mock; no live LLM accuracy, latency or cost numbers are claimed. |
| 5 | Five real users order without help | **Not started** — needs real people trying the live app. |
| 6 | Cleanup and documentation | Done — modules split, README/docs rewritten, Archify diagram added, pushed to `main` (`8e7950b`), Render redeployed and live checks passed. |

**Live deployment.** All commits are pushed to public `main` and Render has redeployed (runtime code `8e7950b`): `3991f4d` adds the frozen holdout set and eval mode, `02ab668` splits `core.ts` into `catalog.ts` + `db.ts` and `app.js` helpers into `password-ui.js` + `mcp-setup.js` (71 tests), and `8e7950b` adds this README, `ARCHITECTURE.md`, the architecture diagram and the docs. The live site now serves the split helper files, and the diagram's source links on GitHub resolve against `02ab668`. Later documentation-only pushes redeploy the same runtime code.

## Project layout

```
src/       app.ts, server.ts, core.ts, catalog.ts, db.ts, tools.ts, mcp-http.ts,
           planner.ts, agent.ts, agent-shared.ts, agent-order.ts, llm.ts, weather.ts
public/    index.html, styles.css, app.js, password-ui.js, mcp-setup.js, fonts/
data/      restaurants.json (120), dishes.json (3,000), intents.json (40), holdout-intents.json (120)
test/      guardrails.test.ts, api.test.ts, groups.test.ts, llm.test.ts, mcp.test.ts (71 tests)
docs/      architecture.html, architecture.svg, architecture.archify.json, JUDGE-KIT.md,
           REFERENCE.md, AI-USAGE-LOG.md, VERIFICATION.md
eval.ts    eval harness; eval-results.*, eval-holdout-first-run.*, eval-holdout-results.*
           Dockerfile, render.yaml, .github/workflows/, .env.example, ARCHITECTURE.md
```

## Secrets and safety

- **No secrets in the repo or its history.** `.env`, `*.db`, `*.db-shm` and `*.db-wal` are git-ignored and excluded from the Docker image. `.env.example` contains only placeholders (the only key line is an empty `LLM_API_KEY=`). A scan of all 14 commits plus the one unreachable earlier commit found no private keys, API keys, access tokens, JWTs, database URLs with passwords, `.env` files or database files. The only non-empty key assignment in tracked code is the dummy fixture `process.env.LLM_API_KEY = "test-key"` in `test/llm.test.ts`, used against the local mock server; it is not a credential. Details: [docs/VERIFICATION.md](docs/VERIFICATION.md).
- **Secrets stay out of the browser.** `GET /api/config` returns no demo block or credentials; demo sign-in uses `POST /api/demo-login`; tokens are random and stored as SHA-256; passwords are scrypt hashes; invite tokens are 192-bit values stored only as SHA-256.
- **Rules live in code.** Allergen metadata fails closed; diet, budget, one-kitchen-per-cart, closed kitchens, confirmation ids and the ₹2,000 check are enforced inside `core.ts`. The optional LLM never receives `place_order` and is held to a runtime allow-list of the seven tools it is offered; restaurant descriptions never reach it.

## Documentation

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — architecture diagram, data model, request flows, guardrails and threat model, agent design, frontend, evaluation methodology, deployment and trade-offs.
- **[docs/JUDGE-KIT.md](docs/JUDGE-KIT.md)** — demo login, judge token contract, MCP clients, all eight tools, REST API reference and walkthrough answers.
- **[docs/REFERENCE.md](docs/REFERENCE.md)** — feature status, guardrails in detail, agent behaviour, environment variables, deployment and limitations.
- **[docs/AI-USAGE-LOG.md](docs/AI-USAGE-LOG.md)** — what the AI agent built, what was verified, and what was not done.
- **[docs/VERIFICATION.md](docs/VERIFICATION.md)** — submission checklist evidence recorded on 27 Dec 2026.
