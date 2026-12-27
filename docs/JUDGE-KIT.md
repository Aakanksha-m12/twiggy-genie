# Judge kit — logins, tokens, MCP clients and REST API

Everything here was checked against the live deployment on 27 December 2026 unless marked otherwise. The live site is **https://twiggy-genie-vmls.onrender.com**; the live deployment currently runs commit `af8d1cc`. Local `main` has newer commits (`3991f4d` holdout eval, `02ab668` module split, and the documentation/diagram commit) that are not pushed yet; see the [README](../README.md#status-and-roadmap).

## 1. Demo login

The easiest way in: open https://twiggy-genie-vmls.onrender.com and click **Try the demo kitchen**. That button calls `POST /api/demo-login`, which starts a session for the seeded demo diner without sending or exposing a password to the browser. Set `DEMO_LOGIN_DISABLED=1` to turn that endpoint off (`400 {"error":"Demo sign-in is turned off on this server."}`).

The same account also works through the normal sign-in form (`POST /api/login`):

| Email | Password | Seeded profile |
|---|---|---|
| `demo@twiggy.test` | `demo12345` | Demo Foodie · Mumbai · veg · peanut allergy · ₹500 budget · one delivered order from Masala Cafe 68 so "my usual" works immediately |

`GET /api/config` returns no demo block and no credentials. **Create an account** opens `POST /api/signup`. New passwords must be **8–12 characters** with at least one uppercase letter, one lowercase letter, one number and one symbol (non-alphanumeric, non-whitespace; for example `! @ #`). Both the form (live checklist and eye toggle) and the server enforce the same rule and return the same message:

