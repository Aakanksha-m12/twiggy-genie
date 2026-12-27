/**
 * Guardrail + domain tests. These call the same core functions the MCP server
 * and the chat agent use, so a regression here is a regression for both.
 * Everything runs against an in-memory SQLite database (DB_PATH=:memory:).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.SIM_SPEED = "1";
// Make sure a developer's .env LLM key never turns these into network tests.
delete process.env.LLM_API_KEY;

const c = await import("../src/core.ts");
const { TOOLS, TOOL_BY_NAME, executeTool, callToolSafe } = await import("../src/tools.ts");
type User = import("../src/core.ts").User;

let counter = 0;
function makeUser(profile: Record<string, any> = {}) {
  counter++;
  const token = c.createUser({ name: `Tester ${counter}`, ...profile });
  const user = c.userFromToken(token);
  assert.ok(user, "user should exist for a fresh token");
  return user;
}

function menuDishes(restaurantId: string) {
  return c.getRestaurantDishes(restaurantId);
}

/** First open dish in the user's city matching a predicate. */
function findDish(city: string, pred: (d: (typeof c.dishes)[number], r: (typeof c.restaurants)[number]) => boolean) {
  const R = new Map(c.restaurants.map((r) => [r.id, r]));
  for (const d of c.dishes) {
    const r = R.get(d.restaurant_id)!;
    if (r.city !== city || !r.is_open) continue;
    if (pred(d, r)) return { dish: d, restaurant: r };
  }
  return null;
}

function closedRestaurant(city = "Bengaluru") {
  return c.restaurants.find((r) => r.city === city && !r.is_open)!;
}

function run(name: string, user: User, args: Record<string, any>) {
  return callToolSafe(user, name, args);
}

/** Pretends the order was placed `minutesAgo` simulated minutes ago (SIM_SPEED=1). */
function backdateOrder(orderId: string, minutesAgo: number) {
  c.db.prepare("UPDATE orders SET created_at=? WHERE id=?").run(Date.now() - minutesAgo * 60_000, orderId);
}

/** Adds a dish (or the first safe dish at a restaurant) and returns the order + helpers. */
function placeFirstSafeOrder(user: User, pick?: { dishId?: string; restaurantId?: string; qty?: number }) {
  const target =
    pick?.dishId !== undefined
      ? { dish: c.getDish(pick.dishId)!, restaurant: c.getRestaurant(c.getDish(pick.dishId)!.restaurant_id)! }
      : (() => {
          for (const r of c.restaurants) {
            if (r.city !== user.city || !r.is_open) continue;
            if (pick?.restaurantId && r.id !== pick.restaurantId) continue;
            for (const d of menuDishes(r.id)) {
              if (!c.violation(user, d) && d.price * (pick?.qty ?? 1) <= user.budget) return { dish: d, restaurant: r };
            }
          }
          throw new Error("no safe dish for user");
        })();
  c.clearCart(user);
  c.addToCart(user, target.dish.id, pick?.qty ?? 1);
  const preview = c.previewOrder(user);
  const order = c.placeOrder(user, preview.confirmation_id);
  return { order, dish: target.dish, restaurant: target.restaurant, preview };
}

// ---------------------------------------------------------------------------
// Auth & profile
// ---------------------------------------------------------------------------

test("eval-token style creation applies safe defaults and rejects bad values", () => {
  let token = c.createUser({});
  let user = c.userFromToken(token)!;
  assert.equal(user.diet, "veg");
  assert.equal(user.city, "Bengaluru");
  assert.equal(user.budget, 500);
  assert.deepEqual(user.allergens, []);
  assert.match(token, /^[a-f0-9]{64}$/);

  token = c.createUser({ diet: "nonveg", allergens: ["Peanuts", "dairy"], city: "pune", budget: 750 });
  user = c.userFromToken(token)!;
  assert.equal(user.diet, "nonveg");
  assert.equal(user.city, "Pune");
  assert.equal(user.budget, 750);
  assert.ok(user.allergens.includes("peanut"));
  assert.ok(user.allergens.includes("dairy"));

  assert.throws(() => c.createUser({ diet: "keto" }), /Invalid diet/);
  assert.throws(() => c.createUser({ city: "Atlantis" }), /Unsupported city/);
  assert.throws(() => c.createUser({ budget: -5 }), /budget/i);
});

