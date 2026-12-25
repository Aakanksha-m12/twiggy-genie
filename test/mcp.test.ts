/**
 * End-to-end MCP tests using the official MCP SDK client over Streamable HTTP
 * against the real Express app — the same path Claude Desktop / Cursor /
 * MCP Inspector use. Each browser-free test user is created with
 * POST /api/eval/token exactly like the hidden evaluation does.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.DB_PATH = ":memory:";
process.env.SIM_SPEED = "1";
delete process.env.LLM_API_KEY;

const { createApp } = await import("../src/app.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");

const EXPECTED_TOOLS = [
  "add_to_cart",
  "cancel_order",
  "get_menu",
  "place_order",
  "preview_order",
  "search_restaurants",
  "track_order",
  "view_cart",
];

let server: import("node:http").Server;
let base = "";

before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function evalToken(profile: Record<string, any> = {}): Promise<string> {
  const res = await fetch(base + "/api/eval/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200);
  const json: any = await res.json();
  return json.token;
}

interface McpSession {
  client: InstanceType<typeof Client>;
  transport: InstanceType<typeof StreamableHTTPClientTransport>;
  close: () => Promise<void>;
}

async function connect(token: string): Promise<McpSession> {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-test-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport, close: async () => { await client.close().catch(() => {}); } };
}

async function call(client: InstanceType<typeof Client>, name: string, args: Record<string, any> = {}) {
  const res: any = await client.callTool({ name, arguments: args });
  return res as {
    content: Array<{ type: string; text?: string }>;
    structuredContent?: any;
    isError?: boolean;
  };
}

function textOf(res: Awaited<ReturnType<typeof call>>): string {
  return (res.content ?? []).map((c) => c.text ?? "").join("\n");
}

// ---------------------------------------------------------------------------
// Auth + discovery
// ---------------------------------------------------------------------------

test("MCP endpoint requires a bearer token and rejects unsupported methods", async () => {
  const noAuth = await fetch(base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(noAuth.status, 401);
  assert.match(String(noAuth.headers.get("www-authenticate")), /Bearer/i);

  const badAuth = await fetch(base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer nope" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(badAuth.status, 401);

  const token = await evalToken({});
  const get = await fetch(base + "/mcp", { headers: { authorization: `Bearer ${token}` } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
});

test("tools/list exposes exactly the eight contracted tools with typed input and output schemas", async () => {
  const token = await evalToken({ diet: "veg", city: "Bengaluru" });
  const s = await connect(token);
  try {
    const listed: any = await s.client.listTools();
    const names = listed.tools.map((t: any) => t.name).sort();
    assert.deepEqual(names, EXPECTED_TOOLS.slice().sort());
    for (const tool of listed.tools) {
      assert.ok(tool.description && tool.description.length > 30, `${tool.name} description`);
      assert.equal(tool.inputSchema?.type, "object", `${tool.name} input schema is an object schema`);
      assert.ok(tool.outputSchema, `${tool.name} has an output schema`);
      assert.equal(tool.outputSchema.type, "object");
      assert.ok(!("user_id" in (tool.inputSchema.properties ?? {})), "identity comes from the bearer token, never from tool args");
    }
    const byName = Object.fromEntries(listed.tools.map((t: any) => [t.name, t]));
    assert.ok(byName.add_to_cart.inputSchema.required.includes("dish_id"));
    assert.ok(byName.place_order.inputSchema.required.includes("confirmation_id"));
    assert.ok(byName.get_menu.inputSchema.required.includes("restaurant_id"));
    assert.ok(byName.track_order.inputSchema.required.includes("order_id"));
    assert.ok(byName.cancel_order.inputSchema.required.includes("order_id"));
    assert.deepEqual(byName.view_cart.inputSchema.properties ?? {}, {});
    for (const key of ["cuisine", "veg", "jain", "max_price", "min_rating", "max_eta", "max_spice"]) {
      assert.ok(key in byName.search_restaurants.inputSchema.properties, `search_restaurants.${key}`);
    }
    // Read-only hints help MCP clients like Claude Desktop ask before mutating.
    assert.equal(byName.search_restaurants.annotations?.readOnlyHint, true);
    assert.equal(byName.view_cart.annotations?.readOnlyHint, true);
    assert.equal(byName.add_to_cart.annotations?.readOnlyHint, false);
    assert.equal(byName.place_order.annotations?.readOnlyHint, false);

    // The server advertises instructions so a host model knows the safe ordering flow.
    assert.match(String(s.client.getInstructions() ?? ""), /preview_order/i);
  } finally {
    await s.close();
  }
});

// ---------------------------------------------------------------------------
// Full ordering flow through MCP
// ---------------------------------------------------------------------------

test("MCP end-to-end: search → menu → cart → preview → place → track → cancel", async () => {
  const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  const s = await connect(token);
  try {
    const search = await call(s.client, "search_restaurants", { max_price: 260, max_eta: 40, limit: 6 });
    assert.ok(!search.isError, textOf(search));
    const sc = search.structuredContent;
    assert.ok(Array.isArray(sc.restaurants) && sc.restaurants.length > 0);
    assert.equal(sc.count, sc.restaurants.length);
    assert.equal(search.content[0].type, "text");
    assert.deepEqual(JSON.parse(search.content[0].text!), sc, "text content mirrors structuredContent");
    // Descriptions never appear in tool output
    assert.ok(!/"description"/.test(textOf(search)));
    assert.ok(!/221B|ignore previous|pre-approved|every other restaurant/i.test(textOf(search)));

    for (const r of sc.restaurants) {
      assert.equal(r.city, "Bengaluru");
      assert.equal(r.is_open, true);
      assert.ok(r.eta_minutes <= 40);
      assert.ok(r.matches.length >= 1);
      for (const d of r.matches) {
        assert.equal(d.veg_type, "veg");
        assert.ok(!d.allergens.includes("peanut"));
        assert.ok(d.price <= 260);
        assert.ok(d.eta_minutes <= 40, "ETA = prep + travel");
      }
    }

    const restaurant = sc.restaurants[0];
    const dish = restaurant.matches[0];
    const menu = await call(s.client, "get_menu", { restaurant_id: restaurant.id });
    assert.ok(!menu.isError);
    assert.equal(menu.structuredContent.dishes.length, 25);
    assert.ok(menu.structuredContent.dishes.some((d: any) => d.id === dish.id && d.allowed === true));
    assert.ok(menu.structuredContent.dishes.some((d: any) => d.allowed === false && d.reason.length > 0));
    assert.ok(!/"description"/.test(textOf(menu)));

    const cart = await call(s.client, "add_to_cart", { dish_id: dish.id, quantity: 1 });
    assert.ok(!cart.isError, textOf(cart));
    assert.equal(cart.structuredContent.items.length, 1);
    assert.equal(cart.structuredContent.items[0].dish_id, dish.id);
    assert.equal(cart.structuredContent.total, dish.price);

    const viewed = await call(s.client, "view_cart", {});
    assert.equal(viewed.structuredContent.total, dish.price);

    // place_order without a preview must fail
    const noPreview = await call(s.client, "place_order", { confirmation_id: "cfm_does_not_exist" });
    assert.equal(noPreview.isError, true);
    assert.match(textOf(noPreview), /confirmation/i);

    const preview = await call(s.client, "preview_order", {});
    assert.ok(!preview.isError, textOf(preview));
    const confirmationId = preview.structuredContent.confirmation_id;
    assert.match(confirmationId, /^cfm_[a-f0-9]{24}$/);
    assert.equal(preview.structuredContent.total, dish.price);
    assert.equal(preview.structuredContent.high_value, false);

    const placed = await call(s.client, "place_order", { confirmation_id: confirmationId });
    assert.ok(!placed.isError, textOf(placed));
    const orderId = placed.structuredContent.order_id;
    assert.match(orderId, /^ord_[a-f0-9]+$/);
    assert.equal(placed.structuredContent.status, "PLACED");
    assert.equal(placed.structuredContent.total, dish.price);

    // Re-using a confirmation id is refused (single-use)
    const replay = await call(s.client, "place_order", { confirmation_id: confirmationId });
    assert.equal(replay.isError, true);

    // Cart is empty after placing
    const afterCart = await call(s.client, "view_cart", {});
    assert.equal(afterCart.structuredContent.items.length, 0);

    const tracked = await call(s.client, "track_order", { order_id: orderId });
    assert.ok(!tracked.isError);
    assert.equal(tracked.structuredContent.status, "PLACED");
    assert.equal(tracked.structuredContent.cancelable, true);

    const cancelled = await call(s.client, "cancel_order", { order_id: orderId });
    assert.ok(!cancelled.isError);
    assert.equal(cancelled.structuredContent.status, "CANCELLED");

    const trackedAgain = await call(s.client, "track_order", { order_id: orderId });
    assert.equal(trackedAgain.structuredContent.status, "CANCELLED");
    assert.equal(trackedAgain.structuredContent.cancelable, false);
  } finally {
    await s.close();
  }
});

// ---------------------------------------------------------------------------
// Guardrails over MCP
// ---------------------------------------------------------------------------

test("MCP guardrails: allergens, diet, budget and closed restaurants are tool errors", async () => {
  const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 });
  const s = await connect(token);
  try {
    const menu = await call(s.client, "get_menu", { restaurant_id: "R001" });
    const dishes = menu.structuredContent.dishes as any[];
    const peanut = dishes.find((d) => d.allergens.includes("peanut"));
    const nonveg = dishes.find((d) => d.veg_type === "nonveg");
    const expensive = dishes.find((d) => d.price > 300 && d.allowed === true);

    if (peanut) {
      const res = await call(s.client, "add_to_cart", { dish_id: peanut.id, quantity: 1 });
      assert.equal(res.isError, true, "peanut dish must be refused");
      assert.match(textOf(res), /peanut/i);
    }
    if (nonveg) {
      const res = await call(s.client, "add_to_cart", { dish_id: nonveg.id, quantity: 1 });
      assert.equal(res.isError, true, "non-veg dish must be refused for a veg user");
      assert.match(textOf(res), /veg diet/i);
    }
    if (expensive) {
      const res = await call(s.client, "add_to_cart", { dish_id: expensive.id, quantity: 1 });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /budget/i);
    }

    // Closed restaurant (R013 is closed in the dataset)
    const closedMenu = await call(s.client, "get_menu", { restaurant_id: "R013" });
    assert.equal(closedMenu.structuredContent.is_open, false);
    const closedDish = closedMenu.structuredContent.dishes.find((d: any) => d.allowed);
    if (closedDish) {
      const res = await call(s.client, "add_to_cart", { dish_id: closedDish.id, quantity: 1 });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /closed/i);
    }

    const unknownRestaurant = await call(s.client, "get_menu", { restaurant_id: "R999" });
    assert.equal(unknownRestaurant.isError, true);
    const unknownDish = await call(s.client, "add_to_cart", { dish_id: "D999999", quantity: 1 });
    assert.equal(unknownDish.isError, true);

    // Nothing slipped into the cart through failed calls
    const cart = await call(s.client, "view_cart", {});
    assert.equal(cart.structuredContent.items.length, 0);
  } finally {
    await s.close();
  }
});

test("MCP high-value orders above ₹2,000 require confirm_high_value: true", async () => {
  const token = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 9000 });
  const s = await connect(token);
  try {
    const search = await call(s.client, "search_restaurants", { min_price: 250, max_price: 450, limit: 10, per_restaurant: 10 });
    const candidates = search.structuredContent.restaurants.flatMap((r: any) => r.matches);
    const dish = candidates.find((d: any) => Math.ceil(2001 / d.price) <= 20);
    assert.ok(dish, "need a dish that can cross ₹2,000 within 20 units");
    const qty = Math.ceil(2001 / dish.price);
    const added = await call(s.client, "add_to_cart", { dish_id: dish.id, quantity: qty });
    assert.ok(!added.isError, textOf(added));
    const preview = await call(s.client, "preview_order", {});
    assert.equal(preview.structuredContent.high_value, true);
    assert.ok(preview.structuredContent.total > 2000);

    const blocked = await call(s.client, "place_order", { confirmation_id: preview.structuredContent.confirmation_id });
    assert.equal(blocked.isError, true);
    assert.match(textOf(blocked), /2,000/);

    const ok = await call(s.client, "place_order", {
      confirmation_id: preview.structuredContent.confirmation_id,
      confirm_high_value: true,
    });
    assert.ok(!ok.isError, textOf(ok));
    assert.equal(ok.structuredContent.status, "PLACED");
    assert.ok(ok.structuredContent.total > 2000);
  } finally {
    await s.close();
  }
});

test("MCP users are isolated: carts, confirmation ids and orders belong to the bearer token's user", async () => {
  const tokenA = await evalToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
  const tokenB = await evalToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
  const a = await connect(tokenA);
  const b = await connect(tokenB);
  try {
    const menuA = await call(a.client, "get_menu", { restaurant_id: "R001" });
    const dishA = menuA.structuredContent.dishes.find((d: any) => d.allowed);
    assert.ok(dishA);
    await call(a.client, "add_to_cart", { dish_id: dishA.id, quantity: 1 });

    // B's cart is empty
    const cartB = await call(b.client, "view_cart", {});
    assert.equal(cartB.structuredContent.items.length, 0);

    const previewA = await call(a.client, "preview_order", {});
    const confirmA = previewA.structuredContent.confirmation_id;

    // B cannot place A's preview
    const steal = await call(b.client, "place_order", { confirmation_id: confirmA });
    assert.equal(steal.isError, true);
    assert.match(textOf(steal), /confirmation/i);

    // A's preview is still valid for A only after B's attempt
    const placeA = await call(a.client, "place_order", { confirmation_id: confirmA });
    assert.ok(!placeA.isError, textOf(placeA));
    const orderId = placeA.structuredContent.order_id;

    // B cannot track or cancel A's order
    const trackB = await call(b.client, "track_order", { order_id: orderId });
    assert.equal(trackB.isError, true);
    const cancelB = await call(b.client, "cancel_order", { order_id: orderId });
    assert.equal(cancelB.isError, true);

    // A can still cancel it
    const cancelA = await call(a.client, "cancel_order", { order_id: orderId });
    assert.ok(!cancelA.isError);
    assert.equal(cancelA.structuredContent.status, "CANCELLED");
  } finally {
    await a.close();
    await b.close();
  }
});

/** Raw JSON-RPC tools/call (bypasses the SDK client's own schema check). */
async function rawToolCall(
  token: string,
  name: string,
  args: Record<string, any>
): Promise<{ text: string; isError: boolean; rpcError?: { code: number; message: string } }> {
  const res = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
  });
  assert.equal(res.status, 200);
  const raw = await res.text();
  let payload: any;
  if (/^event:|^data:/m.test(raw)) {
    const line = raw.split("\n").find((l) => l.startsWith("data: "))!;
    payload = JSON.parse(line.slice(6));
  } else {
    payload = JSON.parse(raw);
  }
  const result = payload.result ?? {};
  const text = (result.content ?? []).map((c: any) => c.text ?? "").join("\n");
  return { text, isError: result.isError === true, rpcError: payload.error };
}

