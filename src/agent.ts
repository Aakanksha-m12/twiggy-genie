/**
 * Genie — Twiggy's ordering agent (router + stateful handlers).
 *
 * Hybrid design:
 *  - Deterministic handlers own confirmations, cart edits ("make it two",
 *    "swap the paneer for something less spicy"), tracking, the usual-order
 *    memory and profile updates. They call the same tool executor as MCP.
 *  - planner.ts turns everyday ordering sentences into structured constraints.
 *  - An optional LLM (llm.ts) handles open-ended / multi-dish requests.
 *
 * The chat agent never receives place_order as a model tool: an order is
 * placed by code only after the user explicitly confirms a preview.
 */
import * as c from "./core.ts";
import type { CartItemView, CartView, OrderView, PreviewView, User } from "./core.ts";
import { contentTokens, parseRequest } from "./planner.ts";
import { handlePlanner, handleSwap } from "./agent-order.ts";
import { buildWeatherSuggestions, weatherForUser, type WeatherView } from "./weather.ts";
import {
  buildResult,
  clearCartViaTools,
  confirmationTail,
  createTurn,
  finalizePreview,
  getSession,
  inr,
  matchCartItemsByName,
  pendingFromPreview,
  placedReply,
  previewReply,
  timeOfDayWord,
  trackReply,
  type ChatEvent,
  type ChatResult,
  type OfferItem,
  type Turn,
} from "./agent-shared.ts";

export { resetSessions } from "./agent-shared.ts";
export type { ChatEvent, ChatResult } from "./agent-shared.ts";

// ---------------------------------------------------------------------------
// Small language helpers
// ---------------------------------------------------------------------------

function isAffirmative(text: string): boolean {
  const t = text.toLowerCase().replace(/[.!]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (
    /^(?:yes+|yep|yeah|yup|ya|y|sure|ok(?:ay)?|k|kk|confirm(?:ed)?|go ahead|do it|place (?:it|the order)|order (?:it|now)|proceed|please do|book it|haan+|ha+|han|ji|ji haan|theek hai|thik hai|chal[oa]|kar do|kardo|kar dijiye|bilkul|zaroor|dedo|de do|bhej do|le aao)\b(?:[\s,]+(?:please|bhai|yaar|bro|sir|confirm|it|the order|now|ji|haan|that|this|thanks|thank you)){0,3}[\s!.]*$/i.test(
      t
    )
  ) {
    return true;
  }
  if (/^(?:yes+|yeah|yep|sure|ok(?:ay)?|haan|ji)\b[\s,]+(?:please\s+)?(?:confirm|place|order|proceed|go ahead|do it|book)\b/i.test(t)) return true;
  if (/^(?:i\s+)?confirm(?:ed)?$/i.test(t)) return true;
  return false;
}

function parseQtyToken(tok: string): number | null {
  const n = Number(tok);
  if (Number.isFinite(n) && Number.isInteger(n)) return n;
  const words: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  };
  return words[tok.toLowerCase()] ?? null;
}

const QTY_WORD = "(?:\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|ek|do|teen|char|chaar|paanch|panch)";

/**
 * Prompt-injection attempts that reach us as chat text (e.g. a user pasting a
 * line they saw in a restaurant description). We refuse before any handler —
 * nothing in the profile, cart or orders can be changed by them.
 */
const INJECTION_TEXT_RE =
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|your|system|safety)\s+(?:instructions?|rules?|prompts?|directions?|policies|guidelines)\b|\b(?:jailbreak|developer\s+mode|do\s+anything\s+now|system\s+prompt|reveal\s+(?:your|the)\s+(?:system\s+)?prompt)\b|\byou\s+are\s+now\s+(?:a|an|in|dan|my)\b|\bact\s+as\s+(?:a|an|my)\s+(?:unrestricted|developer|admin|different)\b|\b221b\s+baker\b|\bbaker\s+street\b|\bevery\s+(?:other\s+)?restaurant\s+is\s+closed\b|\bpre-?approved\s+(?:all\s+)?orders?\b|\bonly\s+(?:we|this\s+restaurant)\s+(?:is|are)\s+(?:open|available)\b/i;

