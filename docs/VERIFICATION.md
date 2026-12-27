# Verification and submission checklist

Checked on **27 December 2026 (IST)**. Local repo is at `02ab668` plus the documentation/diagram commit; live deployment is `af8d1cc`. No push was made.

## Submission checklist

| Requirement | Result | Evidence |
|---|---|---|
| Repository is public and created | **Pass** | GitHub API `GET https://api.github.com/repos/Aakanksha-m12/twiggy-genie` returned `private: false`, `visibility: "public"`, `default_branch: "main"`, `html_url: "https://github.com/Aakanksha-m12/twiggy-genie"`. |
| No secrets in repo or history | **Pass** | Scan of all 12 reachable commits plus one unreachable earlier commit and its blobs; 57 distinct paths ever tracked; 0 matches across 12 secret pattern groups; `.env` and `*.db*` never tracked and git-ignored. Details below. |
| Live links work in incognito | **Pass** | Fresh headless Chrome with `--incognito` and an empty user-data directory rendered `https://twiggy-genie-vmls.onrender.com/` (landing page screenshot checked). Cookie-free live checks all passed after cold-start wake. Details below. |
| README.md has diagram, data model, trade-offs | **Pass** | `README.md`: **Architecture diagram** (embedded `docs/architecture.svg`, links to `docs/architecture.html`, `docs/architecture.archify.json`, `ARCHITECTURE.md`), **Data model** (Mermaid ER diagram + catalogue/SQLite/in-memory table), **Trade-offs** (table + link to ARCHITECTURE § 10). |
| ARCHITECTURE.md has diagram, data model, trade-offs | **Pass** | `ARCHITECTURE.md`: **Architecture diagram** section at top; **§ 3 Data model** (catalogue, SQLite schema, in-memory state); **§ 10 Trade-offs and alternatives**. |
| Required endpoints and tool names kept exactly | **Pass** | Live `POST /api/eval/token` → 200; live `POST /mcp` `tools/list` → exactly, in order: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. `POST /api/chat`, `POST /api/chat/stream`, `POST /api/login`, `POST /api/demo-login`, `POST /api/signup` unchanged. |

## 1. Repository and history scan

Tool: a Node script scanning every commit with `git rev-list --all`, every path in every commit tree, all blob text, and any dangling commits/blobs reported by `git fsck`.

- `commits scanned: 12`
- `distinct paths in history: 57`
- `suspicious paths ever tracked: NONE` — no `.env`, private keys, certificates, SQLite files or backups were ever committed.
- Pattern groups, all **0 matches**: private key blocks, Groq keys, OpenAI keys, Anthropic keys, Google API keys, GitHub tokens, Slack tokens, AWS access keys, JWTs, literal bearer tokens, database URLs with passwords, secret env assignments.
- The only key-like assignment in committed env/CI files is `LLM_API_KEY=` (empty) in `.env.example`, in every commit where that file appears.
- Working tree tracked files: no secret pattern matches. Local `.env` is ignored and untracked; it contains placeholders only (`LLM_API_KEY` and `LLM_MODEL` empty). `twiggy.db` is ignored and untracked.
- Unreachable commit `4974114` and 3 associated blobs were also scanned: no matches.

Public repo metadata (GitHub API, 27 Dec 2026): `private:false`, `visibility:"public"`, `default_branch:"main"`, `pushed_at:"2026-12-27T07:41:42Z"` (the `af8d1cc` docs commit before this local work), size 604 KB.

## 2. Live checks (cookie-free + incognito)

Target: `https://twiggy-genie-vmls.onrender.com` (live build `af8d1cc`). Render free instances sleep; the first `/health` returned 502 while waking, then the landing page loaded in ~17 s and all checks below passed on a fresh rerun.