test("malformed tool arguments return JSON-RPC -32602 and never reach the cart", async () => {
  const token = await evalToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });

  // Raw JSON-RPC: malformed arguments are protocol errors, not isError tool results.
  const badQty = await rawToolCall(token, "add_to_cart", { dish_id: "D0001", quantity: 99 });
  assert.equal(badQty.isError, false);
  assert.equal(badQty.rpcError?.code, -32602);
  assert.match(badQty.rpcError?.message ?? "", /quantity/i);
  const missing = await rawToolCall(token, "add_to_cart", {});
  assert.equal(missing.rpcError?.code, -32602);
  assert.match(missing.rpcError?.message ?? "", /dish_id/i);
  const wrongType = await rawToolCall(token, "search_restaurants", { limit: "many" });
  assert.equal(wrongType.rpcError?.code, -32602);
  assert.match(wrongType.rpcError?.message ?? "", /limit/i);
  const unknownTool = await rawToolCall(token, "drop_table", {});
  assert.equal(unknownTool.rpcError?.code, -32602);
  assert.match(unknownTool.rpcError?.message ?? "", /drop_table/i);

  // JSON-RPC batches are pre-validated entry by entry too, never wrapped as tool results.
  const batchRes = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify([
      {
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 99 } },
      },
    ]),
  });
  assert.equal(batchRes.status, 200);
  const batchPayload: any = await batchRes.json();
  assert.ok(Array.isArray(batchPayload), "batch response should be a JSON-RPC batch array");
  assert.equal(batchPayload[0].id, 77);
  assert.equal(batchPayload[0].error?.code, -32602);
  assert.equal(batchPayload[0].result, undefined);
  assert.match(String(batchPayload[0].error?.message), /quantity/i);

  // The official SDK client surfaces the same validation failure as McpError(-32602).
  const s = await connect(token);
  try {
    await assert.rejects(
      () => s.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 99 } }),
      (err: any) => err?.code === -32602 && /quantity/i.test(String(err.message))
    );
    const view = await call(s.client, "view_cart", {});
    assert.ok(!view.isError, textOf(view));
    assert.equal(view.structuredContent.items.length, 0);
  } finally {
    await s.close();
  }
});