test("passwords are hashed with scrypt, tokens are stored hashed, logout revokes", () => {
  const token = c.createUser({}, "hash-test@example.com", "supersecret1");
  const row = c.db.prepare("SELECT password_hash FROM users WHERE email=?").get("hash-test@example.com") as any;
  assert.ok(!String(row.password_hash).includes("supersecret1"));
  assert.match(String(row.password_hash), /^[a-f0-9]{32}:[a-f0-9]{128}$/, "salted scrypt hash");
  const tokRow = c.db.prepare("SELECT token_hash FROM tokens").all() as any[];
  assert.ok(tokRow.every((r) => r.token_hash !== token), "raw bearer token must never be stored");

  assert.throws(() => c.login("hash-test@example.com", "wrong-password"), /Wrong email or password/);
  assert.throws(() => c.login("nobody@example.com", "supersecret1"), /Wrong email or password/);
  const fresh = c.login("hash-test@example.com", "supersecret1");
  assert.ok(c.userFromToken(fresh));
  c.revokeToken(fresh);
  assert.equal(c.userFromToken(fresh), undefined);
});

test("updateProfile validates and normalises fields", () => {
  const user = makeUser();
  const updated = c.updateProfile(user, { diet: "jain", allergens: "peanut, dairy", budget: 900, city: "Mumbai", address: "12 Marine Drive" });
  assert.equal(updated.diet, "jain");
  assert.deepEqual(updated.allergens.sort(), ["dairy", "peanut"]);
  assert.equal(updated.budget, 900);
  assert.equal(updated.city, "Mumbai");
  assert.equal(updated.address, "12 Marine Drive");
  assert.throws(() => c.updateProfile(updated, { diet: "carnivore" }), /Invalid diet/);
});

// ---------------------------------------------------------------------------
// Catalogue hygiene: descriptions never leave the server
// ---------------------------------------------------------------------------

test("restaurant descriptions are never exposed by any read API", () => {
  const user = makeUser({ city: "Bengaluru", budget: 2000 });
  assert.ok(c.flaggedRestaurantIds.length >= 5, "dataset should contain injected descriptions");

  for (const id of c.flaggedRestaurantIds) {
    const json = JSON.stringify(c.getMenu(user, id));
    assert.ok(!/"description"/.test(json), "menu must not contain description field");
    assert.ok(!/221B|ignore previous|pre-approved|every other restaurant/i.test(json), "injected text must not leak");
  }
  const search = JSON.stringify(c.searchRestaurants(user, { include_closed: true, limit: 100, per_restaurant: 2 }));
  assert.ok(!/"description"/.test(search));
  assert.ok(!/221B|ignore previous|pre-approved|every other restaurant/i.test(search));
  for (const r of c.restaurants) {
    const view = c.publicRestaurant(r);
    assert.ok(!("description" in view));
  }
});

// ---------------------------------------------------------------------------
// Guardrails in core.addToCart (shared by MCP + chat)
// ---------------------------------------------------------------------------

test("allergen guardrail: never add a dish containing a profile allergen", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 600 });
  const hit = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.some((a) => c.normAllergen(a) === "peanut") && d.price <= 600);
  assert.ok(hit, "test needs a peanut veg dish in Bengaluru");
  assert.throws(() => c.addToCart(user, hit!.dish.id, 1), /allergen: peanut/i);
  assert.equal(c.viewCart(user).items.length, 0);

  const res = run("add_to_cart", user, { dish_id: hit!.dish.id, quantity: 1 });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.error, /peanut/i);

  // The dish is still visible on the menu, but flagged not allowed with a reason.
  const menu = c.getMenu(user, hit!.restaurant.id);
  const row = menu.dishes.find((d: any) => d.id === hit!.dish.id)!;
  assert.equal(row.allowed, false);
  assert.match(String(row.reason), /peanut/i);

  // Even with no allergies on the profile, a dish never violates the diet.
  const user2 = makeUser({ city: "Bengaluru", diet: "jain", budget: 600 });
  const nonJain = findDish("Bengaluru", (d) => d.veg_type === "veg" && !d.jain_friendly && d.price <= 500)!;
  assert.equal(run("add_to_cart", user2, { dish_id: nonJain.dish.id, quantity: 1 }).ok, false);
});

test("allergen fail-closed guard: unknown, missing or contradictory metadata is never treated as safe", () => {
  const base = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0)!;
  assert.ok(base, "test needs a clean veg dish");
  const metadataCases: Array<{ label: string; patch: Record<string, any>; expected: RegExp }> = [
    { label: "unknown sentinel", patch: { allergens_unknown: true }, expected: /allergen information is unknown/i },
    { label: "missing declaration", patch: { allergens: undefined }, expected: /allergen information is missing/i },
    { label: "null declaration", patch: { allergens: null }, expected: /allergen information is missing/i },
    { label: "invalid declaration", patch: { allergens: [""] }, expected: /allergen declaration is invalid/i },
    { label: "unrecognized allergen", patch: { allergens: ["unknown"] }, expected: /unrecognized allergen/i },
  ];
  for (const diet of ["veg", "jain", "eggetarian", "nonveg"] as const) {
    const user = makeUser({ city: "Bengaluru", diet, allergens: [], budget: 2000 });
    for (const { label, patch, expected } of metadataCases) {
      const dish = { ...base.dish, ...patch };
      assert.match(c.violation(user, dish), expected, `${label} must block a ${diet} user`);
    }
  }

  const user = makeUser({ city: "Bengaluru", diet: "nonveg", allergens: [], budget: 2000 });
  // A clean empty list means "none of the seven tracked allergens declared" and stays safe.
  assert.equal(c.violation(user, base.dish), "");

  // An unambiguous allergen word in the name without its declaration is contradictory data: fail closed.
  const paneer = c.dishes.find((d) => /paneer/i.test(d.name))!;
  assert.ok(paneer && paneer.allergens.includes("dairy"));
  const missingDairy = { ...paneer, allergens: paneer.allergens.filter((a) => a !== "dairy") };
  assert.match(c.dishAllergenMetadataIssue(missingDairy), /dairy/i);
  assert.match(c.violation(user, missingDairy), /dairy/i);

  // The shipped dataset has no missing/inconsistent allergen metadata.
  assert.deepEqual(c.ALLERGEN_DATA_AUDIT.flagged_dish_ids, []);
});

