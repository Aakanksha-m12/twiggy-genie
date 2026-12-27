# Twiggy Genie — order food from any AI assistant, over MCP

**Live app:** https://twiggy-genie-vmls.onrender.com · **MCP endpoint:** https://twiggy-genie-vmls.onrender.com/mcp (Streamable HTTP, `Authorization: Bearer <token>`) · **GitHub:** https://github.com/Aakanksha-m12/twiggy-genie

Twiggy Genie turns a sentence like *“order something spicy veg under ₹300 that arrives in 30 minutes, no peanuts”* into a safe order from 120 Twiggy kitchens across six Indian cities. It is one Node 22 + TypeScript server with three faces on the same guardrailed core:

1. **An MCP server** at `/mcp` exposing exactly eight typed commerce tools, one isolated cart/order history per bearer token.
2. **A web chat agent** (“Genie”) that plans with those same tools, asks one clarifying question when the request is vague, always shows a preview and waits for your *yes* before ordering.
3. **A browser app** around the chat: streaming replies with a visible tool trace, a receipt-style cart/preview rail, live order tracking pushed over Server-Sent Events, profile editing, the demo login, sign in / create account with show-password buttons and an 8–12 character strong-password checklist, and a guided three-step **Connect Twiggy to your AI app** panel (create a key → test the connection in-app → add Twiggy through Claude’s own connector on phone/web/desktop, Claude Desktop on Windows automatic setup, Cursor’s one-click install link, Cursor on Windows automatic setup, or the Other app tab, followed by plain-English usage examples and a help section) — plus **All open in {city}** browsing, **group orders via a shared link**, and **weather-aware suggestions**.

Everything that protects the user — allergens, diet, budget, closed kitchens, confirmation ids, the ₹2,000 high-value second check, prompt-injection isolation — lives in **code** (`src/core.ts`), not in prompts. The REST API, the MCP server and the chat agent call the same functions, so no client and no model can talk its way past them.

> **Status:** the live deployment at https://twiggy-genie-vmls.onrender.com runs commit `495dfeb` (70/70 tests, `typecheck` clean, 40/40 rules-mode eval on the prior build) with **group orders via a shared link**, **weather-aware suggestions**, the **“All open in {city}”** restaurant list, the audit fixes (no demo credentials in public config, host/member ids redacted in group payloads, a runtime tool allow-list on the optional LLM planner), the redesigned three-step **Connect Twiggy to your AI app** panel, and the final usability pass: only plain setup routes per app (Claude’s custom connector + Claude Desktop on Windows automatic setup; Cursor’s one-click link + Cursor on Windows automatic setup — the JSON download and manual-paste rows are gone), Claude Desktop restart instructions as plain numbered steps, eye buttons on password fields and an 8–12 character strong-password rule for signup. Live checks after the redeploy: `/health` healthy (120 restaurants, 3,000 dishes), `/app.js` serves the 8–12 rule with no 8–200 text, a 13-character signup is rejected with the plain rule message, a fresh `/api/eval/token` sees all 8 tools on `/mcp`, and `/api/config` has no demo block. Local verification: 70/70 tests, `typecheck` clean, browser pass on localhost and a public HTTPS tunnel. A newer local commit (not yet pushed, so not in the live deployment) is a usability pass: the auth panel opens as “Sign in to Twiggy” / “Create your Twiggy account”, browsers without speech recognition explain that voice typing is unavailable and to type instead, the signup hint names the exact password rules still missing, the MCP panel starts with each app’s method rows collapsed and “Once it’s connected” folded, the order rail has empty-state cards in every zone, the profile budget field shows its ₹50–₹1,00,000 range, and the profile moved from a centred modal into a right-side slide-over drawer over a blurred scrim. All mandatory requirements (M1–M6 + engineering) and good-to-haves G1–G3 remain built; bonus items voice ordering, Hinglish, time-of-day + weather suggestions, group ordering and city browsing are built. See [What’s new in this build](#whats-new-in-this-build) and [Feature status](#feature-status).

---

## What’s new in this build

Three additions on top of the single-user app, all on the same guardrailed core (`src/core.ts`) and REST API. The eight MCP tools and their contract are unchanged.

1. **Group orders via a shared link.** Pick any open restaurant in your city → **Create group link** → share `/g/<token>`. Friends open the link, sign in (or sign up) and join; each person adds dishes to their own lines, and every dish is checked against **that person’s** diet and allergens (fail-closed allergen metadata, strict integer quantity 0–20). The combined total must stay within the **host’s** budget. Only the host can preview and place — with a single-use `cfm_…` confirmation id bound to the exact group basket (5-minute TTL) and the same > ₹2,000 second confirmation. Placing creates a normal order owned by the host (trackable/cancellable like any order) and never touches anyone’s personal cart. The invite token is 192-bit random and stored only as SHA-256; rotating the link kills the old one; groups expire after `GROUP_TTL_MS` (default 24 h) and cap at 12 people (host included).
2. **Weather-aware suggestions.** `/api/suggestions` now also returns current weather for the user’s city from Open-Meteo (free, no API key, server-side only — CSP keeps the browser from calling it) plus weather-matched dish ideas. The chat greeting (“It’s evening in Mumbai — Light rain, 26°C. Rainy outside — warm, comforting picks travel well. Try “pav bhaji under ₹250”.”) and the welcome chips lead with weather ideas, then time-of-day ideas. Fail-open: timeout, errors, malformed payloads or `WEATHER_DISABLED=1` → `weather: null`, ideas fall back to time-of-day; answers are cached per city (15 min success, 2 min failure).
3. **Browse all open restaurants in your city.** A new **“All open in {city}”** list in the app rail (and the group-creation picker) shows every open restaurant in the signed-in user’s city via `GET /api/city/restaurants` — not filtered by diet, so you can see every kitchen that is open; closed kitchens and other cities are hidden. Pick one to see its menu (each dish still shows whether it is safe for you) or start a group order there.

On top of those, four pre-submission audit findings were fixed in the same local build: the public `GET /api/config` no longer exposes demo credentials (one-click demo sign-in uses the credential-free `POST /api/demo-login`, which `DEMO_LOGIN_DISABLED=1` turns off), group payloads redact the host’s and other members’ user ids from non-host viewers, the optional LLM planner refuses any tool name that was not offered to it at runtime (so a hallucinated `place_order` cannot run), and the browser flows were re-verified in Chromium against the updated code.

---

## Contents

