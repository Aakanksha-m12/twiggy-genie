/**
 * Optional OpenAI-compatible LLM client (Groq / Google Gemini / OpenRouter).
 *
 * The LLM is only used for open-ended planning requests. It receives the same
 * read/edit tools as the deterministic planner (never place_order), and its
 * token usage + cost are returned so the eval can report honest numbers.
 * If no key is configured, or the call fails, the agent falls back cleanly.
 */
import { toolJsonSchemasForLLM } from "./tools.ts";

export interface LLMConfig {
  url: string;
  apiKey: string;
  model: string;
  priceInPerM: number;
  priceOutPerM: number;
}

export function llmConfig(): LLMConfig | null {
  const apiKey = (process.env.LLM_API_KEY ?? "").trim();
  const model = (process.env.LLM_MODEL ?? "").trim();
  const url = (process.env.LLM_URL ?? "").trim() || "https://api.groq.com/openai/v1/chat/completions";
  if (!apiKey || !model) return null;
  const priceInPerM = Number(process.env.LLM_PRICE_IN_PER_M ?? 0);
  const priceOutPerM = Number(process.env.LLM_PRICE_OUT_PER_M ?? 0);
  return {
    apiKey,
    model,
    url,
    priceInPerM: Number.isFinite(priceInPerM) ? priceInPerM : 0,
    priceOutPerM: Number.isFinite(priceOutPerM) ? priceOutPerM : 0,
  };
}

export interface LLMToolOutcome {
  name: string;
  arguments: Record<string, any>;
  ok: boolean;
  error?: string;
  ms: number;
  summary: string;
}

export interface LLMTurnResult {
  text: string;
  toolCalls: LLMToolOutcome[];
  tokens: { prompt: number; completion: number; total: number };
  cost_usd: number;
  error?: string;
  /** true when preview_order succeeded during this turn */
  previewed: boolean;
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export interface RunLLMTurnArgs {
  config: LLMConfig;
  systemPrompt: string;
  history: { role: "user" | "assistant"; content: string }[];
  userMessage: string;
  runTool: (name: string, args: any) => { ok: true; result: any } | { ok: false; error: string };
  onToken?: (token: string) => void;
  onToolStart?: (name: string, args: any) => void;
  /** Called instead of runTool when the model asks for a tool it was not offered. */
  onToolBlocked?: (name: string, args: Record<string, any>, error: string) => void;
  maxRounds?: number;
  signal?: AbortSignal;
}

const MAX_TOOL_RESULT_CHARS = 5000;

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Parses one SSE stream from an OpenAI-compatible chat completion. */
async function readCompletion(
  res: Response,
  onToken?: (token: string) => void
): Promise<{
  content: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  promptTokens: number;
  completionTokens: number;
}> {
  const contentType = res.headers.get("content-type") ?? "";

  // Some gateways ignore stream=true and return one JSON body.
  if (contentType.includes("application/json")) {
    const json: any = await res.json();
    const msg = json.choices?.[0]?.message ?? {};
    const content = String(msg.content ?? "");
    if (content && onToken) onToken(content);
    const toolCalls = (msg.tool_calls ?? []).map((tc: any, i: number) => ({
      id: String(tc.id ?? `call_${i}`),
      name: String(tc.function?.name ?? ""),
      arguments: String(tc.function?.arguments ?? "{}"),
    }));
    return {
      content,
      toolCalls,
      promptTokens: Number(json.usage?.prompt_tokens ?? 0),
      completionTokens: Number(json.usage?.completion_tokens ?? 0),
    };
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error("Empty response body from LLM.");
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let promptTokens = 0;
  let completionTokens = 0;
  const acc = new Map<number, { id: string; name: string; arguments: string }>();

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let json: any;
    try {
      json = JSON.parse(payload);
    } catch {
      return;
    }
    if (json.usage) {
      promptTokens = Number(json.usage.prompt_tokens ?? promptTokens);
      completionTokens = Number(json.usage.completion_tokens ?? completionTokens);
    }
    const choice = json.choices?.[0];
    const delta = choice?.delta ?? choice?.message;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      onToken?.(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = Number(tc.index ?? 0);
        let entry = acc.get(idx);
        if (!entry) {
          entry = { id: "", name: "", arguments: "" };
          acc.set(idx, entry);
        }
        if (tc.id) entry.id = String(tc.id);
        if (tc.function?.name) entry.name += String(tc.function.name);
        if (tc.function?.arguments) entry.arguments += String(tc.function.arguments);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      handleLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) handleLine(buffer);

  const toolCalls = [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v], i) => ({ id: v.id || `call_${i}`, name: v.name, arguments: v.arguments || "{}" }));

  return { content, toolCalls, promptTokens, completionTokens };
}