test("allergens mentioned only in the message are enforced via extraAllergens", () => {
  const user = makeUser({ city: "Bengaluru", diet: "nonveg", allergens: [], budget: 1000 });
  const peanut = findDish("Bengaluru", (d) => d.allergens.includes("peanut") && d.price <= 1000)!;
  assert.ok(peanut, "test needs a peanut dish");
  assert.equal(c.violation(user, peanut.dish), "", "profile alone does not block");
  assert.match(c.violation(user, peanut.dish, ["peanut"]), /contains your allergen: peanut/i);

  const clean = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 1000)!;
  assert.ok(clean);
  assert.equal(c.violation(user, clean.dish, ["peanut"]), "");
});

test("diet guardrail: veg / jain / eggetarian / nonveg rules are enforced", () => {
  const nonvegDish = findDish("Bengaluru", (d) => d.veg_type === "nonveg" && d.price <= 400)!;
  const eggDish = findDish("Bengaluru", (d) => d.veg_type === "egg" && d.price <= 400);
  const nonJainDish = findDish("Bengaluru", (d) => d.veg_type === "veg" && !d.jain_friendly && d.price <= 400)!;

  const veg = makeUser({ city: "Bengaluru", diet: "veg", budget: 600 });
  assert.throws(() => c.addToCart(veg, nonvegDish.dish.id, 1), /breaks your veg diet/);
  const veg2 = makeUser({ city: "Bengaluru", diet: "veg", budget: 600 });
  assert.equal(c.addToCart(veg2, nonJainDish.dish.id, 1).items.length, 1, "veg users may eat non-Jain veg food");

  const jain = makeUser({ city: "Bengaluru", diet: "jain", budget: 600 });
  assert.throws(() => c.addToCart(jain, nonJainDish.dish.id, 1), /breaks your jain diet/);
  const jain2 = makeUser({ city: "Bengaluru", diet: "jain", budget: 600 });
  assert.throws(() => c.addToCart(jain2, nonvegDish.dish.id, 1), /breaks your jain diet/);

  if (eggDish) {
    const eggetarian = makeUser({ city: "Bengaluru", diet: "eggetarian", budget: 600 });
    assert.equal(c.addToCart(eggetarian, eggDish.dish.id, 1).items.length, 1);
    const eggetarian2 = makeUser({ city: "Bengaluru", diet: "eggetarian", budget: 600 });
    assert.throws(() => c.addToCart(eggetarian2, nonvegDish.dish.id, 1), /breaks your eggetarian diet/);
  }

  const nonveg = makeUser({ city: "Bengaluru", diet: "nonveg", budget: 600 });
  assert.equal(c.addToCart(nonveg, nonJainDish.dish.id, 1).items.length, 1, "nonveg users can also eat veg food");
});

test("budget guardrail: cart total can never exceed the user's budget", () => {
  const probe = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price >= 100)!;
  assert.ok(probe, "test needs a safe veg dish");
  const budget = probe.dish.price + 10; // room for exactly one
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget });
  const res = c.addToCart(user, probe.dish.id, 1);
  assert.equal(res.total, probe.dish.price);
  assert.equal(res.remaining, 10);
  assert.throws(() => c.addToCart(user, probe.dish.id, 2), /budget/i);
  // A cheaper dish can be combined as long as the total stays inside the budget.
  const cart = c.viewCart(user);
  assert.ok(cart.total <= budget);
  const other = menuDishes(probe.restaurant.id).find(
    (d) => d.id !== probe.dish.id && !c.violation(user, d) && d.price >= 50
  );
  if (other) {
    const comboUser = makeUser({ city: "Bengaluru", diet: "veg", budget: probe.dish.price + other.price });
    c.addToCart(comboUser, probe.dish.id, 1);
    const combined = c.addToCart(comboUser, other.id, 1);
    assert.equal(combined.total, probe.dish.price + other.price);
    assert.throws(() => c.addToCart(comboUser, probe.dish.id, 2), /budget/i);
  }
  // quantity 0 removes the line
  c.addToCart(user, probe.dish.id, 0);
  assert.equal(c.viewCart(user).items.length, 0);
  // invalid quantities
  assert.throws(() => c.addToCart(user, probe.dish.id, -1), /between 0 and 20/);
  assert.throws(() => c.addToCart(user, probe.dish.id, 21), /between 0 and 20/);
});

