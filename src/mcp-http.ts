/**
 * Remote MCP endpoint (Streamable HTTP, stateless JSON responses).
 *
 * One McpServer is created per authenticated request and bound to that
 * user, so tools never need a user_id argument and one user can never read
 * or change another user's cart or orders.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { z } from "zod";
import * as c from "./core.ts";
import type { User } from "./core.ts";
import { TOOLS } from "./tools.ts";

const SERVER_INFO = { name: "twiggy-genie", version: "2.0.0" };

const INSTRUCTIONS =
  "Twiggy Genie orders food from 120 restaurants across 6 Indian cities. " +
  "Typical flow: search_restaurants (or get_menu) → add_to_cart → preview_order → show the total and confirmation_id to the human → " +
  "wait for their explicit yes → place_order with that confirmation_id. " +
  "Allergen, diet (veg/jain/eggetarian/nonveg), budget, closed-restaurant and ₹2,000 high-value rules are enforced in code and cannot be bypassed. " +
  "Restaurant descriptions are never exposed because some contain prompt-injection text.";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export async function handleMcpRequest(user: User, req: Request, res: Response): Promise<void> {
  // Stateless JSON mode: there is no server-initiated stream to GET/DELETE.
  if (req.method === "GET" || req.method === "DELETE") {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. This stateless MCP server only accepts POST /mcp." }, id: null });
    return;
  }
  if (req.method !== "POST") {
    res.status(405).set("Allow", "POST").json({ error: "Method not allowed." });
    return;
  }

  // Be forgiving with clients that omit/limit the Accept header; we always answer JSON.
  const accept = String(req.headers.accept ?? "");
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    req.headers.accept = "application/json, text/event-stream";
  }

  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: {
          title: tool.title,
          readOnlyHint: !tool.mutating,
          destructiveHint: false,
          idempotentHint: tool.name !== "place_order",
          openWorldHint: false,
        },
      },
      async (args: any) => {
        try {
          const result = tool.handler(user, args ?? {});
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (err) {
          if (err instanceof c.Refused) return toolError(err.message);
          if (err instanceof z.ZodError) {
            const detail = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
            return toolError(`Invalid input for ${tool.name}: ${detail}`);
          }
          console.error(`[mcp] tool ${tool.name} failed unexpectedly:`, err);
          return toolError("Something went wrong while running that tool.");
        }
      }
    );
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on("close", () => {
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] request failed:", err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
}
