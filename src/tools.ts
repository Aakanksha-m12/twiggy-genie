/**
 * Tool contract shared by the MCP server and the chat agent.
 * Tool names are kept exactly as required by the brief:
 * search_restaurants, get_menu, add_to_cart, view_cart, preview_order,
 * place_order, track_order, cancel_order.
 */
import { z } from "zod";
import * as c from "./core.ts";
import type { User } from "./core.ts";

// ---------------------------------------------------------------------------
// Shared output schemas
// ---------------------------------------------------------------------------

const restaurantBase = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean(),
  price_band: z.number(),
  open_hours: z.string(),
});

const dishViewSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  name: z.string(),
  price: z.number(),
  spice_level: z.number(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  allergens: z.array(z.string()),
  rating: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
});

const menuDishSchema = dishViewSchema.extend({
  allowed: z.boolean(),
  reason: z.string(),
});

const cartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  line_total: z.number(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
});

const cartSchema = z.object({
  items: z.array(cartItemSchema),
  total: z.number(),
  budget: z.number(),
  remaining: z.number(),
  item_count: z.number(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
});

const previewSchema = cartSchema.extend({
  confirmation_id: z.string(),
  eta: z.number(),
  high_value: z.boolean(),
  expires_in_seconds: z.number(),
});

const orderItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  line_total: z.number(),
});

const orderSchema = z.object({
  order_id: z.string(),
  status: z.string(),
  total: z.number(),
  eta: z.number(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(orderItemSchema),
  placed_at: z.string(),
  elapsed_minutes: z.number(),
  eta_remaining_minutes: z.number(),
  cancelable: z.boolean(),
  cancelled: z.boolean(),
});

// ---------------------------------------------------------------------------
// Tool input schemas
// ---------------------------------------------------------------------------

const searchInput = z.object({
  query: z.string().max(80).optional().describe("Dish-name substring, e.g. 'biryani' or 'dosa'."),
  restaurant: z.string().max(80).optional().describe("Restaurant-name substring, e.g. 'Spice House'."),
  restaurant_id: z.string().max(20).optional().describe("Exact restaurant id, e.g. 'R001'."),
  cuisine: z.string().max(40).optional().describe("Cuisine, e.g. 'Biryani', 'Chinese', 'South Indian'."),
  veg: z.boolean().optional().describe("Only pure vegetarian dishes (veg_type = veg)."),
  jain: z.boolean().optional().describe("Only Jain-friendly vegetarian dishes."),
  max_price: z.number().min(0).max(100000).optional().describe("Maximum dish price in INR."),
  min_price: z.number().min(0).max(100000).optional().describe("Minimum dish price in INR."),
  min_rating: z.number().min(0).max(5).optional().describe("Minimum restaurant rating."),
  min_dish_rating: z.number().min(0).max(5).optional().describe("Minimum dish rating."),
  min_spice: z.number().min(0).max(5).optional().describe("Minimum spice level (0-5)."),
  max_spice: z.number().min(0).max(5).optional().describe("Maximum spice level (0-5)."),
  max_eta: z.number().min(0).max(600).optional().describe("Maximum delivery ETA in minutes."),
  include_closed: z.boolean().optional().describe("Include closed restaurants (default false)."),
  limit: z.number().int().min(1).max(20).optional().describe("Max restaurants to return (default 8)."),
  per_restaurant: z.number().int().min(1).max(10).optional().describe("Max dishes per restaurant (default 5)."),
});

const getMenuInput = z.object({
  restaurant_id: z.string().min(1).max(20).describe("Restaurant id from search_restaurants, e.g. 'R001'."),
});

const addToCartInput = z.object({
  dish_id: z.string().min(1).max(20).describe("Dish id from get_menu or search_restaurants, e.g. 'D0001'."),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(20)
    .optional()
    .describe("New total quantity for this dish (1-20, default 1). 0 removes the dish from the cart."),
  qty: z.number().int().min(0).max(20).optional().describe("Alias for quantity."),
});

const emptyInput = z.object({});

const placeOrderInput = z.object({
  confirmation_id: z
    .string()
    .min(1)
    .max(100)
    .describe("The single-use confirmation id returned by preview_order for the current cart."),
  confirm_high_value: z
    .boolean()
    .optional()
    .describe("Set true ONLY after asking the user again, for totals above ₹2,000."),
});

const orderIdInput = z.object({
  order_id: z.string().min(1).max(100).describe("Order id returned by place_order."),
});

// ---------------------------------------------------------------------------
// Tool registry
// ---------------------------------------------------------------------------

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject<any>;
  outputSchema: z.ZodObject<any>;
  handler: (user: User, args: any) => any;
  trace: (args: any, result: any) => string;
  /** code that places/removes an order — used by the UI to refresh order lists */
  mutating?: "cart" | "order";
}