export async function runLLMTurn(args: RunLLMTurnArgs): Promise<LLMTurnResult> {
  const { config } = args;
  const maxRounds = args.maxRounds ?? 6;
  const tokens = { prompt: 0, completion: 0, total: 0 };
  const outcomes: LLMToolOutcome[] = [];
  let previewed = false;

  const history = args.history.slice(-8);
  const messages: ChatMessage[] = [
    { role: "system", content: args.systemPrompt },
    ...history.map((h) => ({ role: h.role, content: h.content }) as ChatMessage),
    { role: "user", content: args.userMessage },
  ];
  const tools = toolJsonSchemasForLLM();
  // Defence in depth: only the tools actually offered to the model may run.
  // This keeps place_order (never offered) unreachable even if a model emits it.
  const allowedToolNames = new Set<string>(
    tools.map((t: any) => String(t?.function?.name ?? "")).filter(Boolean)
  );

  try {
    for (let round = 0; round < maxRounds; round++) {
      const res = await fetch(config.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          tools,
          tool_choice: "auto",
          temperature: 0.2,
          max_tokens: 900,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: args.signal,
      });

      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 300);
        let detail = body;
        try {
          const parsed = JSON.parse(body);
          detail = parsed?.error?.message ?? body;
        } catch {
          /* keep body */
        }
        return {
          text: "",
          toolCalls: outcomes,
          tokens: { ...tokens, total: tokens.prompt + tokens.completion },
          cost_usd: 0,
          error: `LLM request failed (${res.status}): ${detail}`,
          previewed,
        };
      }

      const completion = await readCompletion(res, args.onToken);
      tokens.prompt += completion.promptTokens || estimateTokens(JSON.stringify(messages));
      tokens.completion += completion.completionTokens || estimateTokens(completion.content);

      if (!completion.toolCalls.length) {
        const text = completion.content.trim();
        if (!text) {
          return {
            text: "",
            toolCalls: outcomes,
            tokens: { ...tokens, total: tokens.prompt + tokens.completion },
            cost_usd: costOf(config, tokens.prompt, tokens.completion),
            error: "LLM returned an empty reply.",
            previewed,
          };
        }
        return {
          text,
          toolCalls: outcomes,
          tokens: { ...tokens, total: tokens.prompt + tokens.completion },
          cost_usd: costOf(config, tokens.prompt, tokens.completion),
          previewed,
        };
      }

      messages.push({
        role: "assistant",
        content: completion.content || null,
        tool_calls: completion.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });

      for (const tc of completion.toolCalls) {
        let parsedArgs: Record<string, any> = {};
        try {
          const raw = JSON.parse(tc.arguments || "{}");
          parsedArgs = raw && typeof raw === "object" ? raw : {};
        } catch {
          parsedArgs = {};
        }
        if (!allowedToolNames.has(tc.name)) {
          const error = `Tool ${tc.name || "(unnamed)"} is not available to the planner.`;
          args.onToolBlocked?.(tc.name, parsedArgs, error);
          outcomes.push({ name: tc.name, arguments: parsedArgs, ok: false, error, ms: 0, summary: error });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify({ error }),
          });
          continue;
        }
        args.onToolStart?.(tc.name, parsedArgs);
        const started = Date.now();
        const outcome = args.runTool(tc.name, parsedArgs);
        const ms = Date.now() - started;
        if (outcome.ok) {
          if (tc.name === "preview_order") previewed = true;
          outcomes.push({
            name: tc.name,
            arguments: parsedArgs,
            ok: true,
            ms,
            summary: summarize(tc.name, parsedArgs, outcome.result),
          });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify(outcome.result).slice(0, MAX_TOOL_RESULT_CHARS),
          });
        } else {
          outcomes.push({
            name: tc.name,
            arguments: parsedArgs,
            ok: false,
            error: outcome.error,
            ms,
            summary: outcome.error,
          });
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify({ error: outcome.error }),
          });
        }
      }
    }

    // Ran out of rounds — ask the model for a short summary without tools.
    const finalRes = await fetch(config.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages: [
          ...messages,
          { role: "user", content: "Summarise where we are in 2 short sentences and ask the single next question." },
        ],
        temperature: 0.2,
        max_tokens: 300,
      }),
      signal: args.signal,
    });
    if (!finalRes.ok) {
      return {
        text: "",
        toolCalls: outcomes,
        tokens: { ...tokens, total: tokens.prompt + tokens.completion },
        cost_usd: costOf(config, tokens.prompt, tokens.completion),
        error: `LLM request failed (${finalRes.status}).`,
        previewed,
      };
    }
    const json: any = await finalRes.json();
    const text = String(json.choices?.[0]?.message?.content ?? "").trim();
    tokens.prompt += Number(json.usage?.prompt_tokens ?? 0);
    tokens.completion += Number(json.usage?.completion_tokens ?? 0);
    return {
      text,
      toolCalls: outcomes,
      tokens: { ...tokens, total: tokens.prompt + tokens.completion },
      cost_usd: costOf(config, tokens.prompt, tokens.completion),
      error: text ? undefined : "LLM returned an empty reply.",
      previewed,
    };
  } catch (err: any) {
    const message = err?.name === "AbortError" ? "The model took too long to respond." : `Could not reach the LLM (${err?.message ?? "network error"}).`;
    return {
      text: "",
      toolCalls: outcomes,
      tokens: { ...tokens, total: tokens.prompt + tokens.completion },
      cost_usd: costOf(config, tokens.prompt, tokens.completion),
      error: message,
      previewed,
    };
  }
}

function costOf(config: LLMConfig, prompt: number, completion: number): number {
  const usd = (prompt / 1_000_000) * config.priceInPerM + (completion / 1_000_000) * config.priceOutPerM;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

function summarize(name: string, args: any, result: any): string {
  try {
    switch (name) {
      case "search_restaurants":
        return `Searched ${[args.query, args.cuisine, args.restaurant].filter(Boolean).join(" · ") || "all"} — ${result.count} restaurant${result.count === 1 ? "" : "s"}`;
      case "get_menu":
        return `Opened menu · ${result.name} · ${result.dishes?.length ?? 0} dishes`;
      case "add_to_cart":
        return `Cart updated · total ₹${result.total}`;
      case "view_cart":
        return `Viewed cart · ${result.items?.length ?? 0} item(s) · ₹${result.total}`;
      case "preview_order":
        return `Previewed order · ₹${result.total} · ETA ${result.eta} min${result.high_value ? " · above ₹2,000" : ""}`;
      case "track_order":
        return `Tracked order · ${result.status}`;
      case "cancel_order":
        return `Cancelled order · ${result.order_id}`;
      default:
        return name;
    }
  } catch {
    return name;
  }
}
