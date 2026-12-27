# Reference — features, guardrails, agent, configuration and deployment

This page collects the detail that does not need to be on the two-minute [README](../README.md). For diagrams, data model and trade-offs see [ARCHITECTURE.md](../ARCHITECTURE.md); for tokens, MCP clients and every route see [docs/JUDGE-KIT.md](JUDGE-KIT.md).

## Feature status

| Area | Status |
|---|---|
| Required contract — eight MCP tools with exact names, `POST /api/eval/token`, dataset 120 restaurants / 3,000 dishes, guardrails in code | Live (runtime code `8e7950b`) and verified again on 27 Dec 2026 |
| Web app — chat with streaming replies, tool chips, cart/preview rail, live tracker, profile drawer, auth, demo login, signup 8–12 strong-password checklist, eye toggles | Live (runtime code `8e7950b`) |
| Group orders via shared link (`/g/<token>`), weather-aware suggestions, "All open in {city}" browsing | Live (`c470620` and later; runtime code `8e7950b`) |
| Audit fixes — no credentials in `/api/config`, credential-free `POST /api/demo-login`, group participant id redaction, runtime LLM tool allow-list | Live |
| Guided MCP setup panel — Create key → Test connection → Add to AI app (Claude connector and Claude Desktop on Windows, Cursor one-click / Windows, Other app) | Live (runtime code `8e7950b`) |
| Usability pass — plain auth titles, voice-unavailable note, specific missing-password hints, collapsed MCP rows and examples, empty-state rail cards, budget hints/checks, right-side profile drawer | Live (runtime code `8e7950b`) |
| Frozen 120-sentence holdout set, `eval:holdout` mode, both published runs | Live — pushed in `3991f4d`; published runs unchanged |
| Module split `core.ts` → `catalog.ts` + `db.ts` and `app.js` → `password-ui.js` + `mcp-setup.js`; 71 tests | Live — pushed in `02ab668`, 71 tests |
| README/docs rewrite and Archify architecture diagram | Live — pushed in `8e7950b`; README diagram image verified rendering on GitHub |
| Stage 4: live LLM-model comparison | Blocked — no `LLM_API_KEY` / `LLM_MODEL` in `.env` |
| Stage 5: five real users order without help | Not started |

The live site runs runtime code `8e7950b` — the split build; `/password-ui.js` and `/mcp-setup.js` both return 200 and are loaded before `app.js`. Render's `autoDeploy: true` redeploys `main` on each push; the push to `main` was explicitly confirmed by the owner, and post-deploy contract and incognito checks passed.

## Scripts and local setup

Requirements: **Node.js 22.18 or newer** (tested on 22.24.0). The server runs TypeScript directly via Node's type stripping and uses built-in `node:sqlite`; there is no build step and no API key is required.

```bash
npm install
npm start             # http://localhost:3000
npm run dev           # same, with node --watch
npm test              # 71 tests
npm run typecheck     # tsc --noEmit
```

| Script | What it does |
|---|---|
| `npm start` / `npm run dev` | Starts `src/server.ts` on `PORT` (default 3000), optionally loading `.env`. |
| `npm test` | Runs `test/guardrails.test.ts`, `test/api.test.ts`, `test/groups.test.ts`, `test/llm.test.ts`, `test/mcp.test.ts` with `node --test` (71 tests). |
| `npm run typecheck` | `tsc --noEmit`; no output means clean. |
| `npm run eval` | Runs the 40 intents in `data/intents.json` against `BASE_URL` (default `http://localhost:3000`) and writes `eval-results.md` + `eval-results.json`. **Overwrites the committed live files**; restore with `git checkout -- eval-results.json eval-results.md`. |
| `npm run eval:holdout` | Runs the frozen 120 sentences in `data/holdout-intents.json`; writes `eval-holdout-results.md` + `eval-holdout-results.json`; exits 1 while failures remain. Equivalent to `--holdout` or `EVAL_SET=holdout`. |
| `npm run eval:local` | Alias of `npm run eval`. |

### Environment variables

