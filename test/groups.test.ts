/**
 * City restaurant browsing + shared-link group orders over the real HTTP API.
 * Runs against its own in-memory database and ephemeral port, like api.test.ts.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.DB_PATH = ":memory:";
process.env.SIM_SPEED = "1";
process.env.WEATHER_DISABLED = "1";
delete process.env.LLM_API_KEY;

const { createApp } = await import("../src/app.ts");
const core = await import("../src/core.ts");

let server: import("node:http").Server;
let base = "";

before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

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

async function groupCreate(token: string, restaurant_id: string) {
  return api("/api/groups", { token, body: { restaurant_id } });
}

function inviteTokenOf(sharePath: string): string {
  return String(sharePath || "").split("/").pop() || "";
}

// ---------------------------------------------------------------------------
// City browsing
// ---------------------------------------------------------------------------

test("city browsing lists every open restaurant in the user's city (closed kitchens and other cities hidden)", async () => {
  const mumbai = await evalToken({ city: "Mumbai", diet: "nonveg", allergens: [], budget: 700 });
  const noAuth = await api("/api/city/restaurants");
  assert.equal(noAuth.status, 401);

  const res = await api("/api/city/restaurants", { token: mumbai });
  assert.equal(res.status, 200);
  assert.equal(res.json.city, "Mumbai");
  assert.equal(res.json.count, 18);
  assert.equal(res.json.restaurants.length, res.json.count);
  const ids = res.json.restaurants.map((r: any) => r.id);
  assert.ok(ids.includes("R014"));
  assert.ok(ids.includes("R068"));
  assert.ok(!ids.includes("R026"), "closed R026 must be hidden");
  assert.ok(!ids.includes("R104"), "closed R104 must be hidden");
  assert.ok(!ids.includes("R003"), "Delhi restaurant must not appear for a Mumbai user");
  // Sorted by rating descending (then name).
  for (let i = 1; i < res.json.restaurants.length; i++) {
    const prev = res.json.restaurants[i - 1];
    const cur = res.json.restaurants[i];
    assert.ok(prev.rating > cur.rating || (prev.rating === cur.rating && prev.name.localeCompare(cur.name) <= 0));
  }
  for (const r of res.json.restaurants) {
    assert.equal(r.city, "Mumbai");
    assert.equal(r.is_open, true);
    assert.ok(r.menu_count > 0, "each listed restaurant reports its menu size");
    assert.equal(typeof r.description, "undefined", "restaurant descriptions are never returned");
  }

  // The list is not filtered by the viewer's diet: a veg user sees non-veg kitchens too.
  const veg = await evalToken({ city: "Mumbai", diet: "veg", allergens: ["peanut"], budget: 400 });
  const vegList = await api("/api/city/restaurants", { token: veg });
  assert.equal(vegList.json.count, 18);
  assert.deepEqual(
    vegList.json.restaurants.map((r: any) => r.id).sort(),
    [...ids].sort()
  );

  // A different city gets only its own open restaurants.
  const delhi = await evalToken({ city: "Delhi", diet: "veg", allergens: [], budget: 500 });
  const delhiList = await api("/api/city/restaurants", { token: delhi });
  assert.equal(delhiList.json.city, "Delhi");
  assert.ok(delhiList.json.count >= 15);
  assert.ok(delhiList.json.restaurants.some((r: any) => r.id === "R003"));
  for (const r of delhiList.json.restaurants) {
    assert.equal(r.city, "Delhi");
    assert.equal(r.is_open, true);
  }
  assert.ok(!delhiList.json.restaurants.some((r: any) => r.id === "R014"));
});

// ---------------------------------------------------------------------------
// Group orders
// ---------------------------------------------------------------------------

test("group orders: shared link, join, member-scoped menu, combined budget and host-placed order", async () => {
  const host = await evalToken({ name: "Aarav Host", city: "Mumbai", diet: "veg", allergens: [], budget: 500 });
  const jain = await evalToken({ name: "Isha Jain", city: "Bengaluru", diet: "jain", allergens: ["dairy"], budget: 300 });
  const nonveg = await evalToken({ name: "Rohan Nonveg", city: "Delhi", diet: "nonveg", allergens: [], budget: 300 });
  const outsider = await evalToken({ name: "Outsider", city: "Pune", diet: "veg", allergens: [], budget: 500 });

  // --- create validations -------------------------------------------------
  assert.equal((await api("/api/groups", { body: { restaurant_id: "R014" } })).status, 401);
  assert.equal((await groupCreate(host, "")).status, 400);
  const closed = await groupCreate(host, "R026");
  assert.equal(closed.status, 400);
  assert.match(closed.json.error, /closed/i);
  const wrongCity = await groupCreate(host, "R003");
  assert.equal(wrongCity.status, 400);
  assert.match(wrongCity.json.error, /Delhi/);
  assert.equal((await groupCreate(host, "R999")).status, 400);

  const created = await groupCreate(host, "r014");
  assert.equal(created.status, 201);
  const sharePath = created.json.share_path;
  assert.match(sharePath, /^\/g\/[a-f0-9]{48}$/);
  const invite = inviteTokenOf(sharePath);
  const g = created.json.group;
  assert.match(g.id, /^grp_[a-f0-9]{16}$/);
  assert.equal(g.status, "open");
  assert.equal(g.is_host, true);
  assert.equal(g.host.name, "Aarav");
  assert.equal(g.host.is_you, true);
  assert.equal(g.restaurant_id, "R014");
  assert.equal(g.restaurant.name, "Urban Kitchen 14");
  assert.equal(g.budget, 500);
  assert.equal(g.total, 0);
  assert.equal(g.remaining, 500);
  assert.equal(g.participants.length, 1);
  assert.equal(g.participants[0].name, "You");
  assert.equal(g.you.joined, true);
  assert.equal(g.you.is_host, true);
  assert.ok(g.expires_in_seconds > 86_000 && g.expires_in_seconds <= 86_400, "default TTL is 24h");
  // The invite token is shown once (create/rotate) and stored only as a hash.
  assert.ok(JSON.stringify(created.json).includes(sharePath));
  const dbRow: any = core.db.prepare("SELECT share_token_hash FROM group_orders WHERE id=?").get(g.id);
  assert.equal(String(dbRow.share_token_hash).length, 64);
  assert.notEqual(dbRow.share_token_hash, invite);
  const hostGet = await api(`/api/groups/${g.id}`, { token: host });
  assert.equal(hostGet.status, 200);
  assert.ok(!JSON.stringify(hostGet.json).includes(invite), "invite token is never returned again");
  assert.equal(JSON.stringify(hostGet.json).includes(sharePath), false);

  // /g/<token> serves the app shell (no-store) and never reveals group data itself.
  const page = await fetch(`${base}/g/${invite}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") || "", /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const pageHtml = await page.text();
  assert.ok(pageHtml.includes('id="app"') && pageHtml.includes("groupModal"));
  assert.ok(!pageHtml.includes(g.id) && !pageHtml.includes("Urban Kitchen 14"));

  // --- inspect + join -----------------------------------------------------
  const inspected = await api(`/api/groups/invite/${invite}`, { token: jain });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.json.group.id, g.id);
  assert.equal(inspected.json.group.you.joined, false, "inspecting does not join");
  assert.equal(inspected.json.group.is_host, false);
  assert.equal(inspected.json.group.host.id, "", "host user id stays private");
  assert.equal((await api(`/api/groups/invite/${invite}`)).status, 401);
  assert.equal((await api("/api/groups/invite/deadbeef", { token: jain })).status, 400);
  assert.equal((await api("/api/groups/join", { token: jain, body: { token: "nope" } })).status, 400);
  assert.equal((await api("/api/groups/join", { token: jain, body: {} })).status, 400);

  // Non-members cannot see or touch the group.
  assert.equal((await api(`/api/groups/${g.id}`, { token: outsider })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/menu`, { token: outsider })).status, 400);
  assert.equal(
    (await api(`/api/groups/${g.id}/items`, { token: outsider, body: { dish_id: "D0326", quantity: 1 } })).status,
    400
  );
  assert.equal((await api(`/api/groups/${g.id}/items/D0326`, { token: outsider, method: "DELETE" })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/preview`, { token: outsider, body: {} })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/cancel`, { token: outsider, body: {} })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/invite`, { token: outsider, body: {} })).status, 400);
  assert.deepEqual((await api("/api/groups", { token: outsider })).json.groups, []);

  const join1 = await api("/api/groups/join", { token: jain, body: { token: invite } });
  assert.equal(join1.status, 200);
  assert.equal(join1.json.group.participants.length, 2);
  assert.equal(join1.json.group.you.joined, true);
  assert.equal(join1.json.group.is_host, false);
  assert.equal(join1.json.group.host.id, "");
  const join1Again = await api("/api/groups/join", { token: jain, body: { token: invite } });
  assert.equal(join1Again.status, 200);
  assert.equal(join1Again.json.group.participants.length, 2, "joining twice is idempotent");
  const join2 = await api("/api/groups/join", { token: nonveg, body: { token: invite } });
  assert.equal(join2.status, 200);
  assert.equal(join2.json.group.participants.length, 3);
  for (const p of join2.json.group.participants) {
    if (!p.is_you) assert.equal(p.id, "", "only the host sees other participants' ids");
  }
  assert.ok(join2.json.group.participants.some((p: any) => p.name === "Isha"));
  for (const tok of [host, jain, nonveg]) {
    const body = JSON.stringify((await api(`/api/groups/${g.id}`, { token: tok })).json);
    assert.ok(!body.includes("eval-") && !body.includes("@") && !body.includes("password"), "no emails or credentials leak");
  }

  const hostView = (await api(`/api/groups/${g.id}`, { token: host })).json.group;
  assert.equal(hostView.participants.length, 3);
  for (const p of hostView.participants) assert.ok(p.id, "host sees participant ids");
  const hostP = hostView.participants.find((p: any) => p.is_host);
  const jainP = hostView.participants.find((p: any) => p.name === "Isha");
  const nonvegP = hostView.participants.find((p: any) => p.name === "Rohan");
  assert.ok(hostP && jainP && nonvegP);
  assert.equal(hostView.you.joined, true);
  // Each viewer sees themselves as "You" and the host by first name.
  const jainView = (await api(`/api/groups/${g.id}`, { token: jain })).json.group;
  assert.equal(jainView.participants.find((p: any) => p.is_you).name, "You");
  assert.equal(jainView.participants.find((p: any) => p.is_host).name, "Aarav");
  // Lists show groups the user belongs to.
  assert.ok((await api("/api/groups", { token: host })).json.groups.some((x: any) => x.id === g.id));
  assert.ok((await api("/api/groups", { token: jain })).json.groups.some((x: any) => x.id === g.id));

  // --- group menu is checked per viewer -----------------------------------
  const jainMenu = await api(`/api/groups/${g.id}/menu`, { token: jain });
  assert.equal(jainMenu.status, 200);
  assert.equal(jainMenu.json.group_id, g.id);
  assert.equal(jainMenu.json.host_budget, 500);
  assert.equal(jainMenu.json.dishes.length, 25);
  assert.ok(jainMenu.json.dishes.every((d: any) => typeof d.allowed === "boolean" && typeof d.reason === "string"));
  const jainOf = (id: string) => jainMenu.json.dishes.find((d: any) => d.id === id);
  assert.equal(jainOf("D0326").allowed, true, "Millet Khichdi is jain-friendly and dairy-free");
  assert.equal(jainOf("D0326").reason, "");
  assert.equal(jainOf("D0336").allowed, false, "Paneer has dairy (allergen) and isn't jain");
  assert.match(jainOf("D0336").reason, /dairy|jain/i);
  assert.equal(jainOf("D0329").allowed, false, "chicken isn't jain/veg");
  assert.ok(jainOf("D0329").reason.length > 0);

  const hostMenu = await api(`/api/groups/${g.id}/menu`, { token: host });
  const hostOf = (menu: any, id: string) => menu.dishes.find((d: any) => d.id === id);
  assert.equal(hostOf(hostMenu.json, "D0336").allowed, true, "veg host without dairy allergy can order paneer");
  assert.equal(hostOf(hostMenu.json, "D0329").allowed, false);
  assert.match(hostOf(hostMenu.json, "D0329").reason, /veg/i);
  assert.equal(hostOf(hostMenu.json, "D0326").allowed, true);

  // --- basket: strict quantity, restaurant lock, per-eater guardrails ----
  const add = (token: string, dish_id: string, quantity: any, participant_id?: string) => {
    const body: any = { dish_id, quantity };
    if (participant_id !== undefined) body.participant_id = participant_id;
    return api(`/api/groups/${g.id}/items`, { token, body });
  };
  const del = (token: string, dishId: string, participant_id?: string) =>
    api(
      `/api/groups/${g.id}/items/${encodeURIComponent(dishId)}${
        participant_id ? `?participant_id=${encodeURIComponent(participant_id)}` : ""
      }`,
      { token, method: "DELETE" }
    );

  for (const badQty of [21, -1, 1.5, "2", null, true, {}, []]) {
    const r = await add(host, "D0326", badQty);
    assert.equal(r.status, 400, `quantity ${JSON.stringify(badQty)} must be rejected`);
  }
  const wrongRest = await add(host, "D1685", 1);
  assert.equal(wrongRest.status, 400);
  assert.match(wrongRest.json.error, /menu/i);
  assert.equal((await add(host, "D9999", 1)).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/items`, { token: host, body: { quantity: 1 } })).status, 400);

  let r = await add(host, "D0326", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 273);
  assert.equal(r.json.group.item_count, 1);
  r = await add(host, "D0336", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 491);
  r = await add(host, "D0336", 2);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /709.*above the host's budget of ₹500/);
  r = await add(host, "D0329", 1);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /veg/i);
  assert.equal(
    (await api(`/api/groups/${g.id}`, { token: host })).json.group.total,
    491,
    "refused calls never change the basket"
  );
  r = await add(host, "D0326", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 491, "same quantity is a no-op");

  // Once the basket is near budget, the host's menu marks any new dish as over-budget
  // (D0341 Sprouts Chaat ₹218 would make 491 + 218 = 709 > 500).
  const hostMenuBusy = await api(`/api/groups/${g.id}/menu`, { token: host });
  assert.equal(hostOf(hostMenuBusy.json, "D0341").allowed, false);
  assert.match(hostOf(hostMenuBusy.json, "D0341").reason, /host's ₹500 budget/);
  // A dish already in the basket stays selectable for editing (one more plate is shown as replace).
  assert.equal(hostOf(hostMenuBusy.json, "D0326").allowed, true);

  r = await add(host, "D0336", 0);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 273);
  r = await add(host, "D0326", 0);
  assert.equal(r.json.group.total, 0);
  assert.equal((await del(host, "D0326")).status, 200);
  const idempotentDel = await del(host, "D0336");
  assert.equal(idempotentDel.status, 200);
  assert.equal(idempotentDel.json.group.total, 0, "deleting missing items is idempotent");
  assert.equal((await del(host, "D9999")).status, 200);

  // Jain friend: own diet/allergens enforced, budget enforced across everyone.
  r = await add(jain, "D0336", 1);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /dairy|jain/i);
  r = await add(jain, "D0329", 1);
  assert.equal(r.status, 400);
  r = await add(jain, "D0326", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 273);
  assert.equal(r.json.group.you.subtotal, 273);
  assert.equal(r.json.group.you.item_count, 1);
  r = await add(jain, "D0326", 2);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /546.*above the host's budget of ₹500/);
  // Non-hosts can't edit someone else's lines.
  r = await add(jain, "D0329", 1, hostP.id);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Only the group host/);
  r = await del(jain, "D0326", hostP.id);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Only the group host/);

  r = await add(host, "D0336", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 491);
  // Host editing for a friend still checks the friend's profile/diet.
  r = await add(host, "D0329", 1, jainP.id);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Isha/);
  // Non-veg friend: allowed chicken, blocked by the shared budget for extras.
  r = await add(nonveg, "D0329", 1);
  assert.equal(r.status, 400, "491 + 218 exceeds the host's 500 budget");
  assert.match(r.json.error, /709.*above the host's budget of ₹500/);
  r = await del(host, "D0336");
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 273);
  r = await add(nonveg, "D0329", 1);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 491);
  assert.equal(r.json.group.you.subtotal, 218);
  r = await add(nonveg, "D0329", 2);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /709.*above the host's budget of ₹500/);
  // Host can manage another participant's line via participant_id.
  r = await del(host, "D0329", nonvegP.id);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 273);
  r = await add(host, "D0329", 1, nonvegP.id);
  assert.equal(r.status, 200);
  assert.equal(r.json.group.total, 491);
  // Combined basket aggregation + per-participant subtotals.
  const basket = r.json.group;
  assert.equal(basket.items.length, 2);
  assert.deepEqual(
    basket.items.map((i: any) => [i.dish_id, i.qty, i.line_total]).sort(),
    [
      ["D0326", 1, 273],
      ["D0329", 1, 218],
    ]
  );
  assert.equal(basket.total, 491);
  assert.equal(basket.remaining, 9);
  assert.equal(basket.item_count, 2);
  assert.ok(basket.eta > 0);
  const byName = (n: string) => basket.participants.find((p: any) => p.name === n);
  assert.equal(byName("Isha").subtotal, 273);
  assert.equal(byName("Rohan").subtotal, 218);
  assert.equal(byName("You").subtotal, 0);

  // --- only the host previews / places / rotates / cancels ----------------
  for (const [path, method] of [
    [`/api/groups/${g.id}/preview`, "POST"],
    [`/api/groups/${g.id}/invite`, "POST"],
    [`/api/groups/${g.id}/cancel`, "POST"],
  ] as const) {
    const res = await api(path, { token: jain, method, body: {} });
    assert.equal(res.status, 400, `${method} ${path} must be host-only`);
    assert.match(res.json.error, /Only the group host/);
  }
  const nonHostPlace = await api(`/api/groups/${g.id}/place`, {
    token: jain,
    body: { confirmation_id: "cfm_x", confirm_high_value: true },
  });
  assert.equal(nonHostPlace.status, 400);
  assert.match(nonHostPlace.json.error, /Only the group host/);

  // --- preview / stale preview / place -------------------------------------
  const preview1 = await api(`/api/groups/${g.id}/preview`, { token: host, body: {} });
  assert.equal(preview1.status, 200);
  assert.match(preview1.json.confirmation_id, /^cfm_[a-f0-9]{24}$/);
  assert.equal(preview1.json.total, 491);
  assert.equal(preview1.json.high_value, false);
  assert.ok(preview1.json.eta > 0);
  assert.ok(
    preview1.json.confirmation_expires_in_seconds > 200 && preview1.json.confirmation_expires_in_seconds <= 300
  );

  const preview2 = await api(`/api/groups/${g.id}/preview`, { token: host, body: {} });
  assert.equal(preview2.status, 200);
  assert.notEqual(preview2.json.confirmation_id, preview1.json.confirmation_id);
  // A new preview invalidates the earlier one.
  let res = await api(`/api/groups/${g.id}/place`, {
    token: host,
    body: { confirmation_id: preview1.json.confirmation_id },
  });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /already used|Preview/i);
  // Unknown / missing confirmation ids are refused.
  assert.equal((await api(`/api/groups/${g.id}/place`, { token: host, body: {} })).status, 400);
  assert.equal(
    (await api(`/api/groups/${g.id}/place`, { token: host, body: { confirmation_id: "cfm_bogus" } })).status,
    400
  );

  // Changing the basket invalidates previews...
  await del(jain, "D0326");
  res = await api(`/api/groups/${g.id}/place`, {
    token: host,
    body: { confirmation_id: preview2.json.confirmation_id },
  });
  assert.equal(res.status, 400);
  // ...and the items hash is checked again at place time (defence in depth if a used flag were ever wrong).
  core.db.prepare("UPDATE group_previews SET used=0 WHERE id=?").run(preview2.json.confirmation_id);
  res = await api(`/api/groups/${g.id}/place`, {
    token: host,
    body: { confirmation_id: preview2.json.confirmation_id },
  });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /basket changed/i);

  await add(jain, "D0326", 1);
  const preview3 = await api(`/api/groups/${g.id}/preview`, { token: host, body: {} });
  assert.equal(preview3.status, 200);
  assert.equal(preview3.json.total, 491);

  const placed = await api(`/api/groups/${g.id}/place`, {
    token: host,
    body: { confirmation_id: preview3.json.confirmation_id },
  });
  assert.equal(placed.status, 201);
  assert.match(placed.json.order_id, /^ord_[a-f0-9]{16}$/);
  assert.equal(placed.json.status, "PLACED");
  assert.equal(placed.json.total, 491);
  assert.equal(placed.json.restaurant_name, "Urban Kitchen 14");
  assert.equal(placed.json.items.length, 2);
  assert.ok(placed.json.items.some((i: any) => i.dish_id === "D0326" && i.qty === 1 && i.price === 273));
  assert.ok(placed.json.items.some((i: any) => i.dish_id === "D0329" && i.qty === 1 && i.price === 218));
  assert.equal(
    placed.json.items.reduce((s: number, i: any) => s + i.price * i.qty, 0),
    491
  );

  // The order belongs to the host, shows up in the host's history, and isn't a friend's order.
  const hostOrders = await api("/api/orders", { token: host });
  assert.ok(hostOrders.json.orders.some((o: any) => o.order_id === placed.json.order_id));
  const jainOrders = await api("/api/orders", { token: jain });
  assert.ok(!jainOrders.json.orders.some((o: any) => o.order_id === placed.json.order_id));
  assert.equal((await api(`/api/orders/${placed.json.order_id}`, { token: jain })).status, 400);
  const trackedHost = await api(`/api/orders/${placed.json.order_id}`, { token: host });
  assert.equal(trackedHost.status, 200);
  assert.equal(trackedHost.json.status, "PLACED");
  assert.equal(trackedHost.json.total, 491);
  // Group ordering never touches anyone's personal cart.
  assert.equal((await api("/api/cart", { token: host })).json.items.length, 0);
  assert.equal((await api("/api/cart", { token: jain })).json.items.length, 0);

  // Group detail after placement: placed, snapshot moved into order, basket emptied.
  const placedView = (await api(`/api/groups/${g.id}`, { token: host })).json.group;
  assert.equal(placedView.status, "placed");
  assert.equal(placedView.order.order_id, placed.json.order_id);
  assert.equal(placedView.order.total, 491);
  assert.deepEqual(placedView.items, []);
  assert.equal(placedView.item_count, 0);
  const friendPlacedView = (await api(`/api/groups/${g.id}`, { token: jain })).json.group;
  assert.equal(friendPlacedView.status, "placed");
  assert.equal(friendPlacedView.order.order_id, placed.json.order_id);
  assert.ok(!JSON.stringify(friendPlacedView).includes("eval-"));
  const listed = await api("/api/groups", { token: host });
  assert.equal(listed.json.groups.find((x: any) => x.id === g.id).status, "placed");

  // Nothing can be done on a placed group; confirmation ids are single-use.
  assert.equal(
    (await api(`/api/groups/${g.id}/place`, { token: host, body: { confirmation_id: preview3.json.confirmation_id } }))
      .status,
    400
  );
  assert.equal(
    (await api(`/api/groups/${g.id}/place`, { token: host, body: { confirmation_id: preview3.json.confirmation_id } }))
      .status,
    400
  );
  assert.equal((await api(`/api/groups/${g.id}/preview`, { token: host, body: {} })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/menu`, { token: host })).status, 400);
  assert.equal((await add(host, "D0326", 1)).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/invite`, { token: host, body: {} })).status, 400);
  assert.equal((await api(`/api/groups/${g.id}/cancel`, { token: host, body: {} })).status, 400);
  const lateJoin = await api("/api/groups/join", { token: outsider, body: { token: invite } });
  assert.equal(lateJoin.status, 400);
  assert.match(lateJoin.json.error, /already been placed/);
  assert.deepEqual((await api("/api/groups", { token: outsider })).json.groups, []);
});

test("group orders: rotating the invite kills the old link; cancel is host-only and idempotent", async () => {
  const host = await evalToken({ name: "Host Two", city: "Mumbai", diet: "veg", allergens: [], budget: 600 });
  const f1 = await evalToken({ name: "Friend One", city: "Pune", diet: "veg", allergens: [], budget: 400 });
  const f2 = await evalToken({ name: "Friend Two", city: "Chennai", diet: "veg", allergens: [], budget: 400 });
  const f3 = await evalToken({ name: "Friend Three", city: "Hyderabad", diet: "veg", allergens: [], budget: 400 });

  const created = await groupCreate(host, "R014");
  assert.equal(created.status, 201);
  const gid = created.json.group.id;
  const token1 = inviteTokenOf(created.json.share_path);
  assert.equal((await api("/api/groups/join", { token: f1, body: { token: token1 } })).status, 200);

  const rotated = await api(`/api/groups/${gid}/invite`, { token: host, body: {} });
  assert.equal(rotated.status, 200);
  assert.match(rotated.json.share_path, /^\/g\/[a-f0-9]{48}$/);
  const token2 = inviteTokenOf(rotated.json.share_path);
  assert.notEqual(token1, token2);
  assert.ok(
    !JSON.stringify(rotated.json).includes(gid) && !JSON.stringify(rotated.json).includes("group"),
    "rotate only returns the new share path"
  );

  // Old link is dead for everyone (even a previous member cannot use it to re-inspect or invite others).
  assert.equal((await api(`/api/groups/invite/${token1}`, { token: f2 })).status, 400);
  const oldJoin = await api("/api/groups/join", { token: f2, body: { token: token1 } });
  assert.equal(oldJoin.status, 400);
  assert.match(oldJoin.json.error, /invalid or has expired/);
  assert.equal((await api(`/api/groups/join`, { token: f1, body: { token: token1 } })).status, 400);
  // Existing members stay in the group; new link works.
  assert.equal((await api(`/api/groups/${gid}`, { token: f1 })).json.group.participants.length, 2);
  const newJoin = await api("/api/groups/join", { token: f2, body: { token: token2 } });
  assert.equal(newJoin.status, 200);
  assert.equal(newJoin.json.group.participants.length, 3);
  assert.equal(
    (await api(`/api/groups/${gid}/invite`, { token: f1, body: {} })).status,
    400,
    "only the host rotates"
  );

  // Host cancels; repeat is idempotent.
  const cancelled = await api(`/api/groups/${gid}/cancel`, { token: host, body: {} });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.json.group.status, "cancelled");
  const cancelledAgain = await api(`/api/groups/${gid}/cancel`, { token: host, body: {} });
  assert.equal(cancelledAgain.status, 200);
  assert.equal(cancelledAgain.json.group.status, "cancelled");
  assert.equal((await api(`/api/groups/${gid}/cancel`, { token: f1, body: {} })).status, 400);

  // Closed group refuses everything else.
  const afterCancel = await api("/api/groups/join", { token: f3, body: { token: token2 } });
  assert.equal(afterCancel.status, 400);
  assert.match(afterCancel.json.error, /cancelled/);
  assert.equal((await api(`/api/groups/${gid}/menu`, { token: f1 })).status, 400);
  assert.equal(
    (await api(`/api/groups/${gid}/items`, { token: f1, body: { dish_id: "D0326", quantity: 1 } })).status,
    400
  );
  assert.equal((await api(`/api/groups/${gid}/items/D0326`, { token: f1, method: "DELETE" })).status, 400);
  assert.equal((await api(`/api/groups/${gid}/preview`, { token: host, body: {} })).status, 400);
  assert.equal((await api(`/api/groups/${gid}/invite`, { token: host, body: {} })).status, 400);
  const listed = (await api("/api/groups", { token: f1 })).json.groups.find((x: any) => x.id === gid);
  assert.equal(listed.status, "cancelled");
  assert.equal(listed.total, 0, "cancelled group retains no placed total");
});

test("group orders: above ₹2,000 requires the explicit high-value confirmation", async () => {
  const host = await evalToken({ name: "High Roller", city: "Mumbai", diet: "veg", allergens: [], budget: 5000 });
  const created = await groupCreate(host, "R068");
  assert.equal(created.status, 201);
  const gid = created.json.group.id;

  // D1685 Veg Dum Biryani (Large) is ₹184; 11 plates = ₹2,024.
  const added = await api(`/api/groups/${gid}/items`, { token: host, body: { dish_id: "D1685", quantity: 11 } });
  assert.equal(added.status, 200);
  assert.equal(added.json.group.total, 2024);

  const preview = await api(`/api/groups/${gid}/preview`, { token: host, body: {} });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.total, 2024);
  assert.equal(preview.json.high_value, true);

  // Missing / false / non-boolean confirmation is refused; the preview is not consumed.
  for (const body of [
    { confirmation_id: preview.json.confirmation_id },
    { confirmation_id: preview.json.confirmation_id, confirm_high_value: false },
    { confirmation_id: preview.json.confirmation_id, confirm_high_value: "true" },
    { confirmation_id: preview.json.confirmation_id, confirm_high_value: 1 },
  ]) {
    const refused = await api(`/api/groups/${gid}/place`, { token: host, body });
    assert.equal(refused.status, 400, `body ${JSON.stringify(body)} must be refused`);
    assert.match(refused.json.error, /above ₹2,000|confirm_high_value/i);
  }
  assert.equal((await api(`/api/groups/${gid}`, { token: host })).json.group.status, "open");

  const placed = await api(`/api/groups/${gid}/place`, {
    token: host,
    body: { confirmation_id: preview.json.confirmation_id, confirm_high_value: true },
  });
  assert.equal(placed.status, 201);
  assert.equal(placed.json.total, 2024);
  assert.equal(placed.json.status, "PLACED");
  assert.equal(placed.json.items.length, 1);
  assert.equal(placed.json.items[0].dish_id, "D1685");
  assert.equal(placed.json.items[0].qty, 11);
});

test("group orders expire after GROUP_TTL_MS and refuse everything once expired", async () => {
  const saved = process.env.GROUP_TTL_MS;
  process.env.GROUP_TTL_MS = "140";
  const host = await evalToken({ name: "Ephemeral Host", city: "Mumbai", diet: "veg", allergens: [], budget: 500 });
  const friend = await evalToken({ name: "Late Friend", city: "Mumbai", diet: "veg", allergens: [], budget: 500 });
  try {
    const created = await groupCreate(host, "R014");
    assert.equal(created.status, 201);
    const gid = created.json.group.id;
    const invite = inviteTokenOf(created.json.share_path);
    assert.equal(created.json.group.status, "open");
    assert.ok(created.json.group.expires_in_seconds <= 1);
    assert.equal(
      (await api(`/api/groups/${gid}/items`, { token: host, body: { dish_id: "D0326", quantity: 1 } })).status,
      200
    );

    await new Promise((resolve) => setTimeout(resolve, 220));
    const expired = await api(`/api/groups/${gid}`, { token: host });
    assert.equal(expired.status, 200);
    assert.equal(expired.json.group.status, "expired");
    assert.equal(expired.json.group.expires_in_seconds, 0);

    const join = await api("/api/groups/join", { token: friend, body: { token: invite } });
    assert.equal(join.status, 400);
    assert.match(join.json.error, /expired/);
    for (const [path, method, body] of [
      [`/api/groups/${gid}/menu`, "GET", undefined],
      [`/api/groups/${gid}/items`, "POST", { dish_id: "D0326", quantity: 1 }],
      [`/api/groups/${gid}/items/D0326`, "DELETE", undefined],
      [`/api/groups/${gid}/preview`, "POST", {}],
      [`/api/groups/${gid}/invite`, "POST", {}],
      [`/api/groups/${gid}/cancel`, "POST", {}],
    ] as const) {
      const r = await api(path, { token: host, method, body });
      assert.equal(r.status, 400, `${method} ${path} must fail once expired`);
      assert.match(r.json.error, /expired/i);
    }
    const listed = await api("/api/groups", { token: host });
    assert.equal(listed.json.groups.find((x: any) => x.id === gid).status, "expired");
  } finally {
    if (saved === undefined) delete process.env.GROUP_TTL_MS;
    else process.env.GROUP_TTL_MS = saved;
  }
});

test("group orders cap membership at 12 people (host included)", async () => {
  const host = await evalToken({ name: "Crowd Host", city: "Mumbai", diet: "veg", allergens: [], budget: 800 });
  const created = await groupCreate(host, "R014");
  assert.equal(created.status, 201);
  const gid = created.json.group.id;
  const invite = inviteTokenOf(created.json.share_path);

  const members: string[] = [];
  for (let i = 0; i < 11; i++) {
    const t = await evalToken({ name: `Crowd ${i + 1}`, city: "Mumbai", diet: "veg", allergens: [], budget: 400 });
    members.push(t);
    const joined = await api("/api/groups/join", { token: t, body: { token: invite } });
    assert.equal(joined.status, 200, `member ${i + 2} should join`);
    assert.equal(joined.json.group.participants.length, i + 2);
  }
  // 12 people total — an existing member can still re-open/join idempotently...
  const rejoin = await api("/api/groups/join", { token: members[0], body: { token: invite } });
  assert.equal(rejoin.status, 200);
  assert.equal(rejoin.json.group.participants.length, 12);
  // ...but a 13th person is refused.
  const extra = await evalToken({ name: "Thirteenth", city: "Mumbai", diet: "veg", allergens: [], budget: 400 });
  const full = await api("/api/groups/join", { token: extra, body: { token: invite } });
  assert.equal(full.status, 400);
  assert.match(full.json.error, /full.*12/);
  assert.equal((await api(`/api/groups/${gid}`, { token: host })).json.group.participants.length, 12);
  assert.deepEqual((await api("/api/groups", { token: extra })).json.groups, []);
});

test("group payloads redact the host's and other people's user ids from joiners", async () => {
  const host = await evalToken({ name: "Private Host", city: "Mumbai", diet: "veg", allergens: [], budget: 600 });
  const friend = await evalToken({ name: "Curious Joiner", city: "Mumbai", diet: "veg", allergens: [], budget: 400 });
  const friend2 = await evalToken({ name: "Second Joiner", city: "Mumbai", diet: "veg", allergens: [], budget: 400 });
  const hostId = (await api("/api/me", { token: host })).json.user.id as string;
  const friendId = (await api("/api/me", { token: friend })).json.user.id as string;
  const friend2Id = (await api("/api/me", { token: friend2 })).json.user.id as string;
  assert.ok(hostId.length >= 16 && friendId !== hostId, "user ids are opaque and distinct");

  const created = await groupCreate(host, "R014");
  assert.equal(created.status, 201);
  const groupId = created.json.group.id;
  const invite = inviteTokenOf(created.json.share_path);
  assert.equal(created.json.group.host.id, hostId, "the host sees their own id");

  // Every payload a non-host can see must keep the host's UUID (and other people's) out.
  const nonHostPayloads: Array<[string, string]> = [];
  const inspect = await api(`/api/groups/invite/${invite}`, { token: friend });
  nonHostPayloads.push(["inspect invite", inspect.text]);
  const join = await api("/api/groups/join", { token: friend, body: { token: invite } });
  nonHostPayloads.push(["join", join.text]);
  const detail = await api(`/api/groups/${groupId}`, { token: friend });
  nonHostPayloads.push(["get group", detail.text]);
  const list = await api("/api/groups", { token: friend });
  nonHostPayloads.push(["list groups", list.text]);
  const menu = await api(`/api/groups/${groupId}/menu`, { token: friend });
  nonHostPayloads.push(["menu", menu.text]);
  const added = await api(`/api/groups/${groupId}/items`, { token: friend, body: { dish_id: "D0326", quantity: 1 } });
  nonHostPayloads.push(["add item", added.text]);
  const removed = await api(`/api/groups/${groupId}/items/D0326`, { token: friend, method: "DELETE" });
  nonHostPayloads.push(["remove item", removed.text]);
  const deniedPreview = await api(`/api/groups/${groupId}/preview`, { token: friend, body: {} });
  assert.equal(deniedPreview.status, 400);
  nonHostPayloads.push(["preview refusal", deniedPreview.text]);

  for (const [label, text] of nonHostPayloads) {
    assert.ok(!text.includes(hostId), `${label}: host user id must not be exposed to a joiner`);
  }
  // The structured fields are redacted too (not just the raw UUID search).
  for (const res of [inspect, join, detail, list]) {
    const views = res.json.groups ?? [res.json.group];
    for (const v of views) {
      assert.equal(v.host.id, "", "host.id is blank for non-host viewers");
      assert.equal(v.is_host, false);
      for (const p of v.participants) {
        if (p.is_you) assert.equal(p.id, friendId, "you see your own id");
        else assert.equal(p.id, "", "other participants' ids are hidden");
      }
    }
  }
  // A second joiner can't see the first joiner's id or the host's id either.
  const join2 = await api("/api/groups/join", { token: friend2, body: { token: invite } });
  assert.equal(join2.status, 200);
  assert.ok(!join2.text.includes(hostId) && !join2.text.includes(friendId));
  assert.ok(join2.text.includes(friend2Id), "you can see your own id");

  // Host still gets the ids they need to manage lines on someone's behalf.
  const hostDetail = await api(`/api/groups/${groupId}`, { token: host });
  assert.equal(hostDetail.json.group.host.id, hostId);
  assert.ok(hostDetail.json.group.participants.some((p: any) => p.id === friendId));
  assert.ok(hostDetail.json.group.participants.some((p: any) => p.id === friend2Id));

  // Even after placement, the joiner's placed-group view carries no host UUID.
  const addHost = await api(`/api/groups/${groupId}/items`, { token: host, body: { dish_id: "D0326", quantity: 1 } });
  assert.equal(addHost.status, 200);
  const prev = await api(`/api/groups/${groupId}/preview`, { token: host, body: {} });
  assert.equal(prev.status, 200);
  const placed = await api(`/api/groups/${groupId}/place`, { token: host, body: { confirmation_id: prev.json.confirmation_id } });
  assert.equal(placed.status, 201);
  const placedFriend = await api(`/api/groups/${groupId}`, { token: friend });
  assert.equal(placedFriend.json.group.status, "placed");
  assert.equal(placedFriend.json.group.host.id, "");
  for (const p of placedFriend.json.group.participants) {
    if (!p.is_you) assert.equal(p.id, "");
  }
  assert.ok(!placedFriend.text.includes(hostId), "placed group view carries no host UUID");
  const friendListAfter = await api("/api/groups", { token: friend });
  assert.ok(!friendListAfter.text.includes(hostId), "group list carries no host UUID");
});
