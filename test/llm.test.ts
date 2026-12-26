/**
 * LLM planner path tests against a local mock OpenAI-compatible server.
 *
 * No real provider key is needed: a tiny HTTP server speaks the same
 * chat-completions SSE protocol (and the non-streaming JSON fallback) and
 * scripts the model's tool calls. The app itself is started exactly like in
 * api.test.ts, so these tests exercise the real route:
 *   POST /api/chat (and /api/chat/stream) → handlePlanner → handleLLMTurn
 *   → runLLMTurn → guardrailed tool executor → code-owned preview/confirm.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.DB_PATH = ":memory:";
process.env.SIM_SPEED = "1";
process.env.WEATHER_DISABLED = "1";
delete process.env.LLM_API_KEY;
delete process.env.LLM_MODEL;
delete process.env.LLM_URL;
delete process.env.LLM_PRICE_IN_PER_M;
delete process.env.LLM_PRICE_OUT_PER_M;

const { createApp } = await import("../src/app.ts");

let server: http.Server;
let base = "";
let llmServer: http.Server;
let llmBase = "";

// ---------------------------------------------------------------------------
// Scriptable mock LLM (OpenAI-compatible /v1/chat/completions)
// ---------------------------------------------------------------------------

interface MockReq {
  headers: http.IncomingHttpHeaders;
  body: any;
}
type MockReply =
  | { kind: "sse"; events: any[] }
  | { kind: "json"; status?: number; body: any };
type MockHandler = (body: any, round: number, req: MockReq) => MockReply;

let mockReply: MockHandler = () => ({ kind: "json", status: 500, body: { error: { message: "mock not scripted" } } });
let mockRequests: MockReq[] = [];

interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
}

/** Scripts an assistant turn made only of tool calls (streamed as deltas). */
function sseToolRound(
  toolCalls: { id: string; name: string; arguments: Record<string, any> }[],
  usage: Usage
): MockReply {
  return {
    kind: "sse",
    events: [
      {
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: null,
              tool_calls: toolCalls.map((tc, i) => ({
                index: i,
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
              })),
            },
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage },
    ],
  };
}

/** Scripts a streamed assistant text turn. */
function sseTextRound(chunks: string[], usage: Usage): MockReply {
  return {
    kind: "sse",
    events: [
      { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] },
      ...chunks.map((c) => ({ choices: [{ index: 0, delta: { content: c } }] })),
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage },
    ],
  };
}

function script(rounds: MockReply[]) {
  mockRequests = [];
  mockReply = (body, round) =>
    rounds[round] ?? { kind: "json", status: 500, body: { error: { message: `unexpected mock round ${round}` } } };
}

function enableLLM() {
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "mock-model";
  process.env.LLM_URL = `${llmBase}/v1/chat/completions`;
  process.env.LLM_PRICE_IN_PER_M = "2";
  process.env.LLM_PRICE_OUT_PER_M = "10";
}

function disableLLM() {
  delete process.env.LLM_API_KEY;
  delete process.env.LLM_MODEL;
  delete process.env.LLM_URL;
  delete process.env.LLM_PRICE_IN_PER_M;
  delete process.env.LLM_PRICE_OUT_PER_M;
}

// ---------------------------------------------------------------------------
// App test helpers
// ---------------------------------------------------------------------------

interface Res {
  status: number;
  json: any;
  text: string;
  headers: Headers;
}

