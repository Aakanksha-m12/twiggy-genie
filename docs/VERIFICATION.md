# Verification and submission checklist

Checked on **27 December 2026 (IST)**. The owner confirmed pushing `main`; commits `3991f4d`, `02ab668` and `8e7950b` were pushed to public `main` (a documentation-only sync commit follows), Render redeployed, and live runtime code is `8e7950b`.

## Submission checklist

| Requirement | Result | Evidence |
|---|---|---|
| Repository is public and created | **Pass** | GitHub API after the push returned `private: false`, `visibility: "public"`, `default_branch: "main"`, `html_url: "https://github.com/Aakanksha-m12/twiggy-genie"`. Raw `main` files `README.md`, `ARCHITECTURE.md` and `docs/architecture.svg` returned 200. |
| No secrets in repo or history | **Pass** | Scan of all 14 reachable commits (through the docs-sync commit) plus one unreachable earlier commit and its blobs; 64 distinct paths in reachable history; 0 matches across 12 secret pattern groups; `.env` and `*.db*` never tracked and git-ignored. Details below. |
| Live links work in incognito | **Pass** | Fresh headless Chrome (`--incognito`, empty user-data directory) rendered `https://twiggy-genie-vmls.onrender.com/` with zero cookies, then clicked **Try the demo kitchen**, signed in and got a reply to `hi`. The same incognito setup loaded the GitHub README, whose architecture SVG and Mermaid data-model viewer both rendered. Post-deploy cookie-free live checks all passed. Details below. |
| README.md has diagram, data model, trade-offs | **Pass** | `README.md`: **Architecture diagram** (embedded `docs/architecture.svg`, links to `docs/architecture.html`, `docs/architecture.archify.json`, `ARCHITECTURE.md`), **Data model** (Mermaid ER diagram + catalogue/SQLite/in-memory table), **Trade-offs** (table + link to ARCHITECTURE § 10). On GitHub in incognito, the architecture image loaded at 1411 x 1579 and the Mermaid ER diagram rendered in its viewer. |
| ARCHITECTURE.md has diagram, data model, trade-offs | **Pass** | `ARCHITECTURE.md`: **Architecture diagram** section at top (same SVG + interactive/source links); **§ 3 Data model** (catalogue, SQLite schema, in-memory state); **§ 10 Trade-offs and alternatives**. |
| Required endpoints and tool names kept exactly | **Pass** | Live `POST /api/eval/token` → 200; live `POST /mcp` `tools/list` → exactly, in order: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. `POST /api/chat`, `POST /api/chat/stream`, `POST /api/login`, `POST /api/demo-login`, `POST /api/signup` unchanged. |

## 1. Repository and history scan

Tool: a Node script scanning every commit with `git rev-list --all`, every path in every commit tree, all blob text, and any dangling commits/blobs reported by `git fsck`.

- `commits scanned: 14`
- `distinct paths in history: 64`
- `suspicious paths ever tracked: NONE` — no `.env`, private keys, certificates, SQLite files or backups were ever committed.
- Pattern groups, all **0 matches**: private key blocks, Groq keys, OpenAI keys, Anthropic keys, Google API keys, GitHub tokens, Slack tokens, AWS access keys, JWTs, literal bearer tokens, database URLs with passwords, secret env assignments. The env-assignment pattern requires a credential-shaped value of 16+ characters. Looser patterns only flagged Markdown prose mentioning the empty `LLM_API_KEY=` placeholder and the dummy test fixture below; neither is a secret.
- The only key-like line in committed env/CI files is `LLM_API_KEY=` (empty) in `.env.example`, in every commit where that file appears.
- The only non-empty key assignment in tracked code is a test fixture in `test/llm.test.ts`: `process.env.LLM_API_KEY = "test-key"`, which enables the local mock OpenAI-compatible HTTP server. It is a placeholder string, not a credential, and grants access to nothing.
- Working tree tracked files: no secret pattern matches. Local `.env` is ignored and untracked; it contains placeholders only (`LLM_API_KEY` and `LLM_MODEL` empty). `twiggy.db` is ignored and untracked.
- Unreachable commit `4974114` and 3 associated blobs were also scanned: no matches.

GitHub metadata (27 Dec 2026, after the push): `private: false`, `visibility: "public"`, `default_branch: "main"`, `html_url: "https://github.com/Aakanksha-m12/twiggy-genie"`. `main` reached `8e7950b` with the holdout set, module split, README/ARCHITECTURE rewrite, docs and Archify diagram; the documentation-sync commit only updates stale "not pushed yet" wording in existing Markdown files and adds no secrets or runtime code.

## 2. Live checks (cookie-free + incognito)

Target: `https://twiggy-genie-vmls.onrender.com`, rebuilt from `main` (runtime code `8e7950b`). Render free instances sleep when idle; before the push the first `/health` returned 502 while waking and the landing page loaded in ~17 s. After the push, Render redeployed and the post-deploy check ran against the fresh build (`uptime_seconds: 484` at check time).