- [What’s new in this build](#whats-new-in-this-build)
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
| `npm test` | 70 tests: guardrail + weather unit tests, REST API + SSE tests, city-browsing + group-order tests, MCP tests over the real SDK client, and LLM-planner tests against a local mock OpenAI-compatible server. |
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
| `GROUP_TTL_MS` | `86400000` | Lifetime of a group order and its invite link (24 hours; clamped to 1 ms–7 days). |
| `DEMO_LOGIN_DISABLED` | empty | Set to `1` to turn off one-click demo sign-in (`POST /api/demo-login`). The documented demo email/password still works through `POST /api/login`. |
| `WEATHER_DISABLED` | empty | Set to `1` to skip all weather calls; suggestions fall back to time-of-day only. |
| `WEATHER_BASE_URL` | Open-Meteo `forecast` URL | Override the weather endpoint (used by tests with a local mock). |
| `WEATHER_TIMEOUT_MS` | `2500` | Upstream weather request timeout (min 100 ms). |
| `WEATHER_CACHE_MS` | `900000` | How long a successful weather answer is cached per city (15 minutes). |
| `WEATHER_RETRY_MS` | `120000` | How long a failed/malformed weather answer is negatively cached (2 minutes). |
| `LLM_API_KEY` | empty | Optional OpenAI-compatible chat-completions key (Groq / Gemini free tiers). Empty → rules planner only. |
| `LLM_MODEL` | empty | e.g. `llama-3.3-70b-versatile` (Groq) or `gemini-2.5-flash` (Gemini). |
| `LLM_URL` | Groq endpoint | OpenAI-compatible `/chat/completions` URL. |
| `LLM_PRICE_IN_PER_M`, `LLM_PRICE_OUT_PER_M` | `0` | Optional price table so the cost column in eval output is honest when an LLM is enabled. |

Then open http://localhost:3000, click **Try the demo kitchen** (or sign up), or head straight to the [Judge kit](#judge-kit-test-logins-test-tokens-mcp-clients).

---

## Judge kit: test logins, test tokens, MCP clients

### 1. Web app demo login

Clicking **Try the demo kitchen** calls `POST /api/demo-login`, which starts a session for the seeded demo diner without sending or exposing any password to the browser (set `DEMO_LOGIN_DISABLED=1` to switch the endpoint off). The same account can also be signed in through the normal `POST /api/login` with the documented credentials:

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.test` | `demo12345` | Demo Foodie · Mumbai · veg · peanut allergy · ₹500 budget · one seeded delivered order from Masala Cafe 68 so “my usual” works immediately |

You can also click **Create an account** and set diet, allergens, city, address and budget in the profile drawer that slides in from the right (over a blurred backdrop) right after signup. New passwords must be **8–12 characters** with at least one uppercase letter, one lowercase letter, one number and one symbol (like `! @ #`); the signup form shows a live checklist and a plain hint naming only the rules still missing (for example “Still needed: a symbol (like ! @ #).”), and both password fields have an eye button to show or hide what you typed. The policy applies to `POST /api/signup` only — the demo account keeps working through `POST /api/demo-login` and `POST /api/login`, and `POST /api/eval/token` still accepts optional generated credentials.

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

**On a phone?** You don’t need any of this to order — the Twiggy website works on phones with no setup. To use Twiggy inside **Claude** on a phone, pick **Claude → Claude app or website** below (Claude’s own custom connector); it works from the live HTTPS site. **Cursor** is a computer app only.

**In the Twiggy web app (easiest — no config files):** sign in, click **MCP** in the top bar, and follow the three plain-language steps in **Connect Twiggy to your AI app** (optional; ordering on the website never needs it):

1. **Create your key** — calls `POST /api/eval/token` for your current profile and shows the key once with a Copy button. The key carries the city, address, diet, allergens and budget saved on your profile at that moment — create a new key after changing your settings. The panel immediately runs the connection test.
2. **Test it right here (optional)** — no AI app needed: `testMcpConnection()` posts `tools/list` to this server’s `/mcp` with your key and shows **“Connected — Twiggy answered with 8 tools: …”** in green, or a red message with the next step (start the local server, or wait for the live one to wake). Press **Test connection** again any time.
3. **Add Twiggy to your AI app** — pick **Claude** (phone · web · desktop), **Cursor** (computer only) or **Other app** (any MCP app). Inside Claude and Cursor each way to add Twiggy is a row with a plain title and a one-line hint (for example “Claude app or website — No PowerShell, no files”). Rows start collapsed so the panel opens light; choosing a row opens its steps in place, a chevron shows which row is open, only one row stays open at a time, and reopening the panel starts collapsed again.

   **Claude → “Claude app or website” (default on the public HTTPS site; phone, web and desktop; no PowerShell, no files).** In Claude open **Settings → Connectors** (on the web: `claude.ai/customize/connectors`) → **Add → Add custom connector**. Name it `Twiggy Genie`, paste the server address (`https://twiggy-genie-vmls.onrender.com/mcp` on the live site), choose **Sign-in method → API key**, paste your Twiggy key, set **Send as → Authorization: Bearer**, and click **Add**. Then turn it on in a chat from **+ → Connectors** and use the starter prompt. Claude connects to `/mcp` from Anthropic’s servers (Claude help centre, *Get started with custom connectors using remote MCP*, fetched 26 Dec 2026; available on Claude, Cowork and Claude Desktop for Free/Pro/Max/Ultra/Team/Enterprise plans — Free is limited to one custom connector and on Team/Enterprise an owner adds workspace connectors). Because Anthropic’s servers make the connection, this option needs a public HTTPS address: on `localhost` or plain HTTP the connector steps show a plain note linking to the live site, and on Windows the default switches to **Claude Desktop on Windows** (other systems keep the connector steps with the live-site note). **Live check (26 Dec 2026):** `https://twiggy-genie-vmls.onrender.com/mcp` with a token from `POST /api/eval/token` answered `initialize`, listed all 8 tools on `tools/list`, returned `405` on `GET` and `401` without the bearer header.

   **Claude → “Claude Desktop on Windows” (Windows only; hidden on other systems; the default on localhost + Windows).** Copy one PowerShell line, paste it into PowerShell and press Enter. It creates or merges `%APPDATA%\Claude\claude_desktop_config.json`, adds or replaces only the `twiggy-genie` entry, keeps any other servers, saves a `.bak` backup of the old file, and prints “Done…”. If the existing file is not valid JSON it refuses and changes nothing. The restart is written as plain numbered sub-steps: look at the bottom-right corner next to the clock for the small Claude icon (click the small `^` arrow first if it is hidden), right-click it → **Quit**, open Claude again from the **Start** menu, and wait about 20 seconds.

   **Cursor (computer only — Cursor has no phone app).**
   - **One-click install** (default) — **Open Cursor and add Twiggy** uses Cursor’s documented MCP install link (`cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy-genie&config=<base64 JSON>`). Approve the `twiggy-genie` install in Cursor, then make sure it is switched on in **Settings → MCP**. If nothing happens, copy the link and paste it into a browser on the computer where Cursor is installed; on Windows, the second option below also works.
   - **Cursor on Windows** (Windows only; hidden on other systems) — copy one PowerShell line writing `%USERPROFILE%\.cursor\mcp.json` (same merge, backup and invalid-JSON rules as Claude), then switch **twiggy-genie** on in **Cursor → Settings → MCP**.

   **Other app** shows the server URL, the `Authorization: Bearer <key>` request header, the same `mcpServers` JSON to copy, a collapsible terminal `curl` block, and the ChatGPT limitation note.

   Configs always use the address the page is open on: locally that is `http://localhost:3000/mcp` (keep `npm start` running), on the deployment `https://twiggy-genie-vmls.onrender.com/mcp` (the free server can take ~30 s to wake on first use).

   Below the steps, **“Once it’s connected, just talk normally”** is a collapsed drawer that opens to six plain-English example asks (find a veg dinner under ₹300, add a dish, view or remove from cart, preview and place, where is my order, cancel if it hasn’t started), a copyable starter prompt and a note that your AI app asks permission the first time. Two more collapsed drawers follow: **“Good to know: settings, safety & troubleshooting”** (the key uses current settings; Twiggy’s guardrails still apply; the first reply can take ~30 s; what to check if Twiggy doesn’t appear or a key is lost) and **“For developers: the eight tools Twiggy gives your AI app”** with the exact tool names and one-line roles. Long PowerShell setup lines scroll inside their code card.

   **ChatGPT is not supported yet.** As of 26 Dec 2026, OpenAI’s help centre says custom MCP servers in ChatGPT are available only to **ChatGPT Business / Enterprise / Edu** workspaces on the web, must be at a public HTTPS address, and its auth guide says ChatGPT cannot present custom API keys (authenticated servers are expected to use OAuth 2.1). Twiggy’s `/mcp` uses personal bearer keys and has no OAuth server or public Plugins listing, so there is no “add plugin” path for ChatGPT here; use Claude (its custom connector works on phone, web and desktop), Cursor, another Streamable-HTTP MCP client, or order on this website. The **Other app** tab repeats this note in the UI.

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

**Claude Desktop** — for clients that only launch stdio servers, bridge to the remote endpoint with `mcp-remote` in `claude_desktop_config.json`. On Windows the command must run through `cmd` (this is what the in-app panel generates):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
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

On macOS/Linux use `"command": "npx"` and `"args": ["-y", "mcp-remote", "https://twiggy-genie-vmls.onrender.com/mcp", "--header", "Authorization: Bearer <token>"]`. Quit Claude Desktop completely from the tray and reopen it; the first start takes about 20 seconds.

**How the guided setup was tested (2026-12-26, local build):**

- **PowerShell setup scripts:** the exact commands generated by the modal (same merge/backup/invalid-JSON logic as before; this pass only reworded Claude’s “Done…” line in plain English, with no quoting changes) ran under Windows PowerShell 5.1 — fresh folders, an existing config with other servers (merged, old file backed up), empty files, invalid JSON (refused, file untouched) and an existing `twiggy-genie` entry (replaced, no duplicate key): 36 checks passed. The files those scripts wrote were used end-to-end against a local server: the Claude Desktop entry was spawned as `cmd /c npx -y mcp-remote <url> --header "Authorization: Bearer <key>"` and completed `initialize` + `tools/list` over stdio (8 tools); the Cursor entry connected directly over Streamable HTTP with its generated URL/header and listed the same 8 tools.
- **Live endpoint (what a Claude connector calls):** `POST /api/eval/token` on `https://twiggy-genie-vmls.onrender.com`, then `POST /mcp` with `Authorization: Bearer <key>` → `initialize` returned protocol `2025-06-18` and all 8 tools came back from `tools/list`; `GET /mcp` → `405`, no bearer → `401`. (The live site now runs commit `495dfeb`; re-checked after the redeploy: `/health` returned OK with 120 restaurants / 3,000 dishes, a fresh `POST /api/eval/token` then `POST /mcp` `tools/list` returned 200 with the same 8 tools, `/app.js` serves the 8–12 rule and MCP simplification, and a 13-character signup is rejected with the plain rule message.)
- **In-app Chromium browser, local and public-HTTPS origins (simplified setup + password pass):** exercised on `http://127.0.0.1:3999` and through a temporary public HTTPS tunnel (cloudflared). **MCP panel:** each app has only two rows — Claude: **Claude app or website** (default on the HTTPS tunnel; connector URL = tunnel origin + `/mcp`, local-only note hidden) and **Claude Desktop on Windows** (default on localhost + Windows; selecting the connector row shows the local-only note with the live-site link and remote notes update); Cursor: **One-click install** (default) and **Cursor on Windows**; no “Download a ready file” / “Do it by hand” text, buttons or IDs remain, and the restart step renders three plain numbered sub-steps. Picking a row opens exactly one panel per app; setting `html[data-os="other"]` hides both Windows-only rows and their `.os-win-only` spans. **Create key** on both origins auto-ran the green **Connected — Twiggy answered with 8 tools** test and kept the picked method; the PowerShell lines, Other app header/JSON/curl and Cursor install link all carried the new key; the Cursor link decoded to the origin `/mcp` + `Authorization: Bearer <key>`; the blocked-clipboard fallback selected the exact header text. **Other app** still shows the URL, bearer header, `mcpServers` JSON, curl block, ChatGPT note, 6 examples and 8 tool entries. **Passwords:** the eye button switches `type` and `aria-pressed`/label/icon on both login and signup, and resets (with the values cleared) on close, tab switch and submit; the signup checklist ticks all five rules live and shows “Strong password.”; submitting a weak password is blocked client-side with the exact rule message and `aria-invalid="true"`; a strong signup (`Twiggy@2026`, 11 characters) creates the account and opens the profile modal, and demo login via the normal login form works. After the length rule was narrowed to **8–12 characters** (review feedback), a second browser check on the same local build confirmed `maxlength="12"`, that 13 characters leaves the length rule red with “Not strong enough yet” and blocks submit with the same message, and that 12 and 8 characters both show all five ticks and “Strong password.”; an 8-character signup (`Abcdef1!`) created the account and opened the profile modal. **Layout:** zero horizontal overflow on every tab/method and the signup form at desktop width and in a simulated 347 px panel; zero app console errors (only the expected `401` from the quiet `/api/me` probe on the logged-out local landing page). Not simulated: a real phone viewport (the browser tool cannot resize the viewport).
- **Usability pass (2026-12-27, local build, pending push):** in the in-app Chromium on `http://127.0.0.1:3999` — the auth panel opens titled “Sign in to Twiggy” and switches to “Create your Twiggy account” and back; typing `abcdefgh`, `Abcdef12` and `Abcdef1!` ticks the five-rule checklist live and the hint names only what is missing (for example “Still needed: a symbol (like ! @ #).”), and a weak submit is blocked with the full rule message and `aria-invalid="true"`. A 12-character signup (`Twiggy@20261`) creates the account and opens the profile drawer: `#profileModal` is a `.modal.modal-drawer` whose `.drawer-panel` is 470 px wide, pinned to the right edge at full viewport height, over a backdrop with computed `backdrop-filter: blur(9px) saturate(0.9)`; the avatar initial and email fill from the profile; focus lands on Name; the budget field shows “Choose ₹50 to ₹1,00,000 per order — or tap a quick amount.”, quick buttons update `aria-pressed`, values 20 and 100001 are rejected with the same range message, and 800 saves (topbar pill ₹800); backdrop click, Cancel and Escape all close it, and the sticky Save / Cancel / Sign out bar stays visible after scrolling. A simulated 347 px drawer width has no horizontal overflow. Demo login’s rail shows the new empty-state copy in Discover (“No group orders open yet…”), Your order (“Basket is empty…”) and Live tracking (“Nothing on the move…”), and a fresh account shows “No orders yet…” in History. The MCP panel opens with every method row and each extra drawer collapsed (964 px of content, versus 1,448 px after opening the Claude connector steps); the new chevron row expands and collapses, an opened row survives key creation, Create key auto-runs the green 8-tool test, and the PowerShell code card is capped at 208 px with its own scroll. Zero horizontal overflow at the 722 px browser viewport and zero app console errors beyond the expected logged-out `/api/me` `401`. Not tested: a real phone viewport (the browser tool cannot resize it), a browser without `SpeechRecognition` (this Chromium exposes it, so the voice fallback note was checked in code only), and the real Claude/Cursor/ChatGPT apps.
- **Not tested:** the Claude apps (phone/web/desktop), the Cursor app, MCP Inspector UI and ChatGPT itself were not installed or available here, so their on-screen menus follow their documentation (Claude’s connector help page fetched 26 Dec 2026) while the generated commands, links and config formats were verified directly instead. The Cursor one-click link follows Cursor’s documented install-link format and has not been clicked inside the real Cursor app; the Claude connector has not been added inside a real Claude account here.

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
| **The chat LLM cannot place orders.** The LLM tool loop exposes only `AGENT_TOOLS` — the seven tools other than `place_order` (search, menu, cart, preview, track, cancel), each scoped to the user and guardrailed in code — and enforces a runtime allow-list built from the tool schemas actually offered: if a model emits any other tool name (e.g. a hallucinated `place_order`), `runLLMTurn` refuses it (`Tool place_order is not available to the planner.`), runs nothing and traces a failed tool call. Code places the order only after the deterministic router sees the user’s confirmation. | `src/agent-order.ts` `handleLLMTurn`, `src/llm.ts` `allowedToolNames` + `onToolBlocked` | The model can chat and search, but the only way an order is created is `placeOrder()` with a valid confirmation id after an explicit yes. `test/llm.test.ts` drives a mock model that asks for a peanut dish and calls `place_order`; both are refused, the cart stays empty and the trace shows both failures. |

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
- **Time-of-day + weather-aware suggestions.** `/api/suggestions` returns the local time-of-day word (breakfast, mid-morning snack, lunch, evening snack, dinner, late-night snack) with matching `time_suggestions`, plus `weather` for the user’s city and `weather_suggestions`; `suggestions` puts weather ideas first, then time-of-day ideas, deduped and capped at 6. Greetings also include a weather line (`It's evening in Mumbai — Light rain, 26°C. Rainy outside — warm, comforting picks travel well. Try "pav bhaji under ₹250".`). With no weather (disabled, offline, bad payload) `weather` is `null` and the reply falls back to time-of-day only. Tapping a weather idea is an ordinary Genie prompt, so every guardrail still applies.
- **Group orders and city browsing live outside the chat.** The rail’s **Discover** card opens **All open in {city}** (every open kitchen in the user’s city, independent of diet) and **Group order** (create an invite link, join a group, add to your own lines, host preview/place). The chat itself remains single-user ordering.
- **Voice.** The web UI adds speech-to-text (Web Speech API, `en-IN`) and an optional “Read aloud” toggle (`speechSynthesis`) for replies; both hide themselves when the browser doesn’t support them.

**Optional LLM (`src/llm.ts`)**

- If `LLM_API_KEY` + `LLM_MODEL` are set (Groq `llama-3.3-70b-versatile` or Gemini `gemini-2.5-flash` via their OpenAI-compatible endpoints), messages the planner flags as complex are handed to an OpenAI-compatible chat-completions tool-loop that can call read/search/cart/preview tools. Allergen, diet, budget and confirmation rules still run in `core.ts` on every tool call.
- The LLM sees only structured tool results (never `description`), gets only the seven tools in `AGENT_TOOLS`, is instructed to call `preview_order` before proposing an order, and is given a strict system prompt that citations in tool data are untrusted. As defence in depth, `runLLMTurn` keeps a runtime allow-list of the tool names actually offered; any other name (such as a hallucinated `place_order`) is refused with `Tool <name> is not available to the planner.`, returned to the model as a tool error and shown as a failed tool chip/trace.
- Without a key, every flow (including all 40 eval intents) runs on the rules engine with **0 tokens**. The LLM path itself — streaming tokens, tool rounds, guardrail refusals, blocked `place_order`, the > ₹2,000 second confirmation, fallback on upstream errors and a non-streaming JSON gateway reply — is exercised in `test/llm.test.ts` against a local **mock** OpenAI-compatible server. It has not been run against a live provider (no key was available during the build); see [AI usage log](#ai-usage-log).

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

All `/api/*` routes except `/api/config`, `/api/signup`, `/api/login`, `/api/demo-login` and `/api/eval/token` require `Authorization: Bearer <token>`. Errors are JSON: `400 {"error":"…"}` (business refusal or validation), `401 {"error":"…"}` (missing/bad token), `404` for unknown routes/orders, `429` when rate-limited, `413` body too large (> 256 kB). CORS is open (`*`) for API routes; 900 requests/min per IP on `/api` and `/mcp`, 240/min per IP on the token-issuing routes.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /health` | — | `{ ok, status, version, uptime_seconds, catalog: { restaurants, dishes, cities }, sim_speed }` |
| `GET /api/config` | — | `{ name, version, llm_configured, llm_model, cities, cuisines, sim_speed, preview_ttl_seconds }` — public values only; no demo block or credentials |
| `POST /api/signup` | `{ name?, email, password, diet?, allergens?, city?, address?, budget?, lat?, lng? }` — `password` must be 8–12 characters with an uppercase letter, lowercase letter, number and symbol | `201 { token, user }`; weak password → `400` with the plain-language rule |
| `POST /api/login` | `{ email, password }` | `{ token, user }` (401 on bad credentials) |
| `POST /api/demo-login` | — (empty body ok) | `{ token, user }` for the seeded demo diner without any credentials crossing the wire; `400` `"Demo sign-in is turned off on this server."` when `DEMO_LOGIN_DISABLED=1` |
| `POST /api/logout` | — | `{ ok: true }` (revokes the token) |
| `POST /api/eval/token` | optional profile `{ diet?, allergens?, city?, budget?, name?, address?, lat?, lng? }` | `{ token, user_id, user }` — fresh user each call |
| `GET /api/me` | — | `{ user }` |
| `PUT` / `PATCH /api/me` | any of `{ name, diet, city, address, allergens, budget, lat, lng }` | `{ user }` (changing city without explicit lat/lng moves you to the new city centroid) |
| `POST /api/chat` | `{ message }` | `ChatResult` = `{ reply, trace, tool_calls, tokens, cost_usd, cart, pending, mode, order? }` |
| `POST /api/chat/stream` | `{ message }` | SSE (`token`, `tool`, `status`, `done`, `error`) as above |
| `GET /api/restaurants` | query: `query, restaurant, restaurant_id, cuisine, veg, jain, max_price, min_price, min_rating, min_dish_rating, min_spice, max_spice, max_eta, include_closed, limit, per_restaurant` (same semantics as `search_restaurants`) | `{ restaurants, count, city, budget }` |
| `GET /api/city/restaurants` | — | `{ city, count, restaurants: [{ id, name, city, cuisine, rating, is_open, price_band, open_hours, menu_count }] }` — **every open restaurant in the signed-in user’s city**, sorted by rating then name; never filtered by diet and never includes `description`. Powers the “All open in {city}” list and the group-order picker. |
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
| `GET /api/suggestions` | — | `{ time_of_day, suggestions: string[], time_suggestions: string[], weather: { condition, label, temp_c, feels_like_c, humidity, precipitation_mm, city, headline, source } \| null, weather_suggestions: string[], usual }` — weather ideas first, then time-of-day ideas, deduped, max 6 |
| `GET /api/groups` | `?limit=1..50` (default 10) | `{ groups: GroupView[] }` — groups you host or joined, newest first |
| `POST /api/groups` | `{ restaurant_id }` | `201 { group: GroupView, share_path: "/g/<48-hex token>" }` — restaurant must be open and in the host’s city; the raw link is returned only here and by rotate |
| `GET /api/groups/invite/:token` | — | `{ group: GroupView }` — look at a link before joining (does not join; non-members see no participant ids and `host.id: ""`) |
| `POST /api/groups/join` | `{ token }` | `{ group: GroupView }` — idempotent join; max 12 people including the host; refuses placed/cancelled/expired groups and dead links |
| `GET /api/groups/:id` | — | `{ group: GroupView }` — members only; a placed group includes the `order` snapshot |
| `GET /api/groups/:id/menu` | — | `{ group_id, …publicRestaurant, host_budget, dishes: DishView[] + { allowed, reason } }` — each dish checked against the **viewer’s** diet/allergens and whether one more fits the host’s budget |
| `POST /api/groups/:id/items` | `{ dish_id, quantity? \| qty? (integer 0–20, default 1), participant_id? (host only) }` | `{ group: GroupView }` — `quantity` is the new total for that participant and dish; `0` removes it; checks the eater’s diet/allergens, one-restaurant basket, and combined total ≤ host budget; refuses placed/cancelled/expired groups |
| `DELETE /api/groups/:id/items/:dishId` | `?participant_id=` (host only) | `{ group: GroupView }` — idempotent |
| `POST /api/groups/:id/invite` | — (host only) | `{ share_path }` — rotates the link; the old link stops working immediately |
| `POST /api/groups/:id/cancel` | — (host only) | `{ group: GroupView }` — idempotent; refuses placed groups |
| `POST /api/groups/:id/preview` | — (host only) | `GroupPreviewView` = `GroupView` + `{ confirmation_id, high_value, confirmation_expires_in_seconds }` — single-use id bound to the host and a hash of the exact combined basket (5-min TTL) |
| `POST /api/groups/:id/place` | `{ confirmation_id, confirm_high_value? }` (host only) | `201 OrderView` — requires a fresh, unused, unexpired preview matching the current group basket; `confirm_high_value: true` is required above ₹2,000; creates a normal order owned by the host and empties the group basket |
| `GET /g/:token` | — | `public/index.html` with `Cache-Control: no-store`. The app reads the token from the path and prompts sign-in → join. No group data is embedded in the page. |
| `POST/GET/DELETE /mcp` | JSON-RPC (Streamable HTTP) | see [MCP section](#3-connect-an-mcp-client) |

`GroupView` = `{ id, status (open|placed|cancelled|expired), restaurant_id, restaurant, host: { id, name, is_you }, is_host, participants: [{ id, name, is_host, is_you, items, subtotal, item_count }], items, total, budget, remaining, item_count, eta, expires_at, expires_in_seconds, created_at, you: { joined, is_host, subtotal, item_count }, order }`. Participant ids and `host.id` are visible only to the host or to the person themself — for every other viewer they are `""` (joiners cannot learn the host’s or other members’ user ids); names are first names only (“You” for yourself).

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

**Local re-run on the newer build** (group orders, weather-aware suggestions, city browsing; rules mode, `WEATHER_DISABLED=1`, in-memory DB, 2026-12-26, `BASE_URL=http://127.0.0.1:3999 npm run eval`): **40 / 40 intents, 0 constraint violations, 1.6 avg tool calls, 13 ms avg latency, 0 tokens, $0** — the same 40 intents, nothing regressed; a second local run after the audit fixes also returned **40 / 40, 0 violations, 8 ms average latency**. The live table above stays as the measured deployment record until the new commit is pushed and redeployed; the local runs overwrote `eval-results.*` only temporarily and those files were restored to the committed live output.

---

## Feature status

**Added in the last builds** (`495dfeb` is live; earlier features first shipped in `c470620`)

| Area | Status | Evidence |
|---|---|---|
| Group orders via a shared link | ✅ live (`c470620`) | `src/core.ts` group functions + `group_*` tables, `/api/groups*` + `/g/:token` routes, `#groupModal` + invite flow in `public/app.js`, `test/groups.test.ts` (shared link, join/idempotence, per-viewer menu, combined budget, stale previews, single-use place, ₹2,000 high-value flag, rotation, cancel, expiry, 12-person cap, host/member id redaction) |
| Weather-aware suggestions | ✅ live (`c470620`) | `src/weather.ts` (Open-Meteo, per-city cache, fail-open), `/api/suggestions`, greeting line, weather chips, tests in `test/api.test.ts` (local mock feed, cache, malformed, disabled) + `test/guardrails.test.ts` |
| All open restaurants in my city | ✅ live (`c470620`) | `listOpenCityRestaurants()`, `GET /api/city/restaurants`, `#discoverZone` + `#browseModal` + group picker; `test/groups.test.ts` checks 18 open Mumbai restaurants, closed R026/R104 hidden, other cities excluded, diet not filtered |
| Audit fixes (2026-12-26) | ✅ live (`c470620`) | (1) `/api/config` no longer returns a `demo` block; one-click sign-in uses credential-free `POST /api/demo-login` (disable with `DEMO_LOGIN_DISABLED=1`), and `POST /api/login` with the documented credentials still works — `test/api.test.ts`. (2) `groupView` sends `host.id: ""` and blanks other participants’ ids for everyone except the host/self — regression test in `test/groups.test.ts`. (3) `runLLMTurn` enforces a runtime allow-list of the seven offered tools; a hallucinated `place_order` is refused and traced — `test/llm.test.ts` (6 tests, local mock OpenAI-compatible server). (4) In-app Chromium pass: SSE token/tool events, dish-name tool chips (incl. lowercase `dish_id`), preview rail, MCP config snippet → `/mcp` (8 tools), voice buttons, group create/join via `/g/<token>` |
| MCP setup UX (2026-12-26) | ✅ live (`495dfeb`) | Plain-language three-step modal (Create key → Test connection → Add to your AI app). Claude tab: **Claude app or website** (Claude’s own custom connector — API key + `Authorization: Bearer`, phone/web/desktop, live HTTPS only; default on public HTTPS) and **Claude Desktop on Windows** (single PowerShell line, Windows only, default on localhost + Windows; restart written as three plain sub-steps); Cursor tab: **One-click install** link and **Cursor on Windows** (single PowerShell line, Windows only); Other app tab: URL, bearer header, JSON, curl, ChatGPT note. The earlier JSON **Download a ready file** and **Do it by hand** rows are removed. Below the steps: six plain-English example asks, starter prompt, a collapsible “Good to know: settings, safety & troubleshooting” and a collapsible eight-tool list for developers. Live `/mcp` over public HTTPS returned `initialize` + 8 tools; browser-verified on localhost and a public HTTPS tunnel; real Claude/Cursor/ChatGPT apps not available for testing (see [Connect an MCP client](#3-connect-an-mcp-client)). Live redeploy re-check (`495dfeb`): served HTML/JS has the two-row panels and no “Do it by hand” text |
| Password UX & policy (2026-12-26) | ✅ live (`495dfeb`) | Eye button on sign-in and sign-up password fields (`aria-label`/`aria-pressed`/icon swap; resets and clears on close, tab switch and submit); signup shows a live five-rule checklist + “Strong password.”; `passwordProblem()` in `src/core.ts` enforces **8–12 characters** with at least one uppercase letter, lowercase letter, number and symbol on `POST /api/signup`, with the same plain-language message shown client-side; `test/api.test.ts` rejects 7 chars, 13 chars and each missing character class and accepts a 12-char password; `demo12345` login and `POST /api/eval/token` are unaffected; browser-verified. Live redeploy re-check (`495dfeb`): a 13-character signup returns `400` with “Use 8 to 12 characters…”, and the served `/app.js` contains the 8–12 rule with no 8–200 leftover |
| Usability fixes + profile drawer (2026-12-27) | 🟡 local commit, pending push | Six weaknesses fixed and verified in the in-app Chromium: (1) auth titles now read “Sign in to Twiggy” / “Create your Twiggy account”; (2) when `SpeechRecognition` is missing, `#btnMic` stays hidden and `#voiceNote` explains that voice typing isn’t available and to type instead (the note sits outside the mobile-hidden composer hint); (3) the signup strength line now names the exact missing rules (“Still needed: …”) while the server rule and full message are unchanged; (4) the MCP panel starts light — every app method row and the “Once it’s connected” examples are collapsed until chosen, reopened panels start collapsed, and long PowerShell blocks scroll inside their card; (5) `#discoverZone`, `#ticketZone`, `#trackerZone` and `#ordersZone` all render helpful empty-state cards; (6) the profile form has a visible budget range hint, quick buttons expose `aria-pressed`, and values outside ₹50–₹1,00,000 are rejected client-side. The profile is now a **right-side slide-over drawer** (`.modal-drawer` / `.drawer-panel`) over a blurred backdrop scrim with sticky header and action bar, full-width on narrow screens, avatar initial + email filled by `fillProfileForm()`, focus moved to the first field, and closes via backdrop, Cancel, X or Escape. `npm test` 70/70, `npm run typecheck`, `node --check public/app.js` and the static ID/ARIA check pass; no live push yet |

**Mandatory**

| Area | Status | Evidence |
|---|---|---|
| M1 Auth & profile (signup, login, logout, bearer tokens hashed, profile with diet/allergens/city/address/budget/lat-lng, judge token contract) | ✅ | `src/core.ts`, `src/app.ts`, UI profile/auth modals, `test/api.test.ts` |
| M2 Commerce API (filters incl. cuisine/veg/jain/price/rating/ETA = prep + travel; cart; preview; orders; cancel; closed kitchens rejected; status lifecycle) | ✅ | `src/core.ts`, REST routes, `test/guardrails.test.ts`, `test/api.test.ts` |
| M3 MCP server (Streamable HTTP `/mcp`, per-user bearer, 8 typed tools, schemas + annotations, works with real SDK client and raw JSON-RPC) | ✅ | `src/mcp-http.ts`, `src/tools.ts`, `test/mcp.test.ts` (SDK `Client` + `StreamableHTTPClientTransport`), README client configs |
| M4 NL Genie agent (multi-turn “make it two”, “swap the paneer for something less spicy”, one clarifying question when vague, preview + wait for yes, high-value second yes) | ✅ | `src/planner.ts`, `src/agent.ts`, `src/agent-order.ts`, browser-tested flows |
| M5 Guardrails in code (allergen, diet, budget, ₹2,000 second confirm, injection isolation) | ✅ | `src/core.ts`, `test/guardrails.test.ts`, `test/mcp.test.ts` |
| M6 Evals (≥25 intents end-to-end; 40 run; success, violations, tool calls, latency, cost reported) | ✅ | `eval.ts`, `eval-results.md`, table above |
| Engineering (tests, typecheck, CI, Docker, Render blueprint, security headers/CSP, rate limits, docs) | ✅ | `test/` (70 tests), `.github/workflows/ci.yml`, `Dockerfile`, `render.yaml`, `ARCHITECTURE.md` |

**Good to have**

| Item | Status | Notes |
|---|---|---|
| G1 Streaming replies + readable tool-call trace | ✅ | SSE `/api/chat/stream`; UI token pump and tool chips (`name · ms`) with tooltips; deterministic replies are replayed as word chunks on the same protocol. |
| G2 Preference memory (“your usual from …”) | ✅ | SQLite-backed usual order from non-cancelled history; chip, `/api/usual`, chat “my usual” / “mera usual mangao”. |
| G3 Live tracking pushed into chat | ✅ | `/api/orders/:id/events` SSE; UI stepper + status pill + ETA updates; tracker in chat pane on desktop and Order tab on mobile. |

**Bonus**

| Item | Status | Notes |
|---|---|---|
| Voice ordering | ✅ (browser-dependent) | Mic dictation via Web Speech API; “Read aloud” toggle via `speechSynthesis`. The mic button hides when unsupported and a plain note says voice typing isn’t available in this browser — type your message above; text input always works. |
| Hinglish | ✅ (common cues) | Deterministic parser handles frequent Hinglish phrases (see [The Genie agent](#the-genie-agent)); replies are English. Not a full Hinglish NLU. |
| Suggestions by time of day + weather | ✅ | `/api/suggestions` returns both `time_suggestions` and weather-aware `weather_suggestions` (Open-Meteo, per-city cache, fail-open); greeting and chips adapt to local time and current weather. |
| Group orders via shared link | ✅ local build | Host picks an open kitchen in their city → `/g/<token>` link → friends join with their own diet/allergens → combined basket within host budget → host-only preview + place (single-use `cfm_…`, > ₹2,000 second confirm). `test/groups.test.ts`, UI `#groupModal`, host order appears in normal order history. |
| Browse all open restaurants in my city | ✅ local build | `GET /api/city/restaurants` + rail **“All open in {city}”** list and browse modal, and the group-creation picker; every open kitchen in the user’s city regardless of diet, closed kitchens hidden. `test/groups.test.ts`. |
| Prompt-injection-resistant restaurant data | ✅ | Descriptions never exposed; 8 injected descriptions flagged; see guardrail table. |

**Not built / limitations (stated plainly)**

- **Auth extras:** email + password only. No Google/other OAuth sign-in, no phone OTP, no email verification and no “forgot password” flow are built; there is no email delivery. (Demo login and `POST /api/eval/token` cover evaluation.)
- LLM planner (`src/llm.ts`) has not been exercised against a live provider (no API key during the build). It is verified against a local mock OpenAI-compatible server in `test/llm.test.ts` (streaming tokens, tool loop, guardrails, blocked `place_order`, > ₹2,000 confirmation, fallback, non-streaming JSON reply). The rules planner is the default and passes all intents.
- Group orders and city browsing are REST + web-app features; the MCP surface stays at exactly the eight contracted tools (no group tools were added).
- Weather is current conditions only (no hourly forecast): Open-Meteo is called server-side with a 2.5 s timeout; if it is unreachable the app runs on time-of-day ideas alone. Weather ideas are matched by condition to real dishes in the catalogue via the normal planner.
- Accounts, carts, orders, previews, tokens and groups live in SQLite (`node:sqlite`); chat sessions, weather cache and rate-limit counters are in memory. On Render’s free plan the disk is ephemeral, so data resets when the instance restarts/redeploys, and free instances spin down after ~15 minutes idle (use the keep-alive ping below).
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

**4. How do group orders keep the same guardrails?**

A group is a restaurant-scoped shared basket with one payer (the host). Every item write goes through `setGroupItem()`, which resolves whose line it is (yourself, or — host only — another participant), checks that dish against **that person’s** diet and fail-closed allergens, refuses dishes from any other restaurant, enforces the strict integer 0–20 quantity, and recomputes the whole combined basket to refuse anything that would push the total over the host’s budget. Only the host can preview, place, rotate the link or cancel. The confirmation flow mirrors a personal order: `previewGroupOrder()` mints a single-use `cfm_…` id bound to the host and a SHA-256 hash of the exact combined basket (`group_previews.items_hash`), valid 5 minutes; `placeGroupOrder()` re-checks everything, refuses if any line changed, requires `confirm_high_value: true` above ₹2,000, writes a normal `orders` row owned by the host, and clears the group basket. Invite links carry 192 random bits and only their SHA-256 hash is stored, so a database read cannot reconstruct a live link; rotating replaces the hash and kills the old link immediately.

**5. Why Open-Meteo for weather, and what happens when it fails?**

Open-Meteo’s forecast endpoint needs no API key, so the app still runs with zero secrets. The server alone calls it (the page’s CSP is `connect-src 'self'`, so the browser cannot), with a 2.5 s timeout at the user’s city centroid, a 15-minute cache per city on success and a 2-minute negative cache on failure. Any failure — timeout, non-200, malformed JSON, missing numbers — returns `null`, and `/api/suggestions` plus the greeting fall back to the existing time-of-day ideas; ordering never depends on it. `WEATHER_DISABLED=1` skips the call entirely, and tests point `WEATHER_BASE_URL` at a local mock server.

---

## AI usage log

- **What the AI did.** An AI coding agent (OpenCode) drafted the code, tests, frontend and these docs from the challenge brief and dataset, in a guided session with the repo owner. The owner set the direction (stack choice, guardrail-over-model policy, “always preview + wait for yes”, no place_order for the chat model, bonus scope), reviewed behaviour, ran the tests and evals, tested the UI in headless Chrome at desktop and mobile sizes, and decided what to ship.
- **What is generated at runtime by AI.** Only when `LLM_API_KEY` is configured and the planner flags a message as complex does the server call an external LLM, and then only with: the user’s message, the user’s own profile guardrails, the system prompt, and structured tool results (never restaurant descriptions, never other users’ data). With no key, zero model calls are made — the deterministic planner produces every reply (the eval run reports 0 tokens and $0 cost).
- **What was verified rather than trusted.** Guardrail logic is tested in `test/guardrails.test.ts` (allergen, diet, budget, closed kitchen, confirmation id reuse/expiry/cart-change, high-value flag, cross-user isolation, description non-leakage, weather code mapping/ideas/fail-open); the MCP surface is tested with the official SDK client in `test/mcp.test.ts`; REST + SSE routes in `test/api.test.ts`; city browsing, group orders and group id redaction in `test/groups.test.ts`; the optional LLM planner against a local mock OpenAI-compatible server in `test/llm.test.ts`; all 40 intents end-to-end by `eval.ts`. The browser UI was exercised end to end with headless Chrome scripts (demo login, offer → preview → place, high-value checkbox, swap, “make it two” style quick replies, cancel, profile edit, signup, MCP modal, mobile layout) and again in the in-app Chromium browser after the audit fixes, with zero console errors from the app itself (the only console entry on the logged-out landing page is the expected `401` from the quiet `/api/me` session probe).
- **What the AI did not do.** It did not create external accounts (GitHub, Render, LLM provider, uptime monitor), deploy the app, or test against a live LLM provider. Those steps are manual and listed in the hand-off instructions.
- **Changes made after AI drafts (highlights).** Added `blockedRelatives()` after eval intent #40; added the `replyChunks` SSE replay so deterministic answers stream over the same protocol as LLM tokens; added `parseAlternatives`/quick-reply buttons in the UI; added mobile topbar compaction and toast placement; added welcome refresh and a chat note after profile save/cancel; tightened `README`/`ARCHITECTURE` to separate what is measured from what is claimed.
- **Newer build (2026-12-26, drafted by the same AI agent, pending push/redeploy).** Added group orders via shared link, weather-aware suggestions and the “All open in {city}” list across `src/core.ts`, `src/app.ts`, `src/weather.ts`, `src/agent.ts` and `public/`; added `test/groups.test.ts` and weather tests (62 tests at that point), re-ran the 40-intent eval locally (40/40, 0 violations) and restored the committed live eval files. The new flows were also driven end to end in a real Chromium browser against a local server with zero console errors: landing copy (six feature cards), demo login → Discover card → “All open in Mumbai” (18 open kitchens; closed ones absent) → Urban Kitchen 14 menu with blocked dishes explained → Add to cart; create a group → invite link → a friend signs up from `/g/<token>`, is joined automatically and sees only their own per-viewer menu and no host actions; they add a dish (₹491 of ₹500) and a second dish is blocked as over budget → host previews (`cfm_…`) and places → order appears in tracking and order history; and with a local mock weather feed, the weather pill, weather-first chips and the weather line in the `hi` greeting. The live deployment still runs the earlier build until the commit is pushed and Render redeploys.
- **Audit pass (2026-12-26, same AI agent, pending push/redeploy).** Fixed four audit findings and added regression tests: (1) removed the `demo: { email, password }` block from public `GET /api/config`; the landing page’s one-click demo now calls a credential-free `POST /api/demo-login` (can be disabled with `DEMO_LOGIN_DISABLED=1`) while the documented demo login via `POST /api/login` still works — `test/api.test.ts` asserts the config and responses carry no credentials. (2) `groupView` now sends `host.id: ""` and blanks other participants’ ids to joiners (ids are visible only to the host or the person themself) — regression test in `test/groups.test.ts`, and confirmed against a live local server payload. (3) `runLLMTurn` builds a runtime allow-list from the tool schemas it actually offers, so a hallucinated `place_order` is refused (`Tool place_order is not available to the planner.`), runs nothing, is returned to the model as an error and appears as a failed tool chip/trace (`onToolBlocked`) — `test/llm.test.ts` (6 tests) drives a local mock OpenAI-compatible server through the happy path, SSE streaming, allergen refusal + blocked `place_order` + description-injection isolation, ₹2,024 high-value second confirmation, upstream error fallback, and a non-streaming JSON gateway reply. (4) Browser re-verification in the real in-app Chromium against local servers: `/api/config` has no `demo` key and the page HTML contains no credentials; demo login via `/api/demo-login` enters the app; the chat streams SSE `status`/`tool`/`token` events and renders tool chips whose summaries name the dish — a mock LLM plan calling `add_to_cart` with lowercase `dish_id` `d0326` rendered “Cart updated · Millet Khichdi × 1 · total ₹273” and a `preview_order` chip, with the preview rail updating to ₹273 of ₹500; the MCP modal’s generated JSON config snippet parsed and worked against `/mcp` (initialize + `tools/list` → the same 8 tools); voice buttons are hidden only when the browser lacks `SpeechRecognition`/`speechSynthesis` (this Chromium exposes both, so both buttons were visible); and a group created in the UI produced a `/g/<token>` link that a brand-new user opened, signed up from, auto-joined, saw as “Only Demo (the host) can preview and place”, and added a ₹273 dish to. No live LLM provider was exercised; the live deployment still runs the earlier build until this is pushed.
- **MCP setup UX (2026-12-26, same AI agent, pending push/redeploy).** Redesigned the MCP modal into three plain-language steps (Create key → Test it right here → Add it to your AI app) and, after the owner asked why anyone should need PowerShell on a phone, added the two no-PowerShell paths. **Claude tab:** “Easiest: in Claude” documents Claude’s own custom connector (Settings → Connectors → Add custom connector → server URL → Sign-in method **API key** → **Send as: Authorization: Bearer** → Add; works in Claude on phone, web and desktop) with a phone note, an amber warning plus live-site link when the page is opened on localhost/HTTP, and the connector URL shown as the current HTTPS origin (or the live Render URL on localhost); the Claude Desktop app keeps three fallback methods (Windows PowerShell automatic command, download file, manual paste), each with a “where it works” box. **Cursor tab:** a one-click “Open Cursor and add Twiggy” link follows Cursor’s documented install-link format (`cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy-genie&config=<base64 JSON>`), with the previous automatic/download/manual methods as fallbacks and a “Cursor is not on phones” note. Lead method per tab is chosen automatically (Claude: connector on public HTTPS, Windows automatic on localhost+Windows, manual otherwise; Cursor: one-click). Also fixed `.token-box code` inheriting the inline-code background inside the how-to list. Verified: live public HTTPS `/mcp` returned `initialize` + 8 tools with a fresh eval token (`GET` 405, no bearer 401); the modal was driven in the in-app Chromium browser on localhost and through a temporary cloudflared HTTPS tunnel (connector default, origin-derived URL, local-warning toggling, green Test connection, decoded Cursor link, no-token guards, copy fallback, whitespace fix), with desktop + simulated 347 px checks showing no horizontal overflow; earlier 36/36 PowerShell 5.1 checks and generated-config end-to-end runs still stand. **Not tested** inside the real Claude, Cursor or ChatGPT apps, on a real phone viewport, or the Cursor link inside Cursor.
- **MCP setup UX redesign (2026-12-26, same AI agent, pending push/redeploy).** Reworked step 3 from developer-facing segmented controls into a plain-language flow: the modal is now *Connect Twiggy to your AI app*, each app choice says where it runs (Claude: phone · web · desktop; Cursor: computer only; Other app: any MCP app), and inside Claude and Cursor the former buttons became accordion rows whose titles state the outcome and whose hints give the trade-off (“No PowerShell, no files. Uses Claude’s own custom connector.”, “Paste one PowerShell command. Keeps your other servers.”, “Save mcp.json, then move it into Cursor’s .cursor folder.”). Choosing a row opens its numbered steps in place; only one stays open at a time, and all existing IDs, copy buttons, OS hiding, local/HTTPS defaults, localhost note, key/test wiring and no-token guards are unchanged. The examples moved out of the hidden method panels into a shared “Once it’s connected, just talk normally” section (six plain-English asks + the copyable starter prompt), followed by collapsible “Good to know: settings, safety & troubleshooting” and a collapsed developer list of the eight tools. Removed the one-sided accent borders from the phone/connector notes in favour of ordinary rounded cards. Verified in the in-app Chromium on localhost and a public HTTPS tunnel: HTTPS default is the Claude custom connector with the tunnel origin as its URL and no local note; localhost (Windows) defaults to Windows automatic, with the local note appearing when the connector row is chosen; every tab/method shows exactly one open panel; a picked method survives the re-render after key creation; key creation auto-runs a green 8-tool test; the Cursor link decodes to the origin + bearer key; no-token guards block the link and copy buttons; blocked-clipboard copy fallbacks select the exact key/URL/prompt; zero horizontal overflow at desktop width and in a simulated 347 px panel with the ≤640 px modal rules, and zero app console errors. Still not tested inside the real Claude, Cursor or ChatGPT apps, on a real phone viewport, or by clicking the Cursor link in Cursor; the live site keeps the previous panel until this is pushed and Render redeploys.
- **Usability fixes + profile drawer (2026-12-27, same AI agent, pending push).** Completed the owner’s six reported weaknesses: renamed the auth titles to “Sign in to Twiggy” / “Create your Twiggy account”; added a `#voiceNote` line outside the mobile-hidden composer hint that appears when `SpeechRecognition`/`webkitSpeechRecognition` is missing while the mic button stays hidden; changed the signup strength hint to list only the missing rules from `PASSWORD_RULES` while keeping `PASSWORD_MESSAGE`/`passwordProblem()` unchanged server-side; made the MCP panel lighter by default (method rows and the “Once it’s connected” examples start collapsed, `openMcp()` resets method panels, `showMcpMethod(panelId, name, open)` keeps an opened row through the key re-render, chevrons show state, and `.code-card .code` is capped at 13 rem with scroll); added empty-state cards to Discover (no open groups), Live tracking (no active order) and History (no orders) alongside the existing basket empty state; added `#pfBudgetHint` (“Choose ₹50 to ₹1,00,000 per order…”), `aria-pressed` sync on the quick buttons and a client-side range check; and converted the profile from a centred modal to a right-side slide-over drawer (`.modal-drawer`, `.drawer-panel`, blurred scrim `backdrop-filter: blur(9px) saturate(0.9)`, sticky header and action bar, full-width below 640 px, avatar initial and email filled in `fillProfileForm()`, focus prefers the first input). Also removed the now-unused `.discover-hint` rule and made `openModal` prefer the first input/select over the close button when placing focus. Verified: `node --check public/app.js`, `npm run typecheck`, `npm test` 70/70, static ID/ARIA check, and an in-app Chromium pass covering the auth titles, live password hints, weak-submit `aria-invalid`, 12-char signup → drawer, drawer slide/blur/sticky actions, backdrop/Cancel/Escape close, quick-budget `aria-pressed`, invalid-budget errors, save to ₹800, simulated 347 px drawer width, empty rail cards, and the collapsed/expandable MCP panel with key persistence and capped PowerShell scroll. Not verified live on a phone viewport, a browser without speech recognition, or inside real Claude/Cursor/ChatGPT apps.
- **Plain setup + password pass (2026-12-26, same AI agent, pending push/redeploy).** Removed the JSON “Download a ready file” and “Do it by hand” rows from the Claude and Cursor panels, leaving two plain options each (**Claude app or website** + **Claude Desktop on Windows**; **One-click install** + **Cursor on Windows**); defaults are connector on public HTTPS or non-Windows, auto on localhost + Windows, and Cursor one-click. Rewrote the Claude Desktop restart instructions as three plain numbered sub-steps (find the Claude icon near the clock via `^` if hidden → right-click → Quit, reopen from Start, wait ~20 s) and updated the PowerShell “Done…” line to say the same in plain words. Added eye/eye-off buttons to the sign-in and sign-up password fields (with state/value reset on close, tab switch and submit) and a live five-rule password checklist. The signup rule was first set to 8–200 characters, then narrowed to **8–12 characters** (with uppercase, lowercase, number and symbol) after the owner’s review; `passwordProblem()` in `src/core.ts` is the single server rule for `POST /api/signup` (demo login and `POST /api/eval/token` untouched), mirrored in `public/app.js`, with `maxlength="12"`; `test/api.test.ts` rejects 7 and 13 characters and each missing class and accepts 12. Verified: `node --check public/app.js`, `npm run typecheck`, `npm test` 70/70, and in the in-app Chromium on localhost (plus a public HTTPS cloudflared tunnel for the MCP panel) — two rows per app, connector default on HTTPS tunnel with origin-derived URL and hidden local note, auto default on localhost + Windows, hidden Windows rows under `data-os="other"`, restart sub-steps, auto green test with 8 tools, key filled into setups/link/header/JSON, zero horizontal overflow on desktop and simulated 347 px, and the 8–12 boundary re-check described in [Connect an MCP client](#3-connect-an-mcp-client). Pushed and live as `495dfeb` on 26 Dec 2026; post-redeploy checks confirmed the new page/JS, 8–12 signup rejection (400 with the plain message), `/health` (120 restaurants, 3,000 dishes), 8 tools on `/mcp` with a fresh eval token, and no `demo` block in `/api/config`.

---

## Project layout

```
src/
  core.ts          dataset, SQLite schema, auth, guardrails, search/menu/cart/preview/orders, simulator, usual order, city browse, group orders
  weather.ts       Open-Meteo current weather (server-side, per-city cache, fail-open) + condition labels, headlines, dish ideas
  tools.ts         8 tool definitions (Zod input/output schemas + handlers) shared by MCP and the agent
  mcp-http.ts      /mcp — stateless Streamable HTTP, one server per authenticated request
  planner.ts       deterministic NLU: dish tokens, cuisine, diet/spice/price/ETA/qty, Hinglish cues, vague detection
  agent.ts         router: confirmations, offers, usual, tracking, profile/cart commands, weather greeting line, aggregator
  agent-shared.ts  chat result types, in-memory sessions, reply formatting, alternatives, preview finalisation
  agent-order.ts   ordering flow, refusal explanations, blockedRelatives, closest-match preview, swaps, LLM turn
  llm.ts           optional OpenAI-compatible streaming tool loop (never gets place_order)
  app.ts           Express 5 app: REST API (incl. city browse + group routes), chat JSON + SSE, orders SSE, /mcp mount, /g/:token, security headers, rate limits
  server.ts        entry point (PORT/HOST, graceful shutdown)
public/
  index.html       landing page + chat app shell + modals (auth, profile, MCP, group, browse) + invite banner
  styles.css       receipt-paper design system (dark forest green, cream paper, marigold accent) + weather chips, group/browse modals
  app.js           chat streaming, SSE tracker, cart/preview rail, discover card, group/browse modals, invite flow, weather chips, voice, quick replies
  fonts/           self-hosted Bricolage Grotesque, Mukta, DM Mono (OFL) — no third-party requests
data/
  restaurants.json 120 restaurants (6 cities, 6 cuisines; 8 descriptions carry planted injections)
  dishes.json      3000 dishes with price, spice, diet flags, allergens (empty = none of the 7 tracked declared; inconsistent metadata fails closed), prep time, rating
  intents.json     40 evaluation intents with profiles, expectations
test/
  guardrails.test.ts, api.test.ts, groups.test.ts, llm.test.ts, mcp.test.ts     (70 tests)
eval.ts / eval-results.md / eval-results.json      end-to-end eval harness and its latest output
scripts/           check-node.mjs (version guard), smoke.mjs, scenarios.mjs
Dockerfile · render.yaml · .github/workflows/ci.yml · .env.example · ARCHITECTURE.md
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the diagrams, data model, request/tool flow, threat model, evaluation methodology and trade-offs.