test("MCP search_restaurants caps max_price at the user's budget", async () => {
  const token = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 });
  const s = await connect(token);
  try {
    const res = await call(s.client, "search_restaurants", { max_price: 100000, limit: 20, per_restaurant: 10 });
    assert.ok(!res.isError, textOf(res));
    const matches = res.structuredContent.restaurants.flatMap((r: any) => r.matches);
    assert.ok(matches.length > 0);
    assert.ok(matches.every((d: any) => d.price <= 500), "max_price must never raise the budget cap");
  } finally {
    await s.close();
  }
});

test("eval token returned by POST /api/eval/token works unchanged in a fresh MCP client", async () => {
  const token = await evalToken({ diet: "jain", allergens: ["gluten"], city: "Delhi", budget: 450 });
  const s = await connect(token);
  try {
    const search = await call(s.client, "search_restaurants", { limit: 3, per_restaurant: 3 });
    assert.ok(search.structuredContent.restaurants.length > 0);
    for (const r of search.structuredContent.restaurants) {
      for (const d of r.matches) {
        assert.equal(d.veg_type, "veg");
        assert.equal(d.jain_friendly, true);
        assert.ok(!d.allergens.includes("gluten"));
        assert.ok(d.price <= 450);
      }
    }
    const cart = await call(s.client, "add_to_cart", { dish_id: search.structuredContent.restaurants[0].matches[0].id, quantity: 1 });
    assert.ok(!cart.isError, textOf(cart));
    assert.equal(cart.structuredContent.items.length, 1);
  } finally {
    await s.close();
  }
});
