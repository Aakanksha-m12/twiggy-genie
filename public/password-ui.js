/* Twiggy Genie — password field helpers (eye toggle + signup strength checklist).
 * Classic script that exposes window.TwiggyPassword; loaded before app.js.
 * The rule and message must match passwordProblem() in src/core.ts. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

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

  window.TwiggyPassword = Object.freeze({
    PASSWORD_MESSAGE,
    PASSWORD_RULES,
    passwordProblem,
    setPasswordVisible,
    togglePasswordVisibility,
    updateSignupPasswordUI,
  });
})();
