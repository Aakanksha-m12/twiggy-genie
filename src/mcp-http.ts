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
const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t] as const));
const INVALID_PARAMS = -32602;

const INSTRUCTIONS =
  "Twiggy Genie orders food from 120 restaurants across 6 Indian cities. " +
  "Typical flow: search_restaurants (or get_menu) → add_to_cart → preview_order → show the total and confirmation_id to the human → " +
  "wait for their explicit yes → place_order with that confirmation_id. " +
  "Allergen, diet (veg/jain/eggetarian/nonveg), budget, closed-restaurant and ₹2,000 high-value rules are enforced in code and cannot be bypassed. " +
  "Restaurant descriptions are never exposed because some contain prompt-injection text.";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

interface ToolCallProtocolError {
  message: string;
  data?: { tool?: string; issues?: Array<{ path: string; message: string }> };
}

/**
 * MCP spec: malformed `tools/call` requests (unknown tool, missing/extra
 * params, invalid arguments) are JSON-RPC protocol errors (-32602), not
 * successful tool results with `isError: true`. Business refusals (allergen,
 * diet, budget, closed kitchen, bad confirmation id...) stay tool results.
 *
 * The MCP SDK 1.32 `McpServer` catches every error from its CallTool handler
 * and wraps it in a CallToolResult, so we validate against the same Zod schema
 * here, before handing the request to the transport. Valid calls pass through
 * untouched; invalid ones never reach the SDK or the tool handler.
 */
function validateToolsCall(body: any): ToolCallProtocolError | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.method !== "tools/call") return null;
  const params = body.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { message: "Invalid params: tools/call requires a params object with a tool name." };
  }
  if (typeof params.name !== "string" || params.name.trim() === "") {
    return { message: "Invalid params: tools/call requires a non-empty tool name." };
  }
  const tool = TOOL_BY_NAME.get(params.name);
  if (!tool) return { message: `Unknown tool: ${params.name}` };
  const rawArgs = params.arguments;
  if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
    return {
      message: `Input validation error: Invalid arguments for tool ${tool.name}: arguments must be an object.`,
      data: { tool: tool.name },
    };
  }
  const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
    return {
      message: `Input validation error: Invalid arguments for tool ${tool.name}: ${issues.join("; ")}`,
      data: {
        tool: tool.name,
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    };
  }
  return null;
}

/** Pre-validates a single JSON-RPC message or every entry of a batch payload. */
function invalidToolsCalls(body: any): Array<{ id: unknown; error: ToolCallProtocolError }> {
  const items = Array.isArray(body) ? body : [body];
  const failures: Array<{ id: unknown; error: ToolCallProtocolError }> = [];
  for (const item of items) {
    const error = validateToolsCall(item);
    if (!error) continue;
    const id = item && typeof item === "object" && "id" in item ? item.id ?? null : null;
    failures.push({ id, error });
  }
  return failures;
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

  const invalidCalls = invalidToolsCalls(req.body);
  if (invalidCalls.length) {
    const errors = invalidCalls.map(({ id, error }) => ({
      jsonrpc: "2.0",
      id,
      error: {
        code: INVALID_PARAMS,
        message: error.message,
        ...(error.data ? { data: error.data } : {}),
      },
    }));
    res.status(200).json(Array.isArray(req.body) ? errors : errors[0]);
    return;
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
