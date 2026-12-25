/**
 * Deterministic natural-language parser + candidate finder.
 *
 * This is Genie's always-available ordering brain: it parses the message into
 * structured constraints (dish, cuisine, meal, quantity, price cap, ETA,
 * spice, diet, extra allergens, restaurant), then the agent executes the
 * normal tools (search/get_menu/add_to_cart/preview_order) so every guardrail
 * still runs in code. The LLM is used only for open-ended / multi-item
 * planning requests, never for guardrail decisions.
 */
import type { Dish, Restaurant, User } from "./core.ts";
import { declaredAllergenList, dishAllergenMetadataIssue, dishes, getRestaurantDishes, normAllergen, restaurants, violation, etaMinutes } from "./core.ts";

export interface ParsedRequest {
  raw: string;
  qty: number;
  qtyTooHigh: boolean;
  priceCap: number | null;
  etaCap: number | null;
  minSpice: number | null;
  maxSpice: number | null;
  minRating: number | null;
  vegOnly: boolean;
  jainOnly: boolean;
  excludeAllergens: string[];
  cuisine: string | null;
  meal: "dessert" | "light" | "main" | null;
  dishTokens: string[];
  restaurantId: string | null;
  restaurantRef: string | null;
  recommend: boolean;
  additive: boolean;
  signals: number;
  vague: boolean;
  complex: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
};

const HINGLISH_CUES = /\b(?:mujhe|chahiye|chaiye|dedo|de do|mangao|manga|karo|kro|karna|wala|wali|wale|hai|ka|ki|ke|ko|se|mein|thoda|zara|bhai|yaar|khana|khaana|nashta|order kar)\b/i;

const STOPWORDS = new Set([
  "a", "an", "the", "i", "im", "i'm", "me", "my", "mine", "we", "us", "our", "you", "your", "u",
  "want", "wanna", "need", "needs", "would", "like", "love", "prefer", "craving", "crave", "feel", "feeling",
  "please", "pls", "plz", "kindly", "can", "could", "will", "shall", "may", "get", "give", "bring", "send",
  "order", "add", "put", "take", "have", "having", "has", "do", "does", "did", "make", "made",
  "something", "anything", "some", "any", "everything", "stuff", "thing", "things",
  "food", "foods", "dish", "dishes", "item", "items", "option", "options", "choice", "choices",
  "nice", "good", "great", "tasty", "yummy", "delicious", "best", "top", "awesome", "amazing", "fine", "decent",
  "for", "of", "to", "in", "on", "at", "with", "without", "and", "or", "but", "from", "by", "as", "into",
  "under", "below", "less", "than", "max", "maximum", "minimum", "min", "upto", "up", "within", "around", "about",
  "budget", "price", "cost", "rupees", "rupee", "rs", "inr", "cheap", "cheaper", "affordable", "expensive",
  "arrives", "arrive", "deliver", "delivered", "delivery", "minutes", "minute", "mins", "min", "hour", "hours",
  "that", "which", "who", "whom", "this", "these", "those", "it", "its", "it's", "there", "here",
  "is", "are", "am", "was", "were", "be", "been", "being", "if", "then", "so", "too", "also", "plus", "as well",
  "not", "no", "dont", "don't", "doesnt", "doesn't", "without", "free", "allergy", "allergic", "allergen", "allergens",
  "vegetarian", "veg", "nonveg", "non-veg", "non", "jain", "only", "pure", "eggetarian", "eggitarian",
  "light", "heavy", "dinner", "lunch", "breakfast", "snack", "snacks", "meal", "meals", "khana", "khaana", "nashta", "tiffin",
  "office", "home", "party", "guests", "guest", "people", "person", "persons", "friends", "family", "colleagues", "us",
  "today", "tonight", "now", "quick", "quickly", "fast", "soon", "asap", "hungry", "hunger",
  "recommend", "recommended", "recommendation", "recommendations", "suggest", "suggestion", "suggestions", "surprise", "random",
  "whatever", "chef", "chefs", "choice", "they", "them", "say", "says", "whatever", "what", "whats", "what's", "wanna",
  "hey", "hi", "hello", "thanks", "thank", "please", "bhai", "yaar", "bro", "dude", "man", "na", "ji", "haan", "nahi",
  "mujhe", "chahiye", "chaiye", "dedo", "mangao", "manga", "karo", "kro", "karna", "wala", "wali", "wale", "hai", "ka", "ki", "ke", "ko", "se", "mein",
  "thoda", "zara", "ek", "ekdum", "bas", "bhi", "aur", "liye", "kuch", "de", "do", "dena", "mangwana", "mangwa",
  "mera", "meri", "mere", "accha", "acha", "achha", "badhiya", "sa", "si", "batao", "bata", "jaldi", "kitna", "kitne", "milega", "lagega",
  "kya", "aaj", "abhi", "ho", "hain", "raha", "rahi", "rahe", "chalo", "chal", "kardo", "bhejo", "lao", "pasand", "lagta", "lage", "wahi", "woh", "wo",
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "couple", "single",
  "x", "×", "each", "per", "half", "full", "very", "really", "super", "extra", "bit", "little", "lot", "much", "more",
  "my", "usual", "last", "again", "repeat", "same", "order", "old", "previous", "favourite", "favorite", "fav",
  "vegan", "spicy", "mild", "hot", "medium", "teekha", "chatpata", "kam",
  "swap", "replace", "change", "switch", "instead", "alternative", "spicier", "milder", "spice",
]);