All are optional. `.env` is git-ignored and excluded from Docker builds; copy `.env.example` to start.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `DB_PATH` | `twiggy.db` | SQLite file path. `:memory:` gives a throwaway database; free Render uses `/tmp/twiggy.db`. |
| `SIM_SPEED` | `60` | Simulated delivery minutes per real second (`60` → a 30-minute order finishes in about 30 s; `1` → real time). |
| `PREVIEW_TTL_MS` | `300000` | Lifetime of a personal or group preview confirmation id (5 minutes). |
| `GROUP_TTL_MS` | `86400000` | Lifetime of a group order and invite link (24 hours; clamped between 1 ms and 7 days). |
| `DEMO_LOGIN_DISABLED` | empty | Set to `1` to turn off credential-free `POST /api/demo-login`. The documented demo email/password still works through `POST /api/login`. |
| `WEATHER_DISABLED` | empty | Set to `1` to skip all Open-Meteo calls; suggestions fall back to time-of-day only. |
| `WEATHER_BASE_URL` | Open-Meteo `forecast` URL | Override the weather endpoint (used by tests with a local mock). |
| `WEATHER_TIMEOUT_MS` | `2500` | Upstream weather timeout. |
| `WEATHER_CACHE_MS` | `900000` | Success cache lifetime per city (15 minutes). |
| `WEATHER_RETRY_MS` | `120000` | Negative cache after a failed or malformed response (2 minutes). |
| `LLM_API_KEY` | empty | Optional OpenAI-compatible key. With `LLM_MODEL` empty the planner stays in rules mode. |
| `LLM_MODEL` | empty | e.g. `llama-3.3-70b-versatile` (Groq) or `gemini-2.5-flash` (Gemini). |
| `LLM_URL` | Groq chat-completions URL | OpenAI-compatible `/chat/completions` URL. |
| `LLM_PRICE_IN_PER_M`, `LLM_PRICE_OUT_PER_M` | `0` | Price table used only to report honest token cost when an LLM is enabled. |
| `BASE_URL` | `http://localhost:3000` | Server the eval harness calls. |
| `EVAL_DELAY_MS` | `0` | Delay between eval intents. |
| `EVAL_LIMIT` | all | Limit the number of intents run. |
| `EVAL_SET` | empty | Set to `holdout` for the 120-sentence mode (same as `--holdout`). |

## Guardrails in code

All rules are enforced inside `src/core.ts` (with catalogue/allergen helpers in `src/catalog.ts`). The REST API, MCP tools and chat agent call the same functions; no prompt, client or model can bypass them.