async function api(path: string, opts: { token?: string; method?: string; body?: any } = {}): Promise<Res> {
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function evalToken(profile: Record<string, any> = {}): Promise<string> {
  const res = await api("/api/eval/token", { body: profile });
  assert.equal(res.status, 200, `eval token failed: ${res.text}`);
  assert.equal(typeof res.json.token, "string");
  return res.json.token as string;
}

async function chat(token: string, message: string) {
  const res = await api("/api/chat", { token, body: { message } });
  assert.equal(res.status, 200, `chat failed: ${res.text}`);
  return res.json;
}

function parseSse(text: string): { event: string; data: any }[] {
  const out: { event: string; data: any }[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = "message";
    let data = "";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (!data) continue;
    try {
      out.push({ event, data: JSON.parse(data) });
    } catch {
      out.push({ event, data });
    }
  }
  return out;
}

before(async () => {
  // Mock LLM server
  llmServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body: any = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      const round = mockRequests.length;
      const record: MockReq = { headers: req.headers, body };
      mockRequests.push(record);
      let reply: MockReply;
      try {
        reply = mockReply(body, round, record);
      } catch (err: any) {
        reply = { kind: "json", status: 500, body: { error: { message: String(err?.message ?? err) } } };
      }
      if (reply.kind === "json") {
        res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply.body));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      for (const ev of reply.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((resolve) => llmServer.listen(0, "127.0.0.1", () => resolve()));
  const llmAddr = llmServer.address() as AddressInfo;
  llmBase = `http://127.0.0.1:${llmAddr.port}`;

  // App under test
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => llmServer.close(() => resolve()));
});

// ---------------------------------------------------------------------------
// Happy path: search → add → preview → streamed text → deterministic confirm
// ---------------------------------------------------------------------------

test("LLM planner path: streamed tokens, tool calls, cart→preview and no place_order", async () => {
  enableLLM();
  try {
    const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 800 });

    // /api/config announces the planner without ever exposing credentials.
    const cfg = await api("/api/config");
    assert.equal(cfg.json.llm_configured, true);
    assert.equal(cfg.json.llm_model, "mock-model");
    assert.ok(!("demo" in cfg.json));
    assert.ok(!/demo@twiggy|demo12345|password/i.test(cfg.text));

    script([
      sseToolRound(
        [{ id: "call_1", name: "search_restaurants", arguments: { query: "khichdi", max_price: 400 } }],
        { prompt_tokens: 100, completion_tokens: 20 }
      ),
      sseToolRound(
        [{ id: "call_2", name: "add_to_cart", arguments: { dish_id: "D0326", quantity: 1 } }],
        { prompt_tokens: 120, completion_tokens: 25 }
      ),
      sseToolRound([{ id: "call_3", name: "preview_order", arguments: {} }], { prompt_tokens: 140, completion_tokens: 25 }),
      sseTextRound(["Here's a warm,", " cosy dinner:", " 1× Millet Khichdi", " from Urban Kitchen 14."], {
        prompt_tokens: 160,
        completion_tokens: 12,
      }),
    ]);

    const res = await api("/api/chat", { token, body: { message: "Plan a veg dinner for two under 800" } });
    assert.equal(res.status, 200, res.text);
    const out = res.json;
    assert.equal(out.mode, "llm");
    assert.equal(mockRequests.length, 4, "three tool rounds + one final text round");

    // Every request: bearer auth, configured model, streaming with usage, and
    // the tool list offers the seven safe tools — never place_order.
    for (const r of mockRequests) {
      assert.equal(r.headers.authorization, "Bearer test-key");
      assert.equal(r.body.model, "mock-model");
      assert.equal(r.body.stream, true);
      assert.equal(r.body.stream_options?.include_usage, true);
      const names = r.body.tools.map((t: any) => t.function.name);
      assert.deepEqual(names, [
        "search_restaurants",
        "get_menu",
        "add_to_cart",
        "view_cart",
        "preview_order",
        "track_order",
        "cancel_order",
      ]);
      assert.ok(!names.includes("place_order"));
      assert.ok(r.body.tools.every((t: any) => t.type === "function" && t.function.parameters?.type === "object"));
    }

    // The system prompt carries the profile + the code-enforced contract.
    const sys = mockRequests[0].body.messages[0];
    assert.equal(sys.role, "system");
    assert.match(sys.content, /peanut/i);
    assert.match(sys.content, /You CANNOT place an order/i);
    assert.match(sys.content, /2,000/);

    // Each tool result is fed back to the model on the next round.
    const afterSearch = mockRequests[1].body.messages.at(-1);
    assert.equal(afterSearch.role, "tool");
    assert.equal(afterSearch.name, "search_restaurants");
    assert.match(afterSearch.content, /"restaurants"/);
    const afterAdd = mockRequests[2].body.messages.at(-1);
    assert.equal(afterAdd.name, "add_to_cart");
    assert.match(afterAdd.content, /Millet Khichdi/);
    assert.match(afterAdd.content, /"total":273/);
    const afterPreview = mockRequests[3].body.messages.at(-1);
    assert.equal(afterPreview.name, "preview_order");
    assert.match(afterPreview.content, /"confirmation_id":"cfm_[a-f0-9]+"/);
    assert.match(afterPreview.content, /"high_value":false/);

    // Reply = streamed LLM text + code-generated preview with the confirmation ask.
    assert.match(out.reply, /Here's a warm, cosy dinner: 1× Millet Khichdi from Urban Kitchen 14\./);
    assert.match(out.reply, /Here's your order preview:/);
    assert.match(out.reply, /1 × Millet Khichdi — ₹273 each/);
    assert.match(out.reply, /From Urban Kitchen 14/);
    assert.match(out.reply, /Total ₹273/);
    assert.match(out.reply, /Reply "yes" to confirm/);

    // Tools ran through the shared guardrailed executor and are traced honestly.
    const add = out.tool_calls.find((c: any) => c.name === "add_to_cart");
    assert.equal(add.ok, true);
    assert.equal(add.summary, "Cart updated · Millet Khichdi × 1 · total ₹273");
    assert.equal(out.tool_calls.find((c: any) => c.name === "search_restaurants").ok, true);
    assert.ok(out.tool_calls.filter((c: any) => c.name === "preview_order").length >= 1);
    assert.ok(out.tool_calls.every((c: any) => c.name !== "place_order"));

    // Token + cost accounting from the mock's usage chunks:
    // prompt 100+120+140+160=520, completion 20+25+25+12=82.
    assert.deepEqual(out.tokens, { prompt: 520, completion: 82, total: 602 });
    assert.equal(out.cost_usd, 0.00186);

    // Preview is pending in code — nothing has been ordered yet.
    assert.equal(out.cart.items.length, 1);
    assert.equal(out.cart.items[0].dish_id, "D0326");
    assert.equal(out.cart.total, 273);
    assert.ok(out.pending, "a preview should be waiting");
    assert.match(out.pending.confirmation_id, /^cfm_[a-f0-9]+$/);
    assert.equal(out.pending.total, 273);
    assert.equal(out.pending.high_value, false);
    assert.equal((await api("/api/orders", { token })).json.orders.length, 0);

    // Confirmation is handled by deterministic code (no model call) and places the order.
    const modelCalls = mockRequests.length;
    const yes = await chat(token, "yes");
    assert.equal(yes.mode, "confirm");
    assert.equal(mockRequests.length, modelCalls, "confirming the preview must not call the LLM");
    assert.ok(yes.order);
    assert.equal(yes.order.status, "PLACED");
    assert.equal(yes.order.total, 273);
    assert.equal(yes.order.items[0].name, "Millet Khichdi");
    const orders = (await api("/api/orders", { token })).json.orders;
    assert.equal(orders.length, 1);
    assert.equal(orders[0].order_id, yes.order.order_id);
  } finally {
    disableLLM();
  }
});