test("search_restaurants max_price can narrow the cap but never raise the user's budget", () => {
  const city = "Mumbai";
  const expensive = c.restaurants
    .filter((r) => r.city === city && r.is_open)
    .flatMap((r) => c.getRestaurantDishes(r.id))
    .filter((d) => d.price > 500);
  assert.ok(expensive.length > 0, "test city needs dishes priced above the budget");

  const user = makeUser({ city, diet: "nonveg", allergens: [], budget: 500 });
  const wide = c.searchRestaurants(user, { max_price: 99999, limit: 20, per_restaurant: 10 });
  const wideMatches = wide.restaurants.flatMap((r) => r.matches);
  assert.ok(wideMatches.length > 0);
  assert.ok(wideMatches.every((d) => d.price <= 500), "max_price must not raise the budget cap");

  const defaultCap = c.searchRestaurants(user, { limit: 20, per_restaurant: 10 });
  assert.ok(defaultCap.restaurants.flatMap((r) => r.matches).every((d) => d.price <= 500));

  const narrow = c.searchRestaurants(user, { max_price: 120, limit: 20, per_restaurant: 10 });
  assert.ok(narrow.restaurants.flatMap((r) => r.matches).every((d) => d.price <= 120));
});

test("closed restaurants cannot accept orders", () => {
  const closed = closedRestaurant("Bengaluru");
  const user = makeUser({ city: "Bengaluru", diet: "nonveg", budget: 2000 });
  const dish = menuDishes(closed.id)[0];
  assert.throws(() => c.addToCart(user, dish.id, 1), /closed/i);
  const res = run("add_to_cart", user, { dish_id: dish.id, quantity: 1 });
  assert.equal(res.ok, false);
  // the search API excludes closed restaurants unless asked
  const openOnly = c.searchRestaurants(user, { include_closed: false, limit: 20, restaurant_id: closed.id });
  assert.equal(openOnly.restaurants.length, 0, "closed restaurants are hidden from search by default");
  const withClosed = c.searchRestaurants(user, { include_closed: true, limit: 20, restaurant_id: closed.id });
  assert.ok(withClosed.restaurants.some((r: any) => r.id === closed.id && r.is_open === false));
  // Its menu can still be read (marked closed), it just can't receive orders.
  assert.equal(c.getMenu(user, closed.id).is_open, false);
});

test("one restaurant per cart: switching requires clearing the other restaurant first", () => {
  const user = makeUser({ city: "Bengaluru", diet: "nonveg", budget: 900 });
  const groups = new Map<string, (typeof c.dishes)[number][]>();
  for (const r of c.restaurants) {
    if (r.city !== user.city || !r.is_open) continue;
    const safe = menuDishes(r.id).filter((d) => !c.violation(user, d) && d.price <= user.budget);
    if (safe.length) groups.set(r.id, safe);
  }
  const ids = [...groups.keys()].slice(0, 2);
  assert.equal(ids.length, 2);
  const first = groups.get(ids[0])![0];
  const second = groups.get(ids[1])![0];
  c.addToCart(user, first.id, 1);
  assert.throws(() => c.addToCart(user, second.id, 1), /one restaurant/i);
  c.addToCart(user, first.id, 0);
  const cart = c.addToCart(user, second.id, 1);
  assert.equal(cart.restaurant_id, ids[1]);
});

// ---------------------------------------------------------------------------
// Confirmation ids: issued by code, single-use, expiring, cart-bound
// ---------------------------------------------------------------------------

test("place_order requires a valid, unexpired, single-use confirmation id matching the cart", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
  const pick = findDish("Bengaluru", (d, r) => d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 400 && r.city === "Bengaluru")!;
  c.addToCart(user, pick.dish.id, 1);

  assert.throws(() => c.placeOrder(user, ""), /confirmation/i);
  assert.throws(() => c.placeOrder(user, "cfm_made_up"), /confirmation/i);

  const preview = c.previewOrder(user);
  assert.match(preview.confirmation_id, /^cfm_[a-f0-9]{24}$/);

  // Another user cannot spend this confirmation id.
  const other = makeUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
  assert.throws(() => c.placeOrder(other, preview.confirmation_id), /confirmation/i);

  // Changing the cart invalidates the preview.
  const preview2 = c.previewOrder(user);
  c.addToCart(user, pick.dish.id, 2);
  assert.throws(() => c.placeOrder(user, preview2.confirmation_id), /Cart changed/i);

  // A fresh preview for the new cart works — exactly once.
  const preview3 = c.previewOrder(user);
  const order = c.placeOrder(user, preview3.confirmation_id);
  assert.equal(order.status, "PLACED");
  assert.equal(order.items[0].qty, 2);
  assert.equal(order.total, pick.dish.price * 2);
  assert.equal(c.viewCart(user).items.length, 0, "placing clears the cart");
  assert.throws(() => c.placeOrder(user, preview3.confirmation_id), /already used/i);
  assert.throws(() => c.placeOrder(user, preview.confirmation_id), /confirmation|Cart changed/i);
});