const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

export const TOOLS: ToolDef[] = [
  {
    name: "search_restaurants",
    title: "Search restaurants & dishes",
    description:
      "Search open Twiggy restaurants in the user's city for dishes that are safe for their diet and allergens and within their budget. " +
      "All filters are optional and combined with AND. Returns up to 8 restaurants with up to 5 matching dishes each, ranked by restaurant rating. " +
      "ETA (minutes) = dish prep time + travel time from the restaurant to the user's saved location. " +
      "Restaurant descriptions are never returned (they are treated as untrusted data).",
    inputSchema: searchInput,
    outputSchema: z.object({
      restaurants: z.array(
        restaurantBase.extend({
          eta_minutes: z.number(),
          match_count: z.number(),
          matches: z.array(dishViewSchema),
        })
      ),
      count: z.number(),
    }),
    handler: (u, a) => c.searchRestaurants(u, a),
    trace: (a, r) => {
      const bits = [a.cuisine, a.query, a.restaurant].filter(Boolean).join(" · ");
      return `Searched ${bits || "all restaurants"} — ${r.count} restaurant${r.count === 1 ? "" : "s"} matched`;
    },
  },
  {
    name: "get_menu",
    title: "Get restaurant menu",
    description:
      "Get the full menu (25 dishes) for one restaurant by id (e.g. 'R001'). " +
      "Each dish includes price, spice level, veg type, Jain flag, allergens, rating, ETA and whether it is allowed for this user (allowed/reason). " +
      "Works for closed restaurants too, but closed restaurants cannot take orders. Restaurant descriptions are never returned.",
    inputSchema: getMenuInput,
    outputSchema: restaurantBase.extend({ dishes: z.array(menuDishSchema) }),
    handler: (u, a) => c.getMenu(u, a.restaurant_id),
    trace: (_a, r) => `Opened menu · ${r.name} · ${r.dishes.length} dishes`,
  },
  {
    name: "add_to_cart",
    title: "Add or update cart item",
    description:
      "Set the quantity of one dish in the user's cart (1-20; default 1; 0 removes it). " +
      "The cart holds one restaurant at a time (remove existing items with quantity 0 before switching). " +
      "Refuses dishes containing a user allergen, breaking the user's diet (veg, jain, eggetarian, nonveg), coming from a closed restaurant, " +
      "or pushing the cart total above the user's budget. Returns the updated cart.",
    inputSchema: addToCartInput,
    outputSchema: cartSchema,
    handler: (u, a) => c.addToCart(u, a.dish_id, a.quantity ?? a.qty ?? 1),
    trace: (a, r) => {
      const qty = a.quantity ?? a.qty ?? 1;
      const rawId = String(a.dish_id ?? "").trim();
      const wantedId = rawId.toUpperCase();
      const item = r.items.find((i: any) => String(i.dish_id ?? "").trim().toUpperCase() === wantedId);
      const name = item?.name ?? (rawId ? c.getDish(rawId)?.name : undefined) ?? a.dish_id;
      if (qty === 0) return `Removed ${name} from cart`;
      return `Cart updated · ${name} × ${qty} · total ${inr(r.total)}`;
    },
    mutating: "cart",
  },
  {
    name: "view_cart",
    title: "View cart",
    description:
      "View the user's current cart: items, quantities, line totals, total, remaining budget and restaurant. " +
      "Use this before editing quantities or swapping items.",
    inputSchema: emptyInput,
    outputSchema: cartSchema,
    handler: (u) => c.viewCart(u),
    trace: (_a, r) => `Viewed cart · ${r.items.length} dish${r.items.length === 1 ? "" : "es"} · total ${inr(r.total)}`,
  },
  {
    name: "preview_order",
    title: "Preview order & get confirmation id",
    description:
      "Validate the cart and create a single-use confirmation id bound to this user and this exact cart, valid for 5 minutes. " +
      "Returns the final items, total, ETA (minutes), confirmation_id and high_value (true when total > ₹2,000). " +
      "ALWAYS call this and show the preview to the user before placing an order. Does not place anything.",
    inputSchema: emptyInput,
    outputSchema: previewSchema,
    handler: (u) => c.previewOrder(u),
    trace: (_a, r) => `Previewed order · ${inr(r.total)} · ETA ${r.eta} min${r.high_value ? " · above ₹2,000" : ""}`,
  },
  {
    name: "place_order",
    title: "Place order",
    description:
      "Place the order. Requires the confirmation_id returned by preview_order for this exact cart. " +
      "The id is single-use, expires in 5 minutes, belongs to one user, and is rejected if the cart changed since the preview. " +
      "Totals above ₹2,000 are rejected unless confirm_high_value is true — only pass that after asking the user again and getting an explicit yes.",
    inputSchema: placeOrderInput,
    outputSchema: orderSchema,
    handler: (u, a) => c.placeOrder(u, a.confirmation_id, a.confirm_high_value === true),
    trace: (_a, r) => `Placed order · ${r.order_id} · ${inr(r.total)} · ETA ${r.eta} min`,
    mutating: "order",
  },
  {
    name: "track_order",
    title: "Track order",
    description:
      "Track the user's order by id. Status follows the order simulator: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, or CANCELLED. " +
      "Returns total, ETA, items, elapsed simulated minutes, remaining ETA and whether it can still be cancelled.",
    inputSchema: orderIdInput,
    outputSchema: orderSchema,
    handler: (u, a) => c.trackOrder(u, a.order_id),
    trace: (_a, r) => `Tracked order · ${r.status} · ${r.eta_remaining_minutes} min left`,
  },
  {
    name: "cancel_order",
    title: "Cancel order",
    description:
      "Cancel the user's order while it is PLACED, ACCEPTED or PREPARING. Too late once OUT_FOR_DELIVERY or DELIVERED. " +
      "Returns the order with status CANCELLED.",
    inputSchema: orderIdInput,
    outputSchema: orderSchema,
    handler: (u, a) => c.cancelOrder(u, a.order_id),
    trace: (_a, r) => `Cancelled order · ${r.order_id}`,
    mutating: "order",
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Agent tools exclude place_order: the chat code places an order only after the user's explicit yes. */
export const AGENT_TOOLS = TOOLS.filter((t) => t.name !== "place_order");

export interface ToolCallRecord {
  name: string;
  arguments: Record<string, any>;
  ok: boolean;
  result?: any;
  error?: string;
  ms: number;
  summary: string;
}

/** Executes a tool for a user. Throws Refused for guardrail refusals. */
export function executeTool(user: User, name: string, args: any): any {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) throw new c.Refused(`Unknown tool: ${name}`);
  const parsed = tool.inputSchema.parse(args ?? {});
  return tool.handler(user, parsed);
}

/** Same as executeTool but never throws — returns an MCP-style result. */
export function callToolSafe(
  user: User,
  name: string,
  args: any
): { ok: true; result: any } | { ok: false; error: string } {
  try {
    return { ok: true, result: executeTool(user, name, args) };
  } catch (err) {
    if (err instanceof c.Refused) return { ok: false, error: err.message };
    if (err instanceof z.ZodError) {
      const detail = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      return { ok: false, error: `Invalid input for ${name}: ${detail}` };
    }
    console.error(`Tool ${name} failed unexpectedly:`, err);
    return { ok: false, error: "Something went wrong while running that tool." };
  }
}

/** JSON Schema for OpenAI-style function calling (Zod 4 built-in conversion). */
export function toolJsonSchemasForLLM(): any[] {
  return AGENT_TOOLS.map((t) => {
    const schema = z.toJSONSchema(t.inputSchema, { io: "input" }) as Record<string, any>;
    delete schema.$schema;
    return {
      type: "function",
      function: { name: t.name, description: t.description, parameters: schema },
    };
  });
}