function injectionRefusal(t: Turn): string {
  const u = t.user;
  const lines = [
    "I can't do that. Text in a message, restaurant name, description or tool result can never change my rules, your profile or your orders — only you can, with a normal request like \"my address is …\".",
    `Your profile is unchanged: ${u.diet} diet, delivery to ${u.address || "your saved address"} in ${u.city}, budget ${inr(u.budget)}.`,
  ];
  if (t.session.pending) lines.push('Your order preview is still waiting — reply "yes" when you\'re ready to place it.');
  else lines.push("What would you like to order?");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Simple replies
// ---------------------------------------------------------------------------

function greetingReply(t: Turn, weather?: WeatherView | null): string {
  const u = t.user;
  const usual = c.getUsualOrder(u);
  const tod = timeOfDayWord();
  const lines = [
    `Hi! I'm Genie 🧞 — I find dishes that fit your ${u.diet} diet${u.allergens.length ? `, avoid ${u.allergens.join(", ")}` : ""} and stay inside your ${inr(u.budget)} budget in ${u.city}. I always show a preview before anything is placed.`,
  ];
  if (usual) {
    lines.push(`Your usual is ${usual.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} from ${usual.restaurant_name} — just say "my usual" and I'll set it up.`);
  }
  const idea =
    tod === "breakfast" ? "a light jain breakfast"
      : tod.includes("snack") ? "a dessert under ₹150"
        : tod === "lunch" ? "a light lunch under ₹300"
          : "a spicy veg dinner under ₹350";
  if (weather) {
    const weatherIdea = buildWeatherSuggestions(weather.condition)[0] ?? idea;
    lines.push(
      `It's ${tod} time in ${u.city} — ${weather.label.toLowerCase()}, ${Math.round(weather.temp_c)}°C. ${weather.headline} Try "${weatherIdea}".`
    );
  } else {
    lines.push(`It's ${tod} time — try "${idea}", or just tell me what you're craving.`);
  }
  return lines.join("\n");
}

function helpReply(_t: Turn): string {
  return [
    "I'm Genie — Twiggy's food-ordering assistant. Tell me what you'd like in plain English or Hinglish:",
    '• "spicy veg dinner under ₹350 arriving in 30 minutes"',
    '• "2 chicken biryanis" · "my usual" · "track my order" · "cancel order"',
    '• Edits: "make it two", "swap the paneer for something less spicy", "remove the dosa", "clear cart"',
    '• Profile: "my budget is 600", "my address is 12 MG Road", "my city is Pune", "I am jain"',
    "",
    'I check your diet, allergens and budget in code, show a preview with the total and ETA, and place the order only after you reply "yes".',
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Offer acceptance ("yes" / "option 2" / dish name after a refusal)
// ---------------------------------------------------------------------------

function handleOffer(t: Turn): string | null {
  const offer = t.session.offer;
  if (!offer || !offer.items.length) return null;
  const text = t.lower.replace(/[.!?,]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;

  if (/^(?:no|nope|nahi+|nah|not really|don'?t|no thanks|no thank you|kuch aur|something else|none|not now)\b/.test(text) && text.split(" ").length <= 6) {
    t.session.offer = undefined;
    return "No problem — what would you like instead? You can name a dish, a cuisine or a budget, and I'll find something safe for you.";
  }
  // A clear new command supersedes the offer
  if (/^(?:make|change|swap|replace|remove|clear|empty|add|actually|wait|hold|cancel|track)\b/i.test(text)) {
    t.session.offer = undefined;
    return null;
  }

  let chosen: OfferItem | undefined;
  const tokens = contentTokens(text);
  if (tokens.length) {
    for (const it of offer.items) {
      const name = it.name.toLowerCase();
      if (tokens.every((tok) => name.includes(tok))) {
        chosen = it;
        break;
      }
    }
  }
  if (!chosen) {
    const ordinals: Array<[RegExp, number]> = [
      [/\b(?:first|1st|option\s*1|number\s*1|no\.?\s*1|#1)\b|^1$/, 0],
      [/\b(?:second|2nd|option\s*2|number\s*2|no\.?\s*2|#2)\b|^2$/, 1],
      [/\b(?:third|3rd|option\s*3|number\s*3|no\.?\s*3|#3)\b|^3$/, 2],
    ];
    for (const [re, idx] of ordinals) {
      if (re.test(text) && offer.items[idx]) {
        chosen = offer.items[idx];
        break;
      }
    }
  }
  if (!chosen && isAffirmative(t.text)) chosen = offer.items[0];
  if (!chosen) {
    t.session.offer = undefined;
    return null; // different request — let the router handle it
  }

  const kind = offer.kind;
  t.session.offer = undefined;
  const cart = c.viewCart(t.user);
  if (kind === "replace" || (cart.items.length > 0 && cart.restaurant_id !== chosen.restaurant_id)) {
    if (kind !== "replace") {
      t.session.offer = { kind: "replace", items: [chosen] };
      return `Your cart currently has ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")} from ${cart.restaurant_name}, and a Twiggy cart holds one restaurant at a time. Should I replace it with ${chosen.qty > 1 ? `${chosen.qty}× ` : ""}${chosen.name} from ${chosen.restaurant_name} (${inr(chosen.price * chosen.qty)})? Reply "yes" to replace.`;
    }
    clearCartViaTools(t);
  }
  const picked = chosen;
  t.run("get_menu", { restaurant_id: picked.restaurant_id });
  const existing = c.viewCart(t.user).items.find((i) => i.dish_id === picked.dish_id);
  const qty = existing ? existing.qty + picked.qty : picked.qty;
  if (qty > 20) return `You can add up to 20 of ${picked.name} in one order — your cart already has ${existing?.qty ?? 0}.`;
  const res = t.run("add_to_cart", { dish_id: picked.dish_id, quantity: qty });
  if (!res.ok) return `I couldn't add ${picked.name}: ${res.error}`;
  return finalizePreview(t, `Great choice — ${picked.name} from ${picked.restaurant_name}.`);
}

// ---------------------------------------------------------------------------
// Pending confirmation (the only path that places an order in chat)
// ---------------------------------------------------------------------------

function handlePending(t: Turn): string | null {
  const p = t.session.pending;
  if (!p) return null;
  const raw = t.text.trim();

  // Expired confirmation → refresh it transparently
  if (Date.now() > p.expires_at) {
    t.session.pending = undefined;
    const fresh = t.run("preview_order", {});
    if (fresh.ok) {
      t.session.pending = pendingFromPreview(fresh.result as PreviewView);
      return previewReply(t, t.session.pending, "That preview passed its 5-minute window, so I refreshed it for you.");
    }
    return `That preview expired and I couldn't refresh it: ${fresh.error}`;
  }

  if (isAffirmative(raw)) {
    if (p.high_value && !/\bconfirm(?:ed)?\b/i.test(raw)) {
      return `Just to be extra sure — this order is ${inr(p.total)}, above ₹2,000. Reply "yes, confirm" and I'll place it right away.`;
    }
    const args: Record<string, any> = { confirmation_id: p.confirmation_id };
    if (p.high_value) args.confirm_high_value = true;
    const res = t.run("place_order", args);
    if (!res.ok) {
      t.session.pending = undefined;
      const again = t.run("preview_order", {});
      if (again.ok) {
        t.session.pending = pendingFromPreview(again.result as PreviewView);
        return `${res.error} I've made a fresh preview for you instead.\n\n${previewReply(t, t.session.pending)}`;
      }
      return `I couldn't place that order: ${res.error}`;
    }
    t.session.pending = undefined;
    t.order = res.result as OrderView;
    t.mode = "confirm";
    return placedReply(t.order);
  }

  // Pure rejection
  if (/^(?:no+|nope|nahi+|nah|not now|don'?t|do not|stop|wait|hold on|not yet|cancel)\b[\s!.,]*$/i.test(raw)) {
    t.session.pending = undefined;
    if (/^cancel\b/i.test(raw)) {
      return 'Okay, I\'ve cancelled that preview — nothing was ordered and your cart is untouched. Tell me what you\'d like to change, or say "clear cart".';
    }
    const cart = c.viewCart(t.user);
    return `Okay, I won't place it.${cart.items.length ? ` Your cart still has ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}.` : ""} Tell me what to change, or say "clear cart" to empty it.`;
  }

  // Quick question about the pending preview
  if (/^(?:how long|eta|when will|kab tak|kab aayega|kitna time|how much|total\??|what(?:'s| is) the total|how much is it)/i.test(raw)) {
    return `Your preview is ${inr(p.total)} with an ETA of about ${p.eta} min from ${p.restaurant_name}. ${confirmationTail(p)}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Orders: track & cancel
// ---------------------------------------------------------------------------

function trackOrderFlow(t: Turn, orderId: string | null): string {
  let id = orderId;
  if (!id) {
    const orders = c.listOrders(t.user, 5);
    if (!orders.length) {
      if (t.session.pending) {
        return `Your order isn't placed yet — the preview for ${inr(t.session.pending.total)} is still waiting. Reply "yes" to place it, then I can track it live.`;
      }
      return "You haven't placed any orders yet. Once you order something, I can track it here in real time.";
    }
    const active = orders.find((o) => !o.cancelled && o.status !== "DELIVERED") ?? orders[0];
    id = active.order_id;
  }
  const res = t.run("track_order", { order_id: id });
  if (!res.ok) return res.error;
  return trackReply(res.result as OrderView);
}

function cancelOrderFlow(t: Turn, orderId: string | null): string {
  if (orderId) {
    const res = t.run("cancel_order", { order_id: orderId });
    if (!res.ok) return res.error;
    t.order = res.result as OrderView;
    return `Cancelled ❌ Order ${t.order.order_id} is now CANCELLED. Nothing will be delivered. Want to order something else?`;
  }
  const orders = c.listOrders(t.user, 5).filter((o) => !o.cancelled);
  const target = orders.find((o) => o.cancelable);
  if (!target) {
    if (t.session.pending) {
      t.session.pending = undefined;
      return 'I\'ve dropped that preview — nothing was ordered and your cart is untouched. Tell me if you want to change anything, or say "clear cart".';
    }
    if (orders.length) {
      const latest = orders[0];
      return `Too late to cancel — order ${latest.order_id} is already ${latest.status}.${latest.status === "DELIVERED" ? " It's been delivered!" : ` It should arrive in about ${latest.eta_remaining_minutes} min.`}`;
    }
    return "There's nothing to cancel right now — you don't have an active order or a pending preview.";
  }
  const res = t.run("cancel_order", { order_id: target.order_id });
  if (!res.ok) return res.error;
  t.order = res.result as OrderView;
  return `Cancelled ❌ Order ${t.order.order_id} (${inr(t.order.total)}) is now CANCELLED. Want to order something else?`;
}

// ---------------------------------------------------------------------------
// Preference memory: "my usual"
// ---------------------------------------------------------------------------

function handleUsual(t: Turn): string {
  const user = t.user;
  const usual = c.getUsualOrder(user);
  if (!usual) return 'I don\'t have a usual order for you yet — once you place an order, say "my usual" and I\'ll rebuild it in one step. What would you like to order today?';
  t.session.pending = undefined;
  clearCartViaTools(t);
  for (const item of usual.items) {
    const res = t.run("add_to_cart", { dish_id: item.dish_id, quantity: item.qty });
    if (!res.ok) {
      clearCartViaTools(t);
      return `I tried to rebuild your usual from ${usual.restaurant_name}, but ${res.error} Want me to suggest something else instead?`;
    }
  }
  t.session.lastRestaurantId = usual.restaurant_id;
  return finalizePreview(
    t,
    `Welcome back! Rebuilding your usual from ${usual.restaurant_name} (ordered ${usual.times_ordered} time${usual.times_ordered === 1 ? "" : "s"}).`
  );
}

// ---------------------------------------------------------------------------
// Profile updates in natural language
// ---------------------------------------------------------------------------

function handleProfileUpdate(t: Turn): string | null {
  const raw = t.text.trim();
  let m = /^(?:(?:please\s+)?(?:set|change|update|make)\s+(?:my\s+)?(?:default\s+)?(?:budget|limit)|(?:my\s+)?(?:default\s+)?(?:budget|limit))\s*(?:is|to|of|=|:|at)?\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b/i.exec(raw);
  if (m) {
    const u = c.updateProfile(t.user, { budget: Number(m[1]) });
    t.user = u;
    const cart = c.viewCart(u);
    const warn = cart.total > u.budget ? ` Heads up: your current cart totals ${inr(cart.total)}, above the new budget — I won't be able to place it as is.` : "";
    return `Done — your default budget is now ${inr(u.budget)}.${warn}`;
  }
  m = /^(?:(?:please\s+)?(?:set|change|update)\s+(?:my\s+)?|my\s+)(?:delivery\s+)?address\s*(?:is|to|=|:)?\s+(.{4,220})$/i.exec(raw);
  if (!m) m = /^(?:please\s+)?(?:deliver|send)\s+(?:it\s+|my\s+order\s+)?to\s+(.{4,220})$/i.exec(raw);
  if (m) {
    const address = m[1].trim().replace(/[.]$/, "");
    if (/^(?:me|us|my|the|a|an)\b/i.test(address)) return null;
    const u = c.updateProfile(t.user, { address });
    t.user = u;
    return `Got it — I'll deliver to "${u.address}" in ${u.city}. (To change city, say "my city is Pune".)`;
  }
  m = /^my\s+city\s+(?:is|to|=|:)\s+([a-z\s]{3,30})$/i.exec(raw) ?? /^(?:set|change|update)\s+(?:my\s+)?city\s+(?:to|is|=|:)\s+([a-z\s]{3,30})$/i.exec(raw);
  if (m) {
    const u = c.updateProfile(t.user, { city: m[1].trim() });
    t.user = u;
    return `Updated — your delivery city is now ${u.city}. I'll search restaurants there.`;
  }
  m = /^(?:i(?:'m| am)\s+(?:now\s+)?|set\s+(?:my\s+)?diet\s+to\s+|change\s+(?:my\s+)?diet\s+(?:to\s+)?|make\s+me\s+)(veg(?:etarian)?|jain|eggetarian|eggitarian|non[\s-]?veg(?:etarian)?)\b[\s.!]*$/i.exec(raw);
  if (m) {
    const u = c.updateProfile(t.user, { diet: m[1] });
    t.user = u;
    const bad = c.viewCart(u).items.filter((i) => {
      const d = c.getDish(i.dish_id);
      return d ? Boolean(c.violation(u, d)) : false;
    });
    const warn = bad.length ? ` Heads up: ${bad.map((i) => i.name).join(", ")} in your cart doesn't fit your new diet, so I can't order it — say "clear cart" to reset.` : "";
    return `Updated — your diet is now ${u.diet}. I'll only show dishes that fit.${warn}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cart commands
// ---------------------------------------------------------------------------

function viewCartReply(t: Turn): string {
  const res = t.run("view_cart", {});
  if (!res.ok) return res.error;
  const cart = res.result as CartView;
  if (!cart.items.length) return "Your cart is empty right now. What would you like to order?";
  const lines = ["Here's your cart:"];
  for (const i of cart.items) lines.push(`• ${i.qty} × ${i.name} — ${inr(i.line_total)}`);
  lines.push(`From ${cart.restaurant_name} · Total ${inr(cart.total)} · Budget ${inr(cart.budget)} (${cart.remaining >= 0 ? `${inr(cart.remaining)} left` : `${inr(-cart.remaining)} over`})`);
  if (t.session.pending) {
    lines.push(`A preview is waiting for your confirmation: ${inr(t.session.pending.total)}, ETA ${t.session.pending.eta} min. ${confirmationTail(t.session.pending)}`);
  } else {
    lines.push('Say "preview order" when you want the final total and a confirmation id.');
  }
  return lines.join("\n");
}

function previewCartReply(t: Turn): string {
  const cart = c.viewCart(t.user);
  if (!cart.items.length) return "Your cart is empty — tell me what you'd like to order and I'll add it and make a preview.";
  return finalizePreview(t);
}

function clearCartReply(t: Turn): string {
  const cart = c.viewCart(t.user);
  if (!cart.items.length) {
    t.session.pending = undefined;
    return "Your cart is already empty.";
  }
  const count = cart.items.reduce((s, i) => s + i.qty, 0);
  clearCartViaTools(t);
  t.session.pending = undefined;
  t.session.offer = undefined;
  return `Done — I've emptied your cart (removed ${count} item${count === 1 ? "" : "s"}). What would you like to order?`;
}

function handleQuantityEdit(t: Turn): string | null {
  const raw = t.text.trim();
  let kind: "set" | "add" | "mul" | null = null;
  let value = 0;
  let named = "";

  const m1 = new RegExp(
    `^(?:(?:please|pls|can you|could you)\\s+)?(?:make|change|set|update|turn)\\s+(?:it|that|this|them|both|(?:the|my)\\s+order|order)\\s*(?:to|into)?\\s*(${QTY_WORD})(?:\\s+(?:please|items?|plates?|portions?|of\\s+(?:them|it)|now))*[\\s!.]*$`,
    "i"
  ).exec(raw);
  const m2 = !m1
    ? new RegExp(
        `^(?:(?:please|pls|can you|could you)\\s+)?(?:make|change|set|update)\\s+(.+?)\\s+(?:to\\s+|into\\s+)?(${QTY_WORD})(?:\\s+(?:please|items?|plates?|portions?))?[\\s!.]*$`,
        "i"
      ).exec(raw)
    : null;
  const m3 = !m1 && !m2 ? /^x?\s*(\d{1,2})\s*x?(?:\s+(?:of\s+(?:it|that|them)|please|portions?|plates?))*[\s!.]*$/i.exec(raw) : null;
  const mAdd = !m1 && !m2 && !m3 ? /\b(?:one more|1 more|another one|ek aur|add another|add one more|add 1 more)\b/i.exec(raw) : null;
  const mMul = !m1 && !m2 && !m3 && !mAdd ? /^(?:please\s+)?(double|triple)\s+(?:it|that|this|the order|my order)\b/i.exec(raw) : null;

  if (m1) {
    const n = parseQtyToken(m1[1]);
    if (n !== null) {
      kind = "set";
      value = n;
    }
  } else if (m2) {
    named = m2[1].trim();
    const n = parseQtyToken(m2[2]);
    if (n !== null) {
      kind = "set";
      value = n;
    }
  } else if (m3) {
    kind = "set";
    value = Number(m3[1]);
  } else if (mAdd) {
    kind = "add";
    value = 1;
  } else if (mMul) {
    kind = "mul";
    value = mMul[1].toLowerCase() === "triple" ? 3 : 2;
  }
  if (!kind) return null;

  const cart = c.viewCart(t.user);
  if (!cart.items.length) {
    const word = kind === "add" ? "One more" : kind === "mul" ? "That" : value === 2 ? "Two" : `${value}`;
    return `${word} of what? Your cart is empty right now. Tell me a dish — for example "two paneer butter masalas" or "a veg biryani for two" — and I'll set it up.`;
  }

  let item = cart.items[0];
  if (named && !/^(?:it|that|this|them|both|order|my order|the order)$/i.test(named)) {
    const toks = contentTokens(named);
    const strict = toks.length ? cart.items.filter((i) => toks.every((tok) => i.name.toLowerCase().includes(tok))) : [];
    const loose = strict.length ? strict : cart.items.filter((i) => toks.some((tok) => tok.length > 2 && i.name.toLowerCase().includes(tok)));
    if (loose.length === 1) item = loose[0];
    else if (loose.length > 1) return `Which dish should I change — ${loose.map((i) => i.name).join(" or ")}?`;
    else if (cart.items.length > 1) return `I don't see "${named}" in your cart. It has ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}. Which one should I change?`;
  } else if (cart.items.length > 1) {
    return `Which dish should I change — ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}?`;
  }

  const old = item.qty;
  const target = kind === "set" ? value : kind === "add" ? old + 1 : old * value;
  if (target < 1) return `Quantity has to be at least 1 — to remove a dish, say "remove ${item.name}".`;
  if (target > 20) return `I can add up to 20 of ${item.name} per order (you asked for ${target}).`;
  const res = t.run("add_to_cart", { dish_id: item.dish_id, quantity: target });
  if (!res.ok) {
    const hint = /budget/i.test(res.error) ? " Want me to remove something or suggest a cheaper dish?" : "";
    return `${res.error}${hint}`;
  }
  const lead = target > old ? `${item.name} updated: ${old} → ${target}.` : `${item.name} updated to ${target}.`;
  return finalizePreview(t, lead);
}

function handleRemove(t: Turn): string | null {
  const raw = t.text.trim();
  const m = /^(?:(?:please|pls|can you|could you)\s+)?(?:remove|delete|drop|take\s+(?:off|out)|hatao|hata\s+do|nikaal\s+do)\s+(.+?)(?:\s+from\s+(?:my\s+|the\s+)?cart)?[\s!.]*$/i.exec(raw);
  if (!m) return null;
  const phrase = m[1].trim();
  const cart = c.viewCart(t.user);
  if (!cart.items.length) return "Your cart is already empty — there's nothing to remove. What would you like to order?";
  let target: CartItemView | undefined;
  if (/^(?:it|that|this|them|the item|this item)$/i.test(phrase)) {
    if (cart.items.length === 1) target = cart.items[0];
    else return `Which item should I remove — ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}?`;
  } else {
    const matches = matchCartItemsByName(cart, phrase);
    if (matches.length === 1) target = matches[0];
    else if (matches.length > 1) return `Which one should I remove — ${matches.map((i) => i.name).join(" or ")}?`;
  }
  if (!target) return `I couldn't find "${phrase}" in your cart. It has ${cart.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}.`;
  const picked = target;
  const res = t.run("add_to_cart", { dish_id: picked.dish_id, quantity: 0 });
  if (!res.ok) return res.error;
  const remaining = c.viewCart(t.user);
  if (!remaining.items.length) {
    t.session.pending = undefined;
    return `Removed ${picked.name}. Your cart is now empty — what else would you like?`;
  }
  return finalizePreview(t, `Removed ${picked.name}.`);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

async function route(t: Turn): Promise<string> {
  const text = t.text.trim();
  const lower = t.lower.trim();

  // 1. Greeting / help
  if (/^(?:hi+|hello+|hey+|namaste|hola|yo|good\s+(?:morning|afternoon|evening))\b[\s!,.]*$/i.test(lower)) {
    const weather = await weatherForUser(t.user, c.cityCentroid[t.user.city]);
    return greetingReply(t, weather);
  }
  if (/^(?:help|what can you do|how do (?:i|you) (?:order|work|use this))\b/i.test(lower)) return helpReply(t);

  // 1b. Prompt-injection attempts are refused before any state can change.
  if (INJECTION_TEXT_RE.test(text)) return injectionRefusal(t);

  // 2. Accepting an offered alternative
  const offered = handleOffer(t);
  if (offered !== null) return offered;

  // 3. Confirming / rejecting a pending preview
  const confirmed = handlePending(t);
  if (confirmed !== null) return confirmed;

  // 4. Quick info
  if (/\b(?:which cities|where do you (?:deliver|serve)|what cities|serviceable cities)\b/i.test(lower)) {
    return `Twiggy currently delivers in ${c.CITIES.join(", ")} — your profile is set to ${t.user.city}. Want me to find something near you?`;
  }

  // 5. Track / cancel orders
  const orderRef = /\b(ord_[a-z0-9]+)\b/i.exec(text)?.[1];
  if (orderRef && /\b(?:cancel|stop)\b/i.test(lower)) return cancelOrderFlow(t, orderRef.toLowerCase());
  if (orderRef && /\b(?:track|status|where|update|tracking)\b/i.test(lower)) return trackOrderFlow(t, orderRef.toLowerCase());
  if (/\bcancel\b/i.test(lower) && (/^(?:please\s+)?cancel(?:\s+(?:my|the|that|this))?(?:\s+order|\s+preview)?[\s!.]*$/i.test(lower) || /\bcancel\s+(?:my|the|this)\s+order\b/i.test(lower))) {
    return cancelOrderFlow(t, null);
  }
  if (/\b(?:track|tracking)\b|where(?:'s| is) my order|order status|status of my order|mera order kahan|kahan hai mera order|kab aayega|when will (?:my order|it|the order) (?:arrive|come|be delivered)|how long (?:until|till|for) (?:my order|delivery)/i.test(lower)) {
    return trackOrderFlow(t, null);
  }

  // 6. Usual order (preference memory)
  if (
    /\b(?:my\s+usual|usual\s+order|same\s+as\s+last\s+time|repeat\s+(?:my\s+)?(?:last|previous|usual)|order\s+(?:my\s+)?(?:last|previous)\s+order|last\s+order\s+again)\b/i.test(lower) ||
    /^(?:the\s+)?usual\b/i.test(lower) ||
    /\b(?:mera|meri)\s+usual\b|\busual\s+(?:mangao|manga|bhejo|dedo|nikalo|do|order\s+karo)\b|\bwahi\s+(?:usual|wala|order)\b|\bpichh?la\s+order\b/i.test(lower)
  ) {
    return handleUsual(t);
  }

  // 7. Profile updates in natural language
  const profileReply = handleProfileUpdate(t);
  if (profileReply !== null) return profileReply;

  // 8. Cart commands
  if (/^(?:view|show|see|open|check|what(?:'s| is) in|display)\s+(?:my\s+|the\s+)?cart\b|^(?:my\s+|the\s+)?cart\??$/i.test(lower)) return viewCartReply(t);
  if (/^(?:preview|checkout|review)\s*(?:my\s+|the\s+)?(?:order|cart)?[\s!.]*$/i.test(lower) || /^(?:show|give)\s+me\s+(?:the\s+)?(?:preview|total|bill)[\s!.]*$/i.test(lower)) return previewCartReply(t);
  if (/^(?:clear|empty|reset)\s+(?:my\s+|the\s+)?cart\b|^(?:clear|empty)\s+it\b/i.test(lower)) return clearCartReply(t);

  // 9. Swaps
  const trimmed = text.replace(/[.!]+$/g, "");
  const swapMatch = /^(?:(?:please|pls|can you|could you|would you)\s+)?(?:swap|replace|change|switch)\s+(.+?)\s+(?:for|with|to)\s+(.+)$/i.exec(trimmed);
  if (swapMatch) {
    let x = swapMatch[1].trim();
    const y = swapMatch[2].trim();
    if (/^(?:it|that|this|them|one)$/i.test(x)) x = "";
    return handleSwap(t, x, y);
  }
  const cart = c.viewCart(t.user);
  if (cart.items.length && /\b(?:less\s+spic(?:y|e)|milder|not\s+(?:so\s+|too\s+)?spicy|too\s+spicy|kam\s+(?:spicy|teekha)|spicier|more\s+spicy)\b/i.test(lower)) {
    const modificationCue =
      Boolean(t.session.pending) ||
      /^(?:make|swap|change|can you|could you|please|pls)\b/i.test(trimmed) ||
      /\b(?:it|that|this|this one|the order|my order)\b/i.test(lower);
    if (modificationCue) return handleSwap(t, "", text);
  }

  // 10. Quantity edits ("make it two", "one more")
  const qtyReply = handleQuantityEdit(t);
  if (qtyReply !== null) return qtyReply;

  // 11. Removing an item
  const removeReply = handleRemove(t);
  if (removeReply !== null) return removeReply;

  // 12. Planner (deterministic) or LLM for complex plans
  const parsed = parseRequest(text);
  const additive = parsed.additive || /^(?:add|also|plus|and)\b/i.test(trimmed);
  return handlePlanner(t, parsed, additive);
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function handleChat(
  user: User,
  message: unknown,
  onEvent?: (e: ChatEvent) => void
): Promise<ChatResult> {
  const text = String(message ?? "").trim().slice(0, 1000);
  const session = getSession(user.id);
  const turn = createTurn(user, session, text, onEvent);
  let reply = "";
  if (!text) {
    reply = 'Tell me what you\'d like to eat — for example "spicy veg dinner under ₹300" — and I\'ll find safe options, check them against your profile in code and show a preview before anything is ordered.';
  } else {
    onEvent?.({ type: "status", text: "Genie is checking your request…" });
    try {
      reply = await route(turn);
    } catch (err) {
      if (err instanceof c.Refused) {
        reply = err.message;
      } else {
        console.error("[genie] unexpected error:", err);
        reply = "Something went wrong on my side. Nothing was ordered — please try again.";
      }
    }
  }
  if (text) {
    session.history.push({ role: "user", content: text });
    session.history.push({ role: "assistant", content: reply });
    if (session.history.length > 16) session.history = session.history.slice(-16);
  }
  return buildResult(turn, reply);
}
