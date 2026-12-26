/**
 * Weather-aware suggestions.
 *
 * The server asks Open-Meteo (free, no API key) for current conditions at the
 * user's city centroid, caches the answer per city, and maps it to a small
 * condition set plus dish ideas. Network errors, timeouts, bad payloads or
 * WEATHER_DISABLED=1 all resolve to `null`, so time-of-day suggestions keep
 * working on their own. The browser never calls Open-Meteo directly (CSP
 * `connect-src 'self'`).
 */

export type WeatherCondition =
  | "clear"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "thunderstorm"
  | "snow"
  | "hot"
  | "cold"
  | "humid";

export interface WeatherView {
  condition: WeatherCondition;
  label: string;
  temp_c: number;
  feels_like_c: number;
  humidity: number | null;
  precipitation_mm: number;
  city: string;
  headline: string;
  source: "open-meteo";
}

const DEFAULT_BASE_URL = "https://api.open-meteo.com/v1/forecast";
const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_CACHE_MS = 15 * 60 * 1000;
const DEFAULT_RETRY_MS = 2 * 60 * 1000;

// Ideas are ordinary Genie prompts (the planner parses them like any chat
// message, and the normal guardrails still run when one is tapped).
const WEATHER_IDEAS: Record<WeatherCondition, string[]> = {
  rain: ["pav bhaji under ₹250", "masala dosa under ₹300", "millet khichdi under ₹300"],
  drizzle: ["pav bhaji under ₹250", "masala dosa under ₹300", "millet khichdi under ₹300"],
  thunderstorm: ["pav bhaji under ₹250", "masala dosa under ₹300", "millet khichdi under ₹300"],
  fog: ["masala dosa under ₹300", "pav bhaji under ₹250", "millet khichdi under ₹300"],
  snow: ["millet khichdi under ₹300", "pav bhaji under ₹250", "masala dosa under ₹300"],
  cold: ["millet khichdi under ₹300", "pav bhaji under ₹250", "masala dosa under ₹300"],
  hot: ["sprouts chaat under ₹250", "fruit custard under ₹150", "something light under ₹250"],
  humid: ["sprouts chaat under ₹250", "fruit custard under ₹150", "something light under ₹250"],
  cloudy: ["masala dosa under ₹300", "pav bhaji under ₹250", "fruit custard under ₹150"],
  clear: ["masala dosa under ₹300", "fruit custard under ₹150", "something light under ₹250"],
};

const CONDITION_LABELS: Record<WeatherCondition, string> = {
  clear: "Clear skies",
  cloudy: "Cloudy",
  fog: "Foggy",
  drizzle: "Drizzle",
  rain: "Rain",
  thunderstorm: "Thunderstorms",
  snow: "Snow",
  hot: "Hot",
  cold: "Chilly",
  humid: "Warm & humid",
};

const HEADLINES: Record<WeatherCondition, string> = {
  rain: "Rainy outside — warm, comforting picks travel well.",
  drizzle: "Drizzling outside — something warm and comforting fits.",
  thunderstorm: "Thunderstorms about — stay in and pick something comforting.",
  fog: "Foggy outside — warm, comforting picks fit the mood.",
  snow: "Snowy outside — go for something warm and filling.",
  cold: "Chilly outside — go for something warm and filling.",
  hot: "Hot outside — keep it light and cooling.",
  humid: "Warm and humid — light, fresh picks work best.",
  cloudy: "Cloudy and pleasant — easy picks for right now.",
  clear: "Clear skies — a good time for something fresh.",
};

/** Maps a WMO weather code (plus temperature/humidity) to our small condition set. */
export function weatherConditionFromCode(
  code: unknown,
  feelsLikeC?: unknown,
  humidity?: unknown
): WeatherCondition {
  const n = Number(code);
  if ([95, 96, 99].includes(n)) return "thunderstorm";
  if ([71, 73, 75, 77, 85, 86].includes(n)) return "snow";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(n)) return "rain";
  if ([51, 53, 55, 56, 57].includes(n)) return "drizzle";
  if ([45, 48].includes(n)) return "fog";
  if (n === 2 || n === 3) return "cloudy";
  const feels = Number(feelsLikeC);
  const hum = Number(humidity);
  if (Number.isFinite(feels) && feels >= 38) return "hot";
  if (Number.isFinite(feels) && feels <= 10) return "cold";
  if (n === 0 || n === 1) {
    if (Number.isFinite(feels) && feels >= 28 && Number.isFinite(hum) && hum >= 78) return "humid";
    return "clear";
  }
  return "cloudy";
}

