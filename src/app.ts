/**
 * Twiggy Genie HTTP app: REST commerce API, auth, eval-token contract,
 * chat (JSON + SSE streaming), live order tracking SSE, MCP endpoint and the
 * static web UI. `server.ts` starts it; tests import `createApp` directly.
 */
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as c from "./core.ts";
import { handleChat } from "./agent.ts";
import { handleMcpRequest } from "./mcp-http.ts";
import { previewTtlMs, timeOfDayWord } from "./agent-shared.ts";
import { buildWeatherSuggestions, weatherForUser } from "./weather.ts";

export const VERSION = "2.0.0";

interface AuthedRequest extends Request {
  user?: c.User;
  token?: string;
}

const authed = (req: Request): c.User => (req as AuthedRequest).user as c.User;
const tokenOf = (req: Request): string => (req as AuthedRequest).token ?? "";

function bearerToken(req: Request): string {
  const header = req.headers.authorization;
  const match = /^Bearer\s+(.+)$/i.exec(String(header ?? "").trim());
  return match ? match[1].trim() : "";
}

function clientIp(req: Request): string {
  return String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0].trim();
}

function makeLimiter(limit: number, windowMs = 60_000) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 10_000) {
      for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
    }
    const key = clientIp(req);
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    entry.count += 1;
    res.setHeader("X-RateLimit-Limit", String(limit));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, limit - entry.count)));
    if (entry.count > limit) {
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ error: "Too many requests — please slow down for a minute." });
      return;
    }
    next();
  };
}

function requireAuth(allowQueryToken = false) {
  return (req: Request, res: Response, next: NextFunction) => {
    let token = bearerToken(req);
    if (!token && allowQueryToken && typeof req.query.token === "string") token = req.query.token;
    const user = c.userFromToken(token);
    if (!user) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-genie"');
      res.status(401).json({ error: "Missing or invalid bearer token. Get one from POST /api/login or POST /api/eval/token." });
      return;
    }
    (req as AuthedRequest).user = user;
    (req as AuthedRequest).token = token;
    next();
  };
}

/** MCP endpoints want a 401 with WWW-Authenticate + JSON-RPC shaped error. */
function requireMcpAuth(req: Request, res: Response, next: NextFunction) {
  const token = bearerToken(req);
  const user = c.userFromToken(token);
  if (!user) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-genie", error="invalid_token"');
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: missing or invalid bearer token. Create a token with POST /api/eval/token." },
      id: null,
    });
    return;
  }
  (req as AuthedRequest).user = user;
  next();
}

const num = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const bool = (value: unknown): boolean | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const s = String(value).toLowerCase();
  if (["true", "1", "yes", "on"].includes(s)) return true;
  if (["false", "0", "no", "off"].includes(s)) return false;
  return undefined;
};

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch(next);
  };

function sseHeaders(res: Response): void {
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
}

/** Splits a finished reply into small word-aligned chunks (for SSE replay to the UI). */
function replyChunks(text: string, target = 34): string[] {
  const words = text.match(/\S+\s*|\s+/g) ?? [text];
  const chunks: string[] = [];
  let buf = "";
  for (const w of words) {
    if (buf && buf.length + w.length > target && buf.includes(" ")) {
      chunks.push(buf);
      buf = "";
    }
    buf += w;
  }
  if (buf) chunks.push(buf);
  return chunks;
}