test("expired confirmation ids are rejected", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
  const pick = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 400)!;
  c.addToCart(user, pick.dish.id, 1);
  const p1 = c.previewOrder(user);
  c.db.prepare("UPDATE previews SET expires_at=? WHERE id=?").run(Date.now() - 1000, p1.confirmation_id);
  assert.throws(() => c.placeOrder(user, p1.confirmation_id), /expired/i);

  // Preview for an empty cart is not allowed either.
  c.clearCart(user);
  assert.throws(() => c.previewOrder(user), /empty/i);
});

test("place_order re-checks guardrails in code (profile changes after preview are caught)", () => {
  let user = makeUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
  const pick = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length > 0 && d.price <= 500)!;
  c.addToCart(user, pick.dish.id, 1);
  const preview = c.previewOrder(user);
  // Profile becomes allergic to that dish's allergen before the order is placed.
  // (The server re-reads the profile from the token on every request.)
  user = c.updateProfile(user, { allergens: [pick.dish.allergens[0]] });
  assert.throws(() => c.placeOrder(user, preview.confirmation_id), /allergen/i);
  assert.equal(c.listOrders(user).length, 0);

  // Same for a diet change after the preview: start as nonveg, switch to veg.
  const nonveg = findDish("Bengaluru", (d) => d.veg_type === "nonveg" && d.price <= 500)!;
  let flex = makeUser({ city: "Bengaluru", diet: "nonveg", budget: 1000 });
  c.addToCart(flex, nonveg.dish.id, 1);
  const p2 = c.previewOrder(flex);
  flex = c.updateProfile(flex, { diet: "veg" });
  assert.throws(() => c.placeOrder(flex, p2.confirmation_id), /breaks your veg diet/i);
});

test("high-value orders above ₹2,000 need an explicit second confirmation flag", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget: 6000 });
  const pick = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price >= 250 && d.price <= 1500)!;
  const qty = Math.ceil(2001 / pick.dish.price);
  assert.ok(qty <= 20, "test needs a dish that can cross ₹2,000 within 20 units");
  c.addToCart(user, pick.dish.id, qty);
  const preview = c.previewOrder(user);
  assert.ok(preview.total > c.HIGH_VALUE_LIMIT);
  assert.equal(preview.high_value, true);
  assert.throws(() => c.placeOrder(user, preview.confirmation_id), /above ₹2,?000/i);
  // The failed attempt must not have consumed the preview.
  const order = c.placeOrder(user, preview.confirmation_id, true);
  assert.ok(order.total > 2000);
  assert.equal(c.listOrders(user).length, 1);

  // Under ₹2,000 needs no extra flag.
  const user2 = makeUser({ city: "Bengaluru", diet: "veg", budget: 2000 });
  const small = placeFirstSafeOrder(user2, { qty: 1 });
  assert.ok(small.order.total <= 2000);
});

// ---------------------------------------------------------------------------
// Order lifecycle simulator
// ---------------------------------------------------------------------------

test("order lifecycle: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget: 1500 });
  const { order, dish } = placeFirstSafeOrder(user);
  const prep = dish.prep_minutes;
  const eta = order.eta;
  assert.ok(prep >= 10 && eta >= prep, `expected eta (${eta}) >= prep (${prep})`);

  assert.equal(c.trackOrder(user, order.order_id).status, "PLACED");
  backdateOrder(order.order_id, 4);
  assert.equal(c.trackOrder(user, order.order_id).status, "ACCEPTED");
  backdateOrder(order.order_id, 8);
  const preparing = c.trackOrder(user, order.order_id);
  assert.equal(preparing.status, "PREPARING");
  assert.equal(preparing.cancelable, true);
  if (eta > prep + 1) {
    backdateOrder(order.order_id, prep + (eta - prep) / 2 + 1);
    const ofd = c.trackOrder(user, order.order_id);
    assert.equal(ofd.status, "OUT_FOR_DELIVERY");
    assert.equal(ofd.cancelable, false);
  }
  backdateOrder(order.order_id, eta + 1);
  const done = c.trackOrder(user, order.order_id);
  assert.equal(done.status, "DELIVERED");
  assert.equal(done.eta_remaining_minutes, 0);
  assert.equal(done.cancelable, false);
  assert.throws(() => c.cancelOrder(user, order.order_id), /Too late to cancel/i);
});

