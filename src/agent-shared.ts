/**
 * Shared types, session store and formatting helpers for Genie (the agent).
 * Kept separate so agent.ts (router + small handlers) and agent-order.ts
 * (planner, refusal explainer, swap, LLM hand-off) stay easy to read.
 */
import * as c from "./core.ts";
import type { CartItemView, CartView, OrderView, PreviewView, User } from "./core.ts";
import { TOOL_BY_NAME, callToolSafe, type ToolCallRecord } from "./tools.ts";
import { contentTokens, type Candidate, type ParsedRequest } from "./planner.ts";

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

export interface PendingPreviewState {
  confirmation_id: string;
  items: { dish_id: string; name: string; qty: number; price: number; line_total: number }[];
  total: number;
  eta: number;
  high_value: boolean;
  restaurant_id: string | null;
  restaurant_name: string | null;
  created_at: number;
  expires_at: number;
}

export interface OfferItem {
  dish_id: string;
  name: string;
  price: number;
  restaurant_id: string;
  restaurant_name: string;
  qty: number;
  eta?: number;
}

export interface Offer {
  kind: "alternative" | "replace";
  items: OfferItem[];
}

export interface ChatSession {
  userId: string;
  history: { role: "user" | "assistant"; content: string }[];
  pending?: PendingPreviewState;
  offer?: Offer;
  lastRestaurantId?: string;
  updatedAt: number;
}

export type ChatMode = "rules" | "confirm" | "llm" | "llm-fallback";

export interface PublicPending {
  confirmation_id: string;
  total: number;
  eta: number;
  high_value: boolean;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: { dish_id: string; name: string; qty: number; price: number; line_total: number }[];
  expires_in_seconds: number;
}

export interface ChatResult {
  reply: string;
  trace: string[];
  tool_calls: { name: string; arguments: Record<string, any>; ok: boolean; ms: number; summary: string; error?: string }[];
  tokens: { prompt: number; completion: number; total: number };
  cost_usd: number;
  cart: CartView;
  pending: PublicPending | null;
  mode: ChatMode;
  order?: OrderView;
}

export type ChatEvent =
  | { type: "status"; text: string }
  | { type: "tool"; name: string; ok: boolean; summary: string; ms: number }
  | { type: "token"; text: string };

export interface Turn {
  user: User;
  session: ChatSession;
  text: string;
  lower: string;
  trace: string[];
  calls: ToolCallRecord[];
  run: (name: string, args?: Record<string, any>) => { ok: true; result: any } | { ok: false; error: string };
  mode: ChatMode;
  tokens: { prompt: number; completion: number; total: number };
  cost: number;
  events?: (e: ChatEvent) => void;
  order?: OrderView;
}

const sessions = new Map<string, ChatSession>();
const MAX_SESSIONS = 5000;

export function getSession(userId: string): ChatSession {
  let s = sessions.get(userId);
  if (!s) {
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    s = { userId, history: [], updatedAt: Date.now() };
    sessions.set(userId, s);
  }
  s.updatedAt = Date.now();
  return s;
}

export function resetSessions(): void {
  sessions.clear();
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

export function istHour(): number {
  try {
    const h = Number(
      new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }).format(new Date())
    );
    return Number.isFinite(h) ? h % 24 : 12;
  } catch {
    return new Date().getHours();
  }
}

export function timeOfDayWord(): string {
  const h = istHour();
  if (h < 10) return "breakfast";
  if (h < 12) return "mid-morning snack";
  if (h < 15) return "lunch";
  if (h < 18) return "evening snack";
  if (h < 21) return "dinner";
  return "late-night snack";
}

export function previewTtlMs(): number {
  const n = Number(process.env.PREVIEW_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60 * 1000;
}

export function pendingFromPreview(p: PreviewView): PendingPreviewState {
  const now = Date.now();
  return {
    confirmation_id: p.confirmation_id,
    items: p.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      qty: i.qty,
      price: i.price,
      line_total: i.line_total,
    })),
    total: p.total,
    eta: p.eta,
    high_value: p.high_value,
    restaurant_id: p.restaurant_id,
    restaurant_name: p.restaurant_name,
    created_at: now,
    expires_at: now + previewTtlMs(),
  };
}