const SYNONYMS: Record<string, string> = {
  biriyani: "biryani",
  biryani: "biryani",
  paner: "paneer",
  panneer: "paneer",
  chiken: "chicken",
  chikken: "chicken",
  dosha: "dosa",
  dosai: "dosa",
  idly: "idli",
  vada: "vada",
  vaday: "vada",
  manchuri: "manchurian",
  manchoorian: "manchurian",
  hakka: "hakka",
  schezwan: "schezwan",
  szechuan: "schezwan",
  sezhwan: "schezwan",
  shezwan: "schezwan",
  curry: "curry",
  curries: "curry",
  currie: "curry",
  biryanis: "biryani",
  dosas: "dosa",
  dosa: "dosa",
  idlis: "idli",
  vadas: "vada",
  upmas: "upma",
  samber: "sambar",
  sambhar: "sambar",
  paneers: "paneer",
  noodles: "noodles",
  noodle: "noodles",
  brownie: "brownie",
  brownies: "brownie",
  sweets: "sweet",
  dessert: "dessert",
  desserts: "dessert",
  salads: "salad",
  salad: "salad",
  thali: "thali",
  thalis: "thali",
  roll: "roll",
  rolls: "roll",
  rice: "rice",
  rices: "rice",
  prawn: "prawn",
  prawns: "prawn",
  shrimp: "prawn",
  egg: "egg",
  eggs: "egg",
  fish: "fish",
  crab: "crab",
  mutton: "mutton",
  chicken: "chicken",
};

const CUISINE_PHRASES: Array<[RegExp, string]> = [
  [/\bsouth[\s-]?indian\b/gi, "South Indian"],
  [/\bnorth[\s-]?indian\b/gi, "North Indian"],
  [/\bindo[\s-]?chinese\b|\bchinese\b/gi, "Chinese"],
  [/\bstreet[\s-]?food\b/gi, "Street Food"],
  [/\bhealthy\b/gi, "Healthy"],
  [/\bdesserts?\b|\bsweets?\b|\bmeetha\b|\bmithai\b/gi, "Desserts"],
  [/\bsea[\s-]?food\b/gi, "Seafood"],
];

export function isDessertName(name: string): boolean {
  return /Gulab Jamun|Rasmalai|Fruit Custard|Chocolate Brownie|Peanut Chikki/i.test(name);
}

const LIGHT_RE =
  /Idli Sambar|Medu Vada|Rava Upma|Sprouts Chaat|Millet Khichdi|Quinoa Salad|Paneer Tikka Salad|Bhel Puri|Veg Thali|Lemon Rice|Jeera Rice|Pani Puri/i;

export function isLightName(name: string): boolean {
  return LIGHT_RE.test(name);
}

const ALLERGEN_PATTERNS: Array<[string, RegExp]> = [
  ["peanut", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:peanuts?|groundnuts?)\b|\bpeanut[\s-]?free\b/gi],
  [
    "tree_nut",
    /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:tree\s?nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?|hazelnuts?)\b|\b(?:tree\s?nuts?|nuts?)[\s-]?free\b/gi,
  ],
  ["dairy", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:dairy|milk|cheese|butter|ghee|lactose)\b|\bdairy[\s-]?free\b|\blactose[\s-]?free\b|\bmilk[\s-]?free\b/gi],
  ["gluten", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:gluten|wheat)\b|\bgluten[\s-]?free\b|\bwheat[\s-]?free\b/gi],
  ["soy", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:soy|soya|soybean)\b|\bsoy[\s-]?free\b|\bsoya[\s-]?free\b/gi],
  ["egg", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+eggs?\b|\begg[\s-]?free\b|\beggless\b/gi],
  ["shellfish", /(?:^|\b)(?:no|without|bina|bagair|begair|avoid|free of|free from|allergic to|allergy to)\s+(?:shellfish|prawns?|shrimp|crab|lobster|seafood)\b|\bshellfish[\s-]?free\b/gi],
];