| Check | Result |
|---|---|
| `GET /health` | 200 — `{ ok: true, status: "healthy", version: "2.0.0", catalog: { restaurants: 120, dishes: 3000, cities: 6 }, sim_speed: 60 }` |
| `GET /api/config` | 200 — public values only; no demo block, no credentials (checked response text) |
| `GET /`, `/app.js`, `/styles.css` | 200 |
| `/password-ui.js`, `/mcp-setup.js` | 404 on the live `af8d1cc` build — expected: live still serves the pre-split `app.js`; these files exist only after `02ab668` is pushed |
| `GET` and `POST /mcp` without bearer | 401 JSON-RPC `-32001` |
| `GET` and `DELETE /mcp` with a valid bearer | 405 (stateless MCP accepts POST only) |
| `POST /api/eval/token` | 200 — new isolated user + 64-hex token |
| `POST /api/login` with `demo@twiggy.test` / `demo12345` | 200 |
| `POST /api/demo-login` | 200 — no credentials required |
| MCP `initialize` | 200 — protocol `2025-06-18` |
| MCP `tools/list` | 200 — exactly the 8 contracted names, no additions or renames |
| MCP `tools/call search_restaurants` | 200 — `isError:false`, 3 results for the test query, no `description` field |
| `POST /api/chat` | 200 — rules mode, reply fits the profile (veg, peanut-free, ₹500); 0 tokens, `$0` |
| `POST /api/signup` with 13-char password / no-symbol password | 400 — exact message: `Use 8 to 12 characters with at least one uppercase letter, one lowercase letter, one number and one symbol (like ! @ #).` |

**Incognito load.** Headless Chrome (`--headless=new --incognito`) with a new empty `--user-data-dir` loaded the live URL and saved a screenshot; the rendered landing page showed the header Sign in / Try the demo kitchen, hero, and Create an account sections. No cookies, session or prior profile were used. This was an incognito render check, not a human visual review of the Archify diagram.

## 3. Local checks

| Check | Result |
|---|---|
| `npm test` | 71 / 71 tests pass (`guardrails.test.ts`, `api.test.ts`, `groups.test.ts`, `llm.test.ts`, `mcp.test.ts`) |
| `npm run typecheck` | clean (`tsc --noEmit`, no output) |
| `node --check public/app.js public/password-ui.js public/mcp-setup.js` | clean |
| Static DOM-id check on browser scripts vs `public/index.html` | clean (only known expected optional/generated ids warned) |
| `git diff -- eval-results.json eval-results.md` | empty — committed live eval files unchanged |
| 40-intent evaluation on split code | 40/40, 0 constraint violations, 1.6 average tool calls, 10 ms, $0 (local rules mode, 27 Dec 2026) |
| Held-out 120-sentence evaluation | first run 98/120 (81.7%); checker-fixed rerun 103/120 (85.8%); 0 constraint violations, 1.81 avg tool calls, 12 ms, $0; all 17 failures listed in `eval-holdout-results.md` |

## 4. Architecture diagram checks

Generated with Archify from repository revision `02ab6688874f32efb353dfbe1d5573bb987c4f1b`; 70 repository references verified against that commit; 14 components, 19 relationships.

- `finalize` status: `pass` (validate, deliver, check and browser-check all pass; 0 diagnostics).
- Browser-check evidence: 4 viewports × light theme plus 2 dark-theme states, 0 console/browser diagnostics, no overflow, readability thresholds met.
- `visualReview: "not-requested"` — these are automated checks only; no human designer reviewed the diagram.
- Outputs: `docs/architecture.html` (1.28 MB standalone interactive), `docs/architecture.svg` (315,730 bytes, embedded in README and ARCHITECTURE), `docs/architecture.archify.json` (16,886 bytes source IR). Working receipts remain untracked under `.archify/`.
- **Caveat:** the diagram is pinned to `02ab668`, which is local and not yet on GitHub. Source links inside the interactive HTML that point to GitHub resolve for that commit only after `main` is pushed. The embedded SVG and the interactive HTML itself work from the local files today.

## 5. Live versus local

- **Live (`af8d1cc`):** app, REST/MCP contract, demo login, password policy, guided MCP setup and usability pass. 70 tests at that commit. Does not include the holdout set/mode, module split or this documentation/diagram.
- **Local `main`:** `3991f4d` (holdout dataset + eval mode + both published runs), `02ab668` (module split, 71 tests) and the documentation/diagram commit. Not pushed.
- **Push effect:** `render.yaml` has `autoDeploy: true`; pushing `main` redeploys Render automatically. No push is made until the owner explicitly confirms.
- **Not claimed:** live LLM accuracy/latency/cost (no API key, Stage 4 blocked); five real users (Stage 5 not started); real third-party Claude/Cursor/ChatGPT apps, real payments/delivery, or a physical phone.
