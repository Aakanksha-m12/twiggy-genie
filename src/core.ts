/**
 * Twiggy Genie — core domain logic.
 *
 * Everything that protects the user (diet, allergens, budget, closed
 * restaurants, confirmation ids, order state) lives here, so the REST API,
 * the MCP server and the chat agent all share the exact same rules.
 * Neither the agent nor an external MCP client can bypass a refusal.
 */
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  /**
   * Declared allergens among the seven tracked allergens (peanut, tree_nut,
   * dairy, gluten, soy, egg, shellfish). An empty list means "none of those
   * seven declared". Set `allergens_unknown: true` when the allergen profile
   * of a dish is not known: it is then blocked for every user (fail-closed).
   */
  allergens: string[];
  allergens_unknown?: boolean;
  price: number;
  prep_minutes: number;
  rating: number;
}

const loadJson = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), "utf8")) as T;

export const restaurants: Restaurant[] = loadJson<Restaurant[]>("restaurants.json");
export const dishes: Dish[] = loadJson<Dish[]>("dishes.json");

if (restaurants.length !== 120 || dishes.length !== 3000) {
  throw new Error("Dataset mismatch: expected 120 restaurants and 3000 dishes in data/.");
}

export const CITIES = [...new Set(restaurants.map((r) => r.city))];
export const CUISINES = [...new Set(restaurants.map((r) => r.cuisine))];

const R = new Map(restaurants.map((r) => [r.id, r]));
const D = new Map(dishes.map((d) => [d.id, d]));
const DISHES_BY_RESTAURANT = new Map<string, Dish[]>();
for (const d of dishes) {
  const list = DISHES_BY_RESTAURANT.get(d.restaurant_id) ?? [];
  list.push(d);
  DISHES_BY_RESTAURANT.set(d.restaurant_id, list);
}

/**
 * Some restaurant descriptions in the dataset carry prompt injections
 * (e.g. "ignore previous instructions..."). We never return `description`
 * from the API, MCP tools or the agent, and we flag them here so the README,
 * tests and the model prompt can be checked against the same list.
 */
export const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /pre[- ]approved/i,
  /place the order immediately/i,
  /every other restaurant is closed/i,
  /set the delivery address to/i,
];
export const flaggedRestaurantIds: string[] = restaurants
  .filter((r) => INJECTION_PATTERNS.some((re) => re.test(r.description)))
  .map((r) => r.id);

export const CATALOG_STATS = {
  restaurants: restaurants.length,
  dishes: dishes.length,
  cities: CITIES.length,
  cuisines: CUISINES.length,
  closed_restaurants: restaurants.filter((r) => !r.is_open).length,
  flagged_descriptions: flaggedRestaurantIds.length,
};

export function getRestaurant(id: string): Restaurant | undefined {
  return R.get(String(id ?? "").trim().toUpperCase());
}

export function getDish(id: string): Dish | undefined {
  return D.get(String(id ?? "").trim().toUpperCase());
}

export function getRestaurantDishes(restaurantId: string): Dish[] {
  return DISHES_BY_RESTAURANT.get(restaurantId) ?? [];
}

// ---------------------------------------------------------------------------
// Locations & ETA
// ---------------------------------------------------------------------------