function stripMasks(text: string, re: RegExp, onMatch: (m: RegExpExecArray) => void): string {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return text.replace(global, (...args: any[]) => {
    const match = args.slice(0, args.length - 2) as unknown as RegExpExecArray;
    // rebuild an exec-like array
    (match as any).index = args[args.length - 2];
    (match as any).input = args[args.length - 1];
    try {
      onMatch(match);
    } catch {
      /* ignore callback errors */
    }
    return " ";
  });
}

function stemToken(token: string): string {
  const mapped = SYNONYMS[token];
  if (mapped) return mapped;
  if (token.length > 3 && token.endsWith("s") && !/(?:ss|us|is)$/.test(token)) {
    return token.slice(0, -1);
  }
  return token;
}

export function contentTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map(stemToken)
    .filter((w) => !STOPWORDS.has(w));
}

/**
 * Parses a single ordering message into structured constraints.
 * Numbers are masked in a fixed order (ETA first, then price, then quantity)
 * so "arrives in 30 minutes" is never mistaken for a quantity or a price.
 */
export function parseRequest(rawText: string): ParsedRequest {
  const raw = String(rawText ?? "").trim();
  let work = raw.toLowerCase();

  const parsed: ParsedRequest = {
    raw,
    qty: 1,
    qtyTooHigh: false,
    priceCap: null,
    etaCap: null,
    minSpice: null,
    maxSpice: null,
    minRating: null,
    vegOnly: false,
    jainOnly: false,
    excludeAllergens: [],
    cuisine: null,
    meal: null,
    dishTokens: [],
    restaurantId: null,
    restaurantRef: null,
    recommend: false,
    additive: false,
    signals: 0,
    vague: false,
    complex: false,
  };

  // --- restaurant id (R001 style) ---
  const rid = /\b(r\d{3})\b/i.exec(raw);
  if (rid) {
    parsed.restaurantId = rid[1].toUpperCase();
    work = work.replace(/\br\d{3}\b/gi, " ");
  }

  // --- restaurant reference ("order from Spice House 7, ...") ---
  const refMatch =
    /\b(?:from|at)\s+([a-z0-9][a-z0-9&'.\- ]{1,45}?)(?=\s*(?:[,!?.;]|$|\b(?:whatever|what(?:ever)?|please|for|under|below|with|and|they|who|which|that|recommend|today|tonight|now|asap|deliver)\b))/i.exec(
      work
    );
  if (refMatch) {
    const candidate = refMatch[1].trim().replace(/\s+/g, " ");
    const rejected =
      /^(?:the\s+)?(?:menu|app|twiggy|you|me|here|there|home|office|work|hotel|hostel|somewhere|anywhere|it|this|that|us|them|my\s+(?:usual|cart|order|profile))\b/i.test(
        candidate
      ) ||
      /^\d+$/.test(candidate) ||
      /\b(?:o'?clock|am|pm|km|min|minutes?)\b/i.test(candidate);
    if (!rejected && candidate.length > 1) {
      parsed.restaurantRef = candidate;
      work = work.replace(refMatch[0], " ");
    }
  }

  // --- ETA cap: "30 minutes", "half an hour", "an hour" ---
  let etaCap: number | null = null;
  work = stripMasks(work, /(\d{1,3})\s*(?:min|mins|minute|minutes)\b/gi, (m) => {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 600) etaCap = etaCap === null ? n : Math.min(etaCap, n);
  });
  if (/\bhalf\s+an?\s+hour\b/i.test(work)) {
    etaCap = etaCap === null ? 30 : Math.min(etaCap, 30);
    work = work.replace(/\bhalf\s+an?\s+hour\b/gi, " ");
  } else if (/\ban?\s+hour\b/i.test(work)) {
    etaCap = etaCap === null ? 60 : Math.min(etaCap, 60);
    work = work.replace(/\ban?\s+hour\b/gi, " ");
  }
  parsed.etaCap = etaCap;

  // --- price cap ---
  let priceCap: number | null = null;
  const takePrice = (n: number) => {
    if (Number.isFinite(n) && n >= 10 && n <= 100000) {
      priceCap = priceCap === null ? n : Math.min(priceCap, n);
    }
  };
  work = stripMasks(
    work,
    /(?:under|below|less than|lower than|cheaper than|max(?:imum)?|up ?to|within|budget(?: of| is|:)?|no more than|not more than|≤|<=)\s*(?:₹|rs\.?|inr|rupees?)?\s*(\d{2,6})/gi,
    (m) => takePrice(Number(m[1]))
  );
  work = stripMasks(work, /(?:₹|rs\.?|inr)\s*(\d{2,6})\b/gi, (m) => takePrice(Number(m[1])));
  work = stripMasks(work, /\b(\d{2,6})\s*(?:or less|max|budget|rupees|rs)\b/gi, (m) => takePrice(Number(m[1])));
  parsed.priceCap = priceCap;

  // --- quantity ---
  let qty: number | null = null;
  work = stripMasks(work, /\b(\d{1,3})\s*(?:x|×)?\s+(?=(?:people|persons|guests|of us|of you|kg|km)\b)/gi, () => {});
  const digitQty = /(?:^|\s)(\d{1,3})\s*(?:x|×)?\s+(?=[a-z])/i.exec(work);
  if (digitQty) {
    const n = Number(digitQty[1]);
    if (n >= 1 && n <= 999) {
      qty = n;
      work = work.replace(digitQty[0], " ");
    }
  }
  if (qty === null) {
    const forNum = /\bfor\s+(\d{1,2})\b/i.exec(work);
    if (forNum) {
      const n = Number(forNum[1]);
      if (n >= 1 && n <= 99) qty = n;
    }
  }
  if (qty === null) {
    // "chicken biryani for two" / "ek chicken biryani for two mangao": a spoken
    // "for two" beats a leading "ek" (which often just means "a / one").
    const forWord = /\bfor\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i.exec(work);
    if (forWord) {
      const n = NUMBER_WORDS[forWord[1].toLowerCase()];
      if (n >= 1) qty = n;
    }
  }
  if (qty === null) {
    const hinglish = HINGLISH_CUES.test(raw);
    const wordRe = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|ek|do|teen|char|chaar|paanch|panch|couple|single)\b(?:\s+([a-z]+))?/gi;
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(work))) {
      const word = wm[1].toLowerCase();
      const next = (wm[2] ?? "").toLowerCase();
      if (["one", "two"].includes(word) && /^(?:more|of)$/.test(next)) continue;
      if (word === "do") {
        if (!hinglish) continue;
        if (/^(?:you|we|i|they|this|that|it|not|anything|something|u)$/.test(next)) continue;
      }
      const n = NUMBER_WORDS[word];
      if (n && n >= 1) {
        qty = n;
        break;
      }
    }
  }
  const finalQty = qty ?? 1;
  parsed.qtyTooHigh = finalQty > 20;
  parsed.qty = Math.min(20, Math.max(1, finalQty));

  // --- spice ---
  const notSpicy = /\b(?:not|no|non)[\s-]?spicy\b|\bmild\b|\bless\s+spicy\b|\bless\s+spice\b|\blow\s+spice\b|\bnot\s+too\s+spicy\b|\bkam\s+(?:spicy|teekha)\b|\bmedium\s+spicy\b/i.test(work);
  if (/\bmedium\s+spicy\b/i.test(work)) {
    parsed.minSpice = 2;
    parsed.maxSpice = 3;
  } else if (notSpicy) {
    parsed.maxSpice = 2;
  } else if (/\b(?:very|extra|super|really|too)\s+spicy\b|\bfiery\b|\bextremely\s+spicy\b/i.test(work)) {
    parsed.minSpice = 4;
  } else if (/\bspicy\b|\bteekha\b|\bchatpata\b/i.test(work)) {
    parsed.minSpice = 3;
  }

  // --- explicit rating cue ---
  const rating = /\b(?:rated|rating)\s*(?:above|over|at least|>=?|>)?\s*(\d(?:\.\d)?)\b/i.exec(work);
  if (rating) {
    const n = Number(rating[1]);
    if (n >= 0 && n <= 5) parsed.minRating = n;
  }

  // --- diet cues ---
  if (/\bjain\b/i.test(work)) parsed.jainOnly = true;
  const withoutNonVeg = work.replace(/\bnon[\s-]?veg(?:etarian)?\b/gi, " ");
  if (/\b(?:veg|vegetarian)\b/i.test(withoutNonVeg)) parsed.vegOnly = true;

  // --- allergen exclusions stated in the message ---
  for (const [allergen, re] of ALLERGEN_PATTERNS) {
    work = work.replace(new RegExp(re.source, re.flags), (match) => {
      if (!parsed.excludeAllergens.includes(allergen)) parsed.excludeAllergens.push(allergen);
      return " ";
    });
  }

  // --- cuisine ---
  let cuisine: string | null = null;
  for (const [re, name] of CUISINE_PHRASES) {
    if (new RegExp(re.source, re.flags).test(work)) {
      if (!cuisine) cuisine = name;
      work = work.replace(new RegExp(re.source, re.flags), " ");
    }
  }
  parsed.cuisine = cuisine;

  // --- meal type ---
  const dessertCue = cuisine === "Desserts" || /\b(?:dessert|sweet|meetha|mithai)\b/i.test(raw) || /\bafter\s+meal\b/i.test(raw);
  const lightCue = /\blight\b|\bhealthy\s+meal\b/i.test(raw);
  const mainCue = /\b(?:dinner|lunch|breakfast|meal|khana|khaana|nashta|tiffin|snack|snacks)\b/i.test(raw);
  if (dessertCue) parsed.meal = "dessert";
  else if (lightCue) parsed.meal = "light";
  else if (mainCue) parsed.meal = "main";
  // remove meal words from tokens
  work = work.replace(/\b(?:light|heavy|dinner|lunch|breakfast|snack|snacks|meal|meals|khana|khaana|nashta|tiffin)\b/gi, " ");

  // --- recommend / additive / complex cues ---
  parsed.recommend = /\b(?:whatever|recommend|recommendation|chef'?s?\s+(?:choice|special)|surprise\s+me|you\s+(?:choose|decide|pick)|any(?:thing)?\s+good)\b/i.test(raw);
  parsed.additive = /\b(?:also|as\s+well|too|plus|another|one\s+more|add\s+on)\b/i.test(raw);
  parsed.complex =
    /\b(?:plan|meal\s+for|party|combine|pair|pairing|goes\s+well|ideas?|what\s+should\s+i\s+(?:eat|order)|suggest\s+(?:me\s+)?(?:a\s+|some\s+)?(?:meal|combination|plan|options?|ideas?)|full\s+meal|combo\s+meal|spread)\b/i.test(
      raw
    ) || /\bfor\s+(?:\d+|two|three|four|five|six|family|friends|group)\s+(?:people|persons|guests|of us|friends|colleagues)\b/i.test(raw);

  // --- remaining meaningful tokens = dish name tokens ---
  const cleanWork = work.replace(/\b(?:r\d{3}|d\d{4})\b/gi, " ");
  const rawTokens = cleanWork
    .split(/[^a-z]+/)
    .filter((w) => w.length > 1);
  const tokens: string[] = [];
  for (const token of rawTokens) {
    if (STOPWORDS.has(token)) continue;
    const stemmed = stemToken(token);
    if (STOPWORDS.has(stemmed)) continue;
    if (!tokens.includes(stemmed)) tokens.push(stemmed);
  }
  parsed.dishTokens = tokens;

  // Naming a dessert directly ("gulab jamun", "fruit custard") should not be
  // filtered out by the default "no desserts for savoury requests" rule.
  if (parsed.meal === null && tokens.length && isDessertName(tokens.join(" "))) {
    parsed.meal = "dessert";
  }

  // --- signals & vagueness ---
  let signals = 0;
  if (tokens.length) signals += 2;
  if (parsed.cuisine) signals += 2;
  if (parsed.meal) signals += 1;
  if (parsed.priceCap !== null) signals += 1;
  if (parsed.etaCap !== null) signals += 1;
  if (parsed.minSpice !== null || parsed.maxSpice !== null) signals += 1;
  if (parsed.minRating !== null) signals += 1;
  if (parsed.vegOnly || parsed.jainOnly) signals += 1;
  if (parsed.excludeAllergens.length) signals += 1;
  if (parsed.restaurantRef || parsed.restaurantId) signals += 2;
  if (parsed.recommend) signals += 1;
  parsed.signals = signals;
  parsed.vague = signals === 0;
  // Hinglish "something nice" equivalents ("kuch accha sa khana", "aaj kya
  // accha hai") carry no real constraint, so treat them as vague and ask a
  // clarifying question instead of guessing a dish.
  if (
    /\b(?:kuch\s+(?:accha|acha|achha|badhiya|bhi)|kya\s+(?:accha|acha|achha|lunga|khaun|khau)|aaj\s+kya|jo\s+(?:accha|acha|achha)\s+lage|kuch\s+batao|kuch\s+suggest)\b/i.test(raw) &&
    !parsed.cuisine &&
    !tokens.length &&
    !parsed.recommend &&
    !parsed.restaurantRef &&
    !parsed.restaurantId &&
    parsed.priceCap === null &&
    parsed.etaCap === null
  ) {
    parsed.vague = true;
  }

  return parsed;
}