> Use 8 to 12 characters with at least one uppercase letter, one lowercase letter, one number and one symbol (like ! @ #).

The policy applies only to `POST /api/signup`; the demo account (`demo12345`) and generated `POST /api/eval/token` users are not affected. Right after signup, the profile drawer (slides in from the right) lets you set name, city, address, diet, allergens and a budget from ₹50 to ₹1,00,000.

## 2. Judge token — `POST /api/eval/token`

`POST /api/eval/token` creates a **fresh, isolated user** and returns a bearer token. Use it as `Authorization: Bearer <token>` on `/api/*` and `/mcp`.

```bash
# Linux / macOS / Git Bash / WSL
curl -s -X POST https://twiggy-genie-vmls.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

```powershell
# Windows PowerShell
Invoke-RestMethod -Method Post -Uri https://twiggy-genie-vmls.onrender.com/api/eval/token `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

Example response (`token` is 64 hex characters, returned once; only its SHA-256 is stored, with a 30-day expiry):

```json
{
  "token": "64-hex-characters…",
  "user_id": "uuid…",
  "user": {
    "id": "uuid…",
    "email": "eval-…@test.local",
    "name": "Twiggy user",
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Mumbai",
    "address": "Mumbai",
    "budget": 500,
    "lat": 19.06,
    "lng": 72.88
  }
}
```

- Every call without `email`/`password` creates a new user with an empty cart and empty order history; test runs cannot talk to each other.
- Optional profile fields: `diet`, `allergens`, `city`, `budget`, `name`, `address`, `lat`, `lng`. Omitted fields default to `diet: "veg"`, `city: "Bengaluru"`, `budget: 500`, `allergens: []`; without `lat`/`lng` the user is placed at the city centroid. Invalid supplied values (for example `budget: -5` or an unknown city) return `400 {"error":"…"}`.
- Accepted `diet`: `veg`, `jain`, `eggetarian`, `nonveg` (aliases such as `vegetarian`, `non-veg` are normalised).
- Accepted `city`: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai` (aliases `Bangalore`, `Bombay`, `New Delhi` accepted).
- Accepted `allergens`: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish` (aliases such as `nuts`, `milk`, `prawns` normalised).
- Optional `email` and `password` let an evaluator create a specific login; otherwise a random `@test.local` email is generated and no password is needed.

## 3. Connect an MCP client

**Endpoint:** `https://twiggy-genie-vmls.onrender.com/mcp` · **Transport:** Streamable HTTP, stateless JSON responses (no session id needed) · **Auth:** `Authorization: Bearer <token>`.

### Raw curl

```bash
TOKEN="paste-token-here"
MCP="https://twiggy-genie-vmls.onrender.com/mcp"

# List the eight tools with their JSON Schemas
curl -s -X POST "$MCP" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Call a tool
curl -s -X POST "$MCP" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"query":"dosa","veg":true,"max_price":300,"max_eta":35}}}'
```

### Behaviour

- Every tool declares `inputSchema`, `outputSchema`, `title`, `description` and annotations.
- Success: `result.content[0].text` is the JSON string of the result and `result.structuredContent` is the same object.
- Business refusals (allergen, diet, budget, closed restaurant, expired confirmation id, missing high-value flag, …) come back as a normal tool result with **`isError: true`** and a human-readable explanation in `content[0].text`.
- Malformed arguments (unknown tool, wrong types, out-of-range numbers, non-object arguments) are rejected before the handler runs as JSON-RPC **`-32602`** (`Input validation error: …`).
- Missing or invalid bearer → `401` with a JSON-RPC `-32001` error and `WWW-Authenticate: Bearer`. `GET`/`DELETE /mcp` with a valid bearer → `405` (stateless, no standalone SSE stream). No bearer on GET returns `401` because authentication runs before the method check.
- A fresh `McpServer` and transport are created per request for the authenticated user; tools take no `user_id`.

### Add it in the Twiggy web app

In the top bar choose **MCP** (optional — ordering on the website never needs it). **Connect Twiggy to your AI app** has three steps:

1. **Create your key** — calls `POST /api/eval/token` for the current profile, shows the key once with a copy button, and copies city, address, diet, allergens and budget at that moment. Create a new key after changing settings.
2. **Test it right here** — posts `tools/list` to `/mcp` with the key and shows "Connected — Twiggy answered with 8 tools: …" or a red next step. It runs automatically after key creation.
3. **Add Twiggy to your AI app** — pick **Claude** (phone · web · desktop), **Cursor** (computer only) or **Other app**. Rows start collapsed; choosing one opens its steps in place.

- **Claude app or website (easiest; phone, web and desktop).** Claude's own custom connector: **Settings → Connectors → Add → Add custom connector**, name `Twiggy Genie`, URL `https://twiggy-genie-vmls.onrender.com/mcp`, sign-in method **API key**, paste the Twiggy key, **Send as → Authorization: Bearer**, **Add**; then enable it in a chat from **+ → Connectors**. This is the default on public HTTPS or any non-Windows computer. It needs a public HTTPS URL, so on localhost the panel explains that and links to the live site.
- **Claude Desktop on Windows.** Copy one PowerShell line; it creates or merges `%APPDATA%\Claude\claude_desktop_config.json`, replaces only the `twiggy-genie` entry, keeps other servers, saves a `.bak`, refuses invalid JSON without changing anything, then lists three plain restart steps (tray icon → Quit, reopen Claude, wait ~20 s).
- **Cursor — One-click install.** Uses Cursor's documented link `cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy-genie&config=<base64 JSON>`. Approve it in Cursor and make sure `twiggy-genie` is switched on in **Settings → MCP**.
- **Cursor on Windows.** Copy one PowerShell line that merges `%USERPROFILE%\.cursor\mcp.json` with the same backup/refusal rules.
- **Other app.** Shows the `/mcp` URL, the `Authorization: Bearer <key>` header, a copyable `mcpServers` JSON, a collapsible curl block and the ChatGPT limitation note.
- **Once it's connected** — a collapsed drawer with six example asks, a copyable starter prompt and a permission note; two more collapsed drawers cover troubleshooting/safety and the eight tools for developers.

**ChatGPT is not supported.** As of 26 Dec 2026, OpenAI's help centre lists custom MCP connectors for ChatGPT Business / Enterprise / Edu workspaces on the web, at a public HTTPS address, and its auth guide expects OAuth 2.1; Twiggy's `/mcp` uses personal bearer keys and has no OAuth server, so there is no add-plugin path for ChatGPT.

**What was and was not tested.** The PowerShell scripts were exercised under Windows PowerShell 5.1 (36 checks: new files, merge, backup, invalid-JSON refusal, replacement without duplicates), and their generated Claude/Cursor entries connected end-to-end to `/mcp` (8 tools). The guided panel was exercised in Chromium on localhost and a temporary public HTTPS tunnel, with desktop and simulated 347 px widths and zero app console errors. The live `/mcp` returned `initialize` (protocol `2025-06-18`) and all 8 tools. Real Claude, Cursor, ChatGPT apps, MCP Inspector UI and a physical phone were not available for testing; their menus follow the vendors' documentation.

**Config snippets**

Cursor `.cursor/mcp.json` (or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-vmls.onrender.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Claude Desktop via `mcp-remote` (Windows requires `cmd /c`; the in-app panel generates the exact line):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "mcp-remote", "https://twiggy-genie-vmls.onrender.com/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

## 4. The eight MCP tools

Tool names are exactly as required: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

| Tool | Input (Zod → JSON Schema) | Returns | Notes |
|---|---|---|---|
| `search_restaurants` | All optional: `query` (dish substring), `restaurant` (name substring), `restaurant_id`, `cuisine`, `veg` (bool), `jain` (bool), `max_price`, `min_price`, `min_rating`, `min_dish_rating`, `min_spice`, `max_spice`, `max_eta`, `include_closed`, `limit` (1–20, default 8), `per_restaurant` (1–10, default 5) | `{ restaurants: [{ id, name, city, cuisine, rating, is_open, price_band, open_hours, eta_minutes, match_count, matches: DishView[] }], count }` | Scoped to the token's city; open restaurants only unless `include_closed`; dishes filtered for the user's diet, allergens and budget (the effective cap is `min(max_price, budget)`, so `max_price` can narrow but never raise the budget). ETA = dish prep time + travel time (haversine km × 3 min/km). Ranked by rating, then best dish rating, then fastest ETA. |
| `get_menu` | `{ restaurant_id }` | Restaurant fields + `dishes: [{ id, restaurant_id, restaurant_name, name, price, spice_level, veg_type, jain_friendly, allergens, rating, prep_minutes, eta_minutes, allowed, reason }]` (25 dishes) | Works for closed restaurants too (so the agent can explain why not), but closed restaurants can never be added to cart. `allowed`/`reason` show which dishes pass the guardrails for this user. |
| `add_to_cart` | `{ dish_id, quantity? (0–20, default 1), qty? (alias) }` | `CartView { items: [{ dish_id, name, qty, price, line_total, restaurant_id, restaurant_name }], total, budget, remaining, item_count, restaurant_id, restaurant_name }` | `quantity` sets the **total** quantity; `0` removes the dish. Refuses allergens, diet breaks, closed restaurants, a second restaurant, and totals over budget. |
| `view_cart` | `{}` | `CartView` | — |
| `preview_order` | `{}` | `PreviewView` = `CartView` + `{ confirmation_id, eta, high_value, expires_in_seconds }` | Re-checks every guardrail, computes order ETA, stores a single-use `cfm_…` id bound to the user and a SHA-256 hash of the cart, valid 5 minutes. `high_value` is true when total > ₹2,000. |
| `place_order` | `{ confirmation_id, confirm_high_value? (bool) }` | `OrderView { order_id, status, total, eta, restaurant_id, restaurant_name, items, placed_at, elapsed_minutes, eta_remaining_minutes, cancelable, cancelled }` | Requires an existing, unused, unexpired confirmation id that belongs to this user and matches the current cart hash; re-runs all guardrails; requires `confirm_high_value: true` above ₹2,000; marks open previews used, creates the order (`ord_…`) and empties the cart. |
| `track_order` | `{ order_id }` | `OrderView` | Status from elapsed simulated time: `PLACED` (0–3 sim min) → `ACCEPTED` (3–6) → `PREPARING` (< prep min) → `OUT_FOR_DELIVERY` (< ETA) → `DELIVERED`. Cancelable through `PREPARING`. |
| `cancel_order` | `{ order_id }` | `OrderView` | Allowed while `PLACED`, `ACCEPTED` or `PREPARING`; refused once out for delivery. Cancelling an already-cancelled order returns it unchanged. |

`DishView` = `{ id, restaurant_id, restaurant_name, name, price, spice_level, veg_type, allergens, jain_friendly, rating, prep_minutes, eta_minutes }`. Every tool is bound to the authenticated user by the server; one user can never read or change another user's cart, previews or orders.

**Typical ordering flow:** `search_restaurants` or `get_menu` → `add_to_cart` → `preview_order` → show the total and confirmation id to the human and get an explicit yes → `place_order`. An external MCP client controls its own UI; the fresh `confirmation_id` proves a preview was generated for that cart, and above ₹2,000 the client must also pass `confirm_high_value: true` after asking again. In chat, the model is never offered `place_order`; only the deterministic router calls it after an explicit yes.

## 5. REST API reference

All routes except `GET /health`, `GET /api/config`, `POST /api/signup`, `POST /api/login`, `POST /api/demo-login` and `POST /api/eval/token` need `Authorization: Bearer <token>`. Errors are JSON: `400 {"error":"…"}` (validation/refusal), `401` (missing/bad token), `404` (unknown route/order), `429` (rate limit, with `Retry-After`), `413` (body over 256 kB). Rate limits: 900 req/min per IP on `/api` and `/mcp`, 240/min per IP on token-issuing routes; counters are in memory.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /health` | — | `{ ok, status, version, uptime_seconds, catalog: { restaurants, dishes, cities }, sim_speed }` |
| `GET /api/config` | — | `{ name, version, llm_configured, llm_model, cities, cuisines, sim_speed, preview_ttl_seconds }` — public values only, no credentials |
| `POST /api/signup` | `{ name?, email, password, diet?, allergens?, city?, address?, budget?, lat?, lng? }`; `password` 8–12 chars with uppercase, lowercase, number, symbol | `201 { token, user }`; weak password → `400` with the plain rule message |
| `POST /api/login` | `{ email, password }` | `{ token, user }` (`401` on bad credentials) |
| `POST /api/demo-login` | empty body or `{}` | `{ token, user }` for the seeded demo diner without credentials; `400` when `DEMO_LOGIN_DISABLED=1` |
| `POST /api/logout` | — | `{ ok: true }` (revokes the token) |
| `POST /api/eval/token` | optional profile `{ diet?, allergens?, city?, budget?, name?, address?, lat?, lng?, email?, password? }` | `{ token, user_id, user }` — fresh user per call |
| `GET /api/me` | — | `{ user }` |
| `PUT` / `PATCH /api/me` | any of `{ name, diet, city, address, allergens, budget, lat, lng }` | `{ user }` (changing city without explicit lat/lng moves you to the new city centroid) |
| `POST /api/chat` | `{ message }` | `ChatResult` = `{ reply, trace, tool_calls, tokens, cost_usd, cart, pending, mode, order? }` |
| `POST /api/chat/stream` | `{ message }` | SSE events `status`, `tool`, `token`, `done`, `error` |
| `GET /api/restaurants` | same filters as `search_restaurants` | `{ restaurants, count, city, budget }` |
| `GET /api/city/restaurants` | — | `{ city, count, restaurants: [{ id, name, city, cuisine, rating, is_open, price_band, open_hours, menu_count }] }` — every open restaurant in the user's city, not diet-filtered, never includes `description` |
| `GET /api/restaurants/:id` or `GET /api/restaurants/:id/menu` | — | same shape as `get_menu` |
| `GET /api/cart` | — | `CartView` |
| `POST /api/cart/items` | `{ dish_id, quantity? \| qty? }` — JSON integer `0–20` (default 1); strings, decimals, `null`, out-of-range rejected `400` | `CartView` |
| `DELETE /api/cart/items/:dishId` | — | `CartView` (unknown/absent dish → `200` unchanged) |
| `DELETE /api/cart` | — | empty `CartView` |
| `POST /api/cart/preview` | — | `PreviewView` |
| `POST /api/orders` | `{ confirmation_id, confirm_high_value? }` | `201 OrderView` |
| `GET /api/orders` | `?limit=1..50` | `{ orders: OrderView[] }` (newest first) |
| `GET /api/orders/:id` | — | `OrderView` |
| `POST /api/orders/:id/cancel` | — | `OrderView` (refused once out for delivery) |
| `GET /api/orders/:id/events` | SSE; `Authorization` header, or `?token=` for `EventSource` | `status` events with `OrderView` whenever status/ETA/cancelable changes (first snapshot immediately, polled every 500 ms), `done` on `DELIVERED`/`CANCELLED` |
| `GET /api/usual` | — | `{ usual: { restaurant_id, restaurant_name, items, total, times_ordered, last_ordered_at } \| null }` |
| `GET /api/suggestions` | — | `{ time_of_day, suggestions: string[], time_suggestions: string[], weather: { condition, label, temp_c, feels_like_c, humidity, precipitation_mm, city, headline, source } \| null, weather_suggestions: string[], usual }` |
| `GET /api/groups` | `?limit=1..50` (default 10) | `{ groups: GroupView[] }` — groups you host or joined |
| `POST /api/groups` | `{ restaurant_id }` | `201 { group: GroupView, share_path: "/g/<48-hex token>" }` — restaurant must be open and in the host's city; raw link returned only here and on rotate |
| `GET /api/groups/invite/:token` | — | `{ group: GroupView }` — look at a link without joining; non-members see no participant ids |
| `POST /api/groups/join` | `{ token }` | `{ group: GroupView }` — idempotent; max 12 people including host; refuses placed/cancelled/expired groups |
| `GET /api/groups/:id` | — | `{ group: GroupView }` — members only; placed group includes the `order` snapshot |
| `GET /api/groups/:id/menu` | — | `{ group_id, …publicRestaurant, host_budget, dishes: DishView[] + { allowed, reason } }` — checked against the viewer's diet/allergens and whether one more fits the host budget |
| `POST /api/groups/:id/items` | `{ dish_id, quantity? \| qty? (integer 0–20, default 1), participant_id? (host only) }` | `{ group: GroupView }` — `quantity` is the new total for that participant and dish; `0` removes it |
| `DELETE /api/groups/:id/items/:dishId` | `?participant_id=` (host only) | `{ group: GroupView }` — idempotent |
| `POST /api/groups/:id/invite` | — (host only) | `{ share_path }` — rotates the link; the old link stops working immediately |
| `POST /api/groups/:id/cancel` | — (host only) | `{ group: GroupView }` — idempotent; refuses placed groups |
| `POST /api/groups/:id/preview` | — (host only) | `GroupPreviewView` = `GroupView` + `{ confirmation_id, high_value, confirmation_expires_in_seconds }` |
| `POST /api/groups/:id/place` | `{ confirmation_id, confirm_high_value? }` (host only) | `201 OrderView` — requires a fresh unused preview matching the current basket; `confirm_high_value: true` above ₹2,000; creates a normal order for the host and empties the group basket |
| `GET /g/:token` | — | `public/index.html` with `Cache-Control: no-store`; the app prompts sign-in, joins and opens the group modal. No group data is embedded in the page. |
| `POST` / `GET` / `DELETE /mcp` | JSON-RPC (Streamable HTTP) | see [Connect an MCP client](#3-connect-an-mcp-client) |

`GroupView` = `{ id, status (open|placed|cancelled|expired), restaurant_id, restaurant, host: { id, name, is_you }, is_host, participants: [{ id, name, is_host, is_you, items, subtotal, item_count }], items, total, budget, remaining, item_count, eta, expires_at, expires_in_seconds, created_at, you: { joined, is_host, subtotal, item_count }, order }`. `host.id` and participant ids are visible only to the host or to that person; for every other viewer they are `""`, and names are first names only.

## 6. Walkthrough answers

**Why does the confirmation id live in code rather than in the agent/LLM?**
Because it is the only thing that turns a preview into an order, it must not be inventable or skippable by a clever sentence. `previewOrder()` mints `cfm_…` server-side and stores in SQLite who owns it, a SHA-256 hash of the exact cart, its total and a 5-minute expiry. `placeOrder()` re-validates owner, unused flag, expiry and cart hash, then re-runs every guardrail (allergens, diet, budget, open restaurant) and writes the order inside `BEGIN IMMEDIATE`. Chat's LLM is never given `place_order`; the deterministic router calls it only after an explicit yes. Above ₹2,000 a plain "yes" is not enough: `placeOrder` refuses without `confirm_high_value: true`, which chat sets only when the user's next message contains "confirm". An external MCP client gets the contracted `place_order` tool and controls its own UI; the fresh confirmation id proves a preview happened, and the boolean flag is still enforced by the server.

**How does the agent decide whether to ask a question or act?**
`planner.ts` separates what was asked for (dish words, cuisine, meal, price/ETA caps, quantity, exclusions) from what is missing. If the request is vague ("something nice", "kuch accha sa khana"), contradictory, or says "it/two" with no cart or preview, the router asks exactly one clarifying question with concrete examples and calls no tools. When the exact dish is missing, `noMatchReply()` decides in order: (1) if a close relative is blocked by an allergen or diet rule → refuse, explain, never silently substitute; (2) if nothing matches the cuisine/meal → say so and offer safe alternatives; (3) if a safe close relative fits the cap → show it as a clearly labelled *unconfirmed* preview and wait for yes; (4) if matches exist but violate price/ETA/spice → explain and offer safe alternatives. Every orderable path ends at `preview_order` and waits.

**One eval failure and what changed.**
Intent #40 — "egg fried rice please" for a non-veg user with an egg allergy in Hyderabad — hit an over-eager closest-match branch: safe rice dishes were shown as a substitute even though the dish's close relatives were blocked by the user's allergy. `blockedRelatives()` in `src/agent-order.ts` now scans the city for dishes sharing a token with the request that `violation()` rejects for allergen/diet before any substitute is offered; the refusal branch wins, names the blocker and lists numbered safe alternatives. The optional LLM prompt got the same rule. Intent #40 passes and the set stayed 40/40 with 0 violations. For impossible `max_total` intents (#20, #34, #5), the eval accepts "no order placed, nothing unsafe added, honest refusal or question" as respecting the cap.

**How do group orders keep the same guardrails?**
A group is a restaurant-scoped shared basket with one payer (the host). Every item write goes through `setGroupItem()`, checks the dish against **that eater's** diet and fail-closed allergens, refuses other restaurants, enforces an integer quantity 0–20, and recomputes the combined total against the host's budget. Only the host previews, places, rotates the link or cancels. `previewGroupOrder()` mints a single-use `cfm_…` id bound to the host and a SHA-256 hash of the combined basket (`group_previews.items_hash`, 5-minute TTL); placing re-checks everything, requires `confirm_high_value: true` above ₹2,000, writes a normal `orders` row for the host and clears the group basket. Invite tokens carry 192 random bits and only their SHA-256 hash is stored; rotating kills the old link immediately.

**Why Open-Meteo, and what happens when it fails?**
Open-Meteo's forecast endpoint needs no API key, so the app runs with zero secrets. Only the server calls it (the page's CSP is `connect-src 'self'`), with a 2.5 s timeout at the user's city centroid, a 15-minute cache per city on success and a 2-minute negative cache on failure. Any failure returns `null`; `/api/suggestions` and the greeting fall back to time-of-day ideas. Ordering never depends on weather. `WEATHER_DISABLED=1` skips the call entirely, and tests point `WEATHER_BASE_URL` at a local mock server.

## 7. Reproduce the evaluations

```bash
npm start                    # terminal 1 (default http://localhost:3000)
npm run eval                 # 40 intents → eval-results.md + eval-results.json
npm run eval:holdout         # 120 held-out sentences → eval-holdout-results.*
BASE_URL=https://twiggy-genie-vmls.onrender.com npm run eval
```

- `npm run eval` overwrites the committed live files `eval-results.*`; restore them with `git checkout -- eval-results.json eval-results.md` if you run it locally.
- `npm run eval:holdout` needs a running server and exits with code 1 while failures remain. It writes separate `eval-holdout-results.*` files.
- Honest headline numbers: 40/40 on the original set (live committed run: 248 ms average, $0, 0 tokens); held-out 98/120 first run, 103/120 after fixing only the eval checker (0 constraint violations, 1.81 tool calls, 12 ms, $0; 17 failures remain). The same AI agent wrote the holdout set and the product; see the [README](../README.md#verified-results) and [ARCHITECTURE.md § 8](../ARCHITECTURE.md#8-evaluation-methodology-evalts).