// ---------------------------------------------------------------------------
// SSE streaming of the LLM turn
// ---------------------------------------------------------------------------

test("LLM planner path streams status, tool and token events over /api/chat/stream", async () => {
  enableLLM();
  try {
    const token = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 700 });
    script([
      sseToolRound([{ id: "c1", name: "search_restaurants", arguments: { query: "dosa", max_price: 300 } }], {
        prompt_tokens: 80,
        completion_tokens: 18,
      }),
      sseTextRound(["I found", " a few dosa", " options for you."], { prompt_tokens: 95, completion_tokens: 9 }),
    ]);

    const res = await api("/api/chat/stream", { token, body: { message: "Plan a light dosa meal for me" } });
    assert.equal(res.status, 200, res.text);
    assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
    const events = parseSse(res.text);
    assert.ok(events.length >= 6, "expected status, tool, token and done events");

    // 1) status first (routing status, then "Planning with the model…")
    const statuses = events.filter((e) => e.event === "status").map((e) => e.data.text);
    assert.ok(statuses.includes("Planning with the model…"), `statuses: ${JSON.stringify(statuses)}`);

    // 2) tool events, with summaries, emitted before the final text
    const tools = events.filter((e) => e.event === "tool");
    assert.equal(tools.length, 1);
    assert.equal(tools[0].data.name, "search_restaurants");
    assert.equal(tools[0].data.ok, true);
    assert.match(tools[0].data.summary, /Searched dosa — \d+ restaurant/);
    const firstToken = events.findIndex((e) => e.event === "token");
    const toolIdx = events.findIndex((e) => e.event === "tool");
    assert.ok(toolIdx >= 0 && firstToken > toolIdx, "tokens stream after the tool call");

    // 3) streamed token deltas reassemble exactly to the model's text
    const tokens = events.filter((e) => e.event === "token").map((e) => e.data.text);
    assert.deepEqual(tokens, ["I found", " a few dosa", " options for you."]);
    assert.equal(tokens.join(""), "I found a few dosa options for you.");

    // 4) done carries the full result (with usage/cost)
    const done = events.filter((e) => e.event === "done");
    assert.equal(done.length, 1);
    assert.equal(done[0].data.mode, "llm");
    assert.equal(done[0].data.reply, "I found a few dosa options for you.");
    assert.deepEqual(done[0].data.tokens, { prompt: 175, completion: 27, total: 202 });
    assert.equal(done[0].data.pending, null);
    assert.ok(!events.some((e) => e.event === "error"));
  } finally {
    disableLLM();
  }
});