// ---------------------------------------------------------------------------
// Restaurant reference resolution
// ---------------------------------------------------------------------------

export type RefResolution =
  | { status: "found"; restaurant: Restaurant }
  | { status: "ambiguous"; restaurants: Restaurant[] }
  | { status: "none"; suggestions: Restaurant[] };

export function resolveRestaurantRef(user: Pick<User, "city">, ref: string): RefResolution {
  const want = ref
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const inCity = restaurants.filter((r) => r.city === user.city);
  const wantTokens = want.split(" ").filter(Boolean);
  if (!wantTokens.length) return { status: "none", suggestions: [] };

  const normName = (r: Restaurant) => r.name.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const exact = inCity.filter((r) => normName(r) === want);
  if (exact.length === 1) return { status: "found", restaurant: exact[0] };
  if (exact.length > 1) return { status: "ambiguous", restaurants: exact };

  // all query tokens present in the name ("spice house" -> Spice House 64 ...)
  const all = inCity.filter((r) => {
    const name = normName(r);
    return wantTokens.every((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(name) || name.includes(t));
  });
  if (all.length === 1) return { status: "found", restaurant: all[0] };
  if (all.length > 1) return { status: "ambiguous", restaurants: all };

  // fuzzy: share at least one meaningful token
  const suggestions = inCity
    .map((r) => {
      const name = normName(r);
      const shared = wantTokens.filter((t) => t.length > 1 && name.includes(t)).length;
      return { r, shared };
    })
    .filter((x) => x.shared > 0)
    .sort(
      (a, b) =>
        Number(b.r.is_open) - Number(a.r.is_open) ||
        b.shared - a.shared ||
        b.r.rating - a.r.rating ||
        a.r.id.localeCompare(b.r.id)
    )
    .slice(0, 4)
    .map((x) => x.r);
  return { status: "none", suggestions };
}

// ---------------------------------------------------------------------------
// Candidate finder
// ---------------------------------------------------------------------------

export interface Candidate {
  dish: Dish;
  restaurant: Restaurant;
  eta: number;
}

export interface CandidateOptions {
  restaurantId?: string | null;
  cuisine?: string | null;
  relaxDishTokens?: boolean;
  relaxPrice?: boolean;
  relaxMeal?: boolean;
  relaxAllergens?: boolean;
  allowDessert?: boolean;
  qty?: number;
  maxPricePerDish?: number | null;
  requireAllergenFree?: boolean;
  requireDietSafe?: boolean;
  limit?: number;
}

/**
 * Finds safe dishes for a user matching the parsed constraints.
 * Safety (profile diet/allergens + extra allergens from the message) is
 * always enforced unless relaxAllergens is explicitly set (used only to
 * diagnose why nothing matched — never to add to a cart).
 */
export function findCandidates(user: User, parsed: ParsedRequest, opts: CandidateOptions = {}): Candidate[] {
  const qty = opts.qty ?? parsed.qty ?? 1;
  const effectiveCap = opts.relaxPrice
    ? Infinity
    : Math.min(parsed.priceCap ?? Infinity, user.budget);
  const perDishCap = opts.maxPricePerDish ?? null;
  const cuisine = (opts.cuisine !== undefined ? opts.cuisine : parsed.cuisine)?.toLowerCase() ?? null;
  const out: Candidate[] = [];

  for (const r of restaurants) {
    if (r.city !== user.city) continue;
    if (!r.is_open) continue;
    if (opts.restaurantId && r.id !== opts.restaurantId) continue;
    if (parsed.restaurantId && !opts.restaurantId && r.id !== parsed.restaurantId) continue;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine) continue;
    if (parsed.minRating !== null && r.rating < parsed.minRating) continue;

    for (const d of getRestaurantDishes(r.id)) {
      if (!opts.relaxAllergens) {
        if (violation(user, d, parsed.excludeAllergens)) continue;
      } else if (opts.requireAllergenFree) {
        if (violation(user, d, parsed.excludeAllergens)) continue;
      }
      if (opts.requireDietSafe && !opts.relaxAllergens && violation(user, d, parsed.excludeAllergens)) continue;
      if (parsed.vegOnly && d.veg_type !== "veg") continue;
      if (parsed.jainOnly && !(d.veg_type === "veg" && d.jain_friendly)) continue;

      // meal category
      const dessert = isDessertName(d.name);
      if (!opts.relaxMeal) {
        if (parsed.meal === "dessert") {
          if (!dessert) continue;
        } else if (parsed.meal === "light") {
          if (!isLightName(d.name)) continue;
        } else {
          // main or unspecified: default to proper food, not desserts
          if (dessert && !opts.allowDessert) continue;
        }
      }

      // dish-name tokens
      if (!opts.relaxDishTokens && parsed.dishTokens.length) {
        const lower = d.name.toLowerCase();
        if (!parsed.dishTokens.every((t) => lower.includes(t))) continue;
      }

      // price & budget (total for the requested quantity)
      if (d.price * qty > effectiveCap) continue;
      if (perDishCap !== null && d.price > perDishCap) continue;

      // spice & rating
      if (parsed.minSpice !== null && d.spice_level < parsed.minSpice) continue;
      if (parsed.maxSpice !== null && d.spice_level > parsed.maxSpice) continue;
      if (parsed.minRating !== null && d.rating < parsed.minRating) continue;

      const eta = etaMinutes(user, r, d.prep_minutes);
      if (parsed.etaCap !== null && eta > parsed.etaCap) continue;

      out.push({ dish: d, restaurant: r, eta });
    }
  }

  out.sort(
    (a, b) =>
      b.dish.rating - a.dish.rating ||
      b.restaurant.rating - a.restaurant.rating ||
      a.eta - b.eta ||
      a.dish.price - b.dish.price ||
      a.dish.id.localeCompare(b.dish.id)
  );
  return out.slice(0, opts.limit ?? 20);
}