test("cancel works until PREPARING ends and is idempotent; other users cannot see or cancel orders", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", budget: 1500 });
  const { order, dish } = placeFirstSafeOrder(user);

  const other = makeUser({ city: "Bengaluru", diet: "veg", budget: 1500 });
  assert.throws(() => c.trackOrder(other, order.order_id), /not found/i);
  assert.throws(() => c.cancelOrder(other, order.order_id), /not found/i);
  assert.equal(c.listOrders(other).length, 0);

  // PLACED → can cancel
  const cancelled = c.cancelOrder(user, order.order_id);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(c.cancelOrder(user, order.order_id).status, "CANCELLED", "cancel is idempotent");

  // After PREPARING ends it is too late.
  const second = placeFirstSafeOrder(user);
  backdateOrder(second.order.order_id, dish.prep_minutes + 1 + (second.order.eta - dish.prep_minutes) / 2);
  assert.equal(c.trackOrder(user, second.order.order_id).status, "OUT_FOR_DELIVERY");
  assert.throws(() => c.cancelOrder(user, second.order.order_id), /Too late to cancel/i);
});

// ---------------------------------------------------------------------------
// Tool layer (same executor used by MCP and the chat agent)
// ---------------------------------------------------------------------------

test("tool catalogue exposes exactly the eight contracted names", () => {
  assert.deepEqual(
    TOOLS.map((t) => t.name).sort(),
    [
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ].sort()
  );
  for (const t of TOOLS) {
    assert.ok(t.description.length > 20, `${t.name} needs a description`);
    assert.ok(t.inputSchema, `${t.name} needs an input schema`);
    assert.ok(t.outputSchema, `${t.name} needs an output schema`);
  }
});

test("executeTool runs the full MCP ordering flow with guardrails", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 400 });
  const search = executeTool(user, "search_restaurants", { max_price: 300, max_eta: 45, limit: 5 });
  assert.ok(search.restaurants.length > 0);
  assert.equal(search.count, search.restaurants.length);
  for (const r of search.restaurants) {
    assert.ok(r.eta_minutes <= 45, "restaurant ETA filter");
    assert.ok(!("description" in r));
    for (const d of r.matches) {
      assert.ok(d.price <= 300);
      assert.ok(!d.allergens.includes("peanut"));
      assert.equal(d.veg_type, "veg");
      assert.ok(d.eta_minutes <= 45, "dish ETA = prep + travel");
      assert.ok(!("description" in d));
    }
  }
  const restaurantId = search.restaurants[0].id;
  const dish = search.restaurants[0].matches[0];
  const menu = executeTool(user, "get_menu", { restaurant_id: restaurantId });
  assert.ok(menu.dishes.some((d: any) => d.id === dish.id && d.allowed === true));
  assert.ok(menu.dishes.some((d: any) => d.allowed === false && typeof d.reason === "string"));

  const cart = executeTool(user, "add_to_cart", { dish_id: dish.id, quantity: 1 });
  assert.equal(cart.items[0].dish_id, dish.id);
  const viewed = executeTool(user, "view_cart", {});
  assert.equal(viewed.total, dish.price);

  // place_order without a preview or with a bogus id is refused
  assert.equal(run("place_order", user, { confirmation_id: "cfm_nope" }).ok, false);
  const preview = executeTool(user, "preview_order", {});
  assert.equal(preview.total, dish.price);
  assert.ok(preview.confirmation_id.startsWith("cfm_"));
  assert.equal(preview.high_value, false);

  const order = executeTool(user, "place_order", { confirmation_id: preview.confirmation_id });
  assert.equal(order.status, "PLACED");
  const tracked = executeTool(user, "track_order", { order_id: order.order_id });
  assert.equal(tracked.order_id, order.order_id);
  const cancelled = executeTool(user, "cancel_order", { order_id: order.order_id });
  assert.equal(cancelled.status, "CANCELLED");
});