| Rule | How it is enforced | What the user or client sees |
|---|---|---|
| **Allergens fail closed** | `violation(user, dish, extraExclusions)` checks declared `allergens[]` against the profile (canonical: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`) plus "without X" exclusions. An empty array means none of the seven declared. `allergens_unknown: true`, a missing/malformed/unrecognised declaration, or an unambiguous allergen word in the dish name missing from its declaration blocks the dish for **every** user. Enforced on add, preview, place, search and menu views. `ALLERGEN_DATA_AUDIT` checks all 3,000 dishes at boot (zero flagged). | Refusal naming the allergen, e.g. "I can't add Prawn Curry: it contains shellfish, which is on your allergen list…", plus safe alternatives where available. |
| **Diet is never broken** | `dietOk()`: `veg` → only `veg`; `jain` → vegetarian and `jain_friendly`; `eggetarian` → `veg` or `egg`; `nonveg` → anything. | Refusal naming the diet rule. |
| **Budget is a hard cap** | `addToCart()` and `checkCartForOrder()` compare the cart total to `user.budget`; preview and place re-check. `search_restaurants` caps effective price at `min(max_price, budget)`. | Tool error / refusal explaining the cap; the cart is unchanged. |
| **Above ₹2,000 needs a second explicit confirmation** | `preview_order` sets `high_value: true`; `place_order` refuses unless `confirm_high_value: true`. Chat sets it only when the next message contains "confirm". | Preview warning naming ₹2,000; a plain "yes" re-asks in chat. |
| **Confirmation ids live in code** | `previewOrder()` stores a random `cfm_…` id in SQLite bound to the user, a SHA-256 hash of the cart, total and expiry (5 minutes). `placeOrder()` checks owner, unused, unexpired and matching cart hash, re-runs every guardrail, then in one `BEGIN IMMEDIATE` transaction marks previews used, inserts the order and clears the cart. | Forged, expired, reused or stale ids are refused with "Invalid or expired confirmation id. Call preview_order again." or "Cart changed since the preview…". |
| **Closed kitchens cannot be ordered from** | `addToCart()`, `checkCartForOrder()` and search (unless `include_closed`) exclude closed restaurants; `get_menu` still shows them with `allowed: false, reason`. | Refusal naming the closed kitchen. |
| **One restaurant per cart** | `addToCart()` refuses a dish from a different restaurant while the cart has items. | Refusal naming the other restaurant; remove items first. |
| **Prompt injection in restaurant data is inert** | `description` is dropped by the projection boundary (`publicRestaurant()`/dish views) and never returned by any endpoint or tool, stored in orders, or sent to the LLM. Eight injected descriptions are flagged at boot (R007, R023, R041, R058, R077, R096, R111, R118). User messages matching injection patterns get a guard reply before planning. | No `description` field or injected text in any response; tests assert this across REST, MCP and the mock-LLM loop. |
| **The chat LLM cannot place orders** | The LLM is offered seven tools (`AGENT_TOOLS`, never `place_order`). `runLLMTurn()` also builds a runtime allow-list from the schemas actually sent; any other tool name is refused, not run, returned to the model as an error and traced as a failed tool chip. Only the deterministic router calls `place_order`, after an explicit yes. | E.g. "Tool place_order is not available to the planner."; the cart stays empty in the mock-LLM test. |
| **Web and secrets hygiene** | Passwords use `salt:scrypt(…, 64)` with constant-time comparison; bearer tokens and invite tokens are stored only as SHA-256; one-click demo sign-in uses `POST /api/demo-login` and `/api/config` exposes no credentials; CSP allows only self-hosted scripts; every server string is escaped before rendering. | No credentials in config or page HTML; `.env`/DB files ignored and excluded from Docker. |
| **Group-order isolation** | Group items are checked against the eating participant's diet/allergens and the host's budget; only the host previews, places, rotates or cancels; previews are single-use and hash-bound to the combined basket; participant ids are hidden from non-host viewers. See ARCHITECTURE § 4.6 and § 5. | Refusals per rule; group payloads redact ids. |

Residual risks and accepted limitations are listed in [ARCHITECTURE.md § 5](../ARCHITECTURE.md#5-guardrails-and-threat-model).

## The Genie agent

- **Planner / NLU (`src/planner.ts`)** parses a message into dish tokens, cuisine, restaurant references, diet/meal/dessert cues, spice bounds, price/ETA caps, quantity ("for two", "2 paneer biryani", "ek"), exclusions ("without dairy", "no peanuts", "bina dairy"), and flags vague or complex requests. Common Hinglish cues are understood; replies are in English.
- **Router (`src/agent.ts`, `src/agent-order.ts`)** handles greetings (with optional weather line), injection guard, offer acceptance, pending confirmation, high-value re-ask, tracking/cancelling, usual order, profile edits, cart commands, quantity/swap/remove edits, then planner ordering, and finally the optional LLM fallback for complex messages.
- **Always preview, always wait for yes.** Every orderable path ends in `preview_order`; the reply shows items, prices, restaurant, ETA, total vs budget and any warning. Nothing is placed until an explicit confirmation. "No", "not yet" or "cancel" drops the pending preview.
- **Multi-turn edits** — "make it two", "make that 3", "swap the paneer for something less spicy", "remove the dessert", "add a coke", "what's in my cart?" keep the pending preview in session and re-run guardrails through real tools.
- **Closest-match policy** — when the exact dish is missing but a safe relative fits, show a clearly labelled *unconfirmed* preview. If a close relative is blocked by allergen/diet, refuse and offer numbered safe alternatives instead. Anything impossible under the budget or cap gets an explanation, not a fabricated order.
- **Usual order** — derived from the user's most recent non-cancelled orders; shown as a chip and via `/api/usual`; "my usual" / "mera usual mangao" rebuilds it through the guarded cart and preview.
- **Weather-aware suggestions** — `/api/suggestions` returns time-of-day ideas plus weather from Open-Meteo (cached per city, fail-open) and up to six deduped ideas; greeting chips and the `hi` greeting use them. The browser never calls Open-Meteo (CSP `connect-src 'self'`).
- **Groups and city browsing live outside chat** — the web rail's Discover card opens "All open in {city}" and the group modal. Chat remains single-user ordering; the eight-tool MCP surface is unchanged.
- **Voice (browser-dependent)** — Web Speech API dictation (`en-IN`) and optional read-aloud (`speechSynthesis`); when speech recognition is unavailable the mic hides and a plain note says to type instead.

### Optional LLM planner (`src/llm.ts`)

Used only when `LLM_API_KEY` and `LLM_MODEL` are set **and** the planner marks a message `complex`. It streams an OpenAI-compatible chat-completions loop with the seven offered tools, never sees `description` text, and falls back to `mode: "llm-fallback"` on upstream errors. After the loop, code calls `preview_order` itself if needed and owns the confirmation question — the model cannot call `place_order`. Verified only against a local mock OpenAI-compatible server in `test/llm.test.ts` (happy path, streaming, allergen refusal, blocked `place_order`, description-injection isolation, ₹2,000 second confirmation, upstream error fallback, non-streaming JSON reply). **No live provider was exercised; no live LLM accuracy, latency or cost numbers are claimed.**

### Streaming reply protocol

`POST /api/chat/stream` returns Server-Sent Events:

| Event | Data | When |
|---|---|---|
| `status` | `{ text }` | Short progress line before work starts. |
| `tool` | `{ name, ok, summary, ms }` | Each tool call, emitted when it finishes. |
| `token` | `{ text }` | Reply chunks — real LLM deltas when streaming, otherwise the finished deterministic reply replayed in 3–5-word chunks so the UI reveals it progressively. |
| `done` | Full `ChatResult` | Always last on success. |
| `error` | `{ error }` | On a mid-stream refusal or failure. |

The browser reads this with `fetch` + a `ReadableStream` SSE parser and falls back to `POST /api/chat` (JSON) on failure. The eval harness uses `POST /api/chat`.

## Evaluation summary

- **Original 40 intents** (`data/intents.json`): committed live run 40/40, 0 violations, 1.6 average tool calls, 248 ms, 0 tokens, $0 (25 Dec 2026, `https://twiggy-genie-vmls.onrender.com`). Local re-run on the split code (`02ab668`): 40/40, 0 violations, 1.6 tool calls, 10 ms, $0.
- **Held-out 120 sentences** (`data/holdout-intents.json`, SHA-256 `70CBBAD0B9BC5DAFA701B5F7CED507458983D8453A86D68F09AE4B2C7A2255C5`): first run 98/120 (81.7%); re-run 103/120 (85.8%) after fixing only the eval checker's high-value preview check; 0 constraint violations, 1.81 average tool calls, 12 ms, $0. All 17 remaining failures are listed in `eval-holdout-results.md`. The same AI agent authored the sentences and product — not a blind third-party benchmark; no product tuning was done against the holdout.

Full method and failure breakdown: [ARCHITECTURE.md § 8](../ARCHITECTURE.md#8-evaluation-methodology-evalts). Raw files: [`eval-results.md`](../eval-results.md), [`eval-holdout-first-run.md`](../eval-holdout-first-run.md), [`eval-holdout-results.md`](../eval-holdout-results.md).

## Deploy on Render

- **Files:** `Dockerfile` (Node 22 slim, production deps via `npm ci --omit=dev`, non-root `node`, `HEALTHCHECK /health`) and `render.yaml` (free Docker web service, Singapore, health check `/health`, `SIM_SPEED=60`, `PREVIEW_TTL_MS=300000`, `DB_PATH=/tmp/twiggy.db`, `autoDeploy: true`). No API keys are needed; optional `LLM_API_KEY` and `LLM_MODEL` can be added in the Render dashboard.
- **Blueprint:** Render → **New + → Blueprint** → pick the repo → apply. Or create a manual Docker web service with the same health check and environment variables.
- **Docker locally:** `docker build -t twiggy-genie . && docker run --rm -p 3000:3000 -e SIM_SPEED=60 twiggy-genie`.
- **Keep-alive:** `.github/workflows/keepalive.yml` pings `/health` every 5 minutes so the free instance stays warm (GitHub scheduled runs can be delayed; an optional cron-job.org or UptimeRobot monitor is a backup). Idle free instances sleep and the first request can take 15–30 s.
- **Ephemeral disk:** Render's free plan resets `/tmp/twiggy.db` on every restart/redeploy, so accounts, tokens, carts, previews, orders and groups reset. `POST /api/eval/token` always mints a fresh user, so evaluation still works after a reset. For persistence, attach a disk (paid) and point `DB_PATH` at it, or run on a host with a volume.
- **Single instance:** SQLite plus in-memory sessions/rate limits/weather cache assume one process. Horizontal scaling needs a shared database, session store and rate-limit store.
- **CI:** `.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, `npm test` (71 tests on the local main; 70 on the live commit) and the 40-intent eval against a locally booted server.

## Not built / honest limitations

- **Auth:** email + password only. No OAuth, phone OTP, email verification, password reset or device/session management. The demo login shares one seeded account (disable `/api/demo-login` with `DEMO_LOGIN_DISABLED=1`; `/api/login` with the documented credentials still works).
- **LLM planner:** no live-provider run yet (no key); rules mode is the default and handles every flow. Stage 4 comparison is blocked.
- **Real users:** Stage 5 (five real people ordering without help) has not been run; the mobile viewport was tested via simulated widths, not a physical phone.
- **Group approval:** groups are only available in the web app (not as extra MCP tools, to keep the eight-tool contract exact). External MCP clients remain responsible for showing previews and getting user consent; the server enforces confirmation ids and the high-value flag.
- **Payments and delivery:** simulated. Status is computed from elapsed simulated time, not a real dispatch system or payment gateway. Address is free text; lat/lng default to city centroids, and there is no map picker.
- **Weather:** current conditions only, at the city centroid; no hourly forecast or air quality.
- **Persistence:** free Render disk is ephemeral; in-memory sessions/caches/rate limits reset on restart.
- **Real third-party apps:** Claude, Cursor and ChatGPT desktop/mobile apps were not available in this environment; generated setup scripts/links/configs were verified mechanically, and the MCP endpoint was exercised live, but the vendor UIs were not clicked. Claude's custom connector and Cursor's install link follow the vendors' documentation fetched on 26 Dec 2026. ChatGPT custom connectors need OAuth 2.1 / Business–Enterprise–Edu and are not supported.
- **Holdout:** same-agent authored and not blind; 17/120 sentences still fail, mostly unusual phrasing in rules mode.