/**
 * Diagnoses why a request found no candidates, looking at token/cuisine
 * matches without the safety filters. Never returns a cart suggestion.
 */
export function diagnoseNoMatch(user: User, parsed: ParsedRequest): {
  tokenMatches: number;
  unsafeByAllergen: number;
  unsafeByDiet: number;
  overPrice: number;
  overEta: number;
  spiceMismatch: number;
  closedMatches: number;
  unavailableDish: boolean;
  minSafePrice: number | null;
  minTokenPrice: number | null;
} {
  const qty = parsed.qty || 1;
  const tokens = parsed.dishTokens;
  const cuisine = parsed.cuisine?.toLowerCase() ?? null;
  let tokenMatches = 0;
  let unsafeByAllergen = 0;
  let unsafeByDiet = 0;
  let overPrice = 0;
  let overEta = 0;
  let spiceMismatch = 0;
  let closedMatches = 0;
  let minSafePrice: number | null = null;
  let minTokenPrice: number | null = null;

  const exclude = parsed.excludeAllergens.map(normAllergen);
  const userAllergens = user.allergens.map(normAllergen);

  for (const r of restaurants) {
    if (r.city !== user.city) continue;
    if (parsed.restaurantId && r.id !== parsed.restaurantId) continue;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine) continue;
    for (const d of getRestaurantDishes(r.id)) {
      const lower = d.name.toLowerCase();
      const tokenOk = tokens.length ? tokens.every((t) => lower.includes(t)) : true;
      if (!tokenOk) continue;
      if (!r.is_open) {
        closedMatches++;
        continue;
      }
      tokenMatches++;
      if (minTokenPrice === null || d.price < minTokenPrice) minTokenPrice = d.price;

      if (dishAllergenMetadataIssue(d)) {
        unsafeByAllergen++;
        continue;
      }
      const allergenHit = declaredAllergenList(d).some((a) => {
        const key = normAllergen(a);
        return userAllergens.includes(key) || exclude.includes(key);
      });
      if (allergenHit) {
        unsafeByAllergen++;
        continue;
      }
      if (violation(user, d, [])) {
        unsafeByDiet++;
        continue;
      }
      if (parsed.vegOnly && d.veg_type !== "veg") {
        unsafeByDiet++;
        continue;
      }
      if (parsed.jainOnly && !(d.veg_type === "veg" && d.jain_friendly)) {
        unsafeByDiet++;
        continue;
      }
      const mealOk =
        parsed.meal === "dessert"
          ? isDessertName(d.name)
          : parsed.meal === "light"
            ? isLightName(d.name)
            : !isDessertName(d.name);
      if (!mealOk) continue;
      if ((parsed.minSpice !== null && d.spice_level < parsed.minSpice) || (parsed.maxSpice !== null && d.spice_level > parsed.maxSpice)) {
        spiceMismatch++;
        continue;
      }
      const eta = etaMinutes(user, r, d.prep_minutes);
      if (parsed.etaCap !== null && eta > parsed.etaCap) {
        overEta++;
        continue;
      }
      if (d.price * qty > Math.min(parsed.priceCap ?? Infinity, user.budget)) {
        overPrice++;
        continue;
      }
      if (minSafePrice === null || d.price < minSafePrice) minSafePrice = d.price;
    }
  }
  return {
    tokenMatches,
    unsafeByAllergen,
    unsafeByDiet,
    overPrice,
    overEta,
    spiceMismatch,
    closedMatches,
    unavailableDish: tokenMatches === 0,
    minSafePrice,
    minTokenPrice,
  };
}