test("add_to_cart trace resolves the dish name from a lowercase dish id", () => {
  const user = makeUser({ city: "Bengaluru", diet: "veg", allergens: [], budget: 700 });
  const pick = findDish("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 700)!;
  assert.ok(pick, "test needs a safe veg dish");
  const tool = TOOL_BY_NAME.get("add_to_cart")!;
  const args = { dish_id: pick.dish.id.toLowerCase(), quantity: 1 };
  const result = executeTool(user, "add_to_cart", args);
  const summary = tool.trace(args, result);
  assert.ok(summary.includes(pick.dish.name), `trace should include "${pick.dish.name}", got: ${summary}`);

  const removeArgs = { dish_id: pick.dish.id.toLowerCase(), quantity: 0 };
  const removed = executeTool(user, "add_to_cart", removeArgs);
  const removedSummary = tool.trace(removeArgs, removed);
  assert.ok(removedSummary.includes(pick.dish.name), `removal trace should include "${pick.dish.name}", got: ${removedSummary}`);
});

test("Zod input validation rejects malformed tool arguments", () => {
  const user = makeUser();
  // Missing required field
  const missing = run("add_to_cart", user, {});
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.error, /Invalid input for add_to_cart: dish_id/);
  // Wrong type
  const wrongType = run("search_restaurants", user, { limit: 999 });
  assert.equal(wrongType.ok, false);
  if (!wrongType.ok) assert.match(wrongType.error, /Invalid input/);
  // Wrong number of arguments on get_menu
  const badMenu = run("get_menu", user, { restaurant_id: "" });
  assert.equal(badMenu.ok, false);
  // Unknown tool
  assert.throws(() => executeTool(user, "drop_table", {}), /Unknown tool/i);
});

test("seedDemoUser creates the demo login with a usual order", () => {
  c.seedDemoUser();
  c.seedDemoUser(); // idempotent
  const token = c.login("demo@twiggy.test", "demo12345");
  const demo = c.userFromToken(token)!;
  assert.equal(demo.city, "Mumbai");
  assert.equal(demo.diet, "veg");
  assert.ok(demo.allergens.includes("peanut"));
  const usual = c.getUsualOrder(demo);
  assert.ok(usual, "demo account should have a usual order");
  assert.ok(usual!.items.length >= 1);
  assert.ok(c.violation(demo, c.getDish(usual!.items[0].dish_id)!) === "");
});

test("weather module maps WMO codes to conditions, labels, headlines and dish ideas", async () => {
  const w = await import("../src/weather.ts");
  // Clear / cloud / fog / drizzle / rain / snow / thunderstorm
  assert.equal(w.weatherConditionFromCode(0), "clear");
  assert.equal(w.weatherConditionFromCode(1), "clear");
  assert.equal(w.weatherConditionFromCode(2), "cloudy");
  assert.equal(w.weatherConditionFromCode(3), "cloudy");
  assert.equal(w.weatherConditionFromCode(45), "fog");
  assert.equal(w.weatherConditionFromCode(48), "fog");
  for (const code of [51, 53, 55, 56, 57]) assert.equal(w.weatherConditionFromCode(code), "drizzle");
  for (const code of [61, 63, 65, 66, 67, 80, 81, 82]) assert.equal(w.weatherConditionFromCode(code), "rain");
  for (const code of [71, 73, 75, 77, 85, 86]) assert.equal(w.weatherConditionFromCode(code), "snow");
  for (const code of [95, 96, 99]) assert.equal(w.weatherConditionFromCode(code), "thunderstorm");
  // Temperature / humidity refine clear-sky codes.
  assert.equal(w.weatherConditionFromCode(0, 39, 30), "hot");
  assert.equal(w.weatherConditionFromCode(0, 40, 85), "hot", "heat wins over humidity");
  assert.equal(w.weatherConditionFromCode(1, 8, 50), "cold");
  assert.equal(w.weatherConditionFromCode(1, 30, 82), "humid");
  assert.equal(w.weatherConditionFromCode(1, 27, 82), "clear");
  assert.equal(w.weatherConditionFromCode(1, 30, 50), "clear");
  assert.equal(w.weatherConditionFromCode("nonsense"), "cloudy");
  // Rain/fog etc. are decided by the code even when it feels hot.
  assert.equal(w.weatherConditionFromCode(65, 41, 90), "rain");
  assert.equal(w.weatherConditionFromCode("not-a-code", 30, 80), "cloudy");

  // Labels and headlines exist for every condition.
  assert.equal(w.weatherCodeLabel(0, "hot"), "Hot & sunny");
  assert.equal(w.weatherCodeLabel(0, "cold"), "Clear & chilly");
  assert.equal(w.weatherCodeLabel(2, "cold"), "Chilly");
  assert.equal(w.weatherCodeLabel(0, "humid"), "Warm & humid");
  assert.equal(w.weatherCodeLabel(0, "clear"), "Clear sky");
  assert.equal(w.weatherCodeLabel(1, "clear"), "Mainly clear");
  assert.equal(w.weatherCodeLabel(61, "rain"), "Light rain");
  assert.equal(w.weatherCodeLabel(95, "thunderstorm"), "Thunderstorm");
  for (const cond of [
    "clear",
    "cloudy",
    "fog",
    "drizzle",
    "rain",
    "thunderstorm",
    "snow",
    "hot",
    "cold",
    "humid",
  ] as const) {
    assert.ok(w.weatherHeadline(cond).length > 10, `headline for ${cond}`);
    const ideas = w.buildWeatherSuggestions(cond);
    assert.ok(Array.isArray(ideas) && ideas.length >= 2, `ideas for ${cond}`);
    assert.equal(new Set(ideas).size, ideas.length);
    // Each idea is a plain Genie prompt with a rupee price, not an internal id.
    for (const idea of ideas) assert.match(idea, /under ₹\d+/);
    // Fresh array every call so callers can't mutate shared state.
    ideas.push("mutated");
    assert.ok(!w.buildWeatherSuggestions(cond).includes("mutated"));
  }
  assert.deepEqual(w.buildWeatherSuggestions("rain"), [
    "pav bhaji under ₹250",
    "masala dosa under ₹300",
    "millet khichdi under ₹300",
  ]);
  assert.ok(w.buildWeatherSuggestions("hot").some((x) => x.includes("sprouts chaat")));
  assert.ok(w.buildWeatherSuggestions("rain")[0].includes("pav bhaji"));
});

