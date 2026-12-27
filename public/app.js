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
    config: { cities: [], cuisines: [] },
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
    // Group orders (shared-link group dining)
    groupInvite: null,
    groups: [],
    group: null,
    groupMenu: null,
    groupSharePath: null,
    groupShareFor: null,
    groupPreview: null,
    groupConfirmHigh: false,
    groupBusy: false,
    groupLoading: false,
    groupPoll: null,
    groupPollSig: "",
    // City restaurant browsing / group-restaurant picker
    cityRestaurants: null,
    browseMenu: null,
    browseLoading: false,
    browseBusy: false,
    browseError: "",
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
    stopGroupPolling();
    resetGroupState();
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
    const field = el.querySelector("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])");
    const focusable = field || el.querySelector("button:not([disabled])");
    if (focusable) setTimeout(() => focusable.focus({ preventScroll: true }), 60);
  }

  function closeModal(el) {
    if (!el) return;
    el.hidden = true;
    if (el.id === "groupModal") stopGroupPolling();
    if (el.id === "authModal") resetAuthFields();
    if (!document.querySelector(".modal:not([hidden])")) document.body.classList.remove("modal-open");
  }

  function closeAllModals() {
    document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
    resetAuthFields();
    stopGroupPolling();
    document.body.classList.remove("modal-open");
  }

  // -------------------------------------------------------------------------
  // Landing <-> App
  // -------------------------------------------------------------------------

  function showLanding() {
    $("app").hidden = true;
    $("landing").hidden = false;
    closeAllModals();
    setInviteLandingState();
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
      await Promise.all([refreshCart(), refreshOrders(), refreshSuggestions(), refreshUsual(), refreshGroups()]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      toast(err.message || "Couldn't load your kitchen.", true);
    }
    if (!state.chatStarted) {
      state.chatStarted = true;
      pushWelcome();
    }
    // Warm the city list in the background so the browse/group pickers open instantly.
    loadCityRestaurants()
      .then(() => renderDiscover())
      .catch(() => {});
    const joined = await attachPendingInvite();
    if (freshSignup && !joined) {
      openProfile();
      toast("Welcome! Set your city, diet, allergens and budget so guardrails fit you.");
    }
  }

  async function demoLogin() {
    const btns = [$("btnDemo"), $("btnDemoFromModal")];
    btns.forEach((b) => b && (b.disabled = true));
    try {
      const res = await api("/api/demo-login", { method: "POST", auth: false, body: {} });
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
    $("authTitle").textContent = isLogin
      ? state.groupInvite
        ? "Sign in to join the group order"
        : "Sign in to Twiggy"
      : state.groupInvite
        ? "Create an account to join the group order"
        : "Create your Twiggy account";
    $("authError").hidden = true;
    $("signupError").hidden = true;
    resetAuthFields();
    const target = isLogin ? $("loginEmail") : $("signupName");
    setTimeout(() => target && target.focus({ preventScroll: true }), 30);
  }

  function showAuthError(id, message) {
    const el = $(id);
    el.textContent = message;
    el.hidden = !message;
  }

  // Password fields: show/hide eye toggle + live signup strength checklist.
  // The message matches passwordProblem() in src/core.ts.
  const PASSWORD_MESSAGE =
    "Use 8 to 12 characters with at least one uppercase letter, one lowercase letter, one number and one symbol (like ! @ #).";
  const PASSWORD_RULES = [
    { key: "length", need: "8 to 12 characters", test: (p) => p.length >= 8 && p.length <= 12 },
    { key: "upper", need: "an uppercase letter (A\u2013Z)", test: (p) => /[A-Z]/.test(p) },
    { key: "lower", need: "a lowercase letter (a\u2013z)", test: (p) => /[a-z]/.test(p) },
    { key: "number", need: "a number (0\u20139)", test: (p) => /[0-9]/.test(p) },
    { key: "symbol", need: "a symbol (like ! @ #)", test: (p) => /[^A-Za-z0-9\s]/.test(p) },
  ];

  function passwordProblem(password) {
    return PASSWORD_RULES.every((rule) => rule.test(password)) ? "" : PASSWORD_MESSAGE;
  }

  function setPasswordVisible(inputId, buttonId, visible) {
    const input = $(inputId);
    const btn = $(buttonId);
    if (!input || !btn) return;
    input.type = visible ? "text" : "password";
    btn.setAttribute("aria-pressed", String(visible));
    const label = visible ? "Hide password" : "Show password";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  }

  function togglePasswordVisibility(inputId, buttonId) {
    const input = $(inputId);
    const btn = $(buttonId);
    if (!input || !btn) return;
    setPasswordVisible(inputId, buttonId, input.type === "password");
  }

  function updateSignupPasswordUI() {
    const input = $("signupPassword");
    if (!input) return;
    const value = input.value;
    const missing = [];
    for (const rule of PASSWORD_RULES) {
      const met = rule.test(value);
      if (!met) missing.push(rule.need);
      const item = document.querySelector(`#signupPasswordRules [data-pw-rule="${rule.key}"]`);
      if (item) item.classList.toggle("is-met", met);
    }
    const allMet = missing.length === 0;
    const strength = $("signupPasswordStrength");
    if (strength) {
      strength.classList.toggle("is-ok", value.length > 0 && allMet);
      strength.textContent = !value
        ? ""
        : allMet
          ? "Strong password."
          : `Still needed: ${missing.join(", ")}.`;
    }
  }

  function resetAuthFields() {
    for (const [inputId, buttonId] of [
      ["loginPassword", "toggleLoginPassword"],
      ["signupPassword", "toggleSignupPassword"],
    ]) {
      const input = $(inputId);
      if (!input) continue;
      input.value = "";
      input.removeAttribute("aria-invalid");
      setPasswordVisible(inputId, buttonId, false);
    }
    const signupError = $("signupError");
    if (signupError) showAuthError("signupError", "");
    updateSignupPasswordUI();
  }

  function syncBudgetQuick() {
    const input = $("pfBudget");
    if (!input) return;
    const val = Number(input.value);
    document.querySelectorAll(".budget-quick .quick-btn").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.budget) === val));
    });
  }

  function fillProfileForm() {
    const u = state.user;
    if (!u) return;
    const avatar = $("profileAvatar");
    if (avatar) avatar.textContent = ((u.name || "").trim()[0] || "T").toUpperCase();
    const email = $("profileEmail");
    if (email) email.textContent = u.email || "";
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
    syncBudgetQuick();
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
    if (!Number.isFinite(budget) || budget < 50 || budget > 100000) {
      showAuthError("profileError", "Choose a budget between \u20B950 and \u20B91,00,000 per order.");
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
      state.cityRestaurants = null;
      await Promise.all([refreshSuggestions(), refreshUsual(), refreshGroups()]);
      loadCityRestaurants()
        .then(() => {
          renderDiscover();
          if (!$("browseModal").hidden && !state.browseMenu) renderBrowseModal();
          if (!$("groupModal").hidden && !state.group) renderGroupModal();
        })
        .catch(() => {});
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
    stopGroupPolling();
    resetGroupState();
    state.chatStarted = false;
    $("messages").innerHTML = "";
    state.welcomeShell = null;
    storeToken(null);
    state.user = null;
    state.cart = null;
    state.pending = null;
    state.orders = [];
    state.activeOrder = null;
    state.suggestions = null;
    closeAllModals();
    showLanding();
    toast("Signed out. See you soon!");
  }

  // -------------------------------------------------------------------------
  // Welcome message & suggestion chips
  // -------------------------------------------------------------------------

  const WEATHER_CONDITIONS = ["clear", "cloudy", "fog", "drizzle", "rain", "thunderstorm", "snow", "hot", "cold", "humid"];

  function weatherClass(condition) {
    const c = String(condition || "").toLowerCase();
    return WEATHER_CONDITIONS.includes(c) ? c : "cloudy";
  }

  function welcomeText() {
    const u = state.user;
    const plan = state.suggestions;
    const tod = plan && plan.time_of_day ? plan.time_of_day : "meal time";
    const w = plan && plan.weather;
    const guard = [`${u.diet} diet`];
    if (u.allergens && u.allergens.length) guard.push(`no ${u.allergens.join(", ")}`);
    guard.push(`${inr(u.budget)} budget`);
    let second = `I'll keep to your ${guard.join(" \u00b7 ")} and check everything in code before ordering.`;
    if (plan && plan.usual) second += ` Your usual from ${plan.usual.restaurant_name} is one tap away below.`;
    const first = w
      ? `Hi ${firstName()}! It's ${tod} time in ${u.city} \u2014 ${String(w.label || "outside").toLowerCase()}, ${Math.round(Number(w.temp_c) || 0)}\u00b0C. ${w.headline || ""}`.trim()
      : `Hi ${firstName()}! It's ${tod} time in ${u.city}.`;
    return [
      first,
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
    const plan = state.suggestions;
    const weather = plan && plan.weather;
    if (weather) {
      const pill = document.createElement("span");
      pill.className = "chip chip-weather is-" + weatherClass(weather.condition);
      pill.title = weather.headline || "";
      pill.setAttribute("aria-label", `Weather in ${weather.city || state.user.city}: ${weather.label}, ${Math.round(Number(weather.temp_c) || 0)} degrees Celsius. ${weather.headline || ""}`);
      const dot = document.createElement("span");
      dot.className = "weather-dot";
      dot.setAttribute("aria-hidden", "true");
      pill.appendChild(dot);
      pill.appendChild(document.createTextNode(`${weather.label} \u00b7 ${Math.round(Number(weather.temp_c) || 0)}\u00b0C`));
      wrap.appendChild(pill);
    }
    const label = document.createElement("span");
    label.className = "chip-label";
    label.textContent = "Try";
    wrap.appendChild(label);

    const shortened = (text) => (text.length > 42 ? text.slice(0, 40) + "\u2026" : text);
    if (weather) {
      // Weather-first picks, then the first time-of-day pick that isn't a duplicate.
      const picks = [];
      (plan.weather_suggestions || []).slice(0, 2).forEach((text) => {
        if (text && !picks.some((p) => p.text === text)) picks.push({ text, weather: true });
      });
      for (const text of plan.time_suggestions || []) {
        if (picks.length >= 3) break;
        if (text && !picks.some((p) => p.text === text)) picks.push({ text, weather: false });
      }
      for (const text of plan.suggestions || []) {
        if (picks.length >= 3) break;
        if (text && !picks.some((p) => p.text === text)) picks.push({ text, weather: false });
      }
      picks.forEach((pick) => add(shortened(pick.text), pick.text, pick.weather ? "chip-weather-idea" : ""));
    } else if (state.user && state.user.diet === "veg" && plan && plan.suggestions) {
      plan.suggestions.slice(0, 2).forEach((text) => add(shortened(text), text));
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
    const note = $("voiceNote");
    if (SR && mic) {
      mic.hidden = false;
      if (note) note.hidden = true;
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
    } else {
      if (mic) mic.hidden = true;
      if (note) {
        note.textContent = "Voice typing isn\u2019t available in this browser \u2014 type your message above instead.";
        note.hidden = false;
      }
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
    if (el && pending) {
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
    tickGroupClocks();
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
      zone.innerHTML =
        '<section class="rail-card" aria-label="Live order tracking">' +
        '<div class="rail-head"><div><p class="rail-kicker">Live tracking</p><h2 class="rail-title">Nothing on the move</h2></div></div>' +
        '<p class="rail-empty">Place an order and you&rsquo;ll watch it go from the kitchen to your door here, with a live ETA. <strong>No order is placed without your yes.</strong></p>' +
        "</section>";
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
      zone.innerHTML =
        '<section class="rail-card" aria-label="Recent orders">' +
        '<div class="rail-head"><div><p class="rail-kicker">History</p><h2 class="rail-title">No orders yet</h2></div></div>' +
        '<p class="rail-empty">Orders you place will appear here with their total and status, so you can track one again later.</p>' +
        "</section>";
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
    renderDiscover();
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
  // Group orders (shared link) + city restaurant browsing
  // -------------------------------------------------------------------------

  function resetGroupState() {
    stopGroupPolling();
    state.groupInvite = null;
    state.groups = [];
    state.group = null;
    state.groupMenu = null;
    state.groupSharePath = null;
    state.groupShareFor = null;
    state.groupPreview = null;
    state.groupConfirmHigh = false;
    state.groupBusy = false;
    state.groupLoading = false;
    state.groupPollSig = "";
    state.cityRestaurants = null;
    state.browseMenu = null;
    state.browseLoading = false;
    state.browseBusy = false;
    state.browseError = "";
    const gb = $("groupModalBody");
    if (gb) gb.innerHTML = "";
    const bb = $("browseModalBody");
    if (bb) bb.innerHTML = "";
  }

  function updateGroupInList(group) {
    if (!group || !group.id) return;
    const idx = (state.groups || []).findIndex((g) => g.id === group.id);
    if (idx >= 0) state.groups[idx] = group;
    else state.groups = [group, ...(state.groups || [])];
  }

  function adoptGroup(group) {
    state.group = group;
    state.groupPollSig = groupSignature(group);
    updateGroupInList(group);
  }

  function groupSignature(g) {
    if (!g) return "";
    return JSON.stringify({
      status: g.status,
      total: g.total,
      item_count: g.item_count,
      eta: g.eta,
      expires_at: g.expires_at,
      order_id: g.order ? g.order.order_id : null,
      order_status: g.order ? g.order.status : null,
      participants: (g.participants || []).map((p) => ({
        id: p.id,
        name: p.name,
        is_host: p.is_host,
        subtotal: p.subtotal,
        item_count: p.item_count,
        items: (p.items || []).map((i) => [i.dish_id, i.qty]),
      })),
    });
  }

  function groupBasketSig(g) {
    if (!g) return "";
    return JSON.stringify({
      total: g.total,
      participants: (g.participants || []).map((p) => ({
        id: p.id,
        name: p.name,
        items: (p.items || []).map((i) => [i.dish_id, i.qty]),
      })),
    });
  }

  function groupListTotal(g) {
    if (g && g.status === "placed" && g.order) return Number(g.order.total) || 0;
    return Number(g.total) || 0;
  }

  function groupStatusClass(status) {
    return status === "open" ? "is-live" : status === "placed" ? "is-ok" : "is-dead";
  }

  function groupStatusText(status) {
    return status === "open" ? "Open" : status === "placed" ? "Placed" : status === "cancelled" ? "Cancelled" : "Expired";
  }

  function formatSpan(ms) {
    const mins = Math.max(0, Math.ceil(ms / 60000));
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
    return rem ? `${hours}h ${rem}m` : `${hours}h`;
  }

  function tickGroupClocks() {
    const gp = state.groupPreview;
    const ttl = $("groupPreviewTtl");
    if (gp && ttl) {
      const msLeft = gp.expires_at - Date.now();
      if (msLeft <= 0) {
        ttl.textContent = "expired \u2014 preview again";
        ttl.style.color = "var(--chili)";
        const btn = document.querySelector('#groupModal [data-action="group-place"]');
        if (btn) btn.disabled = true;
      } else {
        const totalSec = Math.ceil(msLeft / 1000);
        ttl.textContent = `expires in ${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
        ttl.style.color = "";
      }
    }
    const g = state.group;
    if (g && g.status === "open") {
      const ms = new Date(g.expires_at).getTime() - Date.now();
      const label = !Number.isFinite(ms) ? "" : ms <= 0 ? "closing\u2026" : `closes in ${formatSpan(ms)}`;
      document.querySelectorAll("[data-group-ttl]").forEach((el) => {
        el.textContent = label;
      });
    }
  }

  function stopGroupPolling() {
    if (state.groupPoll) {
      clearInterval(state.groupPoll);
      state.groupPoll = null;
    }
  }

  function startGroupPolling(groupId) {
    stopGroupPolling();
    if (!groupId) return;
    state.groupPollSig = groupSignature(state.group && state.group.id === groupId ? state.group : null);
    state.groupPoll = setInterval(async () => {
      if (!state.token || !state.group || state.group.id !== groupId) return;
      const modal = $("groupModal");
      if (!modal || modal.hidden) return;
      if (state.groupBusy) return;
      let res;
      try {
        res = await api(`/api/groups/${encodeURIComponent(groupId)}`, { quiet401: true });
      } catch {
        return;
      }
      const next = res && res.group;
      if (!next || !state.group || state.group.id !== groupId) return;
      const sig = groupSignature(next);
      const changed = sig !== state.groupPollSig;
      const basketChanged = next.status === "open" && groupBasketSig(next) !== groupBasketSig(state.group);
      const hadPreview = Boolean(state.groupPreview && state.groupPreview.group_id === groupId);
      state.groupPollSig = sig;
      if (!changed && next.status === "open") return;
      state.group = next;
      updateGroupInList(next);
      if (basketChanged) {
        state.groupPreview = null;
        state.groupConfirmHigh = false;
        if (hadPreview) toast("The group basket changed \u2014 preview again before placing.", true);
      }
      if (next.status === "open") {
        await loadGroupMenu(groupId, { silent: true });
        if (!state.group || state.group.id !== groupId || state.group.status !== "open") return;
      } else {
        state.groupMenu = null;
        state.groupPreview = null;
        state.groupConfirmHigh = false;
        stopGroupPolling();
      }
      const modalNow = $("groupModal");
      if (modalNow && !modalNow.hidden) renderGroupModal();
      renderDiscover();
      if (next.status === "placed" && next.order) {
        if (next.is_host) {
          if (!state.activeOrder || state.activeOrder.order_id !== next.order.order_id) {
            onOrderPlaced(next.order);
            toast(`Group order placed! ${shortId(next.order.order_id, 14)} \u2014 tracking live in the rail.`);
          }
        } else {
          toast(`The host placed the group order! ${shortId(next.order.order_id, 14)}.`);
        }
        refreshOrders();
      }
    }, 4000);
  }

  async function refreshGroups() {
    try {
      const res = await api("/api/groups?limit=8");
      state.groups = res.groups || [];
    } catch {
      /* non-critical */
    }
    renderDiscover();
  }

  async function loadCityRestaurants(force = false) {
    const u = state.user;
    if (!u) return null;
    if (!force && state.cityRestaurants && state.cityRestaurants.city === u.city) return state.cityRestaurants;
    const res = await api("/api/city/restaurants");
    state.cityRestaurants = res;
    return res;
  }

  function renderDiscover() {
    const zone = $("discoverZone");
    if (!zone || !state.user) return;
    const u = state.user;
    const open = (state.groups || []).filter((g) => g && g.status === "open").slice(0, 2);
    const parts = [];
    parts.push('<section class="rail-card discover-card" aria-label="Discover">');
    parts.push('<div class="rail-head"><div><p class="rail-kicker">Discover</p><h2 class="rail-title">Eat together or browse</h2></div></div>');
    parts.push('<div class="discover-actions">');
    parts.push(`<button type="button" class="btn btn-quiet btn-small" data-action="browse-restaurants">All open in ${esc(u.city)}</button>`);
    parts.push('<button type="button" class="btn btn-marigold btn-small" data-action="open-groups">Group order</button>');
    parts.push("</div>");
    if (open.length) {
      parts.push('<div class="discover-groups">');
      for (const g of open) {
        const pcount = (g.participants || []).length;
        const name = g.restaurant && g.restaurant.name ? g.restaurant.name : "Group order";
        parts.push(`<button type="button" class="order-row" data-action="open-group" data-group="${esc(g.id)}">
          <span class="order-row-main">
            <span class="order-row-name">${esc(name)}</span>
            <span class="order-row-meta">${g.is_host ? "You\u2019re hosting" : "Joined"} \u00b7 ${pcount} ${pcount === 1 ? "person" : "people"} \u00b7 ${inr(g.total)}</span>
          </span>
          <span class="order-row-right"><span class="status-pill is-live">open</span></span>
        </button>`);
      }
      parts.push("</div>");
    } else {
      parts.push('<p class="rail-empty">No group orders open yet. Start one and share the link &mdash; everyone adds their own dishes, and each person&rsquo;s diet and allergens are checked in code.</p>');
    }
    parts.push("</section>");
    zone.innerHTML = parts.join("");
  }

  // --- Invite links (/g/<token>) -------------------------------------------

  function currentInviteToken() {
    const m = /^\/g\/([a-fA-F0-9]{32,128})\/?$/.exec(window.location.pathname || "");
    return m ? m[1] : null;
  }

  function clearInviteUrl() {
    if (/^\/g\//.test(window.location.pathname || "")) {
      try {
        window.history.replaceState(null, "", "/");
      } catch {
        /* ignore */
      }
    }
  }

  function showInviteBanner(text) {
    const el = $("inviteBanner");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function showLandingWithInvitePrompt() {
    showLanding();
    if (state.groupInvite) {
      setAuthTab("login");
      openModal("authModal");
    }
  }

  function setInviteLandingState() {
    showInviteBanner(
      state.groupInvite
        ? "You\u2019ve been invited to a group order. Sign in or use the demo diner to join and add your dishes."
        : ""
    );
  }

  async function attachPendingInvite() {
    const token = state.groupInvite;
    if (!token || !state.token) return false;
    state.groupInvite = null;
    try {
      const res = await api("/api/groups/join", { method: "POST", body: { token } });
      clearInviteUrl();
      showInviteBanner("");
      state.groupSharePath = null;
      state.groupShareFor = null;
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      state.groupMenu = null;
      state.groupLoading = false;
      adoptGroup(res.group);
      await Promise.all([loadGroupMenu(res.group.id, { silent: true }), refreshGroups()]);
      state.groupPollSig = groupSignature(state.group);
      renderGroupModal();
      renderDiscover();
      startGroupPolling(res.group.id);
      openModal("groupModal");
      toast(`You joined ${res.group.host.name}\u2019s group order at ${res.group.restaurant.name}. Add your dishes!`);
      return true;
    } catch (err) {
      clearInviteUrl();
      showInviteBanner("");
      toast(err.message || "That group invite couldn\u2019t be joined.", true);
      return false;
    }
  }

  // --- Group modal -----------------------------------------------------------

  function myGroupItems(group) {
    const me = ((group && group.participants) || []).find((p) => p.is_you);
    return (me && me.items) || [];
  }

  function myQty(group, dishId) {
    const item = myGroupItems(group).find((i) => i.dish_id === dishId);
    return item ? Number(item.qty) || 0 : 0;
  }

  function groupHomeHtml() {
    const u = state.user;
    const groups = state.groups || [];
    const city = state.cityRestaurants;
    const parts = [];
    parts.push('<p class="modal-kicker">Group order</p>');
    parts.push('<h2 class="modal-title" id="groupTitle">Order together, pay once</h2>');
    parts.push(`<p class="modal-sub">Pick one open kitchen in ${esc(u.city)} and share a link. Friends sign in, add dishes checked against <em>their</em> diet and allergens, and you preview and place one combined order inside your ${inr(u.budget)} budget.</p>`);

    parts.push('<section class="group-section"><h3>Your group orders</h3>');
    if (!groups.length) {
      parts.push('<p class="group-section-note flush">None yet \u2014 start one below. Open groups you host or joined appear here and in the rail.</p>');
    } else {
      parts.push('<div class="group-list">');
      for (const g of groups) {
        const pcount = (g.participants || []).length;
        const name = g.restaurant && g.restaurant.name ? g.restaurant.name : "Group order";
        parts.push(`<button type="button" class="order-row" data-action="group-open" data-group="${esc(g.id)}">
          <span class="order-row-main">
            <span class="order-row-name">${esc(name)}</span>
            <span class="order-row-meta">${g.is_host ? "Hosting" : "Joined"} \u00b7 ${pcount} ${pcount === 1 ? "person" : "people"} \u00b7 ${inr(groupListTotal(g))} \u00b7 ${esc(shortId(g.id, 12))}</span>
          </span>
          <span class="order-row-right"><span class="status-pill ${groupStatusClass(g.status)}">${esc(groupStatusText(g.status))}</span></span>
        </button>`);
      }
      parts.push("</div>");
    }
    parts.push("</section>");

    parts.push('<section class="group-section"><h3>Start a group order</h3>');
    if (!city) {
      parts.push('<p class="group-section-note flush">Loading open restaurants in your city\u2026</p>');
    } else if (!(city.restaurants || []).length) {
      parts.push('<p class="group-section-note flush">No open restaurants in your city right now. Try again later.</p>');
    } else {
      parts.push(`<p class="group-section-note">All ${Number(city.count) || city.restaurants.length} open restaurants in ${esc(u.city)} are listed \u2014 friends can join from any city. Each person\u2019s dish is checked against their own profile, and the total must stay within your ${inr(u.budget)} budget.</p>`);
      parts.push('<div class="group-create">');
      parts.push(`<label class="field" for="groupRestaurantSelect"><span>Restaurant in ${esc(u.city)}</span><select id="groupRestaurantSelect">`);
      for (const r of city.restaurants) {
        parts.push(`<option value="${esc(r.id)}">${esc(r.name)} \u00b7 ${esc(r.cuisine)} \u00b7 \u2605 ${Number(r.rating) || 0}</option>`);
      }
      parts.push("</select></label>");
      parts.push('<button class="btn btn-marigold" type="button" data-action="group-create" id="btnCreateGroup">Create group &amp; get link</button>');
      parts.push("</div>");
    }
    parts.push("</section>");
    return parts.join("");
  }

  function groupPreviewHtml(group, rest, preview) {
    const expired = Date.now() > preview.expires_at;
    const hv = Boolean(preview.high_value);
    const mins = Math.max(1, Math.round((Number(preview.confirmation_expires_in_seconds) || 300) / 60));
    const parts = [];
    parts.push('<div class="group-preview" aria-label="Group order preview">');
    parts.push(`<div class="preview-top"><span class="preview-id" title="${esc(preview.confirmation_id)}">id ${esc(shortId(preview.confirmation_id, 16))}</span><span class="preview-ttl" id="groupPreviewTtl">\u2014</span></div>`);
    if (hv) {
      parts.push('<p class="preview-note is-warn"><strong>Above \u20B92,000.</strong> High-value orders need a second, explicit confirmation before they can be placed.</p>');
      parts.push(`<label class="hv-check"><input type="checkbox" id="groupHvCheck" ${state.groupConfirmHigh ? "checked" : ""}><span>I understand this order is ${inr(preview.total)} and I confirm it.</span></label>`);
    }
    parts.push(`<p class="preview-note">${esc(rest.name || "")} \u00b7 ETA ${Number(preview.eta) || 0} min \u00b7 total <strong>${inr(preview.total)}</strong>. Single-use confirmation id, valid for ${mins} minutes. If anyone changes the basket, preview again.</p>`);
    parts.push('<div class="preview-actions">');
    parts.push(`<button type="button" class="btn btn-marigold btn-small" data-action="group-place" ${expired || (hv && !state.groupConfirmHigh) ? "disabled" : ""}>Place group order \u2014 ${inr(preview.total)}</button>`);
    parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="group-discard-preview">Discard preview</button>');
    parts.push("</div></div>");
    return parts.join("");
  }

  function groupViewHtml(group) {
    const isHost = Boolean(group.is_host);
    const status = group.status;
    const rest = group.restaurant || {};
    const people = group.participants || [];
    const hostName = group.host && group.host.name ? group.host.name : "Guest";
    const preview = state.groupPreview && state.groupPreview.group_id === group.id ? state.groupPreview : null;
    const parts = [];

    parts.push('<p class="modal-kicker">Group order</p>');
    parts.push(`<h2 class="modal-title" id="groupTitle">${esc(rest.name || "Group order")}</h2>`);
    parts.push('<div class="group-status-row">');
    parts.push(`<span class="status-pill ${groupStatusClass(status)}">${esc(groupStatusText(status))}</span>`);
    if (status === "open") parts.push('<span class="group-ttl" data-group-ttl>\u2014</span>');
    parts.push(`<span class="group-ttl">${esc(rest.cuisine || "")}${rest.city ? ` \u00b7 ${esc(rest.city)}` : ""} \u00b7 host ${esc(hostName)}${isHost ? " (you)" : ""}</span>`);
    parts.push("</div>");

    if (status === "placed") {
      const ord = group.order;
      parts.push(`<div class="group-banner is-ok"><b>Order placed.</b> ${ord ? `${esc(ord.order_id)} \u00b7 ${esc(plainStatus(ord.status))} \u00b7 ${inr(ord.total)}` : "The host placed this group order."}${isHost ? "" : " The host can track and cancel it."}</div>`);
      if (isHost && ord) {
        parts.push('<div class="group-actions"><button type="button" class="btn btn-marigold btn-small" data-action="group-track" data-order="' + esc(ord.order_id) + '">Track order</button></div>');
      }
      if (ord && ord.items && ord.items.length) {
        parts.push('<section class="group-section"><h3>What was ordered</h3><div class="group-basket">');
        parts.push(`<div class="basket-person"><ul>${ord.items.map((i) => `<li class="basket-line"><span><span class="qty">${Number(i.qty) || 0}\u00d7</span>${esc(i.name)}</span><span class="amt">${inr((Number(i.qty) || 0) * (Number(i.price) || 0))}</span></li>`).join("")}</ul></div>`);
        parts.push("</div></section>");
      }
    } else if (status === "cancelled") {
      parts.push('<div class="group-banner is-dead"><b>Cancelled.</b> The host cancelled this group order. Nothing was placed.</div>');
    } else if (status === "expired") {
      parts.push('<div class="group-banner is-dead"><b>Expired.</b> This group order closed without being placed. Ask the host to start a new one.</div>');
    }

    if (status === "open") {
      // Host: invite link
      if (isHost) {
        parts.push('<section class="group-section"><h3>Invite friends</h3>');
        const sharePath = state.groupShareFor === group.id ? state.groupSharePath : null;
        if (sharePath) {
          const full = window.location.origin + sharePath;
          parts.push('<p class="group-section-note">Anyone with this link can sign in and add their dishes while the group is open. For safety it is shown only now \u2014 regenerate it if you lose it.</p>');
          parts.push(`<div class="share-row"><input class="share-link" id="groupShareLink" type="text" readonly value="${esc(full)}" aria-label="Group invite link"><button type="button" class="btn btn-marigold btn-small" data-action="group-copy-link">Copy link</button><button type="button" class="btn btn-quiet btn-small" data-action="group-new-link">New link</button></div>`);
        } else {
          parts.push('<p class="group-section-note">For safety the invite link is only shown right after you create or renew it. Create a link to share with friends \u2014 any older link stops working.</p>');
          parts.push('<div class="share-row"><button type="button" class="btn btn-marigold btn-small" data-action="group-new-link">Create invite link</button></div>');
        }
        parts.push('<div class="group-people">');
        people.forEach((p) => {
          const tags = [];
          if (p.is_host) tags.push("host");
          if (p.is_you) tags.push("you");
          if (p.item_count) tags.push(`${p.item_count} item${p.item_count === 1 ? "" : "s"}`);
          parts.push(`<span class="person-chip ${p.is_you ? "is-you" : ""}"><b>${esc(p.name)}</b>${tags.length ? `<span class="person-tag">${esc(tags.join(" \u00b7 "))}</span>` : ""}</span>`);
        });
        parts.push("</div>");
        parts.push(`<p class="group-section-note" style="margin:0.5rem 0 0">${people.length} of 12 joined. Only first names are shown.</p>`);
        parts.push("</section>");
      }

      // Group basket summary
      parts.push('<section class="group-section"><h3>Group basket</h3>');
      const basketPeople = people.filter((p) => (p.items || []).length);
      if (!basketPeople.length) {
        parts.push('<p class="group-section-note flush">No dishes yet. Add yours from the menu below \u2014 everyone builds their own part of the order.</p>');
      } else {
        parts.push('<div class="group-basket">');
        for (const p of basketPeople) {
          parts.push(`<div class="basket-person"><div class="basket-person-name"><span>${esc(p.name)}${p.is_host ? " \u00b7 host" : ""}</span><span>${inr(p.subtotal)}</span></div><ul>`);
          p.items.forEach((it) => {
            parts.push(`<li class="basket-line"><span><span class="qty">${Number(it.qty) || 0}\u00d7</span>${esc(it.name)}</span><span class="amt">${inr(it.line_total)}</span></li>`);
          });
          parts.push("</ul></div>");
        }
        parts.push("</div>");
        const budget = Math.max(1, Number(group.budget) || 1);
        const ratio = (Number(group.total) || 0) / budget;
        const pct = Math.min(100, Math.max(2, Math.round(ratio * 100)));
        const fillClass = ratio > 1 ? "is-over" : ratio > 0.75 ? "is-warn" : "";
        const left = Number(group.budget || 0) - Number(group.total || 0);
        parts.push(`<div class="budget"><div class="budget-bar" role="img" aria-label="${pct}% of host budget used"><div class="budget-fill ${fillClass}" style="width:${pct}%"></div></div><div class="budget-meta"><span><b>${inr(group.total)}</b> of ${inr(group.budget)} host budget</span><span>${left >= 0 ? `<b>${inr(left)}</b> left` : `<b>${inr(-left)}</b> over`}</span></div></div>`);
        const delivery = isHost
          ? `Delivery to ${esc(state.user.address || state.user.city)}`
          : `Delivery goes to the host in ${esc(rest.city || state.user.city)}`;
        if (group.eta != null) parts.push(`<p class="group-section-note" style="margin:0.5rem 0 0">Estimated delivery in about ${Number(group.eta) || 0} min once placed. ${delivery}.</p>`);
        else parts.push(`<p class="group-section-note" style="margin:0.5rem 0 0">${delivery}.</p>`);
      }

      if (!isHost) {
        parts.push(`<p class="group-section-note" style="margin:0.55rem 0 0">Only ${esc(hostName)} (the host) can preview and place the order. Add or change your own dishes and the host takes it from there.</p>`);
      } else {
        parts.push('<div class="group-actions">');
        if (!preview && basketPeople.length) parts.push('<button type="button" class="btn btn-marigold btn-small" data-action="group-preview">Preview group order</button>');
        parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="group-cancel">Cancel group</button>');
        parts.push("</div>");
        if (preview) parts.push(groupPreviewHtml(group, rest, preview));
        else if (!basketPeople.length) parts.push('<p class="group-section-note flush" style="margin-top:0.55rem">Add at least one dish, then preview the combined order.</p>');
      }
      parts.push("</section>");

      // Menu for this participant
      const you = group.you || { subtotal: 0, item_count: 0 };
      parts.push('<section class="group-section">');
      parts.push(`<div class="group-menu-head"><h3>Add your dishes</h3><span class="menu-blocked-tag">${Number(you.item_count) || 0} yours \u00b7 ${inr(you.subtotal)}</span></div>`);
      parts.push(`<p class="group-section-note">Dishes are checked against your ${esc(state.user.diet)} diet${state.user.allergens && state.user.allergens.length ? ` and no ${esc(state.user.allergens.join(", "))}` : ""}; the group total must stay within the host\u2019s ${inr(group.budget)} budget. Blocked dishes say why.</p>`);
      if (!state.groupMenu) {
        parts.push('<p class="group-loading flush">Menu unavailable right now \u2014 reopen the group order to try again.</p>');
      } else {
        const dishes = state.groupMenu.dishes || [];
        const available = dishes.filter((d) => d.allowed || myQty(group, d.id) > 0);
        const blocked = dishes.filter((d) => !d.allowed && myQty(group, d.id) === 0);
        const ordered = [...available, ...blocked];
        parts.push('<ul class="menu-list">');
        for (const d of ordered) {
          const qty = myQty(group, d.id);
          const side = [`<span class="menu-price">${inr(d.price)}</span>`];
          if (qty > 0) {
            const canAdd = Boolean(d.allowed) && qty < 20;
            side.push(`<span class="stepper" role="group" aria-label="Your quantity for ${esc(d.name)}"><button type="button" data-action="group-qty" data-dish="${esc(d.id)}" data-qty="${qty - 1}" aria-label="${qty > 1 ? "One less" : "Remove"} ${esc(d.name)}">\u2212</button><span>${qty}</span><button type="button" data-action="group-qty" data-dish="${esc(d.id)}" data-qty="${qty + 1}" aria-label="One more ${esc(d.name)}" ${canAdd ? "" : "disabled"}>+</button></span>`);
          } else if (d.allowed) {
            side.push(`<button type="button" class="btn btn-marigold btn-small" data-action="group-qty" data-dish="${esc(d.id)}" data-qty="1">Add</button>`);
          } else {
            side.push('<span class="menu-blocked-tag">Blocked</span>');
          }
          const reason = !d.allowed && d.reason ? `<div class="menu-reason">${esc(d.reason)}</div>` : "";
          const allergen = d.allergens && d.allergens.length ? `<span class="menu-blocked-tag">has ${esc(d.allergens.join(", "))}</span>` : "";
          parts.push(`<li class="menu-row ${d.allowed ? "" : "is-blocked"}">
            <div class="menu-main">
              <div class="menu-name"><span class="veg-dot ${d.veg_type === "nonveg" ? "is-nonveg" : d.veg_type === "egg" ? "is-egg" : "is-veg"}" aria-hidden="true"></span>${esc(d.name)}${allergen}</div>
              <div class="menu-meta">${inr(d.price)} \u00b7 \u2605 ${Number(d.rating) || 0}${d.spice_level ? ` \u00b7 spice ${Number(d.spice_level)}/3` : ""}</div>
              ${reason}
            </div>
            <div class="menu-side">${side.join("")}</div>
          </li>`);
        }
        parts.push("</ul>");
      }
      parts.push("</section>");
    }

    parts.push('<div class="group-foot">');
    parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="group-home">All group orders</button>');
    parts.push('<button type="button" class="btn btn-quiet btn-small" data-action="group-close">Close</button>');
    parts.push("</div>");
    return parts.join("");
  }

  function renderGroupModal() {
    const body = $("groupModalBody");
    if (!body || !state.user) return;
    if (state.groupLoading && !state.group) {
      body.innerHTML = '<p class="modal-kicker">Group order</p><h2 class="modal-title" id="groupTitle">Group order</h2><p class="group-loading">Loading\u2026</p>';
      return;
    }
    body.innerHTML = state.group ? groupViewHtml(state.group) : groupHomeHtml();
    tickGroupClocks();
  }

  async function loadGroupMenu(groupId, { silent = false } = {}) {
    try {
      const menu = await api(`/api/groups/${encodeURIComponent(groupId)}/menu`);
      if (state.group && state.group.id === groupId) state.groupMenu = menu;
      return menu;
    } catch (err) {
      if (state.group && state.group.id === groupId) state.groupMenu = null;
      if (!silent) toast(err.message || "Couldn\u2019t load the group menu.", true);
      return null;
    }
  }

  function maybeStartGroupPolling() {
    const modal = $("groupModal");
    if (state.group && state.group.status === "open" && modal && !modal.hidden) startGroupPolling(state.group.id);
    else stopGroupPolling();
  }

  async function reloadCurrentGroup({ silent = false } = {}) {
    const g = state.group;
    if (!g) return;
    try {
      const res = await api(`/api/groups/${encodeURIComponent(g.id)}`);
      adoptGroup(res.group);
      if (res.group.status === "open") {
        await loadGroupMenu(res.group.id, { silent: true });
        maybeStartGroupPolling();
      } else {
        state.groupMenu = null;
        state.groupPreview = null;
        state.groupConfirmHigh = false;
        stopGroupPolling();
      }
      const modal = $("groupModal");
      if (modal && !modal.hidden) renderGroupModal();
      renderDiscover();
    } catch (err) {
      if (!silent) toast(err.message || "Couldn\u2019t refresh the group order.", true);
    }
  }

  async function openGroupHome() {
    stopGroupPolling();
    state.group = null;
    state.groupMenu = null;
    state.groupPreview = null;
    state.groupConfirmHigh = false;
    state.groupSharePath = null;
    state.groupShareFor = null;
    state.groupBusy = false;
    state.groupLoading = true;
    renderGroupModal();
    openModal("groupModal");
    try {
      await Promise.all([refreshGroups(), loadCityRestaurants().catch(() => null)]);
    } catch {
      /* handled by loading state */
    }
    state.groupLoading = false;
    if (!state.group) {
      renderGroupModal();
      renderDiscover();
    }
  }

  async function openGroupById(groupId) {
    if (!groupId) return;
    stopGroupPolling();
    state.group = null;
    state.groupMenu = null;
    state.groupPreview = null;
    state.groupConfirmHigh = false;
    state.groupSharePath = null;
    state.groupShareFor = null;
    state.groupBusy = false;
    state.groupLoading = true;
    renderGroupModal();
    openModal("groupModal");
    try {
      const res = await api(`/api/groups/${encodeURIComponent(groupId)}`);
      state.groupLoading = false;
      state.groupSharePath = null;
      state.groupShareFor = null;
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      state.groupMenu = null;
      adoptGroup(res.group);
      if (res.group.status === "open") await loadGroupMenu(res.group.id, { silent: true });
      renderGroupModal();
      renderDiscover();
      maybeStartGroupPolling();
    } catch (err) {
      state.groupLoading = false;
      toast(err.message || "Couldn\u2019t open that group order.", true);
      await openGroupHome();
    }
  }

  async function createGroupFromPicker() {
    if (state.groupBusy) return;
    const sel = $("groupRestaurantSelect");
    const restaurantId = sel ? String(sel.value || "") : "";
    if (!restaurantId) {
      toast("Pick a restaurant first.", true);
      return;
    }
    state.groupBusy = true;
    const btn = $("btnCreateGroup");
    if (btn) btn.disabled = true;
    try {
      const res = await api("/api/groups", { method: "POST", body: { restaurant_id: restaurantId } });
      state.groupLoading = false;
      state.groupMenu = null;
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      state.groupSharePath = res.share_path;
      state.groupShareFor = res.group.id;
      adoptGroup(res.group);
      await Promise.all([loadGroupMenu(res.group.id, { silent: true }), refreshGroups()]);
      state.groupPollSig = groupSignature(state.group);
      renderGroupModal();
      renderDiscover();
      startGroupPolling(res.group.id);
      toast("Group order started \u2014 copy the invite link for your friends.");
    } catch (err) {
      toast(err.message || "Couldn\u2019t create the group order.", true);
    } finally {
      state.groupBusy = false;
      const again = $("btnCreateGroup");
      if (again) again.disabled = false;
    }
  }

  async function setGroupQty(dishId, qty) {
    const g = state.group;
    if (!g || g.status !== "open" || state.groupBusy) return;
    if (!Number.isInteger(qty) || qty < 0 || qty > 20) return;
    state.groupBusy = true;
    try {
      const res = await api(`/api/groups/${encodeURIComponent(g.id)}/items`, {
        method: "POST",
        body: { dish_id: dishId, quantity: qty },
      });
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      adoptGroup(res.group);
      await loadGroupMenu(g.id, { silent: true });
      renderGroupModal();
      renderDiscover();
    } catch (err) {
      toast(err.message || "Couldn\u2019t update the group basket.", true);
      await reloadCurrentGroup({ silent: true });
    } finally {
      state.groupBusy = false;
    }
  }

  async function previewGroup() {
    const g = state.group;
    if (!g || g.status !== "open" || state.groupBusy) return;
    state.groupBusy = true;
    try {
      const res = await api(`/api/groups/${encodeURIComponent(g.id)}/preview`, { method: "POST", body: {} });
      const ttl = Number(res.confirmation_expires_in_seconds) || 300;
      state.groupPreview = {
        group_id: g.id,
        confirmation_id: res.confirmation_id,
        total: Number(res.total) || 0,
        eta: Number(res.eta) || 0,
        high_value: Boolean(res.high_value),
        confirmation_expires_in_seconds: ttl,
        expires_at: Date.now() + ttl * 1000,
      };
      state.groupConfirmHigh = false;
      adoptGroup(res);
      renderGroupModal();
      toast("Preview ready \u2014 confirm below to place the group order.");
    } catch (err) {
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      toast(err.message || "Couldn\u2019t preview the group order.", true);
      renderGroupModal();
    } finally {
      state.groupBusy = false;
    }
  }

  async function placeGroup() {
    const g = state.group;
    const p = state.groupPreview;
    if (!g || !p || g.id !== p.group_id || state.groupBusy) return;
    if (Date.now() > p.expires_at) {
      toast("That preview expired \u2014 preview the group order again.", true);
      renderGroupModal();
      return;
    }
    let confirmHigh = false;
    if (p.high_value) {
      const box = $("groupHvCheck");
      confirmHigh = Boolean(box && box.checked);
      if (!confirmHigh) {
        toast("Tick the box to confirm a group order above \u20B92,000.", true);
        return;
      }
    }
    state.groupBusy = true;
    const btn = document.querySelector('#groupModal [data-action="group-place"]');
    if (btn) btn.disabled = true;
    try {
      const order = await api(`/api/groups/${encodeURIComponent(g.id)}/place`, {
        method: "POST",
        body: { confirmation_id: p.confirmation_id, confirm_high_value: confirmHigh },
      });
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      onOrderPlaced(order);
      toast(`Group order placed! ${shortId(order.order_id, 14)} \u2014 tracking live in the rail.`);
      await reloadCurrentGroup({ silent: true });
      await refreshGroups();
    } catch (err) {
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      toast(err.message || "Couldn\u2019t place the group order.", true);
      await reloadCurrentGroup({ silent: true });
    } finally {
      state.groupBusy = false;
    }
  }

  async function cancelCurrentGroup() {
    const g = state.group;
    if (!g || state.groupBusy) return;
    state.groupBusy = true;
    try {
      const res = await api(`/api/groups/${encodeURIComponent(g.id)}/cancel`, { method: "POST", body: {} });
      adoptGroup(res.group);
      state.groupMenu = null;
      state.groupPreview = null;
      state.groupConfirmHigh = false;
      stopGroupPolling();
      renderGroupModal();
      await refreshGroups();
      toast("Group order cancelled.");
    } catch (err) {
      toast(err.message || "Couldn\u2019t cancel the group order.", true);
    } finally {
      state.groupBusy = false;
    }
  }

  async function newInviteLink() {
    const g = state.group;
    if (!g || g.status !== "open" || state.groupBusy) return;
    state.groupBusy = true;
    try {
      const res = await api(`/api/groups/${encodeURIComponent(g.id)}/invite`, { method: "POST", body: {} });
      state.groupSharePath = res.share_path;
      state.groupShareFor = g.id;
      renderGroupModal();
      toast("New invite link ready \u2014 the old link no longer works.");
    } catch (err) {
      toast(err.message || "Couldn\u2019t create a new invite link.", true);
    } finally {
      state.groupBusy = false;
    }
  }

  function copyInviteLink() {
    const g = state.group;
    if (!g || state.groupShareFor !== g.id || !state.groupSharePath) return;
    copyText(window.location.origin + state.groupSharePath, "Invite link copied.");
  }

  function trackGroupOrder(orderId) {
    if (!orderId) return;
    closeModal($("groupModal"));
    closeModal($("browseModal"));
    setTab("order");
    trackOrder(orderId);
  }

  // --- Browse all open restaurants in the user's city -------------------------

  function menuDishRowHtml(d) {
    return `<div class="menu-name"><span class="veg-dot ${d.veg_type === "nonveg" ? "is-nonveg" : d.veg_type === "egg" ? "is-egg" : "is-veg"}" aria-hidden="true"></span>${esc(d.name)}</div>`;
  }

  function renderBrowseModal() {
    const body = $("browseModalBody");
    if (!body || !state.user) return;
    const u = state.user;
    const parts = [];
    if (state.browseMenu) {
      const menu = state.browseMenu;
      const dishes = menu.dishes || [];
      const allowed = dishes.filter((d) => d.allowed);
      const cart = state.cart || { items: [], restaurant_id: null, restaurant_name: null };
      const cartItems = cart.items || [];
      const cartOther = cartItems.length > 0 && cart.restaurant_id !== menu.id;
      parts.push('<button type="button" class="browse-back" data-action="browse-back">\u2190 All open restaurants in ' + esc(u.city) + '</button>');
      parts.push('<p class="modal-kicker">Menu \u00b7 checked for you</p>');
      parts.push(`<h2 class="modal-title" id="browseTitle">${esc(menu.name)}</h2>`);
      parts.push(`<p class="modal-sub">${esc(menu.cuisine || "")} \u00b7 ${esc(menu.city || u.city)} \u00b7 \u2605 ${Number(menu.rating) || 0} \u00b7 ${esc(menu.open_hours || "Open now")} \u00b7 ${allowed.length} of ${dishes.length} dishes fit your ${esc(u.diet)} diet${u.allergens && u.allergens.length ? ` and avoid ${esc(u.allergens.join(", "))}` : ""}.</p>`);
      if (!menu.is_open) {
        parts.push('<div class="browse-cart-warn">This kitchen is closed right now, so nothing can be added.</div>');
      } else if (cartOther) {
        parts.push(`<div class="browse-cart-warn">Your cart already has items from <b>${esc(cart.restaurant_name || "another restaurant")}</b>. Order from one restaurant at a time \u2014 clear the cart in the rail to start an order here.</div>`);
      }
      parts.push('<ul class="menu-list">');
      for (const d of dishes) {
        const inCart = cartOther ? 0 : cartItems.filter((i) => i.dish_id === d.id).reduce((s, i) => s + (Number(i.qty) || 0), 0);
        const canAdd = Boolean(d.allowed) && menu.is_open && !cartOther && inCart < 20;
        const side = [];
        if (d.allowed) {
          side.push(`<button type="button" class="btn btn-marigold btn-small" data-action="browse-add" data-dish="${esc(d.id)}" ${canAdd ? "" : "disabled"}>Add</button>`);
        } else {
          side.push('<span class="menu-blocked-tag">Blocked</span>');
        }
        const reason = d.allowed ? "" : `<div class="menu-reason">${esc(d.reason || "Not available for your profile.")}</div>`;
        const allergen = d.allergens && d.allergens.length ? `<span class="menu-blocked-tag">has ${esc(d.allergens.join(", "))}</span>` : "";
        parts.push(`<li class="menu-row ${d.allowed ? "" : "is-blocked"}">
          <div class="menu-main">
            <div class="menu-name"><span class="veg-dot ${d.veg_type === "nonveg" ? "is-nonveg" : d.veg_type === "egg" ? "is-egg" : "is-veg"}" aria-hidden="true"></span>${esc(d.name)}${allergen}${inCart ? `<span class="menu-in-cart">${inCart} in cart</span>` : ""}</div>
            <div class="menu-meta">${inr(d.price)} \u00b7 \u2605 ${Number(d.rating) || 0} \u00b7 ${Number(d.eta_minutes) || 0} min${d.spice_level ? ` \u00b7 spice ${Number(d.spice_level)}/3` : ""}</div>
            ${reason}
          </div>
          <div class="menu-side"><span class="menu-price">${inr(d.price)}</span>${side.join("")}</div>
        </li>`);
      }
      parts.push("</ul>");
      parts.push('<div class="group-foot"><span class="preview-note" style="margin:0">Added dishes go to your normal cart in the rail. Guardrails still run at preview and checkout.</span><button type="button" class="btn btn-quiet btn-small" data-action="browse-close">Close</button></div>');
    } else {
      const count = state.cityRestaurants ? Number(state.cityRestaurants.count) || (state.cityRestaurants.restaurants || []).length : null;
      parts.push('<p class="modal-kicker">Browse</p>');
      parts.push(`<h2 class="modal-title" id="browseTitle">Every open kitchen in ${esc(u.city)}</h2>`);
      parts.push(`<p class="modal-sub">${count != null ? `All ${count} open restaurants` : "Every open restaurant"} in ${esc(u.city)}, sorted by rating. Open a menu to see what fits your ${esc(u.diet)} diet${u.allergens && u.allergens.length ? ` and avoids ${esc(u.allergens.join(", "))}` : ""} \u2014 blocked dishes say why. Restaurants in other cities and closed kitchens are not shown.</p>`);
      if (state.browseError) parts.push(`<div class="browse-cart-warn">${esc(state.browseError)}</div>`);
      if (state.browseLoading && !state.cityRestaurants) {
        parts.push('<p class="group-loading">Loading restaurants\u2026</p>');
      } else if (state.cityRestaurants) {
        const list = state.cityRestaurants.restaurants || [];
        if (!list.length) parts.push('<p class="group-loading">No open restaurants in your city right now.</p>');
        else {
          parts.push('<div class="browse-list">');
          for (const r of list) {
            parts.push(`<button type="button" class="browse-row" data-action="browse-open" data-restaurant="${esc(r.id)}">
              <span class="browse-row-main">
                <span class="browse-row-name">${esc(r.name)}</span>
                <span class="browse-row-meta">${esc(r.cuisine)} \u00b7 ${esc(r.open_hours || "Open now")} \u00b7 ${Number(r.menu_count) || 0} dishes</span>
              </span>
              <span class="browse-row-side"><span class="browse-rating">\u2605 ${Number(r.rating) || 0}</span></span>
            </button>`);
          }
          parts.push("</div>");
        }
      }
      parts.push('<div class="group-foot"><span class="preview-note" style="margin:0">Every dish is checked in code when you add it to your cart.</span><button type="button" class="btn btn-quiet btn-small" data-action="browse-close">Close</button></div>');
    }
    body.innerHTML = parts.join("");
  }

  async function openBrowse() {
    state.browseMenu = null;
    state.browseError = "";
    state.browseLoading = true;
    state.browseBusy = false;
    renderBrowseModal();
    openModal("browseModal");
    try {
      await loadCityRestaurants();
    } catch (err) {
      state.browseError = err.message || "Couldn\u2019t load restaurants.";
    }
    state.browseLoading = false;
    if ($("browseModal") && !$("browseModal").hidden) renderBrowseModal();
  }

  async function openBrowseMenu(restaurantId) {
    if (!restaurantId || state.browseBusy) return;
    state.browseBusy = true;
    try {
      const menu = await api(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`);
      state.browseMenu = menu;
      state.browseError = "";
      renderBrowseModal();
    } catch (err) {
      toast(err.message || "Couldn\u2019t load that menu.", true);
    } finally {
      state.browseBusy = false;
    }
  }

  async function addFromBrowse(dishId) {
    if (!dishId || state.browseBusy) return;
    state.browseBusy = true;
    try {
      const cart = await api("/api/cart/items", { method: "POST", body: { dish_id: dishId, quantity: 1 } });
      state.cart = cart;
      state.pending = null;
      renderTicket();
      updateBadge();
      renderBrowseModal();
      toast("Added to your cart.");
    } catch (err) {
      toast(err.message || "Couldn\u2019t add that dish.", true);
    } finally {
      state.browseBusy = false;
    }
  }

  // -------------------------------------------------------------------------
  // MCP modal
  // -------------------------------------------------------------------------

  function isWindowsClient() {
    const ua = navigator.userAgent || "";
    return /Windows/i.test(ua) || /Win/i.test(navigator.platform || "");
  }

  const LIVE_ORIGIN = "https://twiggy-genie-vmls.onrender.com";

  function mcpPageIsLocal() {
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(window.location.origin);
  }

  // Claude's custom connectors connect from Anthropic's servers, so they need the deployed HTTPS URL.
  function mcpClaudeConnectorUrl() {
    const origin = window.location.origin;
    const reachable = window.location.protocol === "https:" && !mcpPageIsLocal();
    return (reachable ? origin : LIVE_ORIGIN) + "/mcp";
  }

  function cursorInstallUrl(token) {
    const cfg = JSON.stringify({
      url: window.location.origin + "/mcp",
      headers: { Authorization: "Bearer " + (token || "<YOUR_KEY>") },
    });
    return "cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy-genie&config=" + encodeURIComponent(btoa(cfg));
  }

  let mcpClaudePicked = "";
  let mcpCursorPicked = "";

  function mcpSnippets(token) {
    const origin = window.location.origin;
    const mcpUrl = origin + "/mcp";
    const t = token || "<YOUR_KEY>";
    const headerValue = "Authorization: Bearer " + t;
    const cursorConfig = {
      mcpServers: {
        "twiggy-genie": {
          url: mcpUrl,
          headers: { Authorization: "Bearer " + t },
        },
      },
    };
    const curlText = [
      "# 1) Create a fresh test user and bearer token",
      `curl -s -X POST ${origin}/api/eval/token \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`,
      "",
      "# 2) List the eight MCP tools over Streamable HTTP",
      `curl -s ${mcpUrl} \\`,
      `  -H "${headerValue}" \\`,
      '  -H "Content-Type: application/json" \\',
      '  -H "Accept: application/json, text/event-stream" \\',
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
    ].join("\n");
    return {
      cursorText: JSON.stringify(cursorConfig, null, 2),
      headerLine: headerValue,
      curlText,
    };
  }

  function powershellSetupCommand(kind, token) {
    const origin = window.location.origin;
    const t = token || "<YOUR_KEY>";
    const isClaude = kind === "claude";
    const entry = isClaude
      ? {
          command: "cmd",
          args: ["/c", "npx", "-y", "mcp-remote", origin + "/mcp", "--header", "Authorization: Bearer " + t],
        }
      : { url: origin + "/mcp", headers: { Authorization: "Bearer " + t } };
    const entryJson = JSON.stringify(entry);
    const pathLine = isClaude
      ? "$p = Join-Path $env:APPDATA 'Claude\\claude_desktop_config.json'"
      : "$p = Join-Path $env:USERPROFILE '.cursor\\mcp.json'";
    const doneLine = isClaude
      ? "Done. Twiggy Genie is added to Claude Desktop. Close Claude completely, then open it again."
      : "Done. Twiggy Genie is added to Cursor. Open Cursor > Settings > MCP and switch twiggy-genie on.";
    return [
      pathLine,
      "New-Item -ItemType Directory -Force (Split-Path $p) | Out-Null",
      "$cfg = $null",
      "if (Test-Path $p) {",
      "  $raw = Get-Content -Raw $p",
      "  if (-not [string]::IsNullOrWhiteSpace($raw)) {",
      "    try { $cfg = $raw | ConvertFrom-Json } catch { Write-Host 'The existing file is not valid JSON. Nothing was changed.'; exit 1 }",
      "  }",
      '  Copy-Item $p "$p.bak" -Force',
      "}",
      "if ($null -eq $cfg) { $cfg = New-Object psobject }",
      "if (-not ($cfg.PSObject.Properties.Name -contains 'mcpServers') -or $null -eq $cfg.mcpServers) {",
      "  if ($cfg.PSObject.Properties.Name -contains 'mcpServers') { $cfg.mcpServers = New-Object psobject } else { $cfg | Add-Member -NotePropertyName mcpServers -NotePropertyValue (New-Object psobject) }",
      "}",
      `$entry = '${entryJson}' | ConvertFrom-Json`,
      "if ($cfg.mcpServers.PSObject.Properties.Name -contains 'twiggy-genie') { $cfg.mcpServers.'twiggy-genie' = $entry } else { $cfg.mcpServers | Add-Member -NotePropertyName 'twiggy-genie' -NotePropertyValue $entry }",
      "[System.IO.File]::WriteAllText($p, ($cfg | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))",
      `Write-Host '${doneLine}'`,
    ].join("\n");
  }

  function showMcpMethod(panelId, name, open = true) {
    const panel = $(panelId);
    if (!panel) return;
    for (const btn of panel.querySelectorAll("[data-mcp-method]")) {
      const active = open && btn.dataset.mcpMethod === name;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.setAttribute("aria-expanded", active ? "true" : "false");
    }
    for (const wrap of panel.querySelectorAll(".mcp-method")) {
      const tab = wrap.querySelector("[data-mcp-method]");
      wrap.classList.toggle("is-open", open && !!tab && tab.dataset.mcpMethod === name);
    }
    for (const el of panel.querySelectorAll("[data-mcp-method-panel]")) {
      el.hidden = !(open && el.dataset.mcpMethodPanel === name);
    }
  }

  function renderMcpSnippets() {
    const origin = window.location.origin;
    const isLocal = mcpPageIsLocal();
    const isWin = isWindowsClient();
    const canConnector = window.location.protocol === "https:" && !isLocal;
    const { cursorText, headerLine, curlText } = mcpSnippets(state.mcpToken);
    document.documentElement.dataset.os = isWin ? "win" : "other";
    $("mcpUrlOther").textContent = origin + "/mcp";
    $("mcpOtherSnippet").textContent = cursorText;
    $("mcpClaudeSetup").textContent = powershellSetupCommand("claude", state.mcpToken);
    $("mcpCursorSetup").textContent = powershellSetupCommand("cursor", state.mcpToken);
    $("mcpHeaderLine").textContent = headerLine;
    $("mcpCurl").textContent = curlText;
    $("mcpClaudeConnectorUrl").textContent = mcpClaudeConnectorUrl();
    $("mcpCursorInstallLink").href = cursorInstallUrl(state.mcpToken);
    if (state.mcpToken) {
      $("mcpClaudeKey").textContent = state.mcpToken;
      $("mcpClaudeKeyBox").hidden = false;
      $("mcpClaudeKeyNone").hidden = true;
    } else {
      $("mcpClaudeKeyBox").hidden = true;
      $("mcpClaudeKeyNone").hidden = false;
    }
    const modal = $("mcpModal");
    if (modal) {
      for (const el of modal.querySelectorAll(".mcp-local-note")) el.hidden = !isLocal;
      for (const el of modal.querySelectorAll(".mcp-remote-note")) el.hidden = isLocal;
    }
    const localNote = $("mcpConnectorLocalNote");
    if (localNote) localNote.hidden = canConnector;
    const claudeDefault = canConnector || !isWin ? "connector" : "auto";
    const claudeOpen = !$("mcpClaudePanelConnector").hidden || !$("mcpClaudePanelAuto").hidden;
    const cursorOpen = !$("mcpCursorPanelDeeplink").hidden || !$("mcpCursorPanelAuto").hidden;
    showMcpMethod("mcpPanelClaude", mcpClaudePicked || claudeDefault, claudeOpen);
    showMcpMethod("mcpPanelCursor", mcpCursorPicked || "deeplink", cursorOpen);
  }

  function showMcpTab(name) {
    for (const btn of document.querySelectorAll("[data-mcp-tab]")) {
      const active = btn.dataset.mcpTab === name;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
    for (const panel of document.querySelectorAll("[data-mcp-panel]")) {
      panel.hidden = panel.dataset.mcpPanel !== name;
    }
  }

  function setMcpTestStatus(kind, text) {
    const box = $("mcpTestStatus");
    if (!box) return;
    if (!kind) {
      box.hidden = true;
      box.textContent = "";
      box.className = "mcp-test-status";
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = "mcp-test-status " + (kind === "ok" ? "is-ok" : kind === "err" ? "is-err" : "is-busy");
  }

  function parseMcpBody(raw) {
    try {
      return JSON.parse(raw);
    } catch {
      // Fall through: some Streamable HTTP replies arrive as SSE frames.
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        return JSON.parse(data);
      } catch {
        // Keep scanning other frames.
      }
    }
    return null;
  }

  async function testMcpConnection() {
    if (!state.mcpToken) {
      setMcpTestStatus("err", "Create your key in step 1 first.");
      return;
    }
    const btn = $("btnTestMcp");
    if (btn) btn.disabled = true;
    setMcpTestStatus("busy", "Checking that Twiggy answers\u2026");
    try {
      const res = await fetch(window.location.origin + "/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + state.mcpToken,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const raw = await res.text();
      const payload = parseMcpBody(raw);
      if (!res.ok) {
        const msg = payload && payload.error && (payload.error.message || payload.error);
        throw new Error(String(msg || `server answered ${res.status}`));
      }
      if (!payload) throw new Error("the server replied with something unexpected");
      if (payload.error) throw new Error(payload.error.message || "MCP error");
      const tools = payload.result && Array.isArray(payload.result.tools) ? payload.result.tools : [];
      if (!tools.length) throw new Error("no tools were listed");
      const names = tools.map((t) => t.name).filter(Boolean);
      setMcpTestStatus(
        "ok",
        `Connected \u2014 Twiggy answered with ${names.length} tools: ${names.join(", ")}. Now add Twiggy to your AI app in step 3.`
      );
      toast("Connected \u2014 Twiggy is ready for your AI app.");
    } catch (err) {
      const detail = err && err.message ? err.message : "no response";
      const hint = mcpPageIsLocal()
        ? "Make sure Twiggy is running on this computer, then create a new key and try again."
        : "The live server may be waking up \u2014 wait 30 seconds and press Test connection again.";
      setMcpTestStatus("err", `Couldn't connect: ${detail}. ${hint}`);
    } finally {
      if (btn) btn.disabled = !state.mcpToken;
    }
  }

  function openMcp() {
    for (const el of document.querySelectorAll("#mcpModal [data-mcp-method-panel]")) el.hidden = true;
    renderMcpSnippets();
    const testBtn = $("btnTestMcp");
    if (testBtn) testBtn.disabled = !state.mcpToken;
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
      if (btn) btn.textContent = "Create a new key";
      setMcpTestStatus(null);
      renderMcpSnippets();
      toast("Key created \u2014 it uses your current city, diet, allergens and budget.");
      void testMcpConnection();
    } catch (err) {
      toast(err.message || "Couldn't create a key.", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function selectTextForManualCopy(text) {
    try {
      const candidates = document.querySelectorAll(
        "pre.code, #mcpToken, #mcpClaudeKey, #mcpHeaderLine, #mcpPrompt, #mcpOtherSnippet, #mcpClaudeSetup, #mcpCursorSetup, #mcpClaudeConnectorUrl, code.mcp-path"
      );
      for (const el of candidates) {
        if (el.textContent !== text) continue;
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (!sel) return false;
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
    } catch {
      // Manual selection is a best-effort fallback.
    }
    return false;
  }

  async function copyText(text, okMessage) {
    if (!text) return;
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        copied = document.execCommand("copy");
        ta.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      toast(okMessage || "Copied to clipboard.");
      return;
    }
    const selected = selectTextForManualCopy(text);
    toast(
      selected
        ? "This browser blocked clipboard access \u2014 the text is selected, press Ctrl+C to copy."
        : "This browser blocked clipboard access \u2014 select the text and press Ctrl+C to copy.",
      true
    );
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
    $("toggleLoginPassword").addEventListener("click", () =>
      togglePasswordVisibility("loginPassword", "toggleLoginPassword")
    );
    $("toggleSignupPassword").addEventListener("click", () =>
      togglePasswordVisibility("signupPassword", "toggleSignupPassword")
    );
    $("signupPassword").addEventListener("input", () => {
      const input = $("signupPassword");
      if (!passwordProblem(input.value)) input.removeAttribute("aria-invalid");
      if (!$("signupError").hidden) showAuthError("signupError", "");
      updateSignupPasswordUI();
    });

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
      const problem = passwordProblem(password);
      if (problem) {
        $("signupPassword").setAttribute("aria-invalid", "true");
        updateSignupPasswordUI();
        showAuthError("signupError", problem);
        $("signupPassword").focus();
        return;
      }
      $("signupPassword").removeAttribute("aria-invalid");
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
    $("btnGroup").addEventListener("click", openGroupHome);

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
        syncBudgetQuick();
      });
    });
    $("pfBudget").addEventListener("input", syncBudgetQuick);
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
      } else if (action === "open-groups") {
        openGroupHome();
      } else if (action === "open-group") {
        openGroupById(btn.dataset.group || "");
      } else if (action === "browse-restaurants") {
        openBrowse();
      }
    });

    // Group order modal interactions (delegated — the body is re-rendered often)
    const groupBody = $("groupModalBody");
    groupBody.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === "group-open") {
        openGroupById(btn.dataset.group || "");
      } else if (action === "group-home") {
        openGroupHome();
      } else if (action === "group-close") {
        closeModal($("groupModal"));
      } else if (action === "group-create") {
        createGroupFromPicker();
      } else if (action === "group-copy-link") {
        copyInviteLink();
      } else if (action === "group-new-link") {
        newInviteLink();
      } else if (action === "group-preview") {
        previewGroup();
      } else if (action === "group-place") {
        placeGroup();
      } else if (action === "group-discard-preview") {
        state.groupPreview = null;
        state.groupConfirmHigh = false;
        renderGroupModal();
      } else if (action === "group-cancel") {
        cancelCurrentGroup();
      } else if (action === "group-qty") {
        const dishId = btn.dataset.dish || "";
        const qty = Number(btn.dataset.qty);
        if (dishId && Number.isInteger(qty)) setGroupQty(dishId, qty);
      } else if (action === "group-track") {
        trackGroupOrder(btn.dataset.order || "");
      }
    });
    groupBody.addEventListener("change", (event) => {
      const target = event.target;
      if (target && target.id === "groupHvCheck") {
        state.groupConfirmHigh = Boolean(target.checked);
        const placeBtn = document.querySelector('#groupModal [data-action="group-place"]');
        if (placeBtn) placeBtn.disabled = !state.groupConfirmHigh;
      }
    });

    // Browse-open-restaurants modal interactions (delegated)
    const browseBody = $("browseModalBody");
    browseBody.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === "browse-open") {
        openBrowseMenu(btn.dataset.restaurant || "");
      } else if (action === "browse-back") {
        state.browseMenu = null;
        state.browseError = "";
        renderBrowseModal();
      } else if (action === "browse-add") {
        addFromBrowse(btn.dataset.dish || "");
      } else if (action === "browse-close") {
        closeModal($("browseModal"));
      }
    });

    // MCP modal
    $("btnCreateMcpToken").addEventListener("click", createMcpToken);
    $("btnCopyToken").addEventListener("click", () => copyText(state.mcpToken || "", "Key copied."));
    $("btnTestMcp").addEventListener("click", testMcpConnection);
    $("btnCopyClaudeKey").addEventListener("click", () => {
      if (!state.mcpToken) {
        toast("Create your key in step 1 first.", true);
        return;
      }
      copyText(state.mcpToken, "Key copied.");
    });
    $("btnCopyClaudeConnectorUrl").addEventListener("click", () => copyText($("mcpClaudeConnectorUrl").textContent, "Server address copied."));
    $("mcpCursorInstallLink").addEventListener("click", (event) => {
      if (!state.mcpToken) {
        event.preventDefault();
        toast("Create your key in step 1 first.", true);
      }
    });
    $("btnCopyCursorInstallLink").addEventListener("click", () => {
      if (!state.mcpToken) {
        toast("Create your key in step 1 first.", true);
        return;
      }
      copyText($("mcpCursorInstallLink").href, "Cursor install link copied.");
    });
    $("btnCopyClaudeSetup").addEventListener("click", () => copyText($("mcpClaudeSetup").textContent, "PowerShell setup command copied."));
    $("btnCopyCursorSetup").addEventListener("click", () => copyText($("mcpCursorSetup").textContent, "PowerShell setup command copied."));
    $("btnCopyOtherUrl").addEventListener("click", () => copyText($("mcpUrlOther").textContent, "Server address copied."));
    $("btnCopyOtherSnippet").addEventListener("click", () => copyText($("mcpOtherSnippet").textContent, "Config JSON copied."));
    $("btnCopyPrompt").addEventListener("click", () => copyText($("mcpPrompt").textContent, "Starter prompt copied."));
    $("btnCopyHeader").addEventListener("click", () => copyText($("mcpHeaderLine").textContent, "Authorization header copied."));
    $("btnCopyCurl").addEventListener("click", () => copyText($("mcpCurl").textContent, "curl commands copied."));
    for (const btn of document.querySelectorAll("[data-mcp-method]")) {
      btn.addEventListener("click", () => {
        const panel = btn.closest(".mcp-panel");
        if (!panel) return;
        if (panel.id === "mcpPanelClaude") mcpClaudePicked = btn.dataset.mcpMethod;
        if (panel.id === "mcpPanelCursor") mcpCursorPicked = btn.dataset.mcpMethod;
        const target = panel.querySelector(`[data-mcp-method-panel="${btn.dataset.mcpMethod}"]`);
        showMcpMethod(panel.id, btn.dataset.mcpMethod, !!target && target.hidden);
      });
    }
    for (const btn of document.querySelectorAll("[data-mcp-tab]")) {
      btn.addEventListener("click", () => showMcpTab(btn.dataset.mcpTab));
    }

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

    // Shared group-order invite links look like /g/<token> (served by the server).
    const invite = currentInviteToken();
    if (invite) state.groupInvite = invite;

    // Config is public and tiny; failure just keeps defaults.
    try {
      const cfg = await fetch("/api/config", { headers: { Accept: "application/json" } }).then((r) => r.json());
      if (cfg && typeof cfg === "object") {
        state.config = {
          cities: cfg.cities || [],
          cuisines: cfg.cuisines || [],
        };
      }
    } catch {
      /* defaults */
    }

    state.expiryTimer = setInterval(tickExpiry, 1000);

    const stored = readStoredToken();
    if (!stored) {
      showLandingWithInvitePrompt();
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
      showLandingWithInvitePrompt();
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