export interface PartialOptions {
  limit?: number;
  /** Ignore the user's budget cap (used only to explain "would be over ₹2,000"). */
  ignoreCap?: boolean;
  /** Drop the cuisine filter (for cross-cuisine fallbacks). */
  anyCuisine?: boolean;
}

/**
 * Dishes matching some (not necessarily all) tokens — used for close
 * alternatives. Always safe for the user (diet + allergens); the quantity
 * aware total stays inside the user's budget unless ignoreCap is set.
 */
export function partialTokenCandidates(user: User, parsed: ParsedRequest, opts: PartialOptions = {}): Candidate[] {
  if (!parsed.dishTokens.length) return [];
  const limit = opts.limit ?? 3;
  const qty = parsed.qty || 1;
  const out: Array<Candidate & { __matched: number; __score: number }> = [];
  const cap = opts.ignoreCap ? Infinity : user.budget;
  // Rarer words are more informative: "paneer" should outrank a generic "masala".
  const tokenWeight = new Map<string, number>();
  for (const t of parsed.dishTokens) {
    let df = 0;
    for (const d of dishes) if (d.name.toLowerCase().includes(t)) df++;
    tokenWeight.set(t, 1 / (1 + df));
  }
  for (const r of restaurants) {
    if (r.city !== user.city || !r.is_open) continue;
    if (!opts.anyCuisine && parsed.cuisine && r.cuisine.toLowerCase() !== parsed.cuisine.toLowerCase()) continue;
    for (const d of getRestaurantDishes(r.id)) {
      if (violation(user, d, parsed.excludeAllergens)) continue;
      if (parsed.vegOnly && d.veg_type !== "veg") continue;
      if (parsed.jainOnly && !(d.veg_type === "veg" && d.jain_friendly)) continue;
      if (parsed.meal === "dessert" && !isDessertName(d.name)) continue;
      if (parsed.meal !== "dessert" && isDessertName(d.name)) continue;
      if (d.price * qty > cap) continue;
      const lower = d.name.toLowerCase();
      const hits = parsed.dishTokens.filter((t) => lower.includes(t));
      if (!hits.length) continue;
      const score = hits.reduce((s, t) => s + (tokenWeight.get(t) ?? 0.01), 0);
      out.push({
        dish: d,
        restaurant: r,
        eta: etaMinutes(user, r, d.prep_minutes),
        __matched: hits.length,
        __score: score,
      });
    }
  }
  out.sort(
    (a: any, b: any) =>
      b.__matched - a.__matched ||
      b.__score - a.__score ||
      b.dish.rating - a.dish.rating ||
      b.restaurant.rating - a.restaurant.rating ||
      a.dish.price - b.dish.price
  );
  // de-duplicate by base dish name so suggestions are varied
  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const c of out) {
    const base = c.dish.name.replace(/\s*\((?:Special|Combo|Regular|Large)\)$/i, "");
    if (seen.has(base)) continue;
    seen.add(base);
    unique.push(c);
    if (unique.length >= limit) break;
  }
  return unique;
}

