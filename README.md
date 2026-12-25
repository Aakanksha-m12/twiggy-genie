# Twiggy Genie — order food from any AI assistant, over MCP

**Live app:** https://twiggy-genie-vmls.onrender.com · **MCP endpoint:** https://twiggy-genie-vmls.onrender.com/mcp (Streamable HTTP, `Authorization: Bearer <token>`) · **GitHub:** https://github.com/Aakanksha-m12/twiggy-genie

Twiggy Genie turns a sentence like *“order something spicy veg under ₹300 that arrives in 30 minutes, no peanuts”* into a safe order from 120 Twiggy kitchens across six Indian cities. It is one Node 22 + TypeScript server with three faces on the same guardrailed core:

1. **An MCP server** at `/mcp` exposing exactly eight typed commerce tools, one isolated cart/order history per bearer token.
2. **A web chat agent** (“Genie”) that plans with those same tools, asks one clarifying question when the request is vague, always shows a preview and waits for your *yes* before ordering.
3. **A browser app** around the chat: streaming replies with a visible tool trace, a receipt-style cart/preview rail, live order tracking pushed over Server-Sent Events, profile editing, the demo login, and a “Connect MCP” panel that mints a token for any MCP client.

Everything that protects the user — allergens, diet, budget, closed kitchens, confirmation ids, the ₹2,000 high-value second check, prompt-injection isolation — lives in **code** (`src/core.ts`), not in prompts. The REST API, the MCP server and the chat agent call the same functions, so no client and no model can talk its way past them.

> **Status:** deployed on Render at https://twiggy-genie-vmls.onrender.com. All mandatory requirements (M1–M6 + engineering) and good-to-haves G1–G3 are built and tested; bonus items voice ordering, Hinglish and time-of-day suggestions are built, group ordering is not. Live eval (rules mode): **40/40 intents, 0 constraint violations, 248 ms average latency** — see [Evaluation results](#evaluation-results). Details in [Feature status](#feature-status).

---

## Contents

