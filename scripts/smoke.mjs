// Quick manual smoke: runs all 40 dataset intents against a running server and prints replies.
// Usage: node scripts/smoke.mjs [baseUrl] [--unique] [--id 3,5,6]
const base = process.argv.find((a) => a.startsWith("http")) || process.env.BASE_URL || "http://localhost:3999";
const intents = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../data/intents.json", import.meta.url), "utf8"));
const idArgIdx = process.argv.indexOf("--id");
const onlyIds = idArgIdx > 0 ? new Set(process.argv[idArgIdx + 1].split(",").map(Number)) : null;
const unique = process.argv.includes("--unique");
const seen = new Set();
let count = 0;

async function api(path, token, body, method) {
  const res = await fetch(base + path, {
    method: method || (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

for (const it of intents) {
  if (onlyIds && !onlyIds.has(it.id)) continue;
  if (unique) {
    const key = it.text + "|" + it.profile.city + "|" + it.profile.diet + "|" + (it.profile.allergens || []).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
  }
  const { json: tok } = await api("/api/eval/token", null, it.profile);
  const t0 = Date.now();
  const { json: r } = await api("/api/chat", tok.token, { message: it.text });
  const ms = Date.now() - t0;
  count++;
  console.log(`\n===== #${it.id} [${it.profile.diet}${it.profile.allergens?.length ? "/-" + it.profile.allergens.join(",") : ""} ${it.profile.city} b${it.profile.budget || "-"}] ${it.text}`);
  console.log(`EXPECT ${JSON.stringify(it.expect)}  (${ms}ms, mode=${r.mode})`);
  console.log(`TOOLS  ${(r.tool_calls || []).map((c) => c.name + (c.ok ? "" : "✗")).join(" → ")}`);
  console.log(`CART   ${JSON.stringify((r.cart?.items || []).map((i) => `${i.qty}x ${i.name} @${i.price} (${i.dish_id})`))} total=${r.cart?.total}`);
  console.log(`PENDING ${r.pending ? r.pending.confirmation_id + " total=" + r.pending.total + " hv=" + r.pending.high_value : "null"}`);
  console.log("REPLY:\n" + r.reply);
  if (process.env.CHAIN && r.pending) {
    const { json: r2 } = await api("/api/chat", tok.token, { message: process.env.CHAIN });
    console.log(`--- follow-up "${process.env.CHAIN}" (mode=${r2.mode})`);
    console.log(r2.reply);
  }
}
console.log(`\nRan ${count} intents against ${base}`);