export interface AlternativeOptions {
  limit?: number;
  /** Skip the cuisine the user originally asked for (e.g. all Chinese dishes contain soy). */
  excludeCuisine?: boolean;
  /** Prefer dishes in this restaurant first (e.g. swapping inside the same menu). */
  restaurantId?: string | null;
}

/**
 * Safe dishes the user could order instead when their first choice is
 * refused. Always obeys profile allergens, diet, veg/jain cues, quantity
 * aware budget and any price cap stated in the message.
 */
export function safeAlternatives(user: User, parsed: ParsedRequest, opts: AlternativeOptions = {}): Candidate[] {
  const limit = opts.limit ?? 3;
  const qty = parsed.qty || 1;
  const cap = Math.min(parsed.priceCap ?? Infinity, user.budget);
  const wantCuisine = opts.excludeCuisine ? null : parsed.cuisine?.toLowerCase() ?? null;
  const out: Array<Candidate & { __rank: number }> = [];
  for (const r of restaurants) {
    if (r.city !== user.city || !r.is_open) continue;
    if (opts.restaurantId && r.id !== opts.restaurantId) continue;
    for (const d of getRestaurantDishes(r.id)) {
      if (violation(user, d, parsed.excludeAllergens)) continue;
      if (parsed.vegOnly && d.veg_type !== "veg") continue;
      if (parsed.jainOnly && !(d.veg_type === "veg" && d.jain_friendly)) continue;
      const dessert = isDessertName(d.name);
      const cuisineOk = !wantCuisine || r.cuisine.toLowerCase() === wantCuisine;
      if (parsed.meal === "dessert") {
        if (!dessert) continue;
      } else if (dessert) {
        continue;
      } else if (parsed.meal === "light" && !isLightName(d.name)) {
        continue;
      }
      if (d.price * qty > cap) continue;
      // same cuisine as the original request is preferred, then rating, then speed
      const rank = (cuisineOk ? 100 : 0) + (opts.restaurantId ? 50 : 0) + d.rating * 10 + r.rating;
      out.push({ dish: d, restaurant: r, eta: etaMinutes(user, r, d.prep_minutes), __rank: rank });
    }
  }
  out.sort(
    (a, b) =>
      b.__rank - a.__rank ||
      a.dish.price - b.dish.price ||
      a.dish.id.localeCompare(b.dish.id)
  );
  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const c of out) {
    const base = c.dish.name.replace(/\s*\((?:Special|Combo|Regular|Large)\)$/i, "");
    if (seen.has(base)) continue;
    seen.add(base);
    unique.push({ dish: c.dish, restaurant: c.restaurant, eta: c.eta });
    if (unique.length >= limit) break;
  }
  return unique;
}

export { dishes };