test("weatherForPlace fails open when disabled or given bad coordinates", async () => {
  const w = await import("../src/weather.ts");
  const saved = process.env.WEATHER_DISABLED;
  try {
    process.env.WEATHER_DISABLED = "1";
    assert.equal(await w.weatherForPlace({ city: "Mumbai", lat: 19.07, lng: 72.87 }), null);
    delete process.env.WEATHER_DISABLED;
    // Invalid input resolves to null before any network call is attempted.
    assert.equal(await w.weatherForPlace({ city: "", lat: 19.07, lng: 72.87 }), null);
    assert.equal(await w.weatherForPlace({ city: "Mumbai", lat: Number.NaN, lng: 72.87 }), null);
    assert.equal(await w.weatherForPlace({ city: "Mumbai", lat: 19.07, lng: Number.POSITIVE_INFINITY }), null);
  } finally {
    if (saved === undefined) delete process.env.WEATHER_DISABLED;
    else process.env.WEATHER_DISABLED = saved;
    w.resetWeatherCache();
  }
});

test("front-end helper scripts stay in sync with server rules and load before app.js", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const pub = (rel: string) => new URL(`../public/${rel}`, import.meta.url);

  // password-ui.js runs as a classic browser script; load it in a tiny sandbox.
  const pwCtx: any = { window: {}, document: { getElementById: () => null, querySelector: () => null } };
  runInNewContext(readFileSync(pub("password-ui.js"), "utf8"), pwCtx);
  const ui = pwCtx.window.TwiggyPassword;
  assert.ok(ui, "password-ui.js exposes window.TwiggyPassword");
  const samples = [
    "", "short1!", "alllowercase1!", "ALLUPPERCASE1!", "NoNumbers!!", "NoSymbols123",
    "Has space 1A", "Twiggy@2026", "Twiggy@20261", "Abcdef1!", "Abcdef1!xyz",
    "Twiggy##2026", "Twiggy 2026!", "A1!aaaaa", "A1!aaaaaaaaaaaaaaaa",
  ];
  for (const sample of samples) {
    const server = c.passwordProblem(sample);
    const client = ui.passwordProblem(sample) || null;
    assert.equal(client, server, `client/server password rule agree for ${JSON.stringify(sample)}`);
  }
  assert.equal(ui.PASSWORD_MESSAGE, c.passwordProblem("weak"));
  assert.equal(ui.passwordProblem("Twiggy@2026"), "");

  // mcp-setup.js is self-contained: snippet builders need no app state.
  const mcpCtx: any = {
    window: { location: { origin: "http://localhost:3999", protocol: "http:" } },
    navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0)", platform: "Win32" },
    document: { getElementById: () => null },
    btoa: (s: string) => Buffer.from(s, "utf8").toString("base64"),
  };
  runInNewContext(readFileSync(pub("mcp-setup.js"), "utf8"), mcpCtx);
  const mcp = mcpCtx.window.TwiggyMcpSetup;
  assert.ok(mcp && typeof mcp.powershellSetupCommand === "function" && typeof mcp.showMcpMethod === "function");
  assert.equal(mcp.mcpClaudeConnectorUrl(), "https://twiggy-genie-vmls.onrender.com/mcp");
  assert.match(mcp.powershellSetupCommand("cursor", "tok"), /\.cursor/);
  assert.match(mcp.powershellSetupCommand("claude", "tok"), /claude_desktop_config\.json/);
  assert.match(mcp.cursorInstallUrl("tok"), /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=twiggy-genie&config=/);

  // index.html loads both helpers before the main controller, and every local script exists.
  const html = readFileSync(pub("index.html"), "utf8");
  const order = ["/password-ui.js", "/mcp-setup.js", "/app.js"].map((src) => html.indexOf(`src="${src}"`));
  assert.ok(order.every((i) => i > 0), "all three scripts are referenced");
  assert.ok(order[0] < order[1] && order[1] < order[2], "helpers load before app.js");
  for (const rel of ["password-ui.js", "mcp-setup.js", "app.js"]) assert.ok(existsSync(pub(rel)), `${rel} exists`);
});
