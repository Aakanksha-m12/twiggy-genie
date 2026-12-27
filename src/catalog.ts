/**
 * Twiggy Genie — catalogue, locations and allergen data rules.
 *
 * Loads the 120 restaurants / 3,000 dishes once, derives city centroids and
 * ETAs, normalises diets and allergens, and fails closed on missing or
 * inconsistent allergen metadata. No database or HTTP concerns live here.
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

export const RESTAURANT_BY_ID = new Map(restaurants.map((r) => [r.id, r]));
export const DISH_BY_ID = new Map(dishes.map((d) => [d.id, d]));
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
  return RESTAURANT_BY_ID.get(String(id ?? "").trim().toUpperCase());
}

export function getDish(id: string): Dish | undefined {
  return DISH_BY_ID.get(String(id ?? "").trim().toUpperCase());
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

export function cachedDishAllergenMetadataIssue(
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

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}