export function weatherCodeLabel(code: unknown, condition: WeatherCondition): string {
  const n = Number(code);
  if (condition === "hot") return "Hot & sunny";
  if (condition === "cold") return n === 0 || n === 1 ? "Clear & chilly" : "Chilly";
  if (condition === "humid") return "Warm & humid";
  switch (n) {
    case 0:
      return "Clear sky";
    case 1:
      return "Mainly clear";
    case 2:
      return "Partly cloudy";
    case 3:
      return "Overcast";
    case 45:
    case 48:
      return "Fog";
    case 51:
      return "Light drizzle";
    case 53:
      return "Drizzle";
    case 55:
      return "Heavy drizzle";
    case 56:
    case 57:
      return "Freezing drizzle";
    case 61:
      return "Light rain";
    case 63:
      return "Rain";
    case 65:
      return "Heavy rain";
    case 66:
    case 67:
      return "Freezing rain";
    case 71:
    case 73:
    case 75:
    case 77:
      return "Snow";
    case 80:
      return "Light showers";
    case 81:
      return "Showers";
    case 82:
      return "Heavy showers";
    case 85:
    case 86:
      return "Snow showers";
    case 95:
      return "Thunderstorm";
    case 96:
    case 99:
      return "Thunderstorm with hail";
    default:
      return CONDITION_LABELS[condition];
  }
}

export function weatherHeadline(condition: WeatherCondition): string {
  return HEADLINES[condition] ?? CONDITION_LABELS[condition];
}

/** Returns fresh suggestion prompts for a condition (never shared references). */
export function buildWeatherSuggestions(condition: WeatherCondition): string[] {
  return [...(WEATHER_IDEAS[condition] ?? WEATHER_IDEAS.clear)];
}

function envNumber(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function weatherDisabled(): boolean {
  const value = String(process.env.WEATHER_DISABLED ?? "").trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(value);
}

function weatherBaseUrl(): string {
  const raw = String(process.env.WEATHER_BASE_URL ?? "").trim();
  return raw || DEFAULT_BASE_URL;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// city+coords -> cached value. Failures are cached briefly (negative cache) so
// an offline host does not pay a timeout on every request.
const cache = new Map<string, { expiresAt: number; value: WeatherView | null }>();
const inflight = new Map<string, Promise<WeatherView | null>>();

/** Test hook: forget all cached weather lookups. */
export function resetWeatherCache(): void {
  cache.clear();
  inflight.clear();
}

async function fetchWeather(
  city: string,
  lat: number,
  lng: number
): Promise<WeatherView | null> {
  const base = weatherBaseUrl();
  if (!base || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lng));
  url.searchParams.set("current", "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code");
  url.searchParams.set("timezone", "Asia/Kolkata");
  url.searchParams.set("forecast_days", "1");

  const timeout = Math.max(100, Math.round(envNumber("WEATHER_TIMEOUT_MS", DEFAULT_TIMEOUT_MS)));
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(timeout),
      headers: { Accept: "application/json" },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  try {
    const data: any = await res.json();
    const current = data && typeof data === "object" ? data.current : null;
    if (!current || typeof current !== "object") return null;
    const code = Number(current.weather_code);
    const temp = Number(current.temperature_2m);
    if (!Number.isFinite(code) || code < 0 || code > 99 || !Number.isFinite(temp)) return null;
    const feelsRaw = Number(current.apparent_temperature);
    const feels = Number.isFinite(feelsRaw) ? feelsRaw : temp;
    const humidityRaw = Number(current.relative_humidity_2m);
    const humidity = Number.isFinite(humidityRaw) ? humidityRaw : null;
    const precipRaw = Number(current.precipitation);
    const precipitation = Number.isFinite(precipRaw) ? Math.max(0, precipRaw) : 0;
    const condition = weatherConditionFromCode(code, feels, humidity);
    return {
      condition,
      label: weatherCodeLabel(code, condition),
      temp_c: round1(temp),
      feels_like_c: round1(feels),
      humidity,
      precipitation_mm: round1(precipitation),
      city,
      headline: weatherHeadline(condition),
      source: "open-meteo",
    };
  } catch {
    return null;
  }
}

/**
 * Current weather for a city + coordinates. Never throws: returns null when
 * disabled, offline, slow, rate-limited or misconfigured.
 */
export async function weatherForPlace(place: {
  city: string;
  lat: number;
  lng: number;
}): Promise<WeatherView | null> {
  if (weatherDisabled()) return null;
  const city = String(place.city ?? "").trim();
  const lat = Number(place.lat);
  const lng = Number(place.lng);
  if (!city || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const key = `${city}:${lat.toFixed(2)},${lng.toFixed(2)}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = fetchWeather(city, lat, lng)
    .then((value) => {
      const ttl = value
        ? envNumber("WEATHER_CACHE_MS", DEFAULT_CACHE_MS)
        : envNumber("WEATHER_RETRY_MS", DEFAULT_RETRY_MS);
      cache.set(key, { expiresAt: Date.now() + Math.max(250, ttl), value });
      if (cache.size > 300) {
        for (const [k, entry] of cache) {
          if (entry.expiresAt <= Date.now()) cache.delete(k);
        }
        while (cache.size > 300) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      return value;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}

/**
 * Convenience wrapper for a user profile: prefer the city centroid (stable per
 * city, good for caching) and fall back to the user's own coordinates.
 */
export async function weatherForUser(
  user: { city: string; lat?: number; lng?: number },
  centroid?: { lat: number; lng: number }
): Promise<WeatherView | null> {
  const lat = Number.isFinite(centroid?.lat) ? Number(centroid?.lat) : Number(user.lat);
  const lng = Number.isFinite(centroid?.lng) ? Number(centroid?.lng) : Number(user.lng);
  return weatherForPlace({ city: String(user.city ?? ""), lat, lng });
}