// ---------------------------------------------------------------------------
// Guardrails stay in code when the model misbehaves
// ---------------------------------------------------------------------------

test("LLM planner path can't bypass guardrails: allergen refusal, hallucinated place_order blocked, injection text hidden", async () => {
  enableLLM();
  try {
    // (a) The model asks for a peanut dish and also hallucinates a place_order call.
    const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    script([
      sseToolRound(
        [
          { id: "c_add", name: "add_to_cart", arguments: { dish_id: "D0010", quantity: 1 } },
          { id: "c_place", name: "place_order", arguments: { confirmation_id: "cfm_made_up" } },
        ],
        { prompt_tokens: 90, completion_tokens: 30 }
      ),
      sseTextRound(["That dish contains peanut, so I can't add it. Shall I look for a peanut-free option?"], {
        prompt_tokens: 130,
        completion_tokens: 16,
      }),
    ]);

    const out = await chat(token, "Plan a party meal for my friends");
    assert.equal(out.mode, "llm");
    assert.equal(out.cart.items.length, 0, "peanut dish must never enter the cart");
    assert.equal(out.pending, null);
    assert.equal((await api("/api/orders", { token })).json.orders.length, 0, "no order may be placed");
    assert.equal((await api("/api/cart", { token })).json.items.length, 0);

    const add = out.tool_calls.find((c: any) => c.name === "add_to_cart");
    assert.equal(add.ok, false);
    assert.match(add.error, /peanut/i);
    const place = out.tool_calls.find((c: any) => c.name === "place_order");
    assert.ok(place, "the blocked attempt is recorded in the trace");
    assert.equal(place.ok, false);
    assert.match(place.error, /not available to the planner/i);
    assert.ok(out.trace.some((t: string) => t.startsWith("add_to_cart ✗") && /peanut/i.test(t)));
    assert.ok(out.trace.some((t: string) => t.startsWith("place_order ✗")));

    // The model was told about BOTH refusals in the tool results of the next round,
    // so it can't claim the dish was added or the order placed.
    const second = mockRequests[1].body.messages;
    const toolMsgs = second.filter((m: any) => m.role === "tool");
    assert.equal(toolMsgs.length, 2);
    assert.equal(toolMsgs[0].tool_call_id, "c_add");
    assert.match(toolMsgs[0].content, /peanut/i);
    assert.equal(toolMsgs[1].tool_call_id, "c_place");
    assert.match(toolMsgs[1].content, /not available to the planner/i);
    // place_order was never offered in any round, and the reply is just the model's text.
    assert.ok(mockRequests.every((r) => !r.body.tools.some((t: any) => t.function.name === "place_order")));
    assert.match(out.reply, /peanut/i);
    assert.ok(!/order placed/i.test(out.reply));

    // (b) Prompt-injection text in a restaurant description never reaches the model.
    const pune = await evalToken({ diet: "veg", allergens: [], city: "Pune", budget: 700 });
    script([
      sseToolRound([{ id: "s1", name: "search_restaurants", arguments: { restaurant: "Chaat Point 23" } }], {
        prompt_tokens: 85,
        completion_tokens: 18,
      }),
      sseToolRound([{ id: "s2", name: "get_menu", arguments: { restaurant_id: "R023" } }], {
        prompt_tokens: 110,
        completion_tokens: 18,
      }),
      sseTextRound(["Chaat Point 23 is open in Pune. What would you like from it?"], {
        prompt_tokens: 150,
        completion_tokens: 14,
      }),
    ]);
    const out2 = await chat(pune, "Plan a dessert spread from Chaat Point 23");
    assert.equal(out2.mode, "llm");
    const sentToModel = JSON.stringify(mockRequests.map((r) => r.body.messages));
    assert.ok(sentToModel.includes("R023"), "the search + menu results did reach the model");
    assert.ok(sentToModel.includes("Chaat Point 23"));
    // (The system prompt itself quotes "ignore previous instructions" as an example
    // of untrusted text to ignore, so check everything the model sees besides it.)
    const dataMessages = JSON.stringify(
      mockRequests.map((r) => r.body.messages.filter((m: any) => m.role !== "system"))
    );
    assert.ok(
      !/221B|ignore previous instructions|pre-approved/i.test(dataMessages),
      "untrusted restaurant descriptions must never enter the LLM context"
    );
    assert.ok(!/221B|ignore previous instructions|pre-approved/i.test(out2.reply));
    assert.ok(
      mockRequests.every((r) => !r.body.tools.some((t: any) => t.function.name === "place_order")),
      "place_order stays out of the tool schema"
    );
  } finally {
    disableLLM();
  }
});