| Check | Result |
|---|---|
| `GET /health` | 200 — `{ ok: true, status: "healthy", version: "2.0.0", catalog: { restaurants: 120, dishes: 3000, cities: 6 }, sim_speed: 60 }` |
| `GET /api/config` | 200 — public values only; no demo block, no credentials (checked response text) |
| `GET /`, `/app.js`, `/styles.css` | 200 |
| `/password-ui.js`, `/mcp-setup.js` | 200 — live build now serves the split helper scripts; `GET /` lists script tags `/password-ui.js`, `/mcp-setup.js`, `/app.js` |
| `GET` and `POST /mcp` without bearer | 401 JSON-RPC `-32001` |
| `GET` and `DELETE /mcp` with a valid bearer | 405 (stateless MCP accepts POST only) |
| `POST /api/eval/token` | 200 — new isolated user + 64-hex token (Mumbai, veg, peanut allergy, ₹500 defaults) |
| `POST /api/login` with `demo@twiggy.test` / `demo12345` | 200 |
| `POST /api/demo-login` | 200 — no credentials required |
| MCP `initialize` | 200 — protocol `2025-06-18` |
| MCP `tools/list` | 200 — exactly the 8 contracted names, in order, no additions or renames |
| MCP `tools/call search_restaurants` | 200 — `isError: false`, 3 results for the test query, no `description` field |
| `POST /api/chat` | 200 — rules mode, reply fits the profile (veg, peanut-free, ₹500); 0 tokens, `$0` |
| `POST /api/signup` with 13-char password / no-symbol password | 400 — exact message: `Use 8 to 12 characters with at least one uppercase letter, one lowercase letter, one number and one symbol (like ! @ #).` |

**Incognito load and demo flow (post-deploy).** Headless Chrome (`--headless=new --incognito`) with a new empty `--user-data-dir` loaded the live URL with zero cookies. The page title was `Twiggy Genie — order food from any AI assistant`, scripts `/password-ui.js`, `/mcp-setup.js` and `/app.js` loaded, and both `window.TwiggyPassword` and `window.TwiggyMcpSetup` were present. Clicking **Try the demo kitchen** hid the landing page, showed the app and composer (signed in as Demo), and submitting `hi` returned: "Hi Demo! It's lunch time in Mumbai. I'll keep to your veg diet, no peanut, ₹500 budget and check everything in code before ordering." Screenshot checked (`live-incognito-after-push.png`). This is an incognito render/flow check, not a human visual review of the Archify diagram.

**GitHub README in incognito.** The public repo page loaded in the same incognito setup. The architecture image resolved to `https://github.com/Aakanksha-m12/twiggy-genie/raw/main/docs/architecture.svg` and reported natural size 1411 x 1579, complete. README headings included **Architecture diagram**, **Data model**, **Trade-offs**, **Try it in two minutes**, **Contract: endpoints and tool names**, **Status and roadmap** and the rest. The Mermaid ER diagram rendered inside GitHub's viewer iframe (838 x 226, `is-render-ready`); screenshot checked. Raw GitHub fetches returned 200 for `docs/architecture.svg` (`image/svg+xml`) and `docs/architecture.html`; the source JSON is in the repo `docs/` folder.

## 3. Local checks

| Check | Result |
|---|---|
| `npm test` | 71 / 71 tests pass (`guardrails.test.ts`, `api.test.ts`, `groups.test.ts`, `llm.test.ts`, `mcp.test.ts`) |
| `npm run typecheck` | clean (`tsc --noEmit`, no output) |
| `node --check public/app.js public/password-ui.js public/mcp-setup.js` | clean |
| Static DOM-id check on browser scripts vs `public/index.html` | clean (only known expected optional/generated ids warned) |
| `git diff -- eval-results.json eval-results.md` | empty — committed live eval files unchanged |
| Relative links and heading anchors in README, ARCHITECTURE and docs | 0 errors |
| 40-intent evaluation on split code | 40/40, 0 constraint violations, 1.6 average tool calls, 10 ms, $0 (local rules mode, 27 Dec 2026) |
| Held-out 120-sentence evaluation | first run 98/120 (81.7%); checker-fixed rerun 103/120 (85.8%); 0 constraint violations, 1.81 avg tool calls, 12 ms, $0; all 17 failures listed in `eval-holdout-results.md` |

## 4. Architecture diagram checks

Generated with Archify from repository revision `02ab6688874f32efb353dfbe1d5573bb987c4f1b`; 70 repository references verified against that commit; 14 components, 19 relationships.

- `finalize` status: `pass` (validate, deliver, check and browser-check all pass; 0 diagnostics).
- Browser-check evidence: 4 viewports x light theme plus 2 dark-theme states, 0 console/browser diagnostics, no overflow, readability thresholds met.
- `visualReview: "not-requested"` — these are automated checks only; no human designer reviewed the diagram.
- Outputs: `docs/architecture.html` (1.28 MB standalone interactive), `docs/architecture.svg` (315,730 bytes, embedded in README and ARCHITECTURE), `docs/architecture.archify.json` (16,886 bytes source IR). Working receipts remain untracked under `.archify/` (git-ignored).
- The diagram is pinned to `02ab668`, which is now pushed to GitHub, so the source links inside the interactive HTML resolve. On GitHub the README embeds the SVG directly.
- The `docs/architecture.svg` and `docs/architecture.html` files were verified byte-identical to the Archify outputs copied from `.archify/architecture-twiggy-genie-20261227-134500/` before commit.

## 5. Deployment state

- **Live runtime (`8e7950b`):** app, REST/MCP contract, demo login, password policy, guided MCP setup, usability pass, frozen holdout set + eval mode with both published runs, module split (`catalog.ts` + `db.ts`, `password-ui.js` + `mcp-setup.js`), 71 tests, README/ARCHITECTURE rewrite, docs and the architecture diagram. Live serves `/password-ui.js` and `/mcp-setup.js` (both 200).
- **Public `main`:** all of the above pushed, plus the documentation-only sync commit that updates the verification wording. No runtime code changed by the sync commit.
- **Push/redeploy:** `render.yaml` has `autoDeploy: true`; Render redeployed after the owner-confirmed push and post-deploy checks passed.
- **Not claimed:** live LLM accuracy/latency/cost (no API key, Stage 4 blocked); five real users ordering without help (Stage 5 not started); real third-party Claude/Cursor/ChatGPT apps, real payments/delivery, or a physical phone; human visual review of the Archify diagram; any demo video (not required and none was produced).