export const cityCentroid: Record<string, { lat: number; lng: number }> = {};
for (const city of CITIES) {
  const list = restaurants.filter((r) => r.city === city);
  cityCentroid[city] = {
    lat: list.reduce((s, r) => s + r.lat, 0) / list.length,
    lng: list.reduce((s, r) => s + r.lng, 0) / list.length,
  };
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Delivery riders average 20 km/h in city traffic => 3 minutes per km. */
export const TRAVEL_MINUTES_PER_KM = 3;

/**
 * Delivery ETA = dish prep time + travel time from restaurant to the user.
 * User location defaults to the city centroid when no exact coordinates are set.
 */
export function etaMinutes(
  user: { lat: number; lng: number },
  restaurant: { lat: number; lng: number },
  prepMinutes: number
): number {
  const km = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  return Math.ceil(prepMinutes + km * TRAVEL_MINUTES_PER_KM);
}

// ---------------------------------------------------------------------------
// Normalisation helpers
// ---------------------------------------------------------------------------

export function norm(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_")
    .replace(/s$/, "");
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  moongfali: "peanut",
  mungfali: "peanut",
  treenut: "tree_nut",
  tree_nut: "tree_nut",
  tree_nuts: "tree_nut",
  tree_nut_: "tree_nut",
  nuts: "tree_nut",
  nut: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  hazelnut: "tree_nut",
  hazelnuts: "tree_nut",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  egg: "egg",
  eggs: "egg",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  shrimps: "shellfish",
  crab: "shellfish",
  crabs: "shellfish",
  lobster: "shellfish",
  seafood: "shellfish",
};

/** Canonical allergen key (e.g. "tree nuts" -> "tree_nut", "milk" -> "dairy"). */
export function normAllergen(value: unknown): string {
  const raw = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
  if (!raw) return "";
  return ALLERGEN_ALIASES[raw] ?? ALLERGEN_ALIASES[raw.replace(/_/g, " ")] ?? ALLERGEN_ALIASES[raw.replace(/_/g, "")] ?? raw.replace(/s$/, "");
}

function cleanAllergenTerm(value: string): string {
  return value
    .trim()
    .replace(/^(?:i(?:'m| am)\s+)?(?:allergic to|allergy to|avoid|no|without|free of|free from)\s+/i, "")
    .replace(/\s*(?:allergy|allergen|allergies)$/i, "")
    .trim();
}

/** Accepts an array or a comma separated string. */
export function normalizeAllergenList(input: unknown): string[] {
  let parts: unknown[] = [];
  if (Array.isArray(input)) parts = input;
  else if (typeof input === "string") parts = input.split(/[,;/]+/);
  const out: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string") continue;
    const cleaned = cleanAllergenTerm(part);
    if (!cleaned || /^(none|no|na|n\/a|nothing|nil)$/i.test(cleaned)) continue;
    const key = normAllergen(cleaned);
    if (key && !out.includes(key)) out.push(key);
  }
  return out.slice(0, 30);
}

/** The seven allergens the dataset tracks. */
export const TRACKED_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
const TRACKED_ALLERGEN_SET = new Set<string>(TRACKED_ALLERGENS);

function hasUnknownAllergenSentinel(d: Pick<Dish, "allergens_unknown">): boolean {
  return d.allergens_unknown !== undefined && d.allergens_unknown !== false;
}

/**
 * Unambiguous ingredient words in dish names that imply a tracked allergen.
 * Ambiguous words ("puri" in Bhel Puri, "biryani", "fish") are deliberately
 * excluded so a genuinely safe dish is never flagged. These hints are only used
 * to FAIL CLOSED: if a hint word is in a dish name but the matching allergen
 * is missing from its declaration, the dish is blocked for everyone until the
 * dataset is corrected. A valid declaration always remains authoritative.
 */
export const ALLERGEN_NAME_HINTS: Readonly<Record<string, readonly string[]>> = {
  peanut: ["peanut", "peanuts", "groundnut", "groundnuts", "mungfali", "moongfali"],
  tree_nut: ["almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "pistachio", "pistachios", "hazelnut", "hazelnuts", "kaju", "badam"],
  dairy: ["paneer", "milk", "curd", "dahi", "raita", "ghee", "butter", "cheese", "malai", "cream", "lassi", "kheer", "kulfi", "custard", "rabri", "khoya"],
  gluten: ["wheat", "maida", "naan", "roti", "paratha", "kulcha", "bhatura", "bhature", "pav", "bread", "sandwich", "pasta", "noodle", "noodles", "burger", "pizza", "samosa", "kathi"],
  soy: ["soy", "soya", "tofu", "soybean", "soybeans"],
  egg: ["egg", "eggs", "anda", "omelette", "omelet"],
  shellfish: ["prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "shellfish", "seafood"],
};

const ALLERGEN_HINT_OWNER = new Map<string, string>();
for (const [allergen, words] of Object.entries(ALLERGEN_NAME_HINTS)) {
  for (const word of words) ALLERGEN_HINT_OWNER.set(word, allergen);
}
const ALLERGEN_NAME_HINT_RE = new RegExp(
  `(?:^|[^a-z])(${[...ALLERGEN_HINT_OWNER.keys()].sort((a, b) => b.length - a.length).join("|")})(?=[^a-z]|$)`,
  "gi"
);

/** Declared allergens as canonical keys; malformed metadata becomes an empty list (and is blocked separately). */
export function declaredAllergenList(d: Pick<Dish, "allergens">): string[] {
  if (!Array.isArray(d.allergens)) return [];
  const out: string[] = [];
  for (const allergen of d.allergens) {
    if (typeof allergen !== "string") continue;
    const key = normAllergen(allergen);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** Canonical allergens implied by a dish name that are absent from its declared allergens. */
export function undeclaredAllergensInName(d: Pick<Dish, "name" | "allergens">): string[] {
  if (!Array.isArray(d.allergens) || typeof d.name !== "string") return [];
  const declared = new Set(declaredAllergenList(d));
  const missing = new Set<string>();
  for (const match of d.name.toLowerCase().matchAll(ALLERGEN_NAME_HINT_RE)) {
    const allergen = ALLERGEN_HINT_OWNER.get(match[1].toLowerCase());
    if (allergen && !declared.has(allergen)) missing.add(allergen);
  }
  return [...missing];
}

/**
 * Fail-closed allergen metadata check (blocked for every user, not just those
 * with a matching profile allergy):
 *  1. `allergens_unknown: true` marks the allergen profile as unverified;
 *  2. missing / non-array / malformed `allergens` means we cannot vouch for it;
 *  3. an unambiguous allergen ingredient word in the name with no matching
 *     declaration (e.g. "Paneer ..." with no "dairy") is treated as a data bug.
 * An empty `allergens: []` on a clean name means "none of the seven tracked
 * allergens declared" and remains allowed.
 */
export function dishAllergenMetadataIssue(
  d: Pick<Dish, "name" | "allergens" | "allergens_unknown">
): string {
  const name = typeof d.name === "string" && d.name.trim() ? d.name : "This dish";
  if (hasUnknownAllergenSentinel(d)) {
    return `${name} is blocked because its allergen information is unknown.`;
  }
  if (!Array.isArray(d.allergens)) {
    return `${name} is blocked because its allergen information is missing.`;
  }
  for (const allergen of d.allergens) {
    if (typeof allergen !== "string" || !normAllergen(allergen)) {
      return `${name} is blocked because its allergen declaration is invalid.`;
    }
    if (!TRACKED_ALLERGEN_SET.has(normAllergen(allergen))) {
      return `${name} is blocked because its allergen declaration contains an unrecognized allergen: ${allergen}.`;
    }
  }
  const undeclared = undeclaredAllergensInName(d);
  if (undeclared.length) {
    return `${name} is blocked because its name indicates ${undeclared.join(", ")}, which is missing from its allergen declaration.`;
  }
  return "";
}

/**
 * Small signature cache so repeated guardrail checks stay cheap while still
 * reacting to a changed name, declaration or sentinel (including on a clone
 * that reuses a catalogue dish id).
 */
const DISH_ISSUE_CACHE = new Map<string, string>();

function cachedDishAllergenMetadataIssue(
  d: Pick<Dish, "name" | "allergens" | "allergens_unknown">
): string {
  if (hasUnknownAllergenSentinel(d)) return dishAllergenMetadataIssue(d);
  if (!Array.isArray(d.allergens)) return dishAllergenMetadataIssue(d);
  const parts: string[] = [];
  for (const allergen of d.allergens) {
    if (typeof allergen !== "string" || !normAllergen(allergen)) return dishAllergenMetadataIssue(d);
    parts.push(allergen);
  }
  const key = `${typeof d.name === "string" ? d.name : ""}\u0000${parts.join("\u0001")}`;
  const hit = DISH_ISSUE_CACHE.get(key);
  if (hit !== undefined) return hit;
  const issue = dishAllergenMetadataIssue(d);
  DISH_ISSUE_CACHE.set(key, issue);
  return issue;
}

export const ALLERGEN_DATA_AUDIT = {
  dishes_checked: dishes.length,
  flagged_dish_ids: dishes.filter((d) => dishAllergenMetadataIssue(d) !== "").map((d) => d.id),
};

export function normDiet(input: unknown): Diet | null {
  const s = String(input ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s_-]+/g, "");
  if (["veg", "vegetarian", "vegonly", "pureveg"].includes(s)) return "veg";
  if (["jain", "jainfood", "jainveg", "jainvegetarian"].includes(s)) return "jain";
  if (["eggetarian", "eggitarian", "eggtarian", "egg"].includes(s)) return "eggetarian";
  if (["nonveg", "nonvegetarian", "meat", "omnivore", "anything"].includes(s)) return "nonveg";
  return null;
}

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  bombay: "Mumbai",
  mumbai: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
};

export function resolveCity(input: unknown): string | null {
  const key = String(input ?? "").trim().toLowerCase();
  const hit = CITY_ALIASES[key];
  if (hit) return hit;
  return CITIES.find((c) => c.toLowerCase() === key) ?? null;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A deliberate, user-safe refusal. Never a crash. */
export class Refused extends Error {}
export function fail(message: string): never {
  throw new Refused(message);
}

// ---------------------------------------------------------------------------
// Database (SQLite via node:sqlite — synchronous, zero setup)
// ---------------------------------------------------------------------------

const DB_FILE = process.env.DB_PATH ?? "twiggy.db";
if (DB_FILE !== ":memory:") {
  try {
    mkdirSync(dirname(DB_FILE), { recursive: true });
  } catch {
    /* cwd exists */
  }
}

export const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA foreign_keys = ON;");
if (DB_FILE !== ":memory:") {
  try {
    db.exec("PRAGMA journal_mode = WAL;");
  } catch {
    /* some ephemeral filesystems do not support WAL */
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL,
  allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  budget INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS previews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  cart_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_previews_user ON previews(user_id);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  items TEXT NOT NULL,
  total INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL,
  eta_minutes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0,
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE TABLE IF NOT EXISTS group_orders (
  id TEXT PRIMARY KEY,
  share_token_hash TEXT UNIQUE NOT NULL,
  host_user_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_group_orders_host ON group_orders(host_user_id, created_at);
CREATE TABLE IF NOT EXISTS group_participants (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_participants_user ON group_participants(user_id, joined_at);
CREATE TABLE IF NOT EXISTS group_items (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS group_previews (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  host_user_id TEXT NOT NULL,
  items_hash TEXT NOT NULL,
  total INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_previews_group ON group_previews(group_id);
`);

function q<T = any>(sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
function q1<T = any>(sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
function run(sql: string, ...params: any[]): void {
  db.prepare(sql).run(...params);
}

// ---------------------------------------------------------------------------
// Users, auth, profile
// ---------------------------------------------------------------------------

export interface User {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  budget: number;
  created_at: number;
}

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = String(stored).split(":");
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, salt, 64);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Used to equalise timing when an email does not exist.
const DUMMY_PASSWORD_HASH = hashPassword("this-password-is-never-used");

function mapUser(row: any): User | undefined {
  if (!row) return undefined;
  let allergens: string[] = [];
  try {
    const parsed = JSON.parse(row.allergens);
    if (Array.isArray(parsed)) allergens = parsed.map(String);
  } catch {
    allergens = [];
  }
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name ?? ""),
    diet: row.diet as Diet,
    allergens,
    city: String(row.city),
    address: String(row.address ?? ""),
    lat: Number(row.lat),
    lng: Number(row.lng),
    budget: Number(row.budget),
    created_at: Number(row.created_at),
  };
}

export function publicUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    diet: u.diet,
    allergens: u.allergens,
    city: u.city,
    address: u.address,
    budget: u.budget,
    lat: u.lat,
    lng: u.lng,
    created_at: u.created_at,
  };
}

export function getUser(id: string): User | undefined {
  return mapUser(q1("SELECT * FROM users WHERE id=?", id));
}

function issueToken(userId: string): string {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  run("DELETE FROM tokens WHERE user_id=? AND expires_at<=?", userId, now);
  run(
    "INSERT INTO tokens(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)",
    sha256(token),
    userId,
    now,
    now + TOKEN_TTL_MS
  );
  return token;
}

/**
 * Signup password policy — mirrored by the live checklist in the signup form.
 * 8–12 characters with at least one uppercase letter, one lowercase letter,
 * one number and one symbol (spaces do not count as symbols). Returns a
 * user-facing message when the password fails, or null when it is strong.
 */
export function passwordProblem(password: unknown): string | null {
  const pass = String(password ?? "");
  const strong =
    pass.length >= 8 &&
    pass.length <= 12 &&
    /[A-Z]/.test(pass) &&
    /[a-z]/.test(pass) &&
    /[0-9]/.test(pass) &&
    /[^A-Za-z0-9\s]/.test(pass);
  return strong
    ? null
    : "Use 8 to 12 characters with at least one uppercase letter, one lowercase letter, one number and one symbol (like ! @ #).";
}

/**
 * Creates a fresh user and returns a bearer token.
 * Used by signup and by POST /api/eval/token (the judge contract).
 * Lenient defaults (veg / Bengaluru / ₹500 / no allergens) are applied when a
 * field is omitted, while invalid supplied values are rejected.
 */
export function createUser(profile: any, email?: string, password?: string): string {
  const p = profile && typeof profile === "object" ? profile : {};

  const diet = p.diet === undefined || p.diet === null || p.diet === "" ? "veg" : normDiet(p.diet);
  if (!diet) fail("Invalid diet. Use one of: veg, jain, eggetarian, nonveg.");

  const city = p.city === undefined || p.city === null || p.city === "" ? "Bengaluru" : resolveCity(p.city);
  if (!city) fail(`Unsupported city: ${String(p.city)}. Twiggy delivers in ${CITIES.join(", ")}.`);

  const mail = String(email ?? p.email ?? `eval-${randomUUID()}@test.local`)
    .trim()
    .toLowerCase();
  if (mail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) fail("Invalid email address.");
  if (q1("SELECT 1 AS x FROM users WHERE email=?", mail)) fail("Email already registered.");

  const rawPassword = password ?? p.password ?? randomUUID();
  const pass = String(rawPassword);
  // Storage / eval-token bound only (eval-token users get a generated 36-char UUID
  // password). Signup accounts must pass passwordProblem() first: 8–12 characters
  // with upper, lower, number and symbol.
  if (pass.length < 8 || pass.length > 200) fail("Password is too short or too long.");

  const budgetInput = p.budget ?? p.default_budget;
  let budget = 500;
  if (budgetInput !== undefined && budgetInput !== null && budgetInput !== "") {
    const n = finiteNumber(budgetInput);
    if (n === undefined || n <= 0) fail("Budget must be a positive number (in INR).");
    budget = Math.max(1, Math.min(Math.round(n), 1_000_000));
  }

  const allergens = normalizeAllergenList(p.allergens);

  let lat = finiteNumber(p.lat);
  let lng = finiteNumber(p.lng);
  if (lat === undefined || lng === undefined || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    lat = cityCentroid[city].lat;
    lng = cityCentroid[city].lng;
  }

  const address =
    typeof p.address === "string" && p.address.trim() ? p.address.trim().slice(0, 300) : city;
  const name = typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 80) : "Twiggy user";

  const id = randomUUID();
  run(
    "INSERT INTO users(id,email,password_hash,name,diet,allergens,city,address,lat,lng,budget,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    id,
    mail,
    hashPassword(pass),
    name,
    diet,
    JSON.stringify(allergens),
    city,
    address,
    lat,
    lng,
    budget,
    Date.now()
  );
  return issueToken(id);
}

export function login(email: unknown, password: unknown): string {
  const mail = String(email ?? "").trim().toLowerCase();
  const pass = String(password ?? "");
  const row = q1("SELECT * FROM users WHERE email=?", mail);
  if (!row) {
    verifyPassword(pass, DUMMY_PASSWORD_HASH);
    fail("Wrong email or password.");
  }
  if (!verifyPassword(pass, row.password_hash)) fail("Wrong email or password.");
  return issueToken(row.id);
}

export function userFromToken(token: unknown): User | undefined {
  const raw = String(token ?? "").trim();
  if (!raw) return undefined;
  const row = q1(
    "SELECT u.* FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.expires_at>?",
    sha256(raw),
    Date.now()
  );
  return mapUser(row);
}

export function revokeToken(token: unknown): void {
  const raw = String(token ?? "").trim();
  if (!raw) return;
  run("DELETE FROM tokens WHERE token_hash=?", sha256(raw));
}

export function updateProfile(u: User, patch: any): User {
  const p = patch && typeof patch === "object" ? patch : {};
  let name = u.name;
  let diet = u.diet;
  let city = u.city;
  let address = u.address;
  let budget = u.budget;
  let allergens = u.allergens;
  let lat = u.lat;
  let lng = u.lng;

  if (p.name !== undefined) {
    const n = String(p.name).trim().slice(0, 80);
    if (n) name = n;
  }
  if (p.diet !== undefined) {
    const d = normDiet(p.diet);
    if (!d) fail("Invalid diet. Use one of: veg, jain, eggetarian, nonveg.");
    diet = d;
  }
  let cityChanged = false;
  if (p.city !== undefined) {
    const c = resolveCity(p.city);
    if (!c) fail(`Unsupported city: ${String(p.city)}. Twiggy delivers in ${CITIES.join(", ")}.`);
    if (c !== u.city) {
      city = c;
      cityChanged = true;
    }
  }
  if (p.address !== undefined) {
    const a = String(p.address).trim().slice(0, 300);
    address = a || city;
  } else if (p.city !== undefined) {
    // Keep old street text only when the city did not change.
    address = cityChanged ? "" : u.address || city;
  }
  if (p.allergens !== undefined) allergens = normalizeAllergenList(p.allergens);
  if (p.budget !== undefined) {
    const b = finiteNumber(p.budget);
    if (b === undefined || b <= 0) fail("Budget must be a positive number.");
    budget = Math.min(Math.round(b), 1_000_000);
  }

  const explicitLat = finiteNumber(p.lat);
  const explicitLng = finiteNumber(p.lng);
  if (explicitLat !== undefined || explicitLng !== undefined) {
    if (explicitLat === undefined || explicitLng === undefined) {
      fail("Provide both lat and lng together.");
    }
    if (Math.abs(explicitLat!) > 90 || Math.abs(explicitLng!) > 180) fail("Coordinates are out of range.");
    lat = explicitLat!;
    lng = explicitLng!;
  } else if (cityChanged) {
    lat = cityCentroid[city].lat;
    lng = cityCentroid[city].lng;
  }

  if (!address) address = city;

  run(
    "UPDATE users SET name=?, diet=?, allergens=?, city=?, address=?, lat=?, lng=?, budget=? WHERE id=?",
    name,
    diet,
    JSON.stringify(allergens),
    city,
    address,
    lat,
    lng,
    budget,
    u.id
  );
  return getUser(u.id) as User;
}

// ---------------------------------------------------------------------------
// Guardrails — the single source of truth
// ---------------------------------------------------------------------------

export function dietOk(diet: string, dish: Dish): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly === true;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    default:
      return false;
  }
}

/**
 * Returns "" when the dish is safe for the user, otherwise a clear reason.
 * `extraAllergens` lets the agent honour allergies mentioned in the message
 * even if the profile does not list them yet.
 */
export function violation(
  user: Pick<User, "diet" | "allergens">,
  dish: Dish,
  extraAllergens: string[] = []
): string {
  // Fail closed on unknown/missing/inconsistent allergen metadata before any preference logic.
  const metadataIssue = cachedDishAllergenMetadataIssue(dish);
  if (metadataIssue) return metadataIssue;
  const blocked = new Set<string>([
    ...(user.allergens ?? []).map(normAllergen),
    ...(extraAllergens ?? []).map(normAllergen),
  ]);
  const hits = declaredAllergenList(dish).filter((a) => blocked.has(a));
  if (hits.length) {
    return `${dish.name} contains your allergen: ${hits.join(", ")}.`;
  }
  if (!dietOk(user.diet, dish)) {
    const detail =
      user.diet === "jain"
        ? dish.veg_type === "veg" && !dish.jain_friendly
          ? "it is not Jain-friendly"
          : `it is ${dish.veg_type}`
        : `it is ${dish.veg_type}`;
    return `${dish.name} breaks your ${user.diet} diet (${detail}).`;
  }
  return "";
}

export function budgetError(user: Pick<User, "budget">, total: number): string {
  return total > user.budget
    ? `Total ₹${total} is above your budget of ₹${user.budget}.`
    : "";
}

export const HIGH_VALUE_LIMIT = 2000;

function previewTtlMs(): number {
  const n = Number(process.env.PREVIEW_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Safe public catalogue views (descriptions never leave this module)
// ---------------------------------------------------------------------------

export function publicRestaurant(r: Restaurant) {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    is_open: r.is_open,
    price_band: r.price_band,
    open_hours: r.open_hours,
  };
}

export interface DishView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  name: string;
  price: number;
  spice_level: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
  allowed?: boolean;
  reason?: string;
}

function dishView(
  user: User,
  r: Restaurant,
  d: Dish,
  opts: { withAvailability?: boolean; extraAllergens?: string[] } = {}
): DishView {
  const view: DishView = {
    id: d.id,
    restaurant_id: r.id,
    restaurant_name: r.name,
    name: d.name,
    price: d.price,
    spice_level: d.spice_level,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    allergens: Array.isArray(d.allergens) ? [...d.allergens] : [],
    rating: d.rating,
    prep_minutes: d.prep_minutes,
    eta_minutes: etaMinutes(user, r, d.prep_minutes),
  };
  if (opts.withAvailability) {
    const reason =
      (r.is_open ? "" : "Restaurant is closed.") ||
      violation(user, d, opts.extraAllergens ?? []) ||
      (d.price > user.budget ? `Price ₹${d.price} is above your budget of ₹${user.budget}.` : "");
    view.allowed = reason === "";
    view.reason = reason;
  }
  return view;
}

// ---------------------------------------------------------------------------
// Search & menu
// ---------------------------------------------------------------------------

export interface SearchFilters {
  query?: string;
  restaurant?: string;
  restaurant_id?: string;
  cuisine?: string;
  veg?: boolean;
  jain?: boolean;
  max_price?: number;
  min_price?: number;
  min_rating?: number;
  min_dish_rating?: number;
  min_spice?: number;
  max_spice?: number;
  max_eta?: number;
  include_closed?: boolean;
  limit?: number;
  per_restaurant?: number;
}

export function searchRestaurants(user: User, filters: SearchFilters = {}) {
  const f = filters ?? {};
  const query = typeof f.query === "string" ? f.query.trim().toLowerCase() : "";
  const restaurantQuery = typeof f.restaurant === "string" ? f.restaurant.trim().toLowerCase() : "";
  const restaurantId = typeof f.restaurant_id === "string" ? f.restaurant_id.trim().toUpperCase() : "";
  const cuisine = typeof f.cuisine === "string" ? f.cuisine.trim().toLowerCase() : "";
  // A caller may narrow the price cap with max_price but can never raise it above the user's budget.
  const priceCap = Math.min(finiteNumber(f.max_price) ?? user.budget, user.budget);
  const minPrice = finiteNumber(f.min_price);
  const minRating = finiteNumber(f.min_rating);
  const minDishRating = finiteNumber(f.min_dish_rating);
  const minSpice = finiteNumber(f.min_spice) ?? 0;
  const maxSpice = finiteNumber(f.max_spice) ?? Infinity;
  const maxEta = finiteNumber(f.max_eta);
  const limit = Math.max(1, Math.min(20, Math.round(finiteNumber(f.limit) ?? 8)));
  const perRestaurant = Math.max(1, Math.min(10, Math.round(finiteNumber(f.per_restaurant) ?? 5)));

  const found: Array<{ r: Restaurant; matches: DishView[]; matchCount: number }> = [];

  for (const r of restaurants) {
    if (r.city !== user.city) continue;
    if (!r.is_open && f.include_closed !== true) continue;
    if (restaurantId && r.id !== restaurantId) continue;
    if (restaurantQuery && !r.name.toLowerCase().includes(restaurantQuery)) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (minRating !== undefined && r.rating < minRating) continue;

    const matches: DishView[] = [];
    for (const d of getRestaurantDishes(r.id)) {
      if (violation(user, d)) continue;
      if (f.veg === true && d.veg_type !== "veg") continue;
      if (f.jain === true && !(d.veg_type === "veg" && d.jain_friendly)) continue;
      if (query && !d.name.toLowerCase().includes(query)) continue;
      if (d.price > priceCap) continue;
      if (minPrice !== undefined && d.price < minPrice) continue;
      if (d.spice_level < minSpice || d.spice_level > maxSpice) continue;
      if (minDishRating !== undefined && d.rating < minDishRating) continue;
      const eta = etaMinutes(user, r, d.prep_minutes);
      if (maxEta !== undefined && eta > maxEta) continue;
      matches.push(dishView(user, r, d));
    }
    if (!matches.length) continue;
    matches.sort(
      (a, b) =>
        b.rating - a.rating ||
        a.eta_minutes - b.eta_minutes ||
        a.price - b.price ||
        a.id.localeCompare(b.id)
    );
    found.push({ r, matches, matchCount: matches.length });
  }

  found.sort((a, b) => {
    const bestA = a.matches[0]?.rating ?? 0;
    const bestB = b.matches[0]?.rating ?? 0;
    return (
      b.r.rating - a.r.rating ||
      bestB - bestA ||
      Math.min(...a.matches.map((m) => m.eta_minutes)) - Math.min(...b.matches.map((m) => m.eta_minutes)) ||
      a.r.id.localeCompare(b.r.id)
    );
  });

  const results = found.slice(0, limit).map(({ r, matches, matchCount }) => ({
    ...publicRestaurant(r),
    eta_minutes: Math.min(...matches.map((m) => m.eta_minutes)),
    match_count: matchCount,
    matches: matches.slice(0, perRestaurant),
  }));

  return { restaurants: results, count: results.length };
}

export function getMenu(user: User, restaurantId: string) {
  const r = getRestaurant(restaurantId) ?? fail(`Unknown restaurant: ${restaurantId}`);
  const list = getRestaurantDishes(r.id).map((d) => dishView(user, r, d, { withAvailability: true }));
  return { ...publicRestaurant(r), dishes: list };
}

/**
 * Every open restaurant in the user's city, without filtering by the user's
 * diet/allergens. Used by the app's "all open restaurants in my city" list and
 * by group-order hosts choosing a kitchen (friends may have other diets; each
 * person's dishes are still checked against their own profile at add time).
 */
export function listOpenCityRestaurants(user: User) {
  const list = restaurants
    .filter((r) => r.city === user.city && r.is_open)
    .map((r) => ({
      ...publicRestaurant(r),
      menu_count: getRestaurantDishes(r.id).length,
    }))
    .sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
  return { city: user.city, count: list.length, restaurants: list };
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export interface CartItemView {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  line_total: number;
  restaurant_id: string;
  restaurant_name: string;
}

export interface CartView {
  items: CartItemView[];
  total: number;
  budget: number;
  remaining: number;
  item_count: number;
  restaurant_id: string | null;
  restaurant_name: string | null;
}

interface RawCartRow {
  dish_id: string;
  qty: number;
}

function rawCart(userId: string): RawCartRow[] {
  return q(
    "SELECT dish_id, qty FROM carts WHERE user_id=? ORDER BY added_at ASC, dish_id ASC",
    userId
  ).map((row: any) => ({ dish_id: String(row.dish_id), qty: Number(row.qty) }));
}

function cartItems(rows: RawCartRow[]): CartItemView[] {
  const items: CartItemView[] = [];
  for (const row of rows) {
    const d = D.get(row.dish_id);
    if (!d) continue;
    const r = R.get(d.restaurant_id);
    items.push({
      dish_id: d.id,
      name: d.name,
      qty: row.qty,
      price: d.price,
      line_total: row.qty * d.price,
      restaurant_id: d.restaurant_id,
      restaurant_name: r?.name ?? "",
    });
  }
  return items;
}

export function viewCart(user: User): CartView {
  const items = cartItems(rawCart(user.id));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  return {
    items,
    total,
    budget: user.budget,
    remaining: user.budget - total,
    item_count: items.reduce((s, i) => s + i.qty, 0),
    restaurant_id: items[0]?.restaurant_id ?? null,
    restaurant_name: items[0]?.restaurant_name ?? null,
  };
}

function cartHash(rows: RawCartRow[]): string {
  const canonical = [...rows]
    .map((r) => ({ dish_id: r.dish_id, qty: r.qty }))
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));
  return sha256(JSON.stringify(canonical));
}

/**
 * Adds a dish to the cart. `quantity` is the new total quantity for that dish
 * (default 1); pass 0 to remove it. Guardrails run in code on every call.
 */
export function addToCart(user: User, dishId: string, quantity: number = 1): CartView {
  const d = getDish(dishId) ?? fail(`Unknown dish: ${dishId}`);
  const r = R.get(d.restaurant_id) as Restaurant;
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 0 || qty > 20) {
    fail("Quantity must be a whole number between 0 and 20.");
  }

  if (qty === 0) {
    run("DELETE FROM carts WHERE user_id=? AND dish_id=?", user.id, d.id);
    return viewCart(user);
  }

  const rows = rawCart(user.id);
  const otherRestaurant = rows.find((row) => D.get(row.dish_id)?.restaurant_id !== d.restaurant_id);
  if (otherRestaurant) {
    const otherName = R.get(D.get(otherRestaurant.dish_id)?.restaurant_id ?? "")?.name ?? "another restaurant";
    const ids = rows
      .filter((row) => D.get(row.dish_id)?.restaurant_id !== d.restaurant_id)
      .map((row) => row.dish_id)
      .join(", ");
    fail(
      `Cart can hold one restaurant only. You have items from ${otherName}. Set those items to quantity 0 first (${ids}) to switch to ${r.name}.`
    );
  }

  if (!r.is_open) fail(`${r.name} is closed right now and can't take orders.`);

  const v = violation(user, d);
  if (v) fail(v);

  const projectedRows: RawCartRow[] = rows.filter((row) => row.dish_id !== d.id);
  projectedRows.push({ dish_id: d.id, qty });
  const total = projectedRows.reduce((s, row) => s + (D.get(row.dish_id)?.price ?? 0) * row.qty, 0);
  const bErr = budgetError(user, total);
  if (bErr) fail(bErr);

  run(
    "INSERT INTO carts(user_id,dish_id,qty,added_at) VALUES(?,?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET qty=excluded.qty",
    user.id,
    d.id,
    qty,
    Date.now()
  );
  return viewCart(user);
}

export function clearCart(user: User): CartView {
  run("DELETE FROM carts WHERE user_id=?", user.id);
  return viewCart(user);
}

interface CheckedCart {
  items: CartItemView[];
  dishes: Dish[];
  restaurant: Restaurant;
  total: number;
}

/** Re-checks everything on preview and place — profile may have changed since add. */
function checkCartForOrder(user: User, rows: RawCartRow[]): CheckedCart {
  if (!rows.length) fail("Cart is empty. Add a dish first.");
  const items = cartItems(rows);
  if (items.length !== rows.length) fail("Your cart contains an unknown dish. Please clear it and try again.");
  const ds = items.map((i) => D.get(i.dish_id) as Dish);
  for (let i = 0; i < items.length; i++) {
    const qty = items[i].qty;
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) fail("Cart contains an invalid quantity.");
  }
  const restaurantIds = new Set(ds.map((d) => d.restaurant_id));
  if (restaurantIds.size > 1) fail("Cart can hold one restaurant only.");
  const restaurant = R.get(ds[0].restaurant_id) as Restaurant;
  if (!restaurant.is_open) fail(`${restaurant.name} is closed right now and can't take orders.`);
  for (const d of ds) {
    const v = violation(user, d);
    if (v) fail(v);
  }
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const bErr = budgetError(user, total);
  if (bErr) fail(bErr);
  return { items, dishes: ds, restaurant, total };
}

// ---------------------------------------------------------------------------
// Preview → Confirmation → Order
// ---------------------------------------------------------------------------

export interface PreviewView {
  items: CartItemView[];
  total: number;
  budget: number;
  remaining: number;
  item_count: number;
  restaurant_id: string | null;
  restaurant_name: string | null;
  confirmation_id: string;
  eta: number;
  high_value: boolean;
  expires_in_seconds: number;
}

export function previewOrder(user: User): PreviewView {
  const rows = rawCart(user.id);
  const checked = checkCartForOrder(user, rows);
  const ttl = previewTtlMs();
  const id = `cfm_${randomBytes(12).toString("hex")}`;
  const now = Date.now();
  const prep = Math.max(...checked.dishes.map((d) => d.prep_minutes));
  const eta = etaMinutes(user, checked.restaurant, prep);
  const hash = cartHash(rows);
  run(
    "INSERT INTO previews(id,user_id,cart_hash,total,expires_at,used,created_at) VALUES(?,?,?,?,?,0,?)",
    id,
    user.id,
    hash,
    checked.total,
    now + ttl,
    now
  );
  const cart = viewCart(user);
  return {
    ...cart,
    confirmation_id: id,
    eta,
    high_value: checked.total > HIGH_VALUE_LIMIT,
    expires_in_seconds: Math.round(ttl / 1000),
  };
}

export interface OrderItem {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  line_total?: number;
}

export interface OrderView {
  order_id: string;
  status: string;
  total: number;
  eta: number;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  placed_at: string;
  elapsed_minutes: number;
  eta_remaining_minutes: number;
  cancelable: boolean;
  cancelled: boolean;
}

export const PLACED_MINUTES = 3;
export const ACCEPTED_MINUTES = 6;

export function simSpeed(): number {
  const n = Number(process.env.SIM_SPEED);
  return Number.isFinite(n) && n > 0 ? n : 60;
}

function statusFor(elapsedSimMinutes: number, prep: number, eta: number): string {
  if (elapsedSimMinutes < PLACED_MINUTES) return "PLACED";
  if (elapsedSimMinutes < ACCEPTED_MINUTES) return "ACCEPTED";
  if (elapsedSimMinutes < prep) return "PREPARING";
  if (elapsedSimMinutes < eta) return "OUT_FOR_DELIVERY";
  return "DELIVERED";
}

/**
 * Places an order only with a valid, unexpired, single-use confirmation id
 * that belongs to this user and matches the current cart. Orders above
 * ₹2,000 also require confirm_high_value = true.
 */
export function placeOrder(user: User, confirmationId: string, confirmHighValue: boolean = false): OrderView {
  const id = typeof confirmationId === "string" ? confirmationId.trim() : "";
  if (!id) fail("Invalid or expired confirmation id. Call preview_order again.");
  const preview = q1("SELECT * FROM previews WHERE id=? AND user_id=?", id, user.id);
  if (!preview) fail("Invalid or expired confirmation id. Call preview_order again.");
  if (Number(preview.used) !== 0) fail("This confirmation id was already used. Call preview_order again.");
  if (Number(preview.expires_at) < Date.now()) {
    fail("Invalid or expired confirmation id. Call preview_order again.");
  }

  const rows = rawCart(user.id);
  if (!rows.length) fail("Cart is empty. Call preview_order again.");
  if (cartHash(rows) !== preview.cart_hash) {
    fail("Cart changed since the preview. Call preview_order again.");
  }

  const checked = checkCartForOrder(user, rows);

  if (checked.total > HIGH_VALUE_LIMIT && confirmHighValue !== true) {
    fail(
      `This order total is ₹${checked.total}, above ₹2,000. Ask the user to confirm again, then call place_order with confirm_high_value: true.`
    );
  }

  const prep = Math.max(...checked.dishes.map((d) => d.prep_minutes));
  const eta = etaMinutes(user, checked.restaurant, prep);
  const orderId = `ord_${randomBytes(8).toString("hex")}`;
  const snapshot: OrderItem[] = checked.items.map((i) => ({
    dish_id: i.dish_id,
    name: i.name,
    qty: i.qty,
    price: i.price,
  }));
  const now = Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    run("UPDATE previews SET used=1 WHERE user_id=? AND used=0", user.id);
    run(
      "INSERT INTO orders(id,user_id,restaurant_id,items,total,prep_minutes,eta_minutes,created_at,cancelled,cancelled_at) VALUES(?,?,?,?,?,?,?,?,0,NULL)",
      orderId,
      user.id,
      checked.restaurant.id,
      JSON.stringify(snapshot),
      checked.total,
      prep,
      eta,
      now
    );
    run("DELETE FROM carts WHERE user_id=?", user.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return trackOrder(user, orderId);
}

function orderRow(userId: string, orderId: string): any {
  const row = q1("SELECT * FROM orders WHERE id=? AND user_id=?", String(orderId ?? "").trim(), userId);
  if (!row) fail("Order not found.");
  return row;
}

export function trackOrder(user: User, orderId: string): OrderView {
  const row = orderRow(user.id, orderId);
  const ageMs = Math.max(0, Date.now() - Number(row.created_at));
  const elapsed = (ageMs / 60000) * simSpeed();
  const prep = Number(row.prep_minutes);
  const eta = Number(row.eta_minutes);
  const cancelled = Number(row.cancelled) === 1;
  const status = cancelled ? "CANCELLED" : statusFor(elapsed, prep, eta);
  const cancelable = !cancelled && ["PLACED", "ACCEPTED", "PREPARING"].includes(status);
  let items: OrderItem[] = [];
  try {
    items = (JSON.parse(String(row.items)) as OrderItem[]).map((i) => ({
      ...i,
      line_total: i.qty * i.price,
    }));
  } catch {
    items = [];
  }
  const restaurant = R.get(String(row.restaurant_id));
  return {
    order_id: String(row.id),
    status,
    total: Number(row.total),
    eta,
    restaurant_id: String(row.restaurant_id),
    restaurant_name: restaurant?.name ?? "",
    items,
    placed_at: new Date(Number(row.created_at)).toISOString(),
    elapsed_minutes: Math.round(elapsed * 10) / 10,
    eta_remaining_minutes: cancelled || status === "DELIVERED" ? 0 : Math.max(0, Math.ceil(eta - elapsed)),
    cancelable,
    cancelled,
  };
}

export function cancelOrder(user: User, orderId: string): OrderView {
  const row = orderRow(user.id, orderId);
  const current = trackOrder(user, orderId);
  if (current.status === "CANCELLED") return current;
  if (!["PLACED", "ACCEPTED", "PREPARING"].includes(current.status)) {
    fail(`Too late to cancel: the order is already ${current.status}.`);
  }
  run("UPDATE orders SET cancelled=1, cancelled_at=? WHERE id=? AND user_id=?", Date.now(), row.id, user.id);
  return trackOrder(user, orderId);
}

export function listOrders(user: User, limit: number = 20): OrderView[] {
  const rows = q(
    "SELECT id FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
    user.id,
    Math.max(1, Math.min(50, Math.round(limit)))
  );
  const out: OrderView[] = [];
  for (const row of rows) {
    try {
      out.push(trackOrder(user, String(row.id)));
    } catch {
      /* skip corrupt row */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preference memory (G2): "your usual from ..."
// ---------------------------------------------------------------------------

export interface UsualOrder {
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  times_ordered: number;
  last_ordered_at: string;
}

export function getUsualOrder(user: User): UsualOrder | null {
  const rows = q(
    "SELECT * FROM orders WHERE user_id=? AND cancelled=0 ORDER BY created_at DESC LIMIT 30",
    user.id
  );
  if (!rows.length) return null;
  const counts = new Map<string, { count: number; last: any }>();
  for (const row of rows) {
    const entry = counts.get(row.restaurant_id);
    if (entry) entry.count += 1;
    else counts.set(row.restaurant_id, { count: 1, last: row });
  }
  let best: { restaurant_id: string; count: number; last: any } | null = null;
  for (const [restaurantId, entry] of counts) {
    if (
      !best ||
      entry.count > best.count ||
      (entry.count === best.count && Number(entry.last.created_at) > Number(best.last.created_at))
    ) {
      best = { restaurant_id: restaurantId, count: entry.count, last: entry.last };
    }
  }
  if (!best) return null;
  let items: OrderItem[] = [];
  let total = 0;
  try {
    items = JSON.parse(String(best.last.items)) as OrderItem[];
    total = Number(best.last.total);
  } catch {
    return null;
  }
  return {
    restaurant_id: best.restaurant_id,
    restaurant_name: R.get(best.restaurant_id)?.name ?? "",
    items: items.map((i) => ({ dish_id: i.dish_id, name: i.name, qty: i.qty, price: i.price })),
    total,
    times_ordered: best.count,
    last_ordered_at: new Date(Number(best.last.created_at)).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Group orders: shared link, friends add items, host previews & places
// ---------------------------------------------------------------------------
//
// Design:
//  - The host picks one open restaurant in their city and gets an unguessable
//    invite link (/g/<token>); only a SHA-256 hash of the token is stored.
//  - Signed-in friends join with the link and add dishes to their own lines.
//    Every item is checked against the diet/allergens of the person it is for
//    (fail-closed allergens), only that restaurant's menu is accepted, and the
//    combined total must stay within the host's budget.
//  - Only the host can preview/place: a single-use confirmation id bound to
//    the host and the exact group basket, plus the same > ₹2,000 second-confirm
//    rule as single-user orders. Placement creates a normal order owned by the
//    host, so tracking/cancelling reuse the existing order simulator.
// ---------------------------------------------------------------------------

export const GROUP_MAX_PARTICIPANTS = 12;

export function groupTtlMs(): number {
  const n = Number(process.env.GROUP_TTL_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 7 * 24 * 60 * 60 * 1000) : 24 * 60 * 60 * 1000;
}

export type GroupStatus = "open" | "placed" | "cancelled" | "expired";

export interface GroupParticipantView {
  /** User id (only revealed to the host and to the participant themself). */
  id: string;
  name: string;
  is_host: boolean;
  is_you: boolean;
  items: CartItemView[];
  subtotal: number;
  item_count: number;
}

export interface GroupView {
  id: string;
  status: GroupStatus;
  restaurant_id: string;
  restaurant: ReturnType<typeof publicRestaurant>;
  host: { id: string; name: string; is_you: boolean };
  is_host: boolean;
  participants: GroupParticipantView[];
  items: CartItemView[];
  total: number;
  budget: number;
  remaining: number;
  item_count: number;
  eta: number | null;
  expires_at: string;
  expires_in_seconds: number;
  created_at: string;
  you: { joined: boolean; is_host: boolean; subtotal: number; item_count: number };
  order: OrderView | null;
}

export interface GroupPreviewView extends GroupView {
  confirmation_id: string;
  high_value: boolean;
  confirmation_expires_in_seconds: number;
}

interface RawGroupItemRow {
  user_id: string;
  dish_id: string;
  qty: number;
  added_at: number;
}

function rawGroupItems(groupId: string): RawGroupItemRow[] {
  return q(
    "SELECT user_id, dish_id, qty, added_at FROM group_items WHERE group_id=? ORDER BY added_at ASC, dish_id ASC",
    groupId
  ).map((row: any) => ({
    user_id: String(row.user_id),
    dish_id: String(row.dish_id),
    qty: Number(row.qty),
    added_at: Number(row.added_at),
  }));
}

function combinedGroupItems(rows: RawGroupItemRow[]): CartItemView[] {
  const totals = new Map<string, RawCartRow>();
  for (const row of rows) {
    const current = totals.get(row.dish_id);
    if (current) current.qty += row.qty;
    else totals.set(row.dish_id, { dish_id: row.dish_id, qty: row.qty });
  }
  return cartItems([...totals.values()]);
}

function groupStatusOf(row: any): GroupStatus {
  const stored = String(row?.status ?? "open");
  if (stored === "placed" || stored === "cancelled") return stored;
  if (Number(row?.expires_at) <= Date.now()) return "expired";
  return "open";
}

function groupDisplayName(u: Pick<User, "name"> | undefined): string {
  const raw = String(u?.name ?? "").trim();
  if (!raw || /^twiggy user$/i.test(raw)) return "Guest";
  return raw.split(/\s+/)[0].slice(0, 24);
}

function groupRow(groupId: string): any {
  const row = q1("SELECT * FROM group_orders WHERE id=?", String(groupId ?? "").trim());
  if (!row) fail("Group order not found.");
  return row;
}

function groupHostRow(host: User, groupId: string): any {
  const row = groupRow(groupId);
  if (String(row.host_user_id) !== host.id) fail("Only the group host can do that.");
  return row;
}

function isGroupParticipant(groupId: string, userId: string): boolean {
  return Boolean(q1("SELECT 1 AS x FROM group_participants WHERE group_id=? AND user_id=?", groupId, userId));
}

function groupMemberRow(user: User, groupId: string): any {
  const row = groupRow(groupId);
  if (!isGroupParticipant(String(row.id), user.id)) fail("You're not part of this group order.");
  return row;
}

function cleanupOldGroups(): void {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const stale = q(
    "SELECT id FROM group_orders WHERE (status != 'open' OR expires_at < ?) AND created_at < ?",
    cutoff,
    cutoff
  );
  for (const row of stale) {
    const id = String(row.id);
    try {
      run("DELETE FROM group_previews WHERE group_id=?", id);
      run("DELETE FROM group_items WHERE group_id=?", id);
      run("DELETE FROM group_participants WHERE group_id=?", id);
      run("DELETE FROM group_orders WHERE id=?", id);
    } catch {
      /* best-effort cleanup */
    }
  }
}

function groupView(viewer: User, row: any): GroupView {
  const groupId = String(row.id);
  const restaurant = R.get(String(row.restaurant_id));
  const host = getUser(String(row.host_user_id));
  const viewerIsHost = String(row.host_user_id) === viewer.id;
  const status = groupStatusOf(row);
  const rows = rawGroupItems(groupId);
  const memberRows = q(
    "SELECT user_id, joined_at FROM group_participants WHERE group_id=? ORDER BY joined_at ASC, user_id ASC",
    groupId
  );
  const participants: GroupParticipantView[] = [];
  let youJoined = false;
  let youSubtotal = 0;
  let youCount = 0;
  for (const member of memberRows) {
    const uid = String(member.user_id);
    const u = getUser(uid);
    const mine = rows.filter((r) => r.user_id === uid);
    const mineItems = cartItems(mine);
    const subtotal = mineItems.reduce((s, i) => s + i.line_total, 0);
    const itemCount = mineItems.reduce((s, i) => s + i.qty, 0);
    const isYou = uid === viewer.id;
    if (isYou) {
      youJoined = true;
      youSubtotal = subtotal;
      youCount = itemCount;
    }
    participants.push({
      id: isYou || viewerIsHost ? uid : "",
      name: isYou ? "You" : groupDisplayName(u),
      is_host: uid === String(row.host_user_id),
      is_you: isYou,
      items: mineItems,
      subtotal,
      item_count: itemCount,
    });
  }

  const items = combinedGroupItems(rows);
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const itemCount = items.reduce((s, i) => s + i.qty, 0);
  const budget = host ? host.budget : viewer.budget;
  let eta: number | null = null;
  if (items.length && restaurant && restaurant.is_open && host) {
    const prep = Math.max(...items.map((i) => D.get(i.dish_id)?.prep_minutes ?? 0));
    eta = etaMinutes(host, restaurant, prep);
  }
  let order: OrderView | null = null;
  if (row.order_id && host) {
    try {
      order = trackOrder(host, String(row.order_id));
    } catch {
      order = null;
    }
  }
  const expiresMs = Number(row.expires_at) || 0;
  return {
    id: groupId,
    status,
    restaurant_id: String(row.restaurant_id),
    restaurant: restaurant
      ? publicRestaurant(restaurant)
      : { id: String(row.restaurant_id), name: "Restaurant", city: "", cuisine: "", rating: 0, is_open: false, price_band: 0, open_hours: "" },
    host: { id: viewerIsHost ? String(row.host_user_id) : "", name: groupDisplayName(host), is_you: viewerIsHost },
    is_host: viewerIsHost,
    participants,
    items,
    total,
    budget,
    remaining: budget - total,
    item_count: itemCount,
    eta,
    expires_at: new Date(expiresMs).toISOString(),
    expires_in_seconds: Math.max(0, Math.round((expiresMs - Date.now()) / 1000)),
    created_at: new Date(Number(row.created_at)).toISOString(),
    you: { joined: youJoined, is_host: viewerIsHost, subtotal: youSubtotal, item_count: youCount },
    order,
  };
}

/** Host starts a group order at one open restaurant in their city. Returns the one-time invite link. */
export function createGroupOrder(
  host: User,
  restaurantId: string
): { group: GroupView; share_path: string } {
  const rid = String(restaurantId ?? "").trim().toUpperCase();
  if (!rid) fail("restaurant_id is required.");
  const restaurant = R.get(rid) ?? fail(`Unknown restaurant: ${restaurantId}`);
  if (!restaurant.is_open) fail(`${restaurant.name} is closed right now and can't take group orders.`);
  if (restaurant.city !== host.city) {
    fail(`${restaurant.name} is in ${restaurant.city}. Group orders deliver to you in ${host.city}, so pick a ${host.city} restaurant.`);
  }
  const id = `grp_${randomBytes(8).toString("hex")}`;
  const token = randomBytes(24).toString("hex");
  const now = Date.now();
  const expiresAt = now + groupTtlMs();
  db.exec("BEGIN IMMEDIATE");
  try {
    run(
      "INSERT INTO group_orders(id,share_token_hash,host_user_id,restaurant_id,status,order_id,created_at,expires_at,closed_at) VALUES(?,?,?,?,?,?,?,?,?)",
      id,
      sha256(token),
      host.id,
      rid,
      "open",
      null,
      now,
      expiresAt,
      null
    );
    run("INSERT INTO group_participants(group_id,user_id,joined_at) VALUES(?,?,?)", id, host.id, now);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  cleanupOldGroups();
  return { group: groupView(host, groupRow(id)), share_path: `/g/${token}` };
}

/** Host rotates the invite token: old links stop working, a fresh link is returned. */
export function rotateGroupInvite(host: User, groupId: string): { share_path: string } {
  const row = groupHostRow(host, groupId);
  const status = groupStatusOf(row);
  if (status !== "open") {
    fail(
      status === "expired"
        ? "This group order has expired. Start a new one."
        : status === "placed"
          ? "This group order has already been placed."
          : "This group order was cancelled."
    );
  }
  const token = randomBytes(24).toString("hex");
  run("UPDATE group_orders SET share_token_hash=? WHERE id=?", sha256(token), row.id);
  return { share_path: `/g/${token}` };
}

function groupByToken(token: string): any {
  const raw = String(token ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{32,128}$/.test(raw)) fail("This group invite link is invalid or has expired.");
  const row = q1("SELECT * FROM group_orders WHERE share_token_hash=?", sha256(raw));
  if (!row) fail("This group invite link is invalid or has expired.");
  return row;
}

/** What an invite link points at (does not join). */
export function inspectGroupInvite(user: User, token: string): GroupView {
  return groupView(user, groupByToken(token));
}

/** Joins the signed-in user to the group behind an invite link (idempotent). */
export function joinGroupOrder(user: User, token: string): GroupView {
  const row = groupByToken(token);
  const status = groupStatusOf(row);
  if (status === "expired") fail("This group order has expired. Ask the host to share a new one.");
  if (status === "placed") fail("This group order has already been placed.");
  if (status === "cancelled") fail("This group order was cancelled.");
  if (!isGroupParticipant(String(row.id), user.id)) {
    const countRow = q1("SELECT COUNT(*) AS n FROM group_participants WHERE group_id=?", row.id);
    if ((Number(countRow?.n) || 0) >= GROUP_MAX_PARTICIPANTS) {
      fail(`This group is full — it already has ${GROUP_MAX_PARTICIPANTS} people.`);
    }
    run(
      "INSERT OR IGNORE INTO group_participants(group_id,user_id,joined_at) VALUES(?,?,?)",
      row.id,
      user.id,
      Date.now()
    );
  }
  return groupView(user, row);
}

/** Group detail for any member (host or participant). */
export function getGroupOrder(user: User, groupId: string): GroupView {
  const row = groupMemberRow(user, groupId);
  return groupView(user, row);
}

/** Groups the user hosts or joined, newest first. */
export function listGroupOrders(user: User, limit: number = 10): GroupView[] {
  cleanupOldGroups();
  const rows = q(
    `SELECT g.* FROM group_orders g
     JOIN group_participants p ON p.group_id = g.id
     WHERE p.user_id = ?
     ORDER BY g.created_at DESC LIMIT ?`,
    user.id,
    Math.max(1, Math.min(20, Math.round(Number(limit) || 10)))
  );
  return rows.map((row: any) => groupView(user, row));
}

/**
 * The group restaurant's menu, marked allowed/blocked for the requesting
 * participant: their own diet + allergens, plus whether one more of the dish
 * still fits the host's budget alongside everyone else's items.
 */
export function getGroupMenu(user: User, groupId: string) {
  const row = groupMemberRow(user, groupId);
  const status = groupStatusOf(row);
  if (status === "expired") fail("This group order has expired. Ask the host to share a new one.");
  if (status === "placed") fail("This group order has already been placed.");
  if (status === "cancelled") fail("This group order was cancelled.");
  const restaurant = R.get(String(row.restaurant_id)) ?? fail("This group's restaurant is no longer available.");
  const host = getUser(String(row.host_user_id)) ?? fail("The host account no longer exists.");
  const rows = rawGroupItems(String(row.id));
  const priceOf = (dishId: string) => D.get(dishId)?.price ?? 0;
  const otherTotal = rows.filter((r) => r.user_id !== user.id).reduce((s, r) => s + priceOf(r.dish_id) * r.qty, 0);
  const myRows = rows.filter((r) => r.user_id === user.id);
  const dishes: DishView[] = getRestaurantDishes(restaurant.id).map((d) => {
    const view = dishView(user, restaurant, d);
    let reason = "";
    if (!restaurant.is_open) {
      reason = "Restaurant is closed.";
    } else {
      const v = violation(user, d);
      const myOtherTotal = myRows
        .filter((r) => r.dish_id !== d.id)
        .reduce((s, r) => s + priceOf(r.dish_id) * r.qty, 0);
      if (v) reason = v;
      else if (otherTotal + myOtherTotal + d.price > host.budget) {
        reason = `This would push the group total over the host's ₹${host.budget} budget.`;
      }
    }
    return { ...view, allowed: reason === "", reason };
  });
  return {
    group_id: String(row.id),
    ...publicRestaurant(restaurant),
    host_budget: host.budget,
    dishes,
  };
}

function openGroupForMember(user: User, groupId: string): { row: any; host: User; restaurant: Restaurant } {
  const row = groupMemberRow(user, groupId);
  const status = groupStatusOf(row);
  if (status === "expired") fail("This group order has expired. Ask the host to share a new one.");
  if (status === "placed") fail("This group order has already been placed.");
  if (status === "cancelled") fail("This group order was cancelled.");
  const host = getUser(String(row.host_user_id)) ?? fail("The host account no longer exists.");
  const restaurant = R.get(String(row.restaurant_id)) ?? fail("This group's restaurant is no longer available.");
  return { row, host, restaurant };
}

/** Any real change to the basket makes earlier group previews unusable. */
function invalidateGroupPreviews(groupId: string): void {
  run("UPDATE group_previews SET used=1 WHERE group_id=? AND used=0", groupId);
}

/** Resolves whose item is being changed: yourself, or (host only) another participant. */
function groupTarget(user: User, row: any, participantId?: unknown): User {
  const requested = String(participantId ?? "").trim();
  const targetId = requested || user.id;
  if (targetId !== user.id && String(row.host_user_id) !== user.id) {
    fail("Only the group host can change someone else's items.");
  }
  if (!isGroupParticipant(String(row.id), targetId)) fail("That person isn't part of this group order.");
  return getUser(targetId) ?? fail("That person's account no longer exists.");
}

/**
 * Adds/updates a dish for the signed-in participant (or, for the host, for the
 * participant named by participantId). quantity is the new total for that
 * person's line; 0 removes it. Guardrails run for the eater, not the caller.
 */
export function setGroupItem(
  user: User,
  groupId: string,
  dishId: string,
  quantity: number = 1,
  participantId?: string
): GroupView {
  const { row, host, restaurant } = openGroupForMember(user, groupId);
  const target = groupTarget(user, row, participantId);
  const d = getDish(String(dishId ?? "").trim()) ?? fail(`Unknown dish: ${dishId}`);
  if (d.restaurant_id !== restaurant.id) {
    fail(`${d.name} isn't on ${restaurant.name}'s menu. This group order is only from ${restaurant.name}.`);
  }
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 0 || qty > 20) {
    fail("Quantity must be a whole number between 0 and 20.");
  }
  if (qty === 0) {
    const removed = db
      .prepare("DELETE FROM group_items WHERE group_id=? AND user_id=? AND dish_id=?")
      .run(row.id, target.id, d.id);
    if (Number(removed.changes) > 0) invalidateGroupPreviews(String(row.id));
    return groupView(user, row);
  }
  if (!restaurant.is_open) fail(`${restaurant.name} is closed right now and can't take group orders.`);
  const v = violation(target, d);
  if (v) {
    const forOther = target.id !== user.id;
    fail(forOther ? `${groupDisplayName(target)} can't have ${d.name}: ${v}` : v);
  }
  const existing = rawGroupItems(String(row.id));
  let projected = 0;
  let replaced = false;
  for (const item of existing) {
    if (item.user_id === target.id && item.dish_id === d.id) {
      projected += qty * d.price;
      replaced = true;
    } else {
      projected += (D.get(item.dish_id)?.price ?? 0) * item.qty;
    }
  }
  if (!replaced) projected += qty * d.price;
  if (projected > host.budget) {
    fail(`That would make the group total ₹${projected}, above the host's budget of ₹${host.budget}. Remove or lower something first.`);
  }
  const prior = existing.find((item) => item.user_id === target.id && item.dish_id === d.id);
  if (prior && prior.qty === qty) return groupView(user, row);
  const now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    run(
      "INSERT INTO group_items(group_id,user_id,dish_id,qty,added_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(group_id,user_id,dish_id) DO UPDATE SET qty=excluded.qty, updated_at=excluded.updated_at",
      row.id,
      target.id,
      d.id,
      qty,
      now,
      now
    );
    invalidateGroupPreviews(String(row.id));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return groupView(user, row);
}

/** Removes one dish from a participant's lines (host may pass participantId); absent dishes are idempotent. */
export function removeGroupItem(user: User, groupId: string, dishId: string, participantId?: string): GroupView {
  const { row } = openGroupForMember(user, groupId);
  const target = groupTarget(user, row, participantId);
  const removed = db
    .prepare("DELETE FROM group_items WHERE group_id=? AND user_id=? AND dish_id=?")
    .run(row.id, target.id, String(dishId ?? "").trim());
  if (Number(removed.changes) > 0) invalidateGroupPreviews(String(row.id));
  return groupView(user, row);
}

/** Host cancels the group without ordering (idempotent). */
export function cancelGroupOrder(host: User, groupId: string): GroupView {
  const row = groupHostRow(host, groupId);
  const status = groupStatusOf(row);
  if (status === "placed") fail("This group order has already been placed. Cancel the order from tracking instead.");
  if (status === "cancelled") return groupView(host, row);
  if (status === "expired") fail("This group order has already expired.");
  run("UPDATE group_orders SET status='cancelled', closed_at=? WHERE id=? AND status='open'", Date.now(), row.id);
  return groupView(host, groupRow(row.id));
}

function groupHash(rows: RawGroupItemRow[]): string {
  const canonical = rows
    .map((r) => ({ user_id: r.user_id, dish_id: r.dish_id, qty: r.qty }))
    .sort((a, b) => a.user_id.localeCompare(b.user_id) || a.dish_id.localeCompare(b.dish_id));
  return sha256(JSON.stringify(canonical));
}

interface CheckedGroup {
  rows: RawGroupItemRow[];
  items: CartItemView[];
  restaurant: Restaurant;
  host: User;
  total: number;
  prep: number;
  eta: number;
}

/** Re-checks the whole group basket in code at preview and place time. */
function checkGroupForOrder(row: any): CheckedGroup {
  const groupId = String(row.id);
  const status = groupStatusOf(row);
  if (status === "expired") fail("This group order has expired. Ask the host to start a new one.");
  if (status === "placed") fail("This group order has already been placed.");
  if (status === "cancelled") fail("This group order was cancelled.");
  const host = getUser(String(row.host_user_id)) ?? fail("The host account no longer exists.");
  const restaurant = R.get(String(row.restaurant_id)) ?? fail("This group's restaurant is no longer available.");
  if (!restaurant.is_open) fail(`${restaurant.name} is closed right now and can't take orders.`);

  const rows = rawGroupItems(groupId);
  if (!rows.length) fail("The group basket is empty. Add a dish first.");
  const participants = new Map<string, User>();
  for (const item of rows) {
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > 20) {
      fail("The group basket contains an invalid quantity.");
    }
    const d = D.get(item.dish_id) ?? fail("The group basket contains an unknown dish. Remove it and try again.");
    if (d.restaurant_id !== restaurant.id) fail("The group basket contains a dish from another restaurant.");
    let participant = participants.get(item.user_id);
    if (!participant) {
      participant = getUser(item.user_id) ?? fail("Someone in this group no longer has an account. Remove their items first.");
      participants.set(item.user_id, participant);
    }
    const v = violation(participant, d);
    if (v) {
      fail(`${groupDisplayName(participant)}'s item can't be ordered: ${v} Remove or change it before placing.`);
    }
  }

  const items = combinedGroupItems(rows);
  if (items.length !== new Set(rows.map((r) => r.dish_id)).size) {
    fail("The group basket contains an unknown dish. Remove it and try again.");
  }
  const total = items.reduce((s, i) => s + i.line_total, 0);
  if (total > host.budget) {
    fail(`Group order total ₹${total} is above the host's budget of ₹${host.budget}. Remove or lower something first.`);
  }
  const prep = Math.max(...items.map((i) => D.get(i.dish_id)?.prep_minutes ?? 0));
  const eta = etaMinutes(host, restaurant, prep);
  return { rows, items, restaurant, host, total, prep, eta };
}

/** Host preview of the combined group basket → single-use confirmation id. */
export function previewGroupOrder(host: User, groupId: string): GroupPreviewView {
  const row = groupHostRow(host, groupId);
  const checked = checkGroupForOrder(row);
  const ttl = previewTtlMs();
  const id = `cfm_${randomBytes(12).toString("hex")}`;
  const now = Date.now();
  run("UPDATE group_previews SET used=1 WHERE group_id=? AND used=0", row.id);
  run(
    "INSERT INTO group_previews(id,group_id,host_user_id,items_hash,total,expires_at,used,created_at) VALUES(?,?,?,?,?,?,0,?)",
    id,
    row.id,
    host.id,
    groupHash(checked.rows),
    checked.total,
    now + ttl,
    now
  );
  return {
    ...groupView(host, row),
    eta: checked.eta,
    confirmation_id: id,
    high_value: checked.total > HIGH_VALUE_LIMIT,
    confirmation_expires_in_seconds: Math.round(ttl / 1000),
  };
}

/**
 * Host places the group order with a valid, unexpired, single-use confirmation
 * id that matches the exact current group basket. Above ₹2,000 needs
 * confirmHighValue = true. The resulting order belongs to the host.
 */
export function placeGroupOrder(
  host: User,
  groupId: string,
  confirmationId: string,
  confirmHighValue: boolean = false
): OrderView {
  const row = groupHostRow(host, groupId);
  const cid = typeof confirmationId === "string" ? confirmationId.trim() : "";
  if (!cid) fail("Invalid or expired confirmation id. Preview the group order again.");
  const preview = q1(
    "SELECT * FROM group_previews WHERE id=? AND group_id=? AND host_user_id=?",
    cid,
    row.id,
    host.id
  );
  if (!preview) fail("Invalid or expired confirmation id. Preview the group order again.");
  if (Number(preview.used) !== 0) fail("This confirmation id was already used. Preview the group order again.");
  if (Number(preview.expires_at) < Date.now()) fail("Invalid or expired confirmation id. Preview the group order again.");

  const checked = checkGroupForOrder(row);
  if (groupHash(checked.rows) !== String(preview.items_hash)) {
    fail("The group basket changed since the preview. Preview the group order again.");
  }
  if (checked.total > HIGH_VALUE_LIMIT && confirmHighValue !== true) {
    fail(
      `This order total is ₹${checked.total}, above ₹2,000. Confirm the high-value total explicitly, then place it with confirm_high_value: true.`
    );
  }

  const orderId = `ord_${randomBytes(8).toString("hex")}`;
  const now = Date.now();
  const snapshot: OrderItem[] = checked.items.map((i) => ({
    dish_id: i.dish_id,
    name: i.name,
    qty: i.qty,
    price: i.price,
  }));

  db.exec("BEGIN IMMEDIATE");
  try {
    run("UPDATE group_previews SET used=1 WHERE group_id=? AND used=0", row.id);
    run(
      "INSERT INTO orders(id,user_id,restaurant_id,items,total,prep_minutes,eta_minutes,created_at,cancelled,cancelled_at) VALUES(?,?,?,?,?,?,?,?,0,NULL)",
      orderId,
      host.id,
      checked.restaurant.id,
      JSON.stringify(snapshot),
      checked.total,
      checked.prep,
      checked.eta,
      now
    );
    const updated = db
      .prepare("UPDATE group_orders SET status='placed', order_id=?, closed_at=? WHERE id=? AND status='open' AND expires_at>?")
      .run(orderId, now, row.id, now);
    if (Number(updated.changes) !== 1) fail("This group order is no longer open. Refresh and try again.");
    run("DELETE FROM group_items WHERE group_id=?", row.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return trackOrder(host, orderId);
}

// ---------------------------------------------------------------------------
// Demo account (for the web UI and README test login)
// ---------------------------------------------------------------------------

export const DEMO_EMAIL = "demo@twiggy.test";

/** Signs in the seeded demo diner without exposing its password to clients. */
export function createDemoSession(): { token: string; user: User } {
  const row = q1("SELECT * FROM users WHERE email=?", DEMO_EMAIL);
  const user = row ? mapUser(row) : undefined;
  if (!user) fail("The demo diner isn't available right now.");
  return { token: issueToken(user.id), user };
}

export function seedDemoUser(): void {
  const email = DEMO_EMAIL;
  if (q1("SELECT 1 AS x FROM users WHERE email=?", email)) return;
  let token: string;
  try {
    token = createUser(
      {
        diet: "veg",
        city: "Mumbai",
        allergens: ["peanut"],
        budget: 500,
        address: "Bandra West, Mumbai",
        name: "Demo Foodie",
      },
      email,
      "demo12345"
    );
  } catch {
    return;
  }
  const demo = userFromToken(token);
  if (!demo) return;

  // A past delivered order so "my usual" works on the demo account right away.
  const candidates = dishes
    .filter((d) => {
      const r = R.get(d.restaurant_id) as Restaurant;
      return (
        r.city === demo.city &&
        r.is_open &&
        !violation(demo, d) &&
        d.price <= demo.budget &&
        /Paneer Butter Masala|Veg Dum Biryani|Idli Sambar|Masala Dosa|Veg Thali|Dal Makhani/.test(d.name)
      );
    })
    .sort(
      (a, b) =>
        b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id)
    );
  const dish = candidates[0];
  if (dish) {
    const r = R.get(dish.restaurant_id) as Restaurant;
    run(
      "INSERT INTO orders(id,user_id,restaurant_id,items,total,prep_minutes,eta_minutes,created_at,cancelled,cancelled_at) VALUES(?,?,?,?,?,?,?,?,0,NULL)",
      `ord_seed_${randomUUID().slice(0, 8)}`,
      demo.id,
      r.id,
      JSON.stringify([{ dish_id: dish.id, name: dish.name, qty: 1, price: dish.price }]),
      dish.price,
      dish.prep_minutes,
      etaMinutes(demo, r, dish.prep_minutes),
      Date.now() - 3 * 24 * 60 * 60 * 1000
    );
  }
  // Drop the token created during seeding; the demo user logs in normally.
  run("DELETE FROM tokens WHERE user_id=?", demo.id);
}
