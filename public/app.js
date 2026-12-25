/* Twiggy Genie — front-end controller (vanilla JS, no dependencies). */
(() => {
  "use strict";

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = "twiggy_token";
  const SPEAK_KEY = "twiggy_speak";
  const REDUCED_MOTION = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const STATUS_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

  const state = {
    token: null,
    user: null,
    config: { cities: [], cuisines: [], demo: { email: "demo@twiggy.test", password: "demo12345" } },
    cart: null,
    pending: null,
    orders: [],
    activeOrder: null,
    trackerOrderId: null,
    trackerAbort: null,
    trackerLive: false,
    suggestions: null,
    speaking: false,
    busy: false,
    mcpToken: null,
    chatStarted: false,
    expiryTimer: null,
  };

  function esc(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function inr(n) {
    const num = Number(n) || 0;
    return "\u20B9" + num.toLocaleString("en-IN");
  }

  function shortId(id, head = 10) {
    const s = String(id ?? "");
    return s.length > head ? s.slice(0, head) + "\u2026" : s;
  }

  function plainStatus(status) {
    return String(status ?? "").replace(/_/g, " ");
  }

  function firstName() {
    const name = (state.user && state.user.name ? String(state.user.name) : "").trim();
    return name ? name.split(/\s+/)[0] : "there";
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("is-error", Boolean(isError));
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, isError ? 4200 : 2800);
  }

  function storeToken(token) {
    state.token = token || null;
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* private mode — session-only token */
    }
  }

  function readStoredToken() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // API wrapper
  // -------------------------------------------------------------------------

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    const { method = "GET", body, auth = true, quiet401 = false } = options;
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.token) headers.Authorization = "Bearer " + state.token;
    let res;
    try {
      res = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError("Can't reach the kitchen right now — check your connection and try again.", 0);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const message = (data && (data.error || (data.details && data.details[0] && data.details[0].message))) || `Request failed (${res.status}).`;
      if (res.status === 401 && auth && !quiet401) {
        handleSessionLost();
      }
      throw new ApiError(message, res.status);
    }
    return data;
  }

  function handleSessionLost() {
    stopTracker();
    storeToken(null);
    state.user = null;
    closeAllModals();
    showLanding();
    toast("Your session expired — please sign in again.", true);
  }

  // -------------------------------------------------------------------------
  // Server-Sent Events reader (POST + GET over fetch, so bearer headers work)
  // -------------------------------------------------------------------------

  async function readSSE(res, onEvent) {
    if (!res.body) throw new Error("Streaming is not supported by this browser.");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = "message";
        const dataLines = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!dataLines.length) continue;
        let data = dataLines.join("\n");
        try {
          data = JSON.parse(data);
        } catch {
          /* leave as text */
        }
        onEvent(event, data);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Modals
  // -------------------------------------------------------------------------

  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    document.body.classList.add("modal-open");
    const focusable = el.querySelector("input:not([type=hidden]), select, button");
    if (focusable) setTimeout(() => focusable.focus({ preventScroll: true }), 30);
  }

  function closeModal(el) {
    if (!el) return;
    el.hidden = true;
    if (!document.querySelector(".modal:not([hidden])")) document.body.classList.remove("modal-open");
  }

  function closeAllModals() {
    document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
    document.body.classList.remove("modal-open");
  }

  // -------------------------------------------------------------------------
  // Landing <-> App
  // -------------------------------------------------------------------------

  function showLanding() {
    $("app").hidden = true;
    $("landing").hidden = false;
    closeAllModals();
    document.title = "Twiggy Genie \u2014 order food from any AI assistant";
    window.scrollTo(0, 0);
  }

  function updateTopbar() {
    const u = state.user;
    if (!u) return;
    $("avatarInitial").textContent = (firstName()[0] || "G").toUpperCase();
    $("pillCity").textContent = u.city;
    $("pillDiet").textContent = u.diet;
    $("pillBudget").textContent = inr(u.budget);
    $("pillCity").title = u.address ? `${u.address}, ${u.city}` : u.city;
  }

  async function enterApp({ freshSignup = false } = {}) {
    $("landing").hidden = true;
    $("app").hidden = false;
    document.title = "Twiggy Genie \u2014 your kitchen";
    setTab("chat");
    updateTopbar();
    renderChips();
    renderRail();
    try {
      await Promise.all([refreshCart(), refreshOrders(), refreshSuggestions(), refreshUsual()]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      toast(err.message || "Couldn't load your kitchen.", true);
    }
    if (!state.chatStarted) {
      state.chatStarted = true;
      pushWelcome();
    }
    if (freshSignup) {
      openProfile();
      toast("Welcome! Set your city, diet, allergens and budget so guardrails fit you.");
    }
  }

  async function demoLogin() {
    const demo = state.config.demo || { email: "demo@twiggy.test", password: "demo12345" };
    const btns = [$("btnDemo"), $("btnDemoFromModal")];
    btns.forEach((b) => b && (b.disabled = true));
    try {
      const res = await api("/api/login", { method: "POST", auth: false, body: demo });
      storeToken(res.token);
      state.user = res.user;
      state.chatStarted = false;
      closeAllModals();
      await enterApp();
      toast("You're in as the demo diner \u2014 say hello to Genie.");
    } catch (err) {
      toast(err.message || "Demo sign-in failed.", true);
    } finally {
      btns.forEach((b) => b && (b.disabled = false));
    }
  }

  // -------------------------------------------------------------------------
  // Auth modal & profile modal
  // -------------------------------------------------------------------------

  function setAuthTab(which) {
    const isLogin = which === "login";
    $("segLogin").classList.toggle("is-active", isLogin);
    $("segSignup").classList.toggle("is-active", !isLogin);
    $("segLogin").setAttribute("aria-selected", String(isLogin));
    $("segSignup").setAttribute("aria-selected", String(!isLogin));
    $("loginForm").hidden = !isLogin;
    $("signupForm").hidden = isLogin;
    $("authTitle").textContent = isLogin ? "Welcome back to the counter" : "Pull up a stool";
    $("authError").hidden = true;
    $("signupError").hidden = true;
    const target = isLogin ? $("loginEmail") : $("signupName");
    setTimeout(() => target && target.focus({ preventScroll: true }), 30);
  }

  function showAuthError(id, message) {
    const el = $(id);
    el.textContent = message;
    el.hidden = !message;
  }

  function fillProfileForm() {
    const u = state.user;
    if (!u) return;
    $("pfName").value = u.name || "";
    const citySel = $("pfCity");
    if (!citySel.options.length) {
      (state.config.cities || []).forEach((city) => {
        const opt = document.createElement("option");
        opt.value = city;
        opt.textContent = city;
        citySel.appendChild(opt);
      });
    }
    citySel.value = u.city || (state.config.cities || [])[0] || "";
    $("pfAddress").value = u.address || "";
    document.querySelectorAll('#profileForm input[name="diet"]').forEach((radio) => {
      radio.checked = radio.value === u.diet;
    });
    const allergens = new Set(u.allergens || []);
    document.querySelectorAll('#profileForm input[name="allergen"]').forEach((box) => {
      box.checked = allergens.has(box.value);
    });
    $("pfBudget").value = u.budget || 500;
    $("profileError").hidden = true;
  }

  function openProfile() {
    fillProfileForm();
    openModal("profileModal");
  }

  async function submitProfile(event) {
    event.preventDefault();
    const dietEl = document.querySelector('#profileForm input[name="diet"]:checked');
    const allergens = [...document.querySelectorAll('#profileForm input[name="allergen"]:checked')].map((b) => b.value);
    const budget = Number($("pfBudget").value);
    const payload = {
      name: $("pfName").value.trim(),
      city: $("pfCity").value,
      address: $("pfAddress").value.trim(),
      diet: dietEl ? dietEl.value : "veg",
      allergens,
      budget,
    };
    showAuthError("profileError", "");
    if (!Number.isFinite(budget) || budget <= 0) {
      showAuthError("profileError", "Budget must be a positive number in rupees.");
      return;
    }
    const btn = event.submitter || $("profileForm").querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await api("/api/me", { method: "PUT", body: payload });
      state.user = res.user;
      updateTopbar();
      closeModal($("profileModal"));
      toast("Profile saved \u2014 Genie now checks every dish against it.");
      await Promise.all([refreshSuggestions(), refreshUsual()]);
      refreshWelcome();
      if (state.chatStarted) {
        pushGenieNote(
          `Profile updated, ${firstName()}. From now on I'll guard your ${state.user.diet} diet${state.user.allergens && state.user.allergens.length ? `, no ${state.user.allergens.join(", ")}` : ""} and ${inr(state.user.budget)} budget, and I'll look in ${state.user.city}.`
        );
      }
    } catch (err) {
      showAuthError("profileError", err.message || "Couldn't save your profile.");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function logout() {
    try {
      await api("/api/logout", { method: "POST" });
    } catch {
      /* token may already be gone */
    }
    stopTracker();
    storeToken(null);
    state.user = null;
    state.cart = null;
    state.pending = null;
    state.orders = [];
    state.activeOrder = null;
    state.chatStarted = false;
    state.suggestions = null;
    $("messages").innerHTML = "";
    state.welcomeShell = null;
    closeAllModals();
    showLanding();
    toast("Signed out. See you soon!");
  }

  // -------------------------------------------------------------------------
  // Welcome message & suggestion chips
  // -------------------------------------------------------------------------

  function welcomeText() {
    const u = state.user;
    const plan = state.suggestions;
    const tod = plan && plan.time_of_day ? plan.time_of_day : "meal time";
    const guard = [`${u.diet} diet`];
    if (u.allergens && u.allergens.length) guard.push(`no ${u.allergens.join(", ")}`);
    guard.push(`${inr(u.budget)} budget`);
    let second = `I'll keep to your ${guard.join(" \u00b7 ")} and check everything in code before ordering.`;
    if (plan && plan.usual) second += ` Your usual from ${plan.usual.restaurant_name} is one tap away below.`;
    return [
      `Hi ${firstName()}! It's ${tod} time in ${u.city}.`,
      second,
      "Tell me what you feel like eating \u2014 or tap a suggestion. I'll show a preview and wait for your yes before anything is ordered.",
    ].join("\n\n");
  }

  function pushGenieNote(text) {
    const shell = appendGenieShell();
    renderGenieBody(shell, text);
    return shell;
  }

  function pushWelcome() {
    const bubble = appendGenieShell();
    state.welcomeShell = bubble;
    renderGenieBody(bubble, welcomeText());
  }

  function refreshWelcome() {
    if (state.welcomeShell && state.welcomeShell.isConnected && state.user) {
      renderGenieBody(state.welcomeShell, welcomeText());
    }
  }

  function renderChips() {
    const wrap = $("chips");
    if (!wrap) return;
    wrap.innerHTML = "";
    const add = (label, value, extraClass = "") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip " + extraClass;
      b.textContent = label;
      b.addEventListener("click", () => sendMessage(value));
      wrap.appendChild(b);
    };
    const label = document.createElement("span");
    label.className = "chip-label";
    label.textContent = "Try";
    wrap.appendChild(label);

    const plan = state.suggestions;
    if (state.user && state.user.diet === "veg" && plan && plan.suggestions) {
      plan.suggestions.slice(0, 2).forEach((text) => add(text.length > 42 ? text.slice(0, 40) + "\u2026" : text, text));
    }
    add("Chicken biryani for two", "chicken biryani for two");
    if (plan && plan.usual) {
      add(`My usual \u2014 ${shortId(plan.usual.restaurant_name, 22)}`, "my usual", "chip-usual");
    }
    add("Spicy veg under \u20B9300, 30 min", "order something spicy veg under 300 that arrives in 30 minutes");
    add("Mera usual mangao", "mera usual mangao");
  }

  async function refreshSuggestions() {
    try {
      state.suggestions = await api("/api/suggestions");
    } catch {
      /* non-critical */
    }
    renderChips();
  }

  async function refreshUsual() {
    try {
      const res = await api("/api/usual");
      if (state.suggestions) state.suggestions.usual = res.usual;
    } catch {
      /* non-critical */
    }
    renderChips();
  }

  // -------------------------------------------------------------------------
  // Reply formatting (safe mini-renderer: escape first, then style lines)
  // -------------------------------------------------------------------------

  function formatReply(text) {
    const raw = String(text ?? "");
    const safe = esc(raw);
    const styled = safe
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\b(ord_[a-f0-9]{8,})\b/g, '<span class="line-id">$1</span>')
      .replace(/\b(cfm_[a-f0-9]{8,})\b/g, '<span class="line-id">$1</span>');

    const blocks = styled.split(/\n{2,}/);
    const html = blocks
      .map((block) => {
        const lines = block.split("\n").map((line) => {
          let out = line;
          if (/^\s*\u2713/.test(line)) out = `<span class="line-ok">${line}</span>`;
          else if (/^\s*(?:\u26A0|Heads up:|Just to be extra sure|That preview passed)/i.test(line)) out = `<span class="line-warn">${line}</span>`;
          else if (/^\s*(?:I couldn't|I can't|I tried|Too late)/i.test(line)) out = `<span class="line-err">${line}</span>`;
          else if (/^\s*\u2022\s/.test(line)) out = `<strong class="line-bullet">\u2022</strong> ${line.replace(/^\s*\u2022\s/, "")}`;
          return out;
        });
        return `<p>${lines.join("<br>")}</p>`;
      })
      .join("");
    return html || "<p></p>";
  }

  function parseAlternatives(reply) {
    const m = /Safe options for you:([\s\S]*?)(?:\n\s*\n|Would you like me to get)/.exec(reply || "");
    if (!m) return [];
    const options = [];
    for (const line of m[1].split("\n")) {
      const mm = /^\s*(\d+)\.\s+(.+)$/.exec(line);
      if (mm) options.push({ n: Number(mm[1]), label: mm[2].trim() });
    }
    return options;
  }

  function quickActions(result) {
    const actions = [];
    const reply = result.reply || "";
    if (result.order) {
      actions.push({ label: "Track my order", value: "track my order", style: "is-primary" });
      actions.push({ label: "Order again", value: "my usual" });
      return actions;
    }
    if (result.pending) {
      if (result.pending.high_value) {
        actions.push({ label: `Yes, confirm \u2014 place order (${inr(result.pending.total)})`, value: "yes, confirm", style: "is-warn" });
      } else {
        actions.push({ label: `Yes, place order \u2014 ${inr(result.pending.total)}`, value: "yes", style: "is-primary" });
      }
      actions.push({ label: "Not yet", value: "no" });
      return actions;
    }
    const options = parseAlternatives(reply);
    if (options.length) {
      options.slice(0, 3).forEach((opt, i) => {
        const dish = opt.label
          .split(" \u2014 ")[0]
          .replace(/^\d+\s*[×x]\s*/i, "")
          .replace(/\s*\([^)]*\)\s*$/, "")
          .trim();
        const label = dish.length > 26 ? dish.slice(0, 24).trimEnd() + "\u2026" : dish;
        actions.push({ label: `Option ${opt.n}: ${label}`, value: `option ${opt.n}`, style: i === 0 ? "is-primary" : "" });
      });
      actions.push({ label: "Something else", value: "no" });
      return actions;
    }
    if (/What are you in the mood for|in the mood for/i.test(reply)) {
      actions.push({ label: "Dosa under \u20B9250", value: "masala dosa under 250" });
      actions.push({ label: "Paneer curry under \u20B9350", value: "paneer curry under 350" });
      actions.push({ label: "Street food under \u20B9200", value: "street food under 200" });
      actions.push({ label: "A dessert under \u20B9150", value: "a dessert under 150" });
    }
    return actions;
  }

  // -------------------------------------------------------------------------
  // Chat rendering
  // -------------------------------------------------------------------------

  function scrollToBottom(force = false) {
    const el = $("chatScroll");
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 260;
    if (force || nearBottom) {
      el.scrollTo({ top: el.scrollHeight, behavior: REDUCED_MOTION ? "auto" : "smooth" });
    }
  }

  function appendUserMessage(text) {
    const wrap = document.createElement("div");
    wrap.className = "msg msg-user";
    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";
    bubble.textContent = text;
    wrap.appendChild(bubble);
    $("messages").appendChild(wrap);
    scrollToBottom(true);
  }

  function appendGenieShell() {
    const wrap = document.createElement("div");
    wrap.className = "msg msg-genie";
    wrap.innerHTML = `
      <span class="genie-avatar" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="17" height="17"><path d="M12 1.8c1 4.9 3.1 7 8 8-4.9 1-7 3.1-8 8-1-4.9-3.1-7-8-8 4.9-1 7-3.1 8-8Z" fill="currentColor"/><circle cx="18.6" cy="18.4" r="2.3" fill="currentColor"/></svg>
      </span>
      <div class="msg-body">
        <div class="trace-row" hidden>
          <span class="trace-label">Tools</span>
        </div>
        <div class="msg-bubble"></div>
      </div>`;
    $("messages").appendChild(wrap);
    return wrap;
  }

  function renderGenieBody(shell, text, isError = false) {
    const bubble = shell.querySelector(".msg-bubble");
    bubble.innerHTML = formatReply(text);
    bubble.classList.toggle("is-error", isError);
    scrollToBottom(true);
  }

  function traceRow(shell) {
    return shell.querySelector(".trace-row");
  }

  function addToolChip(shell, call) {
    const row = traceRow(shell);
    if (!row) return;
    row.hidden = false;
    const chip = document.createElement("span");
    chip.className = "tool-chip" + (call.ok ? "" : " is-fail");
    chip.title = [call.summary || "", call.error || "", call.ms != null ? `${call.ms} ms` : ""].filter(Boolean).join(" \u00B7 ");
    const ms = call.ms != null ? `<span class="tool-ms">${Number(call.ms)}ms</span>` : "";
    chip.innerHTML = `<span class="tool-dot" aria-hidden="true"></span>${esc(call.name)}${call.ok ? "" : " \u2717"}${ms}`;
    row.appendChild(chip);
  }

  function addQuickActions(shell, actions) {
    if (!actions || !actions.length) return;
    const body = shell.querySelector(".msg-body");
    const existing = body.querySelector(".quick-row");
    if (existing) existing.remove();
    const row = document.createElement("div");
    row.className = "quick-row";
    actions.forEach((action) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "quick-btn " + (action.style || "");
      b.textContent = action.label;
      b.addEventListener("click", () => {
        if (state.busy) return;
        row.remove();
        sendMessage(action.value);
      });
      row.appendChild(b);
    });
    body.appendChild(row);
    scrollToBottom();
  }

  // Streaming display state
  const stream = { raw: "", queue: [], done: null, shell: null, timer: null, active: false };

  function setBusy(busy) {
    state.busy = busy;
    $("btnSend").disabled = busy;
    $("input").disabled = busy;
    if (!busy) $("input").focus({ preventScroll: true });
  }

  function pumpStream() {
    if (!stream.active || !stream.shell) return;
    const bubble = stream.shell.querySelector(".msg-bubble");
    if (stream.queue.length) {
      const chunk = stream.queue.shift();
      stream.raw += chunk;
      if (bubble) {
        bubble.innerHTML = formatReply(stream.raw) + '<span class="stream-caret" aria-hidden="true"></span>';
      }
      scrollToBottom();
    }
    if (!stream.queue.length && stream.done) {
      const result = stream.done;
      stream.done = null;
      stream.active = false;
      if (stream.timer) clearInterval(stream.timer);
      stream.timer = null;
      const shell = stream.shell;
      stream.shell = null;
      stream.raw = "";
      finalizeGenieMessage(shell, result);
    }
  }

  function startStreamingShell(shell) {
    stream.raw = "";
    stream.queue = [];
    stream.done = null;
    stream.shell = shell;
    stream.active = true;
    if (stream.timer) clearInterval(stream.timer);
    const bubble = shell.querySelector(".msg-bubble");
    bubble.innerHTML = '<span class="stream-caret" aria-hidden="true"></span>';
    const tickMs = REDUCED_MOTION ? 1 : 22;
    stream.timer = setInterval(pumpStream, tickMs);
  }

  function finalizeGenieMessage(shell, result) {
    if (!shell) return;
    if (result && result.__error) {
      renderGenieBody(shell, result.__error, true);
      setBusy(false);
      return;
    }
    const reply = (result && result.reply) || "Hmm, I didn't get a reply that time. Please try again.";
    renderGenieBody(shell, reply);
    if (Array.isArray(result.tool_calls) && result.tool_calls.length) {
      const row = traceRow(shell);
      const existing = row.querySelectorAll(".tool-chip").length;
      if (existing === 0) {
        result.tool_calls.forEach((call) => addToolChip(shell, call));
      }
    }
    const actions = quickActions(result);
    addQuickActions(shell, actions);
    if (result.cart) state.cart = result.cart;
    setPending(result.pending || null);
    if (result.order) onOrderPlaced(result.order);
    renderTicket();
    updateBadge();
    setBusy(false);
    if (state.speaking) speakText(reply);
  }

  async function streamChat(message, shell) {
    let res;
    try {
      res = await fetch("/api/chat/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: "Bearer " + state.token,
        },
        body: JSON.stringify({ message }),
      });
    } catch {
      throw new ApiError("Can't reach the kitchen right now.", 0);
    }
    if (res.status === 401) {
      handleSessionLost();
      throw new ApiError("Session expired.", 401);
    }
    if (!res.ok || !res.body) {
      let detail = null;
      try {
        detail = await res.json();
      } catch {
        /* ignore */
      }
      throw new ApiError((detail && detail.error) || "The kitchen couldn't answer that.", res.status);
    }
    let sawDone = false;
    await readSSE(res, (event, data) => {
      if (event === "token" && data && typeof data.text === "string") {
        stream.queue.push(data.text);
      } else if (event === "tool" && data) {
        addToolChip(shell, data);
      } else if (event === "done" && data) {
        sawDone = true;
        stream.done = data;
      } else if (event === "error") {
        sawDone = true;
        stream.done = { __error: (data && data.error) || "Something went wrong while chatting." };
      }
    });
    if (!sawDone) {
      // Stream ended without a done event (proxy timeout?) — try the plain JSON endpoint.
      const result = await api("/api/chat", { method: "POST", body: { message } });
      stream.done = result;
    }
  }

  async function sendMessage(rawText) {
    const text = String(rawText ?? "").trim();
    if (!text || state.busy || !state.token) return;
    const input = $("input");
    input.value = "";
    setBusy(true);
    appendUserMessage(text);
    const shell = appendGenieShell();
    scrollToBottom(true);
    startStreamingShell(shell);
    try {
      await streamChat(text, shell);
      if (!stream.active && !stream.done) {
        // finalized early (e.g. 401) — release the composer
        setBusy(false);
      }
    } catch (err) {
      // Fallback: if streaming itself failed before any token, try plain JSON once.
      if (err instanceof ApiError && err.status === 401) return;
      stream.queue = [];
      stream.raw = "";
      if (stream.timer) clearInterval(stream.timer);
      stream.timer = null;
      stream.active = false;
      stream.shell = null;
      try {
        const result = await api("/api/chat", { method: "POST", body: { message: text } });
        finalizeGenieMessage(shell, result);
      } catch (err2) {
        renderGenieBody(shell, err2.message || "Something went wrong. Nothing was ordered \u2014 please try again.", true);
        setBusy(false);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Voice: speech recognition (input) + speech synthesis (read replies aloud)
  // -------------------------------------------------------------------------

  let recognition = null;
  let listening = false;

  function setupVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const mic = $("btnMic");
    if (SR && mic) {
      mic.hidden = false;
      recognition = new SR();
      recognition.lang = "en-IN";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event) => {
        const said = event.results && event.results[0] && event.results[0][0] ? event.results[0][0].transcript : "";
        if (said) sendMessage(said);
      };
      recognition.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          toast("Microphone permission is blocked in this browser.", true);
        } else if (event.error === "no-speech") {
          toast("I didn't hear anything \u2014 tap the mic and try again.");
        }
      };
      recognition.onend = () => {
        listening = false;
        mic.classList.remove("is-listening");
        mic.setAttribute("aria-pressed", "false");
      };
      mic.addEventListener("click", () => {
        if (listening) {
          recognition.stop();
          return;
        }
        if (state.busy) return;
        try {
          recognition.start();
          listening = true;
          mic.classList.add("is-listening");
          mic.setAttribute("aria-pressed", "true");
        } catch {
          /* already starting */
        }
      });
    }

    const speakBtn = $("btnSpeak");
    try {
      state.speaking = localStorage.getItem(SPEAK_KEY) === "1";
    } catch {
      state.speaking = false;
    }
    if (!("speechSynthesis" in window)) {
      if (speakBtn) speakBtn.hidden = true;
      state.speaking = false;
    } else if (speakBtn) {
      speakBtn.setAttribute("aria-pressed", String(state.speaking));
      speakBtn.addEventListener("click", () => {
        state.speaking = !state.speaking;
        speakBtn.setAttribute("aria-pressed", String(state.speaking));
        try {
          localStorage.setItem(SPEAK_KEY, state.speaking ? "1" : "0");
        } catch {
          /* ignore */
        }
        if (!state.speaking && "speechSynthesis" in window) window.speechSynthesis.cancel();
        toast(state.speaking ? "Genie will read replies aloud." : "Read aloud is off.");
      });
    }
  }

  function speakText(text) {
    if (!state.speaking || !("speechSynthesis" in window)) return;
    const clean = String(text || "")
      .replace(/\u20B9/g, " rupees ")
      .replace(/[\u2022\u2713\u2022]/g, " ")
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(clean.slice(0, 900));
      utter.lang = "en-IN";
      utter.rate = 1.04;
      utter.pitch = 1;
      window.speechSynthesis.speak(utter);
    } catch {
      /* speech not available */
    }
  }

  // -------------------------------------------------------------------------
  // Pending preview & cart state
  // -------------------------------------------------------------------------

  function setPending(pending) {
    if (!pending) {
      state.pending = null;
      return;
    }
    const expiresIn = Number(pending.expires_in_seconds) || 300;
    state.pending = {
      confirmation_id: pending.confirmation_id,
      total: Number(pending.total) || 0,
      eta: Number(pending.eta) || 0,
      high_value: Boolean(pending.high_value),
      restaurant_id: pending.restaurant_id || null,
      restaurant_name: pending.restaurant_name || null,
      items: pending.items || [],
      expires_at: Date.now() + expiresIn * 1000,
    };
  }

  async function refreshCart() {
    const cart = await api("/api/cart");
    state.cart = cart;
    renderTicket();
    updateBadge();
  }

  async function setCartQty(dishId, qty) {
    try {
      const cart = await api("/api/cart/items", { method: "POST", body: { dish_id: dishId, quantity: qty } });
      state.cart = cart;
      // A cart change invalidates any preview being shown; the server also
      // refuses confirmation ids whose cart hash no longer matches.
      state.pending = null;
      renderTicket();
      updateBadge();
    } catch (err) {
      toast(err.message || "Couldn't update the cart.", true);
    }
  }

  async function clearCart() {
    try {
      const cart = await api("/api/cart", { method: "DELETE" });
      state.cart = cart;
      state.pending = null;
      renderTicket();
      updateBadge();
    } catch (err) {
      toast(err.message || "Couldn't clear the cart.", true);
    }
  }

  async function previewCart() {
    try {
      const prev = await api("/api/cart/preview", { method: "POST", body: {} });
      setPending(prev);
      renderTicket();
      scrollRail();
      toast("Preview ready \u2014 confirm below to place it.");
    } catch (err) {
      toast(err.message || "Couldn't preview the cart.", true);
    }
  }

  async function placeFromRail() {
    const pending = state.pending;
    if (!pending) return;
    if (Date.now() > pending.expires_at) {
      toast("That preview expired \u2014 tap Preview again for a fresh confirmation id.", true);
      renderTicket();
      return;
    }
    let confirmHigh = false;
    if (pending.high_value) {
      const box = $("hvCheck");
      confirmHigh = Boolean(box && box.checked);
      if (!confirmHigh) {
        toast("Tick the box to confirm an order above \u20B92,000.", true);
        return;
      }
    }
    const btn = document.querySelector('#ticketZone [data-action="place"]');
    if (btn) btn.disabled = true;
    try {
      const order = await api("/api/orders", {
        method: "POST",
        body: { confirmation_id: pending.confirmation_id, confirm_high_value: confirmHigh },
      });
      state.pending = null;
      onOrderPlaced(order);
      renderTicket();
      refreshOrders();
      toast(`Order placed! ${shortId(order.order_id, 14)} \u2014 tracking live below.`);
    } catch (err) {
      state.pending = null;
      renderTicket();
      toast(err.message || "Couldn't place the order.", true);
      try {
        await refreshCart();
      } catch {
        /* ignore */
      }
    }
  }

  function scrollRail() {
    const zone = $("trackerZone");
    if (zone && zone.firstElementChild) {
      zone.firstElementChild.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
    }
  }

  // -------------------------------------------------------------------------
  // Ticket panel (cart + preview)
  // -------------------------------------------------------------------------

  function renderTicket() {
    const zone = $("ticketZone");
    if (!zone) return;
    const cart = state.cart || { items: [], total: 0, budget: (state.user && state.user.budget) || 500, remaining: 0, item_count: 0, restaurant_name: null };
    const pending = state.pending;
    const items = cart.items || [];
    const parts = [];

    parts.push('<section class="rail-card ticket" aria-label="Your cart">');
    parts.push('<div class="rail-head"><div>');
    parts.push(`<p class="rail-kicker">${pending ? "Order preview" : "Your order"}</p>`);
    parts.push(`<h2 class="rail-title">${esc(items.length ? cart.restaurant_name || "Your basket" : "Basket is empty")}</h2>`);
    parts.push("</div>");
    if (items.length) {
      parts.push(`<span class="stamp ${pending ? "stamp-warn" : "stamp-ok"}">${pending ? "Awaiting your yes" : "Checked in code"}</span>`);
    }
    parts.push("</div>");

    if (!items.length) {
      parts.push('<p class="rail-empty">Ask Genie for something \u2014 it builds your basket with guardrails applied. <strong>Nothing is ordered until you confirm a preview.</strong></p>');
      parts.push("</section>");
      zone.innerHTML = parts.join("");
      return;
    }

    parts.push('<ul class="cart-list">');
    for (const item of items) {
      parts.push(`<li class="cart-line">
        <div>
          <div class="cart-line-name">${esc(item.name)}</div>
          <div class="cart-line-meta">${inr(item.price)} each</div>
        </div>
        <div class="cart-line-right">
          <div class="stepper" role="group" aria-label="Quantity for ${esc(item.name)}">
            <button type="button" data-action="${item.qty > 1 ? "dec" : "remove"}" data-dish="${esc(item.dish_id)}" aria-label="${item.qty > 1 ? "One less" : "Remove"} ${esc(item.name)}">\u2212</button>
            <span aria-live="polite">${item.qty}</span>
            <button type="button" data-action="inc" data-dish="${esc(item.dish_id)}" aria-label="One more ${esc(item.name)}" ${item.qty >= 20 ? "disabled" : ""}>+</button>
          </div>
          <span class="cart-line-total">${inr(item.line_total)}</span>
        </div>
      </li>`);
    }
    parts.push("</ul>");

    const budget = Math.max(1, Number(cart.budget) || 1);
    const ratio = (Number(cart.total) || 0) / budget;
    const pct = Math.min(100, Math.max(2, Math.round(ratio * 100)));
    const fillClass = ratio > 1 ? "is-over" : ratio > 0.75 ? "is-warn" : "";
    const left = budget - (Number(cart.total) || 0);
    parts.push(`<div class="budget">
      <div class="budget-bar" role="img" aria-label="${pct}% of budget used"><div class="budget-fill ${fillClass}" style="width:${pct}%"></div></div>
      <div class="budget-meta"><span><b>${inr(cart.total)}</b> of ${inr(cart.budget)} budget</span><span>${left >= 0 ? `<b>${inr(left)}</b> left` : `<b>${inr(-left)}</b> over`}</span></div>
    </div>`);

    if (pending) {
      const expired = Date.now() > pending.expires_at;
      parts.push('<div class="preview-box">');
      parts.push(`<div class="preview-top"><span class="preview-id" title="${esc(pending.confirmation_id)}">id ${esc(shortId(pending.confirmation_id, 16))}</span><span class="preview-ttl" id="previewTtl">\u2014</span></div>`);
      if (pending.high_value) {
        parts.push('<p class="preview-note is-warn"><strong>Above \u20B92,000.</strong> High-value orders need a second, explicit confirmation before they can be placed.</p>');
        parts.push('<label class="hv-check"><input type="checkbox" id="hvCheck"><span>I understand this order is ' + inr(pending.total) + ' and I confirm it.</span></label>');
      }
      parts.push(`<p class="preview-note">${esc(pending.restaurant_name || cart.restaurant_name || "")} \u00b7 ETA ${Number(pending.eta) || 0} min \u00b7 total <strong>${inr(pending.total)}</strong>. Single-use confirmation id, valid for 5 minutes.</p>`);
      parts.push('<div class="preview-actions">');
      parts.push(`<button type="button" class="btn btn-marigold btn-small" data-action="place" ${expired ? "disabled" : ""}>Place order \u2014 ${inr(pending.total)}</button>`);
      parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="discard-preview">Discard</button>');
      parts.push("</div></div>");
    } else {
      parts.push('<div class="rail-actions">');
      parts.push('<button type="button" class="btn btn-marigold btn-small" data-action="preview">Preview order</button>');
      parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="clear-cart">Clear</button>');
      parts.push("</div>");
      parts.push('<p class="preview-note" style="margin:0 1rem 0.95rem">Previews are free. Placing needs the confirmation id from a fresh preview.</p>');
    }
    parts.push("</section>");
    zone.innerHTML = parts.join("");

    if (pending) {
      const box = $("hvCheck");
      const placeBtn = zone.querySelector('[data-action="place"]');
      const sync = () => {
        if (!placeBtn) return;
        const expired = Date.now() > pending.expires_at;
        placeBtn.disabled = expired || (box ? !box.checked : false);
      };
      if (box) box.addEventListener("change", sync);
      sync();
      tickExpiry();
    }
  }

  function tickExpiry() {
    const el = $("previewTtl");
    const pending = state.pending;
    if (!el || !pending) return;
    const msLeft = pending.expires_at - Date.now();
    if (msLeft <= 0) {
      el.textContent = "expired \u2014 preview again";
      el.style.color = "var(--chili)";
      const btn = document.querySelector('#ticketZone [data-action="place"]');
      if (btn) btn.disabled = true;
    } else {
      const totalSec = Math.ceil(msLeft / 1000);
      const m = Math.floor(totalSec / 60);
      const s = String(totalSec % 60).padStart(2, "0");
      el.textContent = `expires in ${m}:${s}`;
      el.style.color = "";
    }
  }

  // -------------------------------------------------------------------------
  // Tracker + orders
  // -------------------------------------------------------------------------

  function statusIndex(status) {
    return STATUS_STEPS.indexOf(status);
  }

  function isTerminal(status) {
    return status === "DELIVERED" || status === "CANCELLED";
  }

  function onOrderPlaced(order) {
    state.pending = null;
    state.activeOrder = order;
    state.trackerOrderId = order.order_id;
    renderTracker();
    startTracker(order.order_id);
    refreshOrders();
    updateBadge();
    setTimeout(scrollRail, 60);
  }

  function stopTracker() {
    if (state.trackerAbort) {
      try {
        state.trackerAbort.abort();
      } catch {
        /* ignore */
      }
    }
    state.trackerAbort = null;
    state.trackerOrderId = null;
    state.trackerLive = false;
  }

  async function startTracker(orderId) {
    if (!orderId) return;
    if (state.trackerOrderId === orderId && state.trackerAbort) {
      state.trackerLive = true;
      renderTracker();
      return;
    }
    stopTracker();
    state.trackerOrderId = orderId;
    state.trackerLive = true;
    renderTracker();
    const ac = new AbortController();
    state.trackerAbort = ac;
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/events`, {
        headers: { Authorization: "Bearer " + state.token, Accept: "text/event-stream" },
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error("Tracking stream unavailable");
      await readSSE(res, (event, data) => {
        if (ac.signal.aborted) return;
        if (event === "status" && data && data.order_id) {
          state.orders = state.orders.map((o) =>
            o.order_id === data.order_id ? { ...o, status: data.status, eta_remaining_minutes: data.eta_remaining_minutes, cancelable: data.cancelable } : o
          );
          if (state.activeOrder && state.activeOrder.order_id === data.order_id) {
            state.activeOrder = data;
            renderTracker();
            renderOrders();
            updateBadge();
          }
        } else if (event === "done") {
          state.trackerLive = false;
          state.trackerOrderId = null;
          if (state.activeOrder) renderTracker();
          refreshOrders();
          updateBadge();
        }
      });
    } catch (err) {
      if (err && err.name === "AbortError") return;
      state.trackerLive = false;
      renderTracker();
    }
  }

  async function refreshOrders() {
    let res;
    try {
      res = await api("/api/orders?limit=8");
    } catch {
      return;
    }
    state.orders = res.orders || [];
    renderOrders();
    if (!state.activeOrder) {
      const live = state.orders.find((o) => !isTerminal(o.status));
      if (live) {
        state.activeOrder = live;
        state.trackerOrderId = live.order_id;
        renderTracker();
        startTracker(live.order_id);
      }
    }
    updateBadge();
  }

  async function trackOrder(orderId) {
    try {
      const order = await api(`/api/orders/${encodeURIComponent(orderId)}`);
      state.activeOrder = order;
      renderTracker();
      scrollRail();
      if (!isTerminal(order.status)) startTracker(order.order_id);
      else if (state.trackerOrderId === order.order_id) stopTracker();
    } catch (err) {
      toast(err.message || "Couldn't load that order.", true);
    }
  }

  async function cancelActiveOrder() {
    const order = state.activeOrder;
    if (!order) return;
    try {
      const updated = await api(`/api/orders/${encodeURIComponent(order.order_id)}/cancel`, { method: "POST", body: {} });
      state.activeOrder = updated;
      renderTracker();
      toast("Order cancelled.");
      if (state.chatStarted) {
        pushGenieNote(
          `Cancelled \u2014 order ${updated.order_id} from ${updated.restaurant_name} was stopped before it left the kitchen. Nothing will be delivered or charged in the simulator.`
        );
      }
      refreshOrders();
      updateBadge();
    } catch (err) {
      toast(err.message || "Couldn't cancel the order.", true);
      refreshOrders();
    }
  }

  // Estimated simulated minutes at which each stage begins (for the step hint)
  function stageHint(status, order) {
    if (status === "DELIVERED") return "done";
    if (status === order.status && !isTerminal(order.status)) return "now";
    return "";
  }

  function renderTracker() {
    const zone = $("trackerZone");
    if (!zone) return;
    const order = state.activeOrder;
    if (!order) {
      zone.innerHTML = "";
      return;
    }
    const status = order.status;
    const idx = statusIndex(status);
    const cancelled = status === "CANCELLED";
    const parts = [];
    parts.push(`<section class="rail-card tracker-card" aria-label="Live order tracking">`);
    parts.push(`<div class="rail-head"><div><p class="rail-kicker">Live tracking</p><h2 class="rail-title">${esc(order.restaurant_name || "Your order")}</h2></div></div>`);
    parts.push(`<div class="tracker-status"><span class="status-pill ${cancelled ? "is-dead" : status === "DELIVERED" ? "is-ok" : "is-live"}">${esc(plainStatus(status))}</span><span class="tracker-eta">${status === "DELIVERED" ? "Delivered \u2014 enjoy!" : cancelled ? "Cancelled" : `~${Math.max(0, Number(order.eta_remaining_minutes) || 0)} min ETA`}</span></div>`);

    if (cancelled) {
      parts.push(`<p class="rail-empty">This order was cancelled before it left the kitchen. Nothing will be delivered or charged in the simulator.</p>`);
      parts.push(`<div class="tracker-foot"><span class="order-ref">${esc(order.order_id)}</span><button type="button" class="btn btn-quiet btn-small" data-action="track-order" data-order="${esc(order.order_id)}">View summary</button></div>`);
      parts.push("</section>");
      zone.innerHTML = parts.join("");
      return;
    }

    parts.push('<ol class="steps">');
    STATUS_STEPS.forEach((step, i) => {
      const stateClass = i < idx ? "is-done" : i === idx ? (status === "DELIVERED" ? "is-done" : "is-now") : "";
      const dot = i < idx || status === "DELIVERED" ? "\u2713" : "";
      parts.push(`<li class="step ${stateClass}"><span class="step-dot" aria-hidden="true">${dot}</span><span class="step-name">${esc(plainStatus(step))}</span><span class="step-time">${esc(stageHint(step, order))}</span></li>`);
    });
    parts.push("</ol>");

    const itemsText = (order.items || []).map((i) => `${i.qty}\u00D7 ${esc(i.name)}`).join(" \u00B7 ");
    parts.push(`<p class="tracker-items">${itemsText}${order.restaurant_name ? ` \u00b7 <b>${inr(order.total)}</b>` : ""}</p>`);

    parts.push('<div class="tracker-foot"><span class="order-ref" title="' + esc(order.order_id) + '">' + esc(shortId(order.order_id, 18)) + "</span>");
    if (order.cancelable) {
      parts.push(`<button type="button" class="btn btn-danger btn-small" data-action="cancel-order">Cancel order</button>`);
    } else if (status !== "DELIVERED") {
      parts.push('<span class="order-ref">Too late to cancel</span>');
    }
    parts.push("</div></section>");
    zone.innerHTML = parts.join("");
  }

  function renderOrders() {
    const zone = $("ordersZone");
    if (!zone) return;
    const orders = state.orders || [];
    if (!orders.length) {
      zone.innerHTML = "";
      return;
    }
    const parts = [];
    parts.push('<section class="rail-card" aria-label="Recent orders">');
    parts.push('<div class="rail-head"><div><p class="rail-kicker">History</p><h2 class="rail-title">Recent orders</h2></div></div>');
    parts.push('<div class="orders-list">');
    orders.forEach((o) => {
      const first = o.items && o.items[0] ? `${o.items[0].qty}\u00D7 ${o.items[0].name}` : "Order";
      const more = o.items && o.items.length > 1 ? ` +${o.items.length - 1} more` : "";
      const pillClass = o.status === "DELIVERED" ? "is-ok" : isTerminal(o.status) ? "is-dead" : "is-live";
      const isActive = state.activeOrder && state.activeOrder.order_id === o.order_id;
      parts.push(`<button type="button" class="order-row" data-action="track-order" data-order="${esc(o.order_id)}" ${isActive ? 'aria-current="true"' : ""}>
        <span class="order-row-main">
          <span class="order-row-name">${esc(first + more)}</span>
          <span class="order-row-meta">${esc(shortId(o.order_id, 12))} \u00B7 ${esc(o.restaurant_name || "")}</span>
        </span>
        <span class="order-row-right">
          <span class="order-row-total">${inr(o.total)}</span>
          <span class="status-pill ${pillClass}">${esc(plainStatus(o.status))}</span>
        </span>
      </button>`);
    });
    parts.push("</div></section>");
    zone.innerHTML = parts.join("");
  }

  function updateBadge() {
    const badge = $("orderBadge");
    const cartCount = state.cart ? Number(state.cart.item_count) || 0 : 0;
    const hasLive = Boolean(state.activeOrder && !isTerminal(state.activeOrder.status));
    const count = cartCount + (hasLive ? 1 : 0);
    if (badge) {
      badge.hidden = count === 0;
      badge.textContent = count > 9 ? "9+" : String(count);
    }
  }

  function renderRail() {
    renderTicket();
    renderTracker();
    renderOrders();
    updateBadge();
  }

  function setTab(tab) {
    const app = $("app");
    if (!app) return;
    app.dataset.tab = tab;
    $("tabChat").classList.toggle("is-active", tab === "chat");
    $("tabOrder").classList.toggle("is-active", tab === "order");
    $("tabChat").setAttribute("aria-current", tab === "chat" ? "page" : "false");
    $("tabOrder").setAttribute("aria-current", tab === "order" ? "page" : "false");
    if (tab === "chat") setTimeout(() => scrollToBottom(true), 30);
  }

  // -------------------------------------------------------------------------
  // MCP modal
  // -------------------------------------------------------------------------

  function mcpSnippets(token) {
    const origin = window.location.origin;
    const t = token || "<YOUR_TOKEN>";
    const config = {
      mcpServers: {
        "twiggy-genie": {
          type: "http",
          url: origin + "/mcp",
          headers: { Authorization: "Bearer " + t },
        },
      },
    };
    const configText = JSON.stringify(config, null, 2);
    const curlText = [
      "# 1) Create a fresh test user and bearer token (judges' contract)",
      `curl -s -X POST ${origin}/api/eval/token \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`,
      "",
      "# 2) List the eight MCP tools over Streamable HTTP",
      `curl -s ${origin}/mcp \\`,
      `  -H "Authorization: Bearer ${t}" \\`,
      '  -H "Content-Type: application/json" \\',
      '  -H "Accept: application/json, text/event-stream" \\',
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
    ].join("\n");
    return { configText, curlText };
  }

  function renderMcpSnippets() {
    const { configText, curlText } = mcpSnippets(state.mcpToken);
    $("mcpUrl").textContent = window.location.origin + "/mcp";
    $("mcpSnippet").textContent = configText;
    $("mcpCurl").textContent = curlText;
  }

  function openMcp() {
    renderMcpSnippets();
    openModal("mcpModal");
  }

  async function createMcpToken() {
    const u = state.user || {};
    const btn = $("btnCreateMcpToken");
    if (btn) btn.disabled = true;
    try {
      const res = await api("/api/eval/token", {
        method: "POST",
        auth: false,
        body: {
          name: (u.name ? u.name + " (MCP)" : "MCP user"),
          diet: u.diet || "veg",
          allergens: u.allergens || [],
          city: u.city || "Bengaluru",
          budget: Number(u.budget) || 500,
          address: u.address || "",
        },
      });
      state.mcpToken = res.token;
      $("mcpToken").textContent = res.token;
      $("mcpTokenBox").hidden = false;
      renderMcpSnippets();
      toast("MCP token created for a fresh user with your current profile.");
    } catch (err) {
      toast(err.message || "Couldn't create an MCP token.", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function copyText(text, okMessage) {
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      toast(okMessage || "Copied to clipboard.");
    } catch {
      toast("Copy failed \u2014 select the text and copy it manually.", true);
    }
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  function wireEvents() {
    // Landing
    $("btnOpenLogin").addEventListener("click", () => {
      setAuthTab("login");
      openModal("authModal");
    });
    $("btnOpenSignup").addEventListener("click", () => {
      setAuthTab("signup");
      openModal("authModal");
    });
    $("btnDemo").addEventListener("click", demoLogin);
    $("btnDemoFromModal").addEventListener("click", demoLogin);

    // Auth tabs + forms
    $("segLogin").addEventListener("click", () => setAuthTab("login"));
    $("segSignup").addEventListener("click", () => setAuthTab("signup"));

    $("loginForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const email = $("loginEmail").value.trim().toLowerCase();
      const password = $("loginPassword").value;
      if (!email || !password) {
        showAuthError("authError", "Enter your email and password.");
        return;
      }
      showAuthError("authError", "");
      const btn = event.submitter || $("loginForm").querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const res = await api("/api/login", { method: "POST", auth: false, body: { email, password } });
        storeToken(res.token);
        state.user = res.user;
        state.chatStarted = false;
        $("loginPassword").value = "";
        closeAllModals();
        await enterApp();
      } catch (err) {
        showAuthError("authError", err.message || "Sign-in failed.");
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $("signupForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = $("signupName").value.trim();
      const email = $("signupEmail").value.trim().toLowerCase();
      const password = $("signupPassword").value;
      if (!email || !password) {
        showAuthError("signupError", "Email and password are required.");
        return;
      }
      if (password.length < 8) {
        showAuthError("signupError", "Use at least 8 characters for your password.");
        return;
      }
      showAuthError("signupError", "");
      const btn = event.submitter || $("signupForm").querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const res = await api("/api/signup", { method: "POST", auth: false, body: { name, email, password } });
        storeToken(res.token);
        state.user = res.user;
        state.chatStarted = false;
        $("signupPassword").value = "";
        closeAllModals();
        await enterApp({ freshSignup: true });
      } catch (err) {
        showAuthError("signupError", err.message || "Sign-up failed.");
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Modals: close buttons/backdrops + Escape
    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeModal(el.closest(".modal")));
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        const open = document.querySelector(".modal:not([hidden])");
        if (open) closeModal(open);
      }
    });

    // Topbar
    $("openProfile").addEventListener("click", openProfile);
    $("btnMcp").addEventListener("click", openMcp);

    // Tabs (mobile)
    $("tabChat").addEventListener("click", () => setTab("chat"));
    $("tabOrder").addEventListener("click", () => {
      setTab("order");
      if (state.cart && state.cart.items && state.cart.items.length && !state.pending) {
        /* leave the rail in view — the preview button is right there */
      }
    });

    // Composer
    $("composer").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = $("input").value;
      if (value.trim()) sendMessage(value);
    });

    // Profile form
    $("profileForm").addEventListener("submit", submitProfile);
    document.querySelectorAll(".budget-quick .quick-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("pfBudget").value = btn.dataset.budget || "";
      });
    });
    $("btnLogout").addEventListener("click", logout);

    // Cart quick budget buttons in profile may be re-rendered? They are static in HTML.

    // Rail interactions (delegated)
    $("rail").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.dataset.action;
      const dishId = btn.dataset.dish;
      const orderId = btn.dataset.order;
      if (action === "inc" || action === "dec" || action === "remove") {
        const item = (state.cart && state.cart.items ? state.cart.items : []).find((i) => i.dish_id === dishId);
        if (!item) return;
        const next = action === "inc" ? item.qty + 1 : action === "remove" ? 0 : Math.max(0, item.qty - 1);
        setCartQty(dishId, next);
      } else if (action === "preview") {
        previewCart();
      } else if (action === "clear-cart") {
        clearCart();
      } else if (action === "place") {
        placeFromRail();
      } else if (action === "discard-preview") {
        sendMessage("cancel");
      } else if (action === "cancel-order") {
        cancelActiveOrder();
      } else if (action === "track-order" && orderId) {
        trackOrder(orderId);
      }
    });

    // MCP modal
    $("btnCreateMcpToken").addEventListener("click", createMcpToken);
    $("btnCopyToken").addEventListener("click", () => copyText(state.mcpToken || "", "Token copied."));
    $("btnCopySnippet").addEventListener("click", () => copyText($("mcpSnippet").textContent, "MCP config copied."));
    $("btnCopyCurl").addEventListener("click", () => copyText($("mcpCurl").textContent, "curl commands copied."));

    // Landing code copy button (dev section)
    const landingCopy = $("btnCopyEvalCurl");
    if (landingCopy) {
      landingCopy.addEventListener("click", () => {
        const pre = $("evalCurl");
        copyText(pre ? pre.textContent : "", "curl command copied.");
      });
    }
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async function boot() {
    setupVoice();
    wireEvents();

    // Config is public and tiny; failure just keeps defaults.
    try {
      const cfg = await fetch("/api/config", { headers: { Accept: "application/json" } }).then((r) => r.json());
      if (cfg && typeof cfg === "object") {
        state.config = {
          cities: cfg.cities || [],
          cuisines: cfg.cuisines || [],
          demo: cfg.demo || state.config.demo,
        };
      }
    } catch {
      /* defaults */
    }

    state.expiryTimer = setInterval(tickExpiry, 1000);

    const stored = readStoredToken();
    if (!stored) {
      showLanding();
      return;
    }
    storeToken(stored);
    try {
      const me = await api("/api/me", { quiet401: true });
      state.user = me.user;
      await enterApp();
    } catch {
      storeToken(null);
      state.user = null;
      showLanding();
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