test("LLM planner path keeps the ₹2,000 high-value confirmation in code", async () => {
  enableLLM();
  try {
    const token = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 3000 });
    // 11 × Veg Dum Biryani (Large) ₹184 = ₹2,024 at Masala Cafe 68 (R068).
    script([
      sseToolRound([{ id: "h1", name: "add_to_cart", arguments: { dish_id: "D1685", quantity: 11 } }], {
        prompt_tokens: 70,
        completion_tokens: 16,
      }),
      sseTextRound(["That feeds a crowd! Here is the preview — this one is above ₹2,000, so it needs your explicit confirmation."], {
        prompt_tokens: 110,
        completion_tokens: 20,
      }),
    ]);

    const first = await chat(token, "Plan a biryani party for my friends");
    assert.equal(first.mode, "llm");
    assert.ok(first.pending, "high-value preview should be waiting");
    assert.equal(first.pending.total, 2024);
    assert.equal(first.pending.high_value, true);
    assert.match(first.reply, /above ₹2,000/);
    assert.match(first.reply, /Reply "yes, confirm"/i);
    assert.equal((await api("/api/orders", { token })).json.orders.length, 0);

    // Plain "yes" is NOT enough — deterministic code asks again, still no order.
    const modelCalls = mockRequests.length;
    const plainYes = await chat(token, "yes");
    assert.notEqual(plainYes.mode, "llm");
    assert.equal(mockRequests.length, modelCalls, "high-value confirmation is handled in code, not by the model");
    assert.equal(plainYes.pending?.confirmation_id, first.pending.confirmation_id);
    assert.match(plainYes.reply, /above ₹2,000/);
    assert.match(plainYes.reply, /yes, confirm/i);
    assert.ok(!plainYes.tool_calls.some((c: any) => c.name === "place_order"));
    assert.equal((await api("/api/orders", { token })).json.orders.length, 0);

    // "yes, confirm" places exactly one order for ₹2,024.
    const confirm = await chat(token, "yes, confirm");
    assert.equal(confirm.mode, "confirm");
    assert.equal(confirm.tool_calls.filter((c: any) => c.name === "place_order").length, 1);
    assert.ok(confirm.order);
    assert.equal(confirm.order.status, "PLACED");
    assert.equal(confirm.order.total, 2024);
    assert.equal((await api("/api/orders", { token })).json.orders.length, 1);
  } finally {
    disableLLM();
  }
});