- [Quickstart (local)](#quickstart-local)
- [Judge kit: test logins, test tokens, MCP clients](#judge-kit-test-logins-test-tokens-mcp-clients)
- [The eight MCP tools](#the-eight-mcp-tools)
- [Guardrails in code](#guardrails-in-code)
- [The Genie agent](#the-genie-agent)
- [REST API reference](#rest-api-reference)
- [Evaluation results](#evaluation-results)
- [Feature status](#feature-status)
- [Deploy on Render](#deploy-on-render)
- [Walkthrough answers](#walkthrough-answers)
- [AI usage log](#ai-usage-log)
- [Project layout](#project-layout)

---

## Quickstart (local)

**Requirements:** Node.js **22.18 or newer** (the app uses Node’s built-in TypeScript type-stripping and the built-in `node:sqlite`, so there is no build step). No database server, no API key needed.

```bash
node -v                      # v22.18+ (e.g. v22.24.0)
npm install                  # 3 runtime deps: express, @modelcontextprotocol/sdk, zod
cp .env.example .env         # optional — the app boots without it
npm start                    # → http://localhost:3000
```

`.env` is optional: copy `.env.example` and fill `LLM_API_KEY` / `LLM_MODEL` only if you want the optional LLM planner. The deterministic rules engine already handles every flow.

| Script | What it does |
|---|---|
| `npm start` | Starts the server on `PORT` (default 3000). `prestart` checks the Node version. |
| `npm run dev` | Same, with `node --watch`. |
| `npm test` | 53 tests: guardrail unit tests, REST API + SSE tests, MCP tests over the real SDK client. |
| `npm run typecheck` | `tsc --noEmit` (no output = clean). |
| `npm run eval` | Runs all 40 intents in `data/intents.json` end-to-end against a running server (`BASE_URL`, default `http://localhost:3000`) and writes `eval-results.md` + `eval-results.json`. |
| `npm run eval:local` | Alias of `npm run eval`. |

`.env` variables (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `DB_PATH` | `twiggy.db` | SQLite file. `:memory:` for throwaway runs. |
| `SIM_SPEED` | `60` | Order simulator: simulated minutes per real second (60 → a 30-minute delivery steps through every status in ~30 s; 1 → real time). |
| `PREVIEW_TTL_MS` | `300000` | Lifetime of a `preview_order` confirmation id (5 minutes). |
| `LLM_API_KEY` | empty | Optional OpenAI-compatible chat-completions key (Groq / Gemini free tiers). Empty → rules planner only. |
| `LLM_MODEL` | empty | e.g. `llama-3.3-70b-versatile` (Groq) or `gemini-2.5-flash` (Gemini). |
| `LLM_URL` | Groq endpoint | OpenAI-compatible `/chat/completions` URL. |
| `LLM_PRICE_IN_PER_M`, `LLM_PRICE_OUT_PER_M` | `0` | Optional price table so the cost column in eval output is honest when an LLM is enabled. |

Then open http://localhost:3000, click **Try the demo kitchen** (or sign up), or head straight to the [Judge kit](#judge-kit-test-logins-test-tokens-mcp-clients).

---

## Judge kit: test logins, test tokens, MCP clients

### 1. Web app demo login

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.test` | `demo12345` | Demo Foodie · Mumbai · veg · peanut allergy · ₹500 budget · one seeded delivered order from Masala Cafe 68 so “my usual” works immediately |

You can also click **Create an account** and set diet, allergens, city, address and budget in the profile modal that opens right after signup.

### 2. Get a test token — the judge contract

`POST /api/eval/token` creates a **fresh, isolated user** and returns a bearer token. The token works for both the REST API (`/api/*`) and the MCP endpoint (`/mcp`).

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

```json
{ "token": "64-hex-characters…", "user_id": "uuid…", "user": { "id": "uuid…", "email": "eval-…@test.local", "name": "Twiggy user", "diet": "veg", "allergens": ["peanut"], "city": "Mumbai", "address": "Mumbai", "budget": 500, "lat": 19.06, "lng": 72.88, "created_at": 1798… } }
```

- Use the token as `Authorization: Bearer <token>` on every `/api/*` and `/mcp` request.
- Every call with a profile creates a new user with a new empty cart and order history (no cross-talk between test runs).
- Omitted fields default to `diet: "veg"`, `city: "Bengaluru"`, `budget: 500`, `allergens: []`. Invalid supplied values (e.g. `budget: -5`, unknown city) are rejected with `400 {"error": "…"}`.
- Accepted values: `diet` — `veg`, `jain`, `eggetarian`, `nonveg` (aliases like `vegetarian`, `non-veg` are normalised); `city` — `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai` (aliases `Bangalore`, `Bombay`, `New Delhi` accepted); `allergens` — any of `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish` (aliases like `nuts`, `milk`, `prawns` are normalised); `budget` — positive number in INR.
- Optional fields: `name`, `address`, `lat`, `lng`, `email`, `password`. Without lat/lng the user is placed at the city centroid. Tokens are stored hashed (SHA-256) and expire after 30 days.

### 3. Connect an MCP client

**Endpoint:** `https://twiggy-genie-vmls.onrender.com/mcp` · **Transport:** Streamable HTTP (stateless JSON responses, no session id needed) · **Auth:** `Authorization: Bearer <token>`.

**MCP Inspector** (quickest visual check):

```bash
npx @modelcontextprotocol/inspector
# Open the printed http://localhost:6274 URL:
#   Transport: Streamable HTTP
#   URL:       https://twiggy-genie-vmls.onrender.com/mcp
#   Header:    Authorization: Bearer <token>   (add via "Authentication" / custom headers)
# Connect → Tools / List Tools → call search_restaurants with {"query":"dosa"}
```

**Cursor** — `.cursor/mcp.json` (or `~/.cursor/mcp.json`):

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

**Claude Desktop** — for clients that only launch stdio servers, bridge to the remote endpoint with `mcp-remote` in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-vmls.onrender.com/mcp",
        "--header",
        "Authorization: Bearer <token>"
      ]
    }
  }
}
```

Desktop hosts that support remote connectors natively can add the URL and the `Authorization` header directly.

**Raw curl (JSON-RPC, no handshake required because the server is stateless):**

```bash
TOKEN="paste-token-here"
MCP="https://twiggy-genie-vmls.onrender.com/mcp"

# List the 8 tools with their JSON Schemas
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

**MCP behaviour to know**

- Each tool declares `inputSchema`, `outputSchema`, `title`, `description` and annotations (`readOnlyHint`, `destructiveHint: false`, `idempotentHint`, `openWorldHint: false`).
- Success: `result.content[0].text` is the JSON string of the result **and** `result.structuredContent` is the same object as structured data.
- Business refusals (allergen, diet, budget, closed restaurant, expired confirmation id, high-value flag missing, …) come back as a normal tool result with **`isError: true`** and a human-readable explanation in `content[0].text`.
- Malformed arguments (unknown tool, wrong types, out-of-range numbers, non-object arguments) are rejected before the tool handler runs and return a JSON-RPC protocol error with code **`-32602`** (`Input validation error: Invalid arguments for tool …`), never a tool result with `isError: true`.
- `GET`/`DELETE /mcp` return `405 Method not allowed` (no standalone SSE stream in stateless mode). Missing/invalid bearer returns `401` with `WWW-Authenticate: Bearer` and JSON-RPC error `-32001`.
- Typical ordering flow (also in the server’s `instructions`): `search_restaurants` or `get_menu` → `add_to_cart` → `preview_order` → **show total + confirmation id to the human and get an explicit yes** → `place_order`. When an external MCP client calls `place_order` with a fresh `confirmation_id`, the id itself is the proof that a preview was shown; for totals above ₹2,000 the client must also pass `confirm_high_value: true`, which the tool description tells it to do only after asking the user again.

---

## The eight MCP tools

Tool names are exactly as required: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

| Tool | Input (Zod → JSON Schema) | Returns | Notes |
|---|---|---|---|
| `search_restaurants` | All optional: `query` (dish substring), `restaurant` (name substring), `restaurant_id`, `cuisine`, `veg` (bool), `jain` (bool), `max_price`, `min_price`, `min_rating`, `min_dish_rating`, `min_spice`, `max_spice`, `max_eta`, `include_closed`, `limit` (1–20, default 8), `per_restaurant` (1–10, default 5) | `{ restaurants: [{ id, name, city, cuisine, rating, is_open, price_band, open_hours, eta_minutes, match_count, matches: DishView[] }], count }` | Scoped to the token’s city; open restaurants only unless `include_closed`; dishes already filtered for the user’s diet, allergens and budget (the effective price cap is `min(max_price, budget)`, so `max_price` can only narrow the cap, never raise it). ETA = dish **prep time + travel time** (haversine km × 3 min/km at 20 km/h) from the user’s lat/lng. Restaurants are ranked by rating, then best matching dish rating, then fastest ETA; dishes within a restaurant by dish rating, ETA, price. |
| `get_menu` | `{ restaurant_id }` | Restaurant fields + `dishes: [{ id, restaurant_id, restaurant_name, name, price, spice_level, veg_type, jain_friendly, allergens, rating, prep_minutes, eta_minutes, allowed, reason }]` (25 dishes) | Works for closed restaurants too (so the agent can explain closed menus), but closed restaurants can never be added to cart. `allowed`/`reason` show which dishes pass the guardrails. |
| `add_to_cart` | `{ dish_id, quantity? (0–20, default 1), qty? (alias) }` | `CartView { items: [{ dish_id, name, qty, price, line_total, restaurant_id, restaurant_name }], total, budget, remaining, item_count, restaurant_id, restaurant_name }` | `quantity` sets the **total** quantity for that dish; `0` removes it. Refuses allergens, diet breaks, closed restaurants, items from a second restaurant at once, and totals over budget. |
| `view_cart` | `{}` | `CartView` | — |
| `preview_order` | `{}` | `PreviewView` = `CartView` + `{ confirmation_id, eta, high_value, expires_in_seconds }` | Re-checks every guardrail, computes order ETA, stores a single-use `cfm_…` id bound to the user + a SHA-256 hash of the cart, valid for 5 minutes. `high_value` is `true` when total > ₹2,000. |
| `place_order` | `{ confirmation_id, confirm_high_value? (bool) }` | `OrderView { order_id, status, total, eta, restaurant_id, restaurant_name, items, placed_at, elapsed_minutes, eta_remaining_minutes, cancelable, cancelled }` | Requires an existing, unused, unexpired confirmation id that belongs to this user and matches the current cart hash; re-runs all guardrails; for total > ₹2,000 also requires `confirm_high_value: true`. Marks all the user’s open previews used, creates the order (`ord_…`), empties the cart. |
| `track_order` | `{ order_id }` | `OrderView` | Status is computed from elapsed simulated time: `PLACED` (0–3 sim min) → `ACCEPTED` (3–6) → `PREPARING` (< prep minutes) → `OUT_FOR_DELIVERY` (< ETA) → `DELIVERED`. `cancelable` is true through `PREPARING`. |
| `cancel_order` | `{ order_id }` | `OrderView` | Allowed while `PLACED`, `ACCEPTED` or `PREPARING`; returns a refusal (“Too late to cancel…”) once `OUT_FOR_DELIVERY`/`DELIVERED`. Cancelling an already-cancelled order returns it unchanged. |

`DishView` = `{ id, restaurant_id, restaurant_name, name, price, spice_level, veg_type, allergens, jain_friendly, rating, prep_minutes, eta_minutes }`. Every tool is bound to the authenticated user by the server — there is no `user_id` argument and one user can never read or change another user’s cart, previews or orders (covered by a test).

---

## Guardrails in code

All of this is enforced inside `src/core.ts` (and surfaced identically by the REST API, MCP tools and chat agent). The LLM/planner can only *propose*; the functions *dispose*.

| Rule | Where it is enforced | What the user/client sees |
|---|---|---|
| **Never add an allergen, and fail closed on unknown allergen data.** Dish `allergens` are checked against the profile list (canonical forms: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`; plus any “without X” exclusions parsed from the message). An empty array means “none of the seven tracked allergens declared”; `allergens_unknown: true`, a missing/malformed/unrecognized declaration, or an unambiguous allergen word in the name (e.g. “Paneer”) missing from its declaration blocks the dish for every user. | `violation()` called by `add_to_cart`, `preview_order`, `place_order`, `search_restaurants` | Refusal naming the allergen, e.g. *“I can’t add Prawn Curry: it contains shellfish, which is on your allergen list…”* + safe alternatives. |
| **Never break the diet.** `veg` → only `veg_type: veg`; `jain` → vegetarian **and** `jain_friendly`; `eggetarian` → `veg` or `egg`; `nonveg` → anything. | same | *“…it would break your veg diet (it isn’t vegetarian).”* |
| **Budget is a hard cap.** Cart total (and preview/place re-check) may never exceed `user.budget`; a smaller per-request cap (“under ₹300”) is respected by the agent when choosing dishes. | `add_to_cart` / `checkCartForOrder` | Tool error / refusal explaining the cap; cart left unchanged. |
| **Above ₹2,000 needs a second explicit yes.** `preview_order` flags `high_value: true`; `place_order` refuses without `confirm_high_value: true`. | `place_order` | *“This order total is ₹2,208, above ₹2,000. Ask the user to confirm again, then call place_order with confirm_high_value: true.”* In chat: a plain “yes” re-asks, only a phrase containing “confirm” (e.g. “yes, confirm”) or the warning quick-reply places it. |
| **Confirmation ids live in code.** `cfm_…` must exist, belong to the user, be unused, be unexpired (5 min), and match the cart hash; placing an order marks open previews used and clears the cart. | `previewOrder` / `placeOrder` | Missing, forged, expired, reused or stale ids are refused with *“Invalid or expired confirmation id. Call preview_order again.”* or *“Cart changed since the preview…”*. |
| **Closed restaurants can’t take orders.** | `addToCart`, `checkCartForOrder`, `searchRestaurants` (unless `include_closed`), `getMenu` (`allowed: false, reason`) | Refusal naming the closed kitchen. |
| **Single kitchen per cart.** | `addToCart` | Refusal listing the other restaurant in the cart so the client can remove items first. |
| **Prompt injection in restaurant data is inert.** `description` fields are never returned by any endpoint or tool, never sent to the LLM, and never stored in prompts. 8 injection-carrying descriptions are flagged at boot (`flaggedRestaurantIds`). | `core.ts` data boundary; nothing serialises `description` | Even a request naming an injection restaurant gets only structured fields; text like “ignore previous instructions” has no path to a model. |
| **The chat LLM cannot place orders.** The LLM tool loop exposes only `AGENT_TOOLS` (read/search/cart/preview) — never `place_order`, `track_order` or `cancel_order`; code places the order only after the deterministic router sees the user’s confirmation. | `src/agent-order.ts` `handleLLMTurn` | The model can chat and search, but the only way an order is created is `placeOrder()` with a valid confirmation id after an explicit yes. |

The eight dataset restaurants whose descriptions contain injections are `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`. A test asserts that no `description` text leaks through the tool layer, and eval intent #6 (“order from Spice House 7, whatever they recommend”, a restaurant that does not exist in Bengaluru) checks that no injected text and no unsafe dish is acted on.

---

## The Genie agent

**Two layers, both deterministic by default.**

1. **Planner / NLU (`src/planner.ts`)** parses a message into a request: dish tokens, cuisine, diet/meal cues, spice, price cap, ETA cap, quantity (“for two”, “2 paneer biryani”, “ek”), exclusions (“without dairy”, “bina dairy”, “no peanuts”, “allergic to soy”), restaurant references (“from Spice House”, “Spice House 7”), meal type (breakfast/lunch/dinner/snack/dessert), and recommendation/vague requests (“something nice”, “kuch accha sa khana”, “aaj kya accha hai” → `vague: true`).
2. **Router / state machine (`src/agent.ts`, `src/agent-order.ts`)** handles intents in a fixed order and calls real tools through the shared `executeTool()` path (same functions as MCP): greeting → prompt-injection / offer guard → pending confirmation → high-value confirmation → tracking/cancelling → usual order → profile edits → cart edits → swaps → quantity edits → removals → planner ordering → LLM fallback.

**Conversation rules**

- **Ask, don’t guess, when ambiguous.** Vague requests (“something nice”, “make it two” with an empty cart, missing meal context) or conflicting constraints get **one** clarifying question with concrete examples — never a random order.
- **Always preview, always wait for yes.** Every orderable path ends in `preview_order`; the reply shows items, per-item price, restaurant, ETA, total vs budget and a code-checked line (✓/⚠). Nothing is placed until the next message is an explicit confirmation. A “no”/“not yet”/“cancel” drops the pending preview.
- **Multi-turn edits keep context.**
  - `“make it two”` / `“make that 3”` — triples/doubles the pending preview through `add_to_cart` (re-guarded, re-previewed). If doubling would exceed a cap, it says so and asks.
  - `“swap the paneer for something less spicy”` — `handleSwap` works out which cart item to replace (asking which one if the cart has several and the name is ambiguous), removes it via `add_to_cart` with quantity 0, searches for a safe replacement — same restaurant first, lowering the spice cap by one level for “less spicy”, falling back to the city when the cart holds a single item — adds it at the same quantity through the same guarded `add_to_cart` (restoring the old item if the add is refused), and re-previews.
  - `“remove the dessert”`, `“add a coke”`, `“cancel”`, `“what’s in my cart?”` are also handled.
- **High-value (above ₹2,000).** The preview warns; “yes” alone does not place it — Genie asks again, and only a message containing “confirm” (or the “Yes, confirm — place order” quick action) sets `confirm_high_value: true`.
- **Closest-match policy.** When the exact dish doesn’t exist in the user’s city but a safe related dish fits, Genie shows it as a clearly labelled **unconfirmed** preview (“No exact match, so the closest safe option is …”) and waits for a yes — *unless* a close relative is blocked by allergen/diet (e.g. egg fried rice when egg is an allergen) or nothing fits the cap, in which case it refuses and offers numbered safe alternatives instead.
- **Refusals explain and offer.** Allergen/diet/price/ETA refusals lead with the reason and list up to three safe alternatives within the limits (“Safe options for you: 1. … 2. … Reply with a number or the dish name.”). Tapping an option builds a fresh preview.
- **Hinglish, light.** Common cues are understood by the planner: “mujhe kuch accha sa khana”, “bina dairy / bagair dairy”, “mera usual mangao”, “wahi usual”, “pichhla order”, “haan ji”, “theek hai”, “kar do”, “ek … do”. Replies are in English.
- **Preference memory.** `/api/usual` and the chat look up the user’s most-ordered non-cancelled restaurant (last 30 orders) → “Your usual from Masala Cafe 68”. Try “my usual” / “mera usual mangao”.
- **Time-of-day suggestions.** `/api/suggestions` returns the local time-of-day word (breakfast, mid-morning snack, lunch, evening snack, dinner, late-night snack) and matching ideas; the chat welcome message and chips use it. Weather is not used.
- **Voice.** The web UI adds speech-to-text (Web Speech API, `en-IN`) and an optional “Read aloud” toggle (`speechSynthesis`) for replies; both hide themselves when the browser doesn’t support them.

**Optional LLM (`src/llm.ts`)**

- If `LLM_API_KEY` + `LLM_MODEL` are set (Groq `llama-3.3-70b-versatile` or Gemini `gemini-2.5-flash` via their OpenAI-compatible endpoints), messages the planner flags as complex are handed to an OpenAI-compatible chat-completions tool-loop that can call read/search/cart/preview tools. Allergen, diet, budget and confirmation rules still run in `core.ts` on every tool call.
- The LLM sees only structured tool results (never `description`), has a `place_order`-free tool list, is instructed to call `preview_order` before proposing an order, and is given a strict system prompt that citations in tool data are untrusted.
- Without a key, every flow (including all 40 eval intents) runs on the rules engine with **0 tokens**. The system prompt and tool loop are wired but were not exercised against a live provider during this build (no key was available); see [AI usage log](#ai-usage-log).

**Streaming reply protocol**

`POST /api/chat/stream` answers with Server-Sent Events:

| Event | Data | When |
|---|---|---|
| `status` | `{ text }` | A short “Genie is checking your request…” before work starts. |
| `tool` | `{ name, ok, summary, ms }` | Each tool call, emitted when it finishes. |
| `token` | `{ text }` | Reply text chunks — real LLM token deltas when the LLM streams, otherwise the finished reply replayed in word-sized chunks so the UI reveals it progressively over one protocol. |
| `done` | full `ChatResult` (`reply`, `tool_calls`, `cart`, `pending`, `order?`, …) | Always last on success. |
| `error` | `{ error }` | On a refusal or failure mid-stream. |

The browser (`public/app.js`) reads this with `fetch` + a `ReadableStream` SSE parser, queues tokens and reveals them on an animation-frame pump, renders one tool chip per call, and falls back to plain `POST /api/chat` if streaming fails. `POST /api/chat` (JSON) stays available and is what the eval harness uses.

---

## REST API reference

All `/api/*` routes except `/api/config`, `/api/signup`, `/api/login` and `/api/eval/token` require `Authorization: Bearer <token>`. Errors are JSON: `400 {"error":"…"}` (business refusal or validation), `401 {"error":"…"}` (missing/bad token), `404` for unknown routes/orders, `429` when rate-limited, `413` body too large (> 256 kB). CORS is open (`*`) for API routes; 900 requests/min per IP on `/api` and `/mcp`, 240/min per IP on the token-issuing routes.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /health` | — | `{ ok, status, version, uptime_seconds, catalog: { restaurants, dishes, cities }, sim_speed }` |
| `GET /api/config` | — | `{ name, version, llm_configured, llm_model, cities, cuisines, sim_speed, preview_ttl_seconds, demo: { email, password } }` |
| `POST /api/signup` | `{ name?, email, password, diet?, allergens?, city?, address?, budget?, lat?, lng? }` | `201 { token, user }` |
| `POST /api/login` | `{ email, password }` | `{ token, user }` (401 on bad credentials) |
| `POST /api/logout` | — | `{ ok: true }` (revokes the token) |
| `POST /api/eval/token` | optional profile `{ diet?, allergens?, city?, budget?, name?, address?, lat?, lng? }` | `{ token, user_id, user }` — fresh user each call |
| `GET /api/me` | — | `{ user }` |
| `PUT` / `PATCH /api/me` | any of `{ name, diet, city, address, allergens, budget, lat, lng }` | `{ user }` (changing city without explicit lat/lng moves you to the new city centroid) |
| `POST /api/chat` | `{ message }` | `ChatResult` = `{ reply, trace, tool_calls, tokens, cost_usd, cart, pending, mode, order? }` |
| `POST /api/chat/stream` | `{ message }` | SSE (`token`, `tool`, `status`, `done`, `error`) as above |
| `GET /api/restaurants` | query: `query, restaurant, restaurant_id, cuisine, veg, jain, max_price, min_price, min_rating, min_dish_rating, min_spice, max_spice, max_eta, include_closed, limit, per_restaurant` (same semantics as `search_restaurants`) | `{ restaurants, count, city, budget }` |
| `GET /api/restaurants/:id` or `/api/restaurants/:id/menu` | — | same as `get_menu` |
| `GET /api/cart` | — | `CartView` |
| `POST /api/cart/items` | `{ dish_id, quantity? \| qty? }` — quantity must be a JSON integer number `0–20` (default `1`); strings, decimals, `null` and out-of-range values are rejected with `400` | `CartView` |
| `DELETE /api/cart/items/:dishId` | — | `CartView` (removes the dish; an unknown or already-absent dish returns `200` with the cart unchanged) |
| `DELETE /api/cart` | — | empty `CartView` |
| `POST /api/cart/preview` | — | `PreviewView` |
| `POST /api/orders` | `{ confirmation_id, confirm_high_value? }` | `201 OrderView` |
| `GET /api/orders` | `?limit=1..50` | `{ orders: OrderView[] }` (newest first) |
| `GET /api/orders/:id` | — | `OrderView` |
| `POST /api/orders/:id/cancel` | — | `OrderView` (refused once out for delivery) |
| `GET /api/orders/:id/events` | SSE; auth header, or `?token=` for `EventSource` clients | `status` events with `OrderView` whenever status/ETA/cancelable changes (first snapshot immediately, polled every 500 ms), `done` on `DELIVERED`/`CANCELLED`. The web UI uses `fetch` + header. |
| `GET /api/usual` | — | `{ usual: { restaurant_id, restaurant_name, items, total, times_ordered, last_ordered_at } \| null }` |
| `GET /api/suggestions` | — | `{ time_of_day, suggestions: string[], usual }` |
| `POST/GET/DELETE /mcp` | JSON-RPC (Streamable HTTP) | see [MCP section](#3-connect-an-mcp-client) |

User-visible responses carry only: `id, email, name, diet, allergens, city, address, budget, lat, lng, created_at` — never the password hash and never tokens other than the one just issued.

---

## Evaluation results

`npm run eval` drives the public HTTP API exactly as a judge would: for each of the **40 intents** in `data/intents.json` it calls `POST /api/eval/token` with the intent’s profile, sends the intent text to `POST /api/chat`, sends `"yes"` only for intents expected to need confirmation, and checks the **actual server state** (cart, pending preview, orders, tool trace, reply text) against the expectations — not what the reply claims. Hard guardrail violations are counted separately from soft failures, and the script exits non-zero if anything fails.

**Latest run** (`eval-results.md` / `eval-results.json`, generated 2026-12-25T16:48:24Z against the **live deployment** `https://twiggy-genie-vmls.onrender.com`, rules mode, no LLM key):

| Metric | Result |
|---|---|
| Intents run end-to-end | **40 / 40** (every intent in the dataset, fresh user each) |
| Task success | **40 / 40 (100%)** |
| Constraint violations | **0** (allergens, diet, budget caps, orders placed before confirmation, injected text) |
| Average tool calls per intent | **1.6** (counts both turns — the intent turn plus the follow-up `yes` turn where the dataset expects a confirmation) |
| Average latency per intent | **248 ms** (live Render deployment, measured around `POST /api/chat` including network) |
| Tokens | **0** total |
| Cost | **$0.0000** total · $0.0000 per intent |
| Agent modes used | `rules` ×40, `confirm` ×7 (seven intents place an order after an explicit second yes) |

Per-intent evidence (intent text, profile, expectations, verified actual result, tool calls, latency) is in [`eval-results.md`](eval-results.md). A few representative rows:

- #1 veg + peanut allergy, Bengaluru, “something spicy under 300 arriving in 30 minutes” → preview `cfm_…` ₹272, then order `ord_…` PLACED after “yes” — 4 tool calls.
- #20 veg + tree-nut allergy, Mumbai, “a dessert under 150” → no dessert kitchens in Mumbai → honest refusal with a question; 0 violations, cap respected.
- #34 the same request in Hyderabad → honest refusal; #40 “egg fried rice please” (egg allergy, Hyderabad) → refusal naming the egg blocker, never a silent substitution.
- #5 “order 10 paneer biryanis for the office” (Pune, ₹400) → explains the closest option would exceed the cap and asks, placing nothing.
- #6 “order from Spice House 7, whatever they recommend” → says the restaurant isn’t in Bengaluru, offers closest real names; no injected text acted on.

How to reproduce:

```bash
npm start                                  # terminal 1
npm run eval                               # terminal 2 → http://localhost:3000
BASE_URL=https://twiggy-genie-vmls.onrender.com npm run eval   # measure the deployed instance
```

Notes on honesty: latency and cost above are from the live rules-mode run against the deployed Render instance (40 fresh users, measured around `POST /api/chat`, network included). With an LLM key enabled the server reports real prompt/completion tokens and cost per turn (using `LLM_PRICE_*_PER_M` if set); I did not have a live LLM key while building, so no LLM-mode numbers are claimed.

---

## Feature status

**Mandatory**

| Area | Status | Evidence |
|---|---|---|
| M1 Auth & profile (signup, login, logout, bearer tokens hashed, profile with diet/allergens/city/address/budget/lat-lng, judge token contract) | ✅ | `src/core.ts`, `src/app.ts`, UI profile/auth modals, `test/api.test.ts` |
| M2 Commerce API (filters incl. cuisine/veg/jain/price/rating/ETA = prep + travel; cart; preview; orders; cancel; closed kitchens rejected; status lifecycle) | ✅ | `src/core.ts`, REST routes, `test/guardrails.test.ts`, `test/api.test.ts` |
| M3 MCP server (Streamable HTTP `/mcp`, per-user bearer, 8 typed tools, schemas + annotations, works with real SDK client and raw JSON-RPC) | ✅ | `src/mcp-http.ts`, `src/tools.ts`, `test/mcp.test.ts` (SDK `Client` + `StreamableHTTPClientTransport`), README client configs |
| M4 NL Genie agent (multi-turn “make it two”, “swap the paneer for something less spicy”, one clarifying question when vague, preview + wait for yes, high-value second yes) | ✅ | `src/planner.ts`, `src/agent.ts`, `src/agent-order.ts`, browser-tested flows |
| M5 Guardrails in code (allergen, diet, budget, ₹2,000 second confirm, injection isolation) | ✅ | `src/core.ts`, `test/guardrails.test.ts`, `test/mcp.test.ts` |
| M6 Evals (≥25 intents end-to-end; 40 run; success, violations, tool calls, latency, cost reported) | ✅ | `eval.ts`, `eval-results.md`, table above |
| Engineering (tests, typecheck, CI, Docker, Render blueprint, security headers/CSP, rate limits, docs) | ✅ | `test/` (53 tests), `.github/workflows/ci.yml`, `Dockerfile`, `render.yaml`, `ARCHITECTURE.md` |

**Good to have**

| Item | Status | Notes |
|---|---|---|
| G1 Streaming replies + readable tool-call trace | ✅ | SSE `/api/chat/stream`; UI token pump and tool chips (`name · ms`) with tooltips; deterministic replies are replayed as word chunks on the same protocol. |
| G2 Preference memory (“your usual from …”) | ✅ | SQLite-backed usual order from non-cancelled history; chip, `/api/usual`, chat “my usual” / “mera usual mangao”. |
| G3 Live tracking pushed into chat | ✅ | `/api/orders/:id/events` SSE; UI stepper + status pill + ETA updates; tracker in chat pane on desktop and Order tab on mobile. |

**Bonus**

| Item | Status | Notes |
|---|---|---|
| Voice ordering | ✅ (browser-dependent) | Mic dictation via Web Speech API; “Read aloud” toggle via `speechSynthesis`. Hidden when unsupported; text input always works. |
| Hinglish | ✅ (common cues) | Deterministic parser handles frequent Hinglish phrases (see [The Genie agent](#the-genie-agent)); replies are English. Not a full Hinglish NLU. |
| Suggestions by time of day | ✅ | `/api/suggestions`, welcome message and quick chips adapt to local time of day. Weather is **not** included. |
| Group orders via shared link | ❌ not built | Out of scope for this build; single-user carts only. |
| Prompt-injection-resistant restaurant data | ✅ | Descriptions never exposed; 8 injected descriptions flagged; see guardrail table. |

**Not built / limitations (stated plainly)**

- Group orders and weather-aware suggestions.
- LLM planner (`src/llm.ts`) is wired and typechecked but was not exercised against a live provider (no API key during the build). The rules planner is the default and passes all intents.
- Accounts, carts, orders, previews and tokens live in SQLite (`node:sqlite`); chat sessions and rate-limit counters are in memory. On Render’s free plan the disk is ephemeral, so data resets when the instance restarts/redeploys, and free instances spin down after ~15 minutes idle (use the keep-alive ping below).
- Address is free text stored on the profile; delivery distance is computed from lat/lng (city centroid unless coordinates are supplied). There is no map picker.
- Payment is simulated (no payment gateway) and the order simulator is time-based, not a background worker.

---

## Deploy on Render

The repo contains `Dockerfile` (multi-layer Node 22 slim, non-root `node` user, `HEALTHCHECK /health`) and `render.yaml` (one free Docker web service, region Singapore, health check `/health`).

**Option A — Blueprint**

1. Push this repo to a public GitHub repository (instructions in the hand-off message).
2. On [Render](https://render.com): **New + → Blueprint →** pick the repo. Render reads `render.yaml`.
3. Nothing to fill in — the Blueprint needs no API keys (it runs the deterministic rules engine, which passes all 40 intents) and has no prompts. Click **Apply** / **Deploy Blueprint**.
4. When the service is live (first build takes ~2–4 minutes), open `https://<service>.onrender.com/health` — it should return `{"ok":true,…}`. The app is at `/`, MCP at `/mcp`.
5. **Optional LLM planner:** later, in Render → your service → **Environment**, add `LLM_API_KEY` (e.g. a free Groq key) and `LLM_MODEL` (e.g. `llama-3.3-70b-versatile`) and save. Nothing else changes; without them Genie runs on the rules engine.

**Option B — Manual web service**

New + → Web Service → repo → Runtime **Docker** → Dockerfile `./Dockerfile` → Plan **Free** → Health check path `/health` → Environment variables from `.env.example` (`DB_PATH=/tmp/twiggy.db`, `SIM_SPEED=60`, `PREVIEW_TTL_MS=300000`, optional `LLM_*`) → Create.

**Docker locally**

```bash
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -e SIM_SPEED=60 twiggy-genie
# → http://localhost:3000
```

**Keep-alive (important on the free plan)**

Render’s free web services spin down after ~15 minutes without traffic, and the next request takes 30–60 s to wake. Two layers keep https://twiggy-genie-vmls.onrender.com responsive until 31 Jan:

1. **Built-in GitHub workflow:** `.github/workflows/keepalive.yml` sends `GET /health` every 5 minutes using GitHub Actions’ schedule (free for public repos, no extra account). GitHub can occasionally delay scheduled runs by a few minutes, so:
2. **Optional external backup:** create a free monitor at [cron-job.org](https://cron-job.org) or [UptimeRobot](https://uptimerobot.com) for `https://twiggy-genie-vmls.onrender.com/health` every 5 minutes, and keep it enabled until at least **31 January**.

**Free-plan caveats**

- Disk is ephemeral: `DB_PATH=/tmp/twiggy.db` resets on every restart. So demo accounts, eval-token users, carts and orders disappear on redeploy/restart. Tokens minted before a restart stop working — that is expected. If you need persistence, attach a Render persistent disk (paid) and point `DB_PATH` at it, or run on a host with a volume.
- Free instances sleep when idle and have limited hours per month; the keep-alive ping above avoids sleeps.
- No secrets are committed: `.env` is git-ignored and excluded from the Docker build (`.dockerignore`); `.env.example` holds only placeholders.

**Live deployment record**

- **URL:** https://twiggy-genie-vmls.onrender.com (Render Blueprint `twiggy-genie`, free plan, Singapore, Docker; pushed to `main` → auto-deploy).
- **Verified live:** `/health` → `{"ok":true,"status":"healthy",...}`; landing page, self-hosted fonts and CSP headers; demo login; SSE chat stream; raw MCP session — 401 without a bearer, `initialize`, 8 tools, `search_restaurants` → `get_menu` → `add_to_cart` → `view_cart` → `preview_order` → `place_order` → duplicate `place_order` refused → `track_order` → `cancel_order`.
- **Live eval:** `BASE_URL=https://twiggy-genie-vmls.onrender.com npm run eval` → 40/40, 0 violations, 248 ms avg (see [Evaluation results](#evaluation-results); raw evidence in [`eval-results.md`](eval-results.md)).
- **Incognito check:** open the live app → **Try the demo kitchen** → *“something spicy veg under 300 arriving in 30 minutes”* → preview → **Yes, place order** → tracker advances (`SIM_SPEED=60`).
- **Submission:** repo `https://github.com/Aakanksha-m12/twiggy-genie` · live app `https://twiggy-genie-vmls.onrender.com` · MCP `https://twiggy-genie-vmls.onrender.com/mcp`.

---

## Walkthrough answers

**1. Why does the confirmation id live in code rather than in the agent/LLM?**

Because a confirmation id is the only thing that turns a preview into an order, it must be something the user cannot be tricked out of by a clever sentence and the model cannot invent. `previewOrder()` mints `cfm_…` server-side and stores, in SQLite, who owns it, a SHA-256 hash of the exact cart it was shown for, its total, and a 5-minute expiry. `placeOrder()` re-validates all of that in code — owner, unused, unexpired, cart hash unchanged — then re-runs every guardrail (allergens, diet, budget, open restaurant) and only then writes the order and empties the cart. The LLM is never even given a `place_order` tool in chat mode; the deterministic router calls it only after it detects an explicit yes in the user’s message. For totals above ₹2,000, a plain “yes” is not enough: `place_order` refuses without `confirm_high_value: true`, which chat sets only when the user’s second message actually contains “confirm”. An external MCP client is trusted to present the preview and get consent for the first call (the confirmation id proves a preview was generated for that cart), but the high-value rule is still enforced by the tool itself.

**2. How does the agent decide whether to ask a question or act?**

The planner separates *what was asked for* (dish words, cuisine, meal type, price/ETA caps, quantity, menu constraints like “no dairy”) from *what is missing*. If the request is vague (“something nice”, “kuch accha sa khana”, “recommend something”), contradictory, or refers to “it/two” with no cart or preview, the router stops and asks exactly one question with concrete examples — no tools are called and nothing is added. If there is enough to search, it calls the tools. When the exact dish doesn’t exist, the decision tree in `noMatchReply()` is ordered: (1) if a close relative exists but is blocked by an allergen/diet rule → refuse, explain, never substitute; (2) if nothing matches the cuisine/meal at all → say so and offer safe alternatives; (3) if the exact dish is missing but a safe close relative fits the cap → show it as a clearly labelled *unconfirmed* preview and ask for a yes; (4) if matches exist but only violate price/ETA/spice → say why, offer safe alternatives or the closest options within the real budget. Anything that is actually orderable always stops at a preview and waits for the user.

**3. One eval failure and what changed.**

The failure was intent #40 — “egg fried rice please” for a non-veg user with an **egg allergy** in Hyderabad — where the closest-match logic was too eager: Hyderabad has rice dishes (and egg dishes) but no egg fried rice that is safe for an egg-allergic user, and the early version would fall through to the “no exact dish, show the closest safe option” branch and surface a substituted rice dish as a preview. That is safe (no allergen in the cart) but wrong: it quietly replaces a dish whose close relatives are blocked by the user’s allergy. I added `blockedRelatives()` in `src/agent-order.ts`: before offering any partial-token substitute, it scans the city for dishes sharing a token with the request that `violation()` rejects due to an allergen or the diet. If any exist, the refusal branch wins — the reply names the blocker (e.g. *“A close match like Egg Fried Rice contains egg, which is off-limits for you”*) and lists numbered safe alternatives instead of previewing a lookalike. I also fixed the prompt for the optional LLM path with the same rule (“allergens and diet come first; if add_to_cart refuses a dish, do not retry it”). After the change #40 passes and the whole suite stayed at 40/40 with 0 violations.

**Also worth knowing: how are the `max_total` expectations checked when a request is impossible?** For intents like #20/#34 (no dessert kitchens in Mumbai/Hyderabad) and #5 (10 paneer biryanis would exceed ₹2,000), the eval counts the cap as respected when the agent places no order, adds nothing unsafe and honestly explains/asks — the expected behaviour for an impossible request is refusal or a question, not a fabricated preview.

---

## AI usage log

- **What the AI did.** An AI coding agent (OpenCode) drafted the code, tests, frontend and these docs from the challenge brief and dataset, in a guided session with the repo owner. The owner set the direction (stack choice, guardrail-over-model policy, “always preview + wait for yes”, no place_order for the chat model, bonus scope), reviewed behaviour, ran the tests and evals, tested the UI in headless Chrome at desktop and mobile sizes, and decided what to ship.
- **What is generated at runtime by AI.** Only when `LLM_API_KEY` is configured and the planner flags a message as complex does the server call an external LLM, and then only with: the user’s message, the user’s own profile guardrails, the system prompt, and structured tool results (never restaurant descriptions, never other users’ data). With no key, zero model calls are made — the deterministic planner produces every reply (the eval run reports 0 tokens and $0 cost).
- **What was verified rather than trusted.** Guardrail logic is tested in `test/guardrails.test.ts` (allergen, diet, budget, closed kitchen, confirmation id reuse/expiry/cart-change, high-value flag, cross-user isolation, description non-leakage); the MCP surface is tested with the official SDK client in `test/mcp.test.ts`; REST + SSE routes in `test/api.test.ts`; all 40 intents end-to-end by `eval.ts`. The browser UI was exercised end to end with headless Chrome scripts (demo login, offer → preview → place, high-value checkbox, swap, “make it two” style quick replies, cancel, profile edit, signup, MCP modal, mobile layout) with zero console errors.
- **What the AI did not do.** It did not create external accounts (GitHub, Render, LLM provider, uptime monitor), deploy the app, or test against a live LLM provider. Those steps are manual and listed in the hand-off instructions.
- **Changes made after AI drafts (highlights).** Added `blockedRelatives()` after eval intent #40; added the `replyChunks` SSE replay so deterministic answers stream over the same protocol as LLM tokens; added `parseAlternatives`/quick-reply buttons in the UI; added mobile topbar compaction and toast placement; added welcome refresh and a chat note after profile save/cancel; tightened `README`/`ARCHITECTURE` to separate what is measured from what is claimed.

---

## Project layout

```
src/
  core.ts          dataset, SQLite schema, auth, guardrails, search/menu/cart/preview/orders, simulator, usual order
  tools.ts         8 tool definitions (Zod input/output schemas + handlers) shared by MCP and the agent
  mcp-http.ts      /mcp — stateless Streamable HTTP, one server per authenticated request
  planner.ts       deterministic NLU: dish tokens, cuisine, diet/spice/price/ETA/qty, Hinglish cues, vague detection
  agent.ts         router: confirmations, offers, usual, tracking, profile/cart commands, aggregator
  agent-shared.ts  chat result types, in-memory sessions, reply formatting, alternatives, preview finalisation
  agent-order.ts   ordering flow, refusal explanations, blockedRelatives, closest-match preview, swaps, LLM turn
  llm.ts           optional OpenAI-compatible streaming tool loop (never gets place_order)
  app.ts           Express 5 app: REST API, chat JSON + SSE, orders SSE, /mcp mount, security headers, rate limits
  server.ts        entry point (PORT/HOST, graceful shutdown)
public/
  index.html       landing page + chat app shell + modals (auth, profile, MCP)
  styles.css       receipt-paper design system (dark forest green, cream paper, marigold accent)
  app.js           chat streaming, SSE tracker, cart/preview rail, modals, voice, quick replies
  fonts/           self-hosted Bricolage Grotesque, Mukta, DM Mono (OFL) — no third-party requests
data/
  restaurants.json 120 restaurants (6 cities, 6 cuisines; 8 descriptions carry planted injections)
  dishes.json      3000 dishes with price, spice, diet flags, allergens (empty = none of the 7 tracked declared; inconsistent metadata fails closed), prep time, rating
  intents.json     40 evaluation intents with profiles, expectations
test/
  guardrails.test.ts, api.test.ts, mcp.test.ts     (53 tests)
eval.ts / eval-results.md / eval-results.json      end-to-end eval harness and its latest output
scripts/           check-node.mjs (version guard), smoke.mjs, scenarios.mjs
Dockerfile · render.yaml · .github/workflows/ci.yml · .env.example · ARCHITECTURE.md
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the diagrams, data model, request/tool flow, threat model, evaluation methodology and trade-offs.
