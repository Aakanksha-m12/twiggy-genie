/**
 * Entry point: starts the Twiggy Genie HTTP server.
 * Run with `npm start` (Node 22.18+; see README).
 */
import { createApp, VERSION } from "./app.ts";
import * as c from "./core.ts";

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "0.0.0.0";

const app = createApp();
const server = app.listen(port, host, () => {
  const llm = Boolean((process.env.LLM_API_KEY ?? "").trim() && (process.env.LLM_MODEL ?? "").trim());
  console.log(`Twiggy Genie v${VERSION} listening on http://localhost:${port}`);
  console.log(
    `Catalog: ${c.CATALOG_STATS.restaurants} restaurants, ${c.CATALOG_STATS.dishes} dishes, ` +
      `${c.CATALOG_STATS.cities} cities · simulator ${c.simSpeed()}× · LLM planner ${llm ? "on" : "off (rules engine only)"}`
  );
  console.log("Endpoints: /  ·  /health  ·  /api/eval/token  ·  /api/chat  ·  /mcp");
});

function shutdown(signal: string) {
  console.log(`\n[server] ${signal} received, shutting down…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