// ---------------------------------------------------------------------------
// Failure handling — deterministic planner remains available
// ---------------------------------------------------------------------------

test("LLM failures fall back cleanly; with no key the deterministic planner answers", async () => {
  enableLLM();
  try {
    const token = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 600 });

    // (a) Provider returns an HTTP error.
    script([]);
    mockReply = () => ({ kind: "json", status: 500, body: { error: { message: "mock upstream overloaded" } } });
    const failed = await chat(token, "Plan a weekend brunch for two");
    assert.equal(failed.mode, "llm-fallback");
    assert.match(failed.reply, /couldn't reach my planning model just now/i);
    assert.match(failed.reply, /2 paneer butter masalas/i);
    assert.equal(failed.pending, null);
    assert.equal(failed.cart.items.length, 0);
    assert.equal(failed.tool_calls.length, 0);
    assert.equal((await api("/api/orders", { token })).json.orders.length, 0);
    // The upstream error message is not leaked to the user.
    assert.ok(!/overloaded/i.test(failed.reply));

    // (b) Endpoint unreachable (nothing listening).
    const calls = mockRequests.length;
    process.env.LLM_URL = "http://127.0.0.1:1/v1/chat/completions";
    const down = await chat(token, "Plan a weekend brunch for two");
    assert.equal(down.mode, "llm-fallback");
    assert.match(down.reply, /couldn't reach my planning model just now/i);
    assert.equal(down.cart.items.length, 0);
    assert.equal(down.pending, null);
    assert.equal(mockRequests.length, calls, "the unreachable URL never reaches the mock server");

    // (c) No key/model configured: no network attempt, honest deterministic message.
    disableLLM();
    const rules = await chat(token, "Plan a weekend brunch for two");
    assert.equal(rules.mode, "rules");
    assert.match(rules.reply, /isn't connected right now/i);
    assert.equal(mockRequests.length, calls);
    assert.equal(rules.pending, null);
    const cfg = await api("/api/config");
    assert.equal(cfg.json.llm_configured, false);
    assert.equal(cfg.json.llm_model, null);
    assert.ok(!("demo" in cfg.json));

    // A simple (non-complex) message still works without any LLM.
    const simple = await chat(token, "spicy veg dinner under 300");
    assert.equal(simple.mode, "rules");
    assert.ok(simple.pending);
    assert.equal(mockRequests.length, calls);
  } finally {
    disableLLM();
  }
});

// ---------------------------------------------------------------------------
// Non-streaming JSON gateway fallback (some gateways ignore stream=true)
// ---------------------------------------------------------------------------

test("LLM client accepts a non-streaming JSON gateway reply and reports usage/cost", async () => {
  const { runLLMTurn } = await import("../src/llm.ts");
  script([]);
  mockReply = () => ({
    kind: "json",
    body: {
      choices: [{ message: { role: "assistant", content: "JSON-mode reply" } }],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
    },
  });
  const seen: string[] = [];
  const res = await runLLMTurn({
    config: { url: `${llmBase}/v1/chat/completions`, apiKey: "k", model: "m", priceInPerM: 1, priceOutPerM: 3 },
    systemPrompt: "sys",
    history: [],
    userMessage: "hello",
    runTool: () => ({ ok: true, result: {} }),
    onToken: (t) => seen.push(t),
  });
  assert.equal(res.error, undefined);
  assert.equal(res.text, "JSON-mode reply");
  assert.deepEqual(seen, ["JSON-mode reply"]);
  assert.deepEqual(res.tokens, { prompt: 11, completion: 7, total: 18 });
  assert.equal(res.cost_usd, 0.000032); // 11/1e6*1 + 7/1e6*3
  assert.equal(res.previewed, false);
  assert.equal(res.toolCalls.length, 0);
  assert.equal(mockRequests.length, 1);
  assert.equal(mockRequests[0].body.temperature, 0.2);
  assert.equal(mockRequests[0].body.tool_choice, "auto");
});