export function publicPending(p: PendingPreviewState | undefined): PublicPending | null {
  if (!p) return null;
  return {
    confirmation_id: p.confirmation_id,
    total: p.total,
    eta: p.eta,
    high_value: p.high_value,
    restaurant_id: p.restaurant_id,
    restaurant_name: p.restaurant_name,
    items: p.items,
    expires_in_seconds: Math.max(0, Math.round((p.expires_at - Date.now()) / 1000)),
  };
}

export function confirmationTail(p: PendingPreviewState): string {
  if (p.high_value) {
    return (
      `⚠️ That's ${inr(p.total)} — above ₹2,000, so I need one more explicit confirmation. ` +
      `Reply "yes, confirm" to place it (or tell me what to change).`
    );
  }
  return `Shall I place this order? Reply "yes" to confirm, or tell me what to change.`;
}

export function previewReply(t: Turn, p: PendingPreviewState, lead?: string): string {
  const u = t.user;
  const lines: string[] = [];
  if (lead) lines.push(lead, "");
  lines.push("Here's your order preview:");
  for (const i of p.items) {
    lines.push(
      `• ${i.qty} × ${i.name} — ${inr(i.price)} each${i.qty > 1 ? ` = ${inr(i.line_total)}` : ""}`
    );
  }
  lines.push(`From ${p.restaurant_name} · ETA ${p.eta} min · Total ${inr(p.total)} (budget ${inr(u.budget)})`);
  const checks: string[] = [`fits your ${u.diet} diet`];
  if (u.allergens.length) checks.push(`free of ${u.allergens.join(", ")}`);
  checks.push("within budget");
  lines.push(`✓ Checked in code: ${checks.join(" · ")}.`);
  lines.push("");
  lines.push(confirmationTail(p));
  return lines.join("\n");
}

export function placedReply(o: OrderView): string {
  return [
    "Order placed! 🎉",
    `• Order ID: ${o.order_id}`,
    `• ${o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} from ${o.restaurant_name}`,
    `• Total ${inr(o.total)} · ETA ~${o.eta} min (simulator time) · Status: ${o.status}`,
    "",
    `Track it any time — say "track my order" or watch the live tracker in the side panel. It moves PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, and you can cancel while it's still PREPARING.`,
  ].join("\n");
}