function sseSend(res: Response, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const TIME_IDEAS: Record<string, string[]> = {
  breakfast: ["a light jain breakfast", "a veg breakfast under ₹250", "masala dosa under ₹300"],
  "mid-morning snack": ["a healthy snack under ₹250", "sprouts chaat", "something light without dairy"],
  lunch: ["a light jain lunch", "a veg lunch under ₹350", "a veg biryani under ₹350"],
  "evening snack": ["street food under ₹200", "pav bhaji", "a dessert under ₹150"],
  dinner: ["a vegetarian dinner without dairy under ₹350", "spicy veg dinner under ₹300 arriving in 30 minutes", "chicken biryani for two"],
  "late-night snack": ["something light under ₹250", "a dessert under ₹150", "a veg thali"],
};

export function createApp() {
  c.seedDemoUser();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    next();
  });

  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID"
    );
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate, X-RateLimit-Limit, X-RateLimit-Remaining");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: "256kb" }));

  const generalLimiter = makeLimiter(900);
  const authLimiter = makeLimiter(240);
  app.use("/api", generalLimiter);
  app.use("/mcp", generalLimiter);

  // -------------------------------------------------------------------------
  // Health, config, static
  // -------------------------------------------------------------------------

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      status: "healthy",
      version: VERSION,
      uptime_seconds: Math.round(process.uptime()),
      catalog: { restaurants: c.CATALOG_STATS.restaurants, dishes: c.CATALOG_STATS.dishes, cities: c.CATALOG_STATS.cities },
      sim_speed: c.simSpeed(),
    });
  });

  app.get("/api/config", (_req, res) => {
    res.json({
      name: "Twiggy Genie",
      version: VERSION,
      llm_configured: Boolean((process.env.LLM_API_KEY ?? "").trim() && (process.env.LLM_MODEL ?? "").trim()),
      llm_model: (process.env.LLM_MODEL ?? "").trim() || null,
      cities: c.CITIES,
      cuisines: c.CUISINES,
      sim_speed: c.simSpeed(),
      preview_ttl_seconds: Math.round(previewTtlMs() / 1000),
    });
  });

  // -------------------------------------------------------------------------
  // Auth & profile
  // -------------------------------------------------------------------------

  app.post(
    "/api/signup",
    authLimiter,
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      if (!email || !password) throw new c.Refused("Email and password are required.");
      const problem = c.passwordProblem(password);
      if (problem) throw new c.Refused(problem);
      const token = c.createUser(body, email, password);
      const user = c.userFromToken(token) as c.User;
      res.status(201).json({ token, user: c.publicUser(user) });
    })
  );

  app.post(
    "/api/login",
    authLimiter,
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      try {
        const token = c.login(body.email, body.password);
        const user = c.userFromToken(token) as c.User;
        res.json({ token, user: c.publicUser(user) });
      } catch (err) {
        if (err instanceof c.Refused) {
          res.status(401).json({ error: err.message });
          return;
        }
        throw err;
      }
    })
  );

  /**
   * One-click demo sign-in for the landing page. The demo diner is the same
   * seeded account that /api/login accepts with its documented credentials,
   * but no credentials are sent to or returned by the browser.
   * Set DEMO_LOGIN_DISABLED=1 to turn this endpoint off.
   */
  app.post(
    "/api/demo-login",
    authLimiter,
    wrap((_req, res) => {
      if ((process.env.DEMO_LOGIN_DISABLED ?? "").trim() === "1") {
        throw new c.Refused("Demo sign-in is turned off on this server.");
      }
      const session = c.createDemoSession();
      res.json({ token: session.token, user: c.publicUser(session.user) });
    })
  );

  app.post(
    "/api/logout",
    requireAuth(),
    wrap((req, res) => {
      c.revokeToken(tokenOf(req));
      res.json({ ok: true });
    })
  );

  /**
   * Judge contract: POST /api/eval/token with a JSON profile creates a fresh
   * user and returns { token }. Defaults: diet veg, city Bengaluru, budget 500.
   */
  app.post(
    "/api/eval/token",
    authLimiter,
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const token = c.createUser(body);
      const user = c.userFromToken(token) as c.User;
      res.json({ token, user_id: user.id, user: c.publicUser(user) });
    })
  );

  app.get(
    "/api/me",
    requireAuth(),
    wrap((req, res) => {
      res.json({ user: c.publicUser(authed(req)) });
    })
  );

  const updateMe = wrap((req, res) => {
    const user = c.updateProfile(authed(req), req.body ?? {});
    res.json({ user: c.publicUser(user) });
  });
  app.put("/api/me", requireAuth(), updateMe);
  app.patch("/api/me", requireAuth(), updateMe);

  // -------------------------------------------------------------------------
  // Chat (JSON + SSE streaming)
  // -------------------------------------------------------------------------

  app.post(
    "/api/chat",
    requireAuth(),
    wrap(async (req, res) => {
      const message = (req.body ?? {}).message;
      if (typeof message !== "string" || !message.trim()) throw new c.Refused("Send a JSON body like {\"message\": \"spicy veg dinner under 300\"}.");
      const result = await handleChat(authed(req), message);
      res.json(result);
    })
  );

  app.post(
    "/api/chat/stream",
    requireAuth(),
    wrap(async (req, res) => {
      const message = (req.body ?? {}).message;
      if (typeof message !== "string" || !message.trim()) throw new c.Refused("Send a JSON body like {\"message\": \"spicy veg dinner under 300\"}.");
      sseHeaders(res);
      let finished = false;
      try {
        let streamedTokens = 0;
        const result = await handleChat(authed(req), message, (event) => {
          if (event.type === "token") {
            streamedTokens++;
            sseSend(res, "token", { text: event.text });
          } else if (event.type === "tool") sseSend(res, "tool", { name: event.name, ok: event.ok, summary: event.summary, ms: event.ms });
          else sseSend(res, "status", { text: event.text });
        });
        // The deterministic planner produces its reply as one finished string,
        // while the LLM path streams token deltas itself. In the deterministic
        // case, still stream the reply in word-sized chunks so the browser can
        // reveal it progressively over the same protocol.
        if (streamedTokens === 0 && result.reply) {
          for (const chunk of replyChunks(result.reply)) sseSend(res, "token", { text: chunk });
        }
        sseSend(res, "done", result);
      } catch (err: any) {
        sseSend(res, "error", { error: err instanceof c.Refused ? err.message : "Something went wrong while chatting." });
      } finally {
        finished = true;
        if (finished) res.end();
      }
    })
  );

  // -------------------------------------------------------------------------
  // Commerce REST API (all scoped to the bearer token's user)
  // -------------------------------------------------------------------------

  app.get(
    "/api/restaurants",
    requireAuth(),
    wrap((req, res) => {
      const user = authed(req);
      if (req.query.city !== undefined && String(req.query.city).trim() !== "") {
        const city = c.resolveCity(req.query.city);
        if (!city) throw new c.Refused(`Unsupported city: ${String(req.query.city)}.`);
        if (city !== user.city) throw new c.Refused(`Search is scoped to your city (${user.city}). Update your profile to change city.`);
      }
      const filters: c.SearchFilters = {
        query: typeof req.query.query === "string" ? req.query.query : undefined,
        restaurant: typeof req.query.restaurant === "string" ? req.query.restaurant : undefined,
        restaurant_id: typeof req.query.restaurant_id === "string" ? req.query.restaurant_id : undefined,
        cuisine: typeof req.query.cuisine === "string" ? req.query.cuisine : undefined,
        veg: bool(req.query.veg),
        jain: bool(req.query.jain),
        max_price: num(req.query.max_price),
        min_price: num(req.query.min_price),
        min_rating: num(req.query.min_rating),
        min_dish_rating: num(req.query.min_dish_rating),
        min_spice: num(req.query.min_spice),
        max_spice: num(req.query.max_spice),
        max_eta: num(req.query.max_eta),
        include_closed: bool(req.query.include_closed),
        limit: num(req.query.limit),
        per_restaurant: num(req.query.per_restaurant),
      };
      const result = c.searchRestaurants(user, filters);
      res.json({ ...result, city: user.city, budget: user.budget });
    })
  );

  /** Every open kitchen in the signed-in user's city (for browsing + group hosts). */
  app.get(
    "/api/city/restaurants",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.listOpenCityRestaurants(authed(req)));
    })
  );

  app.get(
    "/api/restaurants/:id/menu",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.getMenu(authed(req), String(req.params.id)));
    })
  );

  app.get(
    "/api/restaurants/:id",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.getMenu(authed(req), String(req.params.id)));
    })
  );

  app.get(
    "/api/cart",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.viewCart(authed(req)));
    })
  );

  app.post(
    "/api/cart/items",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const dishId = String(body.dish_id ?? body.dishId ?? "").trim();
      if (!dishId) throw new c.Refused("dish_id is required.");
      const hasQty = body.quantity !== undefined || body.qty !== undefined;
      const qty = body.quantity !== undefined ? body.quantity : body.qty;
      if (hasQty && (typeof qty !== "number" || !Number.isInteger(qty) || qty < 0 || qty > 20)) {
        throw new c.Refused("Quantity must be a whole number between 0 and 20.");
      }
      res.json(c.addToCart(authed(req), dishId, hasQty ? qty : 1));
    })
  );

  app.delete(
    "/api/cart/items/:dishId",
    requireAuth(),
    wrap((req, res) => {
      const user = authed(req);
      const dishId = String(req.params.dishId ?? "").trim();
      // Removing a dish that is not in the cart (or no longer exists) is idempotent.
      if (!c.getDish(dishId)) {
        res.json(c.viewCart(user));
        return;
      }
      res.json(c.addToCart(user, dishId, 0));
    })
  );

  app.delete(
    "/api/cart",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.clearCart(authed(req)));
    })
  );

  app.post(
    "/api/cart/preview",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.previewOrder(authed(req)));
    })
  );

  app.post(
    "/api/orders",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body ?? {};
      const order = c.placeOrder(authed(req), String(body.confirmation_id ?? ""), body.confirm_high_value === true);
      res.status(201).json(order);
    })
  );

  app.get(
    "/api/orders",
    requireAuth(),
    wrap((req, res) => {
      res.json({ orders: c.listOrders(authed(req), num(req.query.limit) ?? 20) });
    })
  );

  app.get(
    "/api/orders/:id",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.trackOrder(authed(req), String(req.params.id)));
    })
  );

  app.post(
    "/api/orders/:id/cancel",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.cancelOrder(authed(req), String(req.params.id)));
    })
  );

  /** Live order tracking pushed over Server-Sent Events. */
  app.get(
    "/api/orders/:id/events",
    requireAuth(true),
    wrap((req, res) => {
      const user = authed(req);
      const orderId = String(req.params.id);
      c.trackOrder(user, orderId); // 404-style refusal before opening the stream

      sseHeaders(res);
      let lastSignature = "";
      let closed = false;
      const finish = () => {
        if (closed) return;
        closed = true;
        clearInterval(poll);
        clearInterval(heartbeat);
      };
      const poll = setInterval(() => {
        if (closed) return;
        try {
          const order = c.trackOrder(user, orderId);
          const signature = `${order.status}|${order.eta_remaining_minutes}|${order.cancelable}`;
          if (signature !== lastSignature) {
            lastSignature = signature;
            sseSend(res, "status", order);
          }
          if (order.status === "DELIVERED" || order.status === "CANCELLED") {
            sseSend(res, "done", { order_id: order.order_id, status: order.status });
            finish();
            res.end();
          }
        } catch {
          sseSend(res, "error", { error: "Unable to track this order any more." });
          finish();
          res.end();
        }
      }, 500);
      const heartbeat = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(": keep-alive\n\n");
      }, 10_000);
      req.on("close", finish);
      // Send the first snapshot immediately.
      const first = c.trackOrder(user, orderId);
      lastSignature = `${first.status}|${first.eta_remaining_minutes}|${first.cancelable}`;
      sseSend(res, "status", first);
      if (first.status === "DELIVERED" || first.status === "CANCELLED") {
        sseSend(res, "done", { order_id: first.order_id, status: first.status });
        finish();
        res.end();
      }
    })
  );

  app.get(
    "/api/usual",
    requireAuth(),
    wrap((req, res) => {
      res.json({ usual: c.getUsualOrder(authed(req)) });
    })
  );

  app.get(
    "/api/suggestions",
    requireAuth(),
    wrap(async (req, res) => {
      const user = authed(req);
      const tod = timeOfDayWord();
      const timeSuggestions = TIME_IDEAS[tod] ?? TIME_IDEAS.dinner;
      const weather = await weatherForUser(user, c.cityCentroid[user.city]);
      const weatherSuggestions = weather ? buildWeatherSuggestions(weather.condition) : [];
      const suggestions: string[] = [];
      for (const idea of [...weatherSuggestions, ...timeSuggestions]) {
        if (!suggestions.includes(idea)) suggestions.push(idea);
      }
      res.json({
        time_of_day: tod,
        suggestions: suggestions.slice(0, 6),
        time_suggestions: timeSuggestions,
        weather,
        weather_suggestions: weatherSuggestions,
        usual: c.getUsualOrder(user),
      });
    })
  );

  // -------------------------------------------------------------------------
  // Group orders via shared link
  // -------------------------------------------------------------------------
  // Every route is bearer-authenticated. Whoever holds an invite link can
  // preview and join the group once signed in; only the token's SHA-256 hash
  // is stored, and only the host can preview, place, rotate the link or cancel.

  app.get(
    "/api/groups",
    requireAuth(),
    wrap((req, res) => {
      res.json({ groups: c.listGroupOrders(authed(req), num(req.query.limit) ?? 10) });
    })
  );

  app.post(
    "/api/groups",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      res.status(201).json(c.createGroupOrder(authed(req), String(body.restaurant_id ?? "")));
    })
  );

  app.get(
    "/api/groups/invite/:token",
    requireAuth(),
    wrap((req, res) => {
      res.json({ group: c.inspectGroupInvite(authed(req), String(req.params.token ?? "")) });
    })
  );

  app.post(
    "/api/groups/join",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      res.json({ group: c.joinGroupOrder(authed(req), String(body.token ?? "")) });
    })
  );

  app.get(
    "/api/groups/:id",
    requireAuth(),
    wrap((req, res) => {
      res.json({ group: c.getGroupOrder(authed(req), String(req.params.id ?? "")) });
    })
  );

  app.get(
    "/api/groups/:id/menu",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.getGroupMenu(authed(req), String(req.params.id ?? "")));
    })
  );

  app.post(
    "/api/groups/:id/items",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const dishId = String(body.dish_id ?? body.dishId ?? "").trim();
      if (!dishId) throw new c.Refused("dish_id is required.");
      const hasQty = body.quantity !== undefined || body.qty !== undefined;
      const qty = body.quantity !== undefined ? body.quantity : body.qty;
      if (hasQty && (typeof qty !== "number" || !Number.isInteger(qty) || qty < 0 || qty > 20)) {
        throw new c.Refused("Quantity must be a whole number between 0 and 20.");
      }
      const participantId = typeof body.participant_id === "string" ? body.participant_id : undefined;
      const group = c.setGroupItem(
        authed(req),
        String(req.params.id ?? ""),
        dishId,
        hasQty ? qty : 1,
        participantId
      );
      res.json({ group });
    })
  );

  app.delete(
    "/api/groups/:id/items/:dishId",
    requireAuth(),
    wrap((req, res) => {
      const participantId = typeof req.query.participant_id === "string" ? req.query.participant_id : undefined;
      const group = c.removeGroupItem(
        authed(req),
        String(req.params.id ?? ""),
        String(req.params.dishId ?? ""),
        participantId
      );
      res.json({ group });
    })
  );

  app.post(
    "/api/groups/:id/invite",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.rotateGroupInvite(authed(req), String(req.params.id ?? "")));
    })
  );

  app.post(
    "/api/groups/:id/cancel",
    requireAuth(),
    wrap((req, res) => {
      res.json({ group: c.cancelGroupOrder(authed(req), String(req.params.id ?? "")) });
    })
  );

  app.post(
    "/api/groups/:id/preview",
    requireAuth(),
    wrap((req, res) => {
      res.json(c.previewGroupOrder(authed(req), String(req.params.id ?? "")));
    })
  );

  app.post(
    "/api/groups/:id/place",
    requireAuth(),
    wrap((req, res) => {
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const order = c.placeGroupOrder(
        authed(req),
        String(req.params.id ?? ""),
        String(body.confirmation_id ?? ""),
        body.confirm_high_value === true
      );
      res.status(201).json(order);
    })
  );

  // -------------------------------------------------------------------------
  // MCP endpoint (Streamable HTTP, bearer auth per user)
  // -------------------------------------------------------------------------

  app.all(
    "/mcp",
    requireMcpAuth,
    wrap(async (req, res) => {
      await handleMcpRequest(authed(req), req, res);
    })
  );

  // -------------------------------------------------------------------------
  // Static UI + 404 + error handler
  // -------------------------------------------------------------------------

  // Shareable group-order link: serves the app shell. The browser reads the
  // token from the path, asks the visitor to sign in, then joins the group.
  const indexFile = fileURLToPath(new URL("../public/index.html", import.meta.url));
  app.get("/g/:token", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(indexFile);
  });

  const publicDir = fileURLToPath(new URL("../public", import.meta.url));
  app.use(express.static(publicDir, { index: "index.html", maxAge: "5m" }));

  app.use("/api", (req, res) => {
    res.status(404).json({ error: `No API route for ${req.method} ${req.originalUrl}` });
  });
  app.use((req, res) => {
    res.status(404).type("text/plain").send("Not found");
  });

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof c.Refused) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: "Invalid input",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
      return;
    }
    if (err?.type === "entity.parse.failed" || (err instanceof SyntaxError && "body" in err)) {
      res.status(400).json({ error: "Invalid JSON body." });
      return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "Request body is too large." });
      return;
    }
    console.error("[server] unhandled error:", err);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  return app;
}