export function trackReply(o: OrderView): string {
  const emoji: Record<string, string> = {
    PLACED: "🧾",
    ACCEPTED: "✅",
    PREPARING: "👨‍🍳",
    OUT_FOR_DELIVERY: "🛵",
    DELIVERED: "🎉",
    CANCELLED: "❌",
  };
  const lines = [
    `${emoji[o.status] ?? "•"} Order ${o.order_id} is ${o.status}.`,
    `• ${o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} from ${o.restaurant_name} — ${inr(o.total)}`,
  ];
  if (o.status === "DELIVERED") lines.push("Delivered — enjoy your meal!");
  else if (o.status === "CANCELLED") lines.push("This order was cancelled.");
  else lines.push(`ETA ${o.eta} min · about ${o.eta_remaining_minutes} min left in simulated time.`);
  if (o.cancelable) lines.push(`You can still cancel — just say "cancel order".`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Turn construction
// ---------------------------------------------------------------------------

export function createTurn(
  user: User,
  session: ChatSession,
  text: string,
  events?: (e: ChatEvent) => void
): Turn {
  const trace: string[] = [];
  const calls: ToolCallRecord[] = [];
  const turn: Turn = {
    user,
    session,
    text,
    lower: text.toLowerCase(),
    trace,
    calls,
    run: () => ({ ok: false, error: "Tool runner not ready." }),
    mode: "rules",
    tokens: { prompt: 0, completion: 0, total: 0 },
    cost: 0,
    events,
  };
  turn.run = (name: string, args: Record<string, any> = {}) => {
    const started = Date.now();
    const res = callToolSafe(user, name, args);
    const ms = Date.now() - started;
    const tool = TOOL_BY_NAME.get(name);
    if (res.ok) {
      let summary = name;
      try {
        summary = tool?.trace(args, res.result) ?? name;
      } catch {
        summary = name;
      }
      trace.push(`${name} → ${summary}`);
      calls.push({ name, arguments: { ...args }, ok: true, ms, summary, result: res.result });
      events?.({ type: "tool", name, ok: true, summary, ms });
    } else {
      trace.push(`${name} ✗ ${res.error}`);
      calls.push({ name, arguments: { ...args }, ok: false, ms, summary: res.error, error: res.error });
      events?.({ type: "tool", name, ok: false, summary: res.error, ms });
    }
    return res;
  };
  return turn;
}

export function buildResult(t: Turn, reply: string): ChatResult {
  const pending = publicPending(t.session.pending);
  return {
    reply,
    trace: t.trace,
    tool_calls: t.calls.map((call) => ({
      name: call.name,
      arguments: call.arguments,
      ok: call.ok,
      ms: call.ms,
      summary: call.summary,
      ...(call.error ? { error: call.error } : {}),
    })),
    tokens: t.tokens,
    cost_usd: t.cost,
    cart: c.viewCart(t.user),
    pending,
    mode: t.mode,
    ...(t.order ? { order: t.order } : {}),
  };
}

// ---------------------------------------------------------------------------
// Cart & preview helpers shared by handlers
// ---------------------------------------------------------------------------

/** Empties the cart through the normal tool executor (keeps the trace honest). */
export function clearCartViaTools(t: Turn): void {
  const cart = c.viewCart(t.user);
  for (const item of cart.items) {
    t.run("add_to_cart", { dish_id: item.dish_id, quantity: 0 });
  }
}

/** Creates a fresh preview for the current cart, stores it as pending, returns the reply. */
export function finalizePreview(t: Turn, lead?: string): string {
  const prev = t.run("preview_order", {});
  if (!prev.ok) return `I couldn't create the order preview: ${prev.error}`;
  t.session.pending = pendingFromPreview(prev.result as PreviewView);
  t.session.offer = undefined;
  return previewReply(t, t.session.pending, lead);
}

/** Matches cart items named in free text (e.g. "remove the dosa"). */
export function matchCartItemsByName(cart: CartView, text: string): CartItemView[] {
  const tokens = contentTokens(text);
  if (!tokens.length) return [];
  const all = cart.items.filter((i) => tokens.every((tok) => i.name.toLowerCase().includes(tok)));
  if (all.length) return all;
  return cart.items.filter((i) => tokens.some((tok) => tok.length > 2 && i.name.toLowerCase().includes(tok)));
}

export function offerItemsFromCandidates(parsed: ParsedRequest, cands: Candidate[]): OfferItem[] {
  const qty = parsed.qty || 1;
  return cands.slice(0, 3).map((x) => ({
    dish_id: x.dish.id,
    name: x.dish.name,
    price: x.dish.price,
    restaurant_id: x.restaurant.id,
    restaurant_name: x.restaurant.name,
    qty,
    eta: x.eta,
  }));
}

/**
 * Shows 2–3 safe alternatives and remembers them as an offer so the user can
 * accept with "yes", "option 2" or the dish name. Clears any pending preview.
 */
export function presentAlternatives(
  t: Turn,
  parsed: ParsedRequest,
  cands: Candidate[],
  lead: string
): string {
  const items = offerItemsFromCandidates(parsed, cands);
  if (!items.length) return lead;
  t.session.offer = { kind: "alternative", items };
  t.session.pending = undefined;
  const lines = [lead, "", "Safe options for you:"];
  items.forEach((it, i) => {
    const total = it.price * it.qty;
    lines.push(
      `${i + 1}. ${it.qty > 1 ? `${it.qty} × ` : ""}${it.name} — ${inr(total)}${it.qty > 1 ? ` (${inr(it.price)} each)` : ""} · ${it.restaurant_name}${it.eta ? ` · ETA ${it.eta} min` : ""}`
    );
  });
  const heavy = items.some((it) => it.price * it.qty > c.HIGH_VALUE_LIMIT);
  if (heavy) {
    lines.push("", "Heads up: anything above ₹2,000 needs a second explicit \"yes, confirm\" before I place it.");
  }
  lines.push("", "Would you like me to get one of these ready? Reply with a number or the dish name.");
  return lines.join("\n");
}
