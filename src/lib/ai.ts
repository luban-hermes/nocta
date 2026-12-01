import "server-only";
import { getSettings } from "./settings";

/**
 * Minimal OpenAI-compatible Chat Completions client.
 * Works with OpenAI, DeepSeek, 通义千问 (DashScope compatible-mode), Moonshot, Ollama (/v1) ...
 */
export async function chat(messages: { role: "system" | "user" | "assistant"; content: string }[], opts: { json?: boolean; timeoutMs?: number; maxTokens?: number; config?: { aiBaseUrl: string; aiApiKey: string; aiModel: string } } = {}) {
  const saved = opts.config ? null : await getSettings();
  if (saved && !saved.aiEnabled) throw new Error("AI 未配置");
  const env = opts.config ?? saved!;
  if (!env.aiBaseUrl || !env.aiModel) throw new Error("请填写 Base URL 和模型");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 25000);
  const call = async (withFormat: boolean) => {
    const res = await fetch(`${env.aiBaseUrl}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        ...(env.aiApiKey ? { authorization: `Bearer ${env.aiApiKey}` } : {}),
      },
      body: JSON.stringify({
        model: env.aiModel,
        messages,
        temperature: 0.2,
        max_tokens: opts.maxTokens ?? 600,
        ...(withFormat ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    return res;
  };
  try {
    let res = await call(!!opts.json);
    // some providers reject response_format — retry once without it
    if (!res.ok && opts.json && (res.status === 400 || res.status === 422)) res = await call(false);
    if (!res.ok) throw new Error(`AI 接口返回 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content ?? "";
  } finally {
    clearTimeout(timer);
  }
}

/** ask for a JSON object; returns null on any failure so callers can fall back to rules */
export async function chatJSON<T = Record<string, unknown>>(system: string, user: string, maxTokens = 600): Promise<T | null> {
  if (!(await getSettings()).aiEnabled) return null;
  try {
    const out = await chat(
      [
        { role: "system", content: system + "\n只输出一个 JSON 对象，不要输出任何其他文字。" },
        { role: "user", content: user },
      ],
      { json: true, maxTokens },
    );
    const s = out;
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    return JSON.parse(s.slice(start, end + 1)) as T;
  } catch (e) {
    console.warn("[nocta] AI call failed, falling back to rules:", e instanceof Error ? e.message : e);
    return null;
  }
}

/* ---------------- tool calling (v0.5.0: the AI 助手 agent) ---------------- */

export type ChatMsg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export interface ToolDef { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }

const gt = globalThis as unknown as { __noctaNoTools?: Map<string, number> };
const noTools = () => (gt.__noctaNoTools ??= new Map());
const providerKey = (s: { aiBaseUrl: string; aiModel: string }) => `${s.aiBaseUrl}|${s.aiModel}`;

/** remembered for an hour: this provider / model rejected `tools`, so go straight to JSON mode */
export async function toolsUnsupported() {
  const s = await getSettings();
  const t = noTools().get(providerKey(s));
  return !!t && Date.now() - t < 3_600_000;
}

/**
 * one Chat Completions call with OpenAI-style function calling.
 * Returns { unsupported: true } when the provider refuses `tools` (HTTP 400/404/422 that mentions tools / functions,
 * or any 400/422 the same request without tools does not get) — the caller then switches to JSON mode.
 */
export async function chatTools(messages: ChatMsg[], tools: ToolDef[], opts: { timeoutMs?: number; maxTokens?: number } = {}): Promise<{ unsupported: true } | { unsupported: false; message: { content: string | null; tool_calls?: ToolCall[] } }> {
  const s = await getSettings();
  if (!s.aiEnabled) throw new Error("AI 未配置");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 45000);
  try {
    const res = await fetch(`${s.aiBaseUrl}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(s.aiApiKey ? { authorization: `Bearer ${s.aiApiKey}` } : {}) },
      body: JSON.stringify({ model: s.aiModel, messages, tools, tool_choice: "auto", temperature: 0.1, max_tokens: opts.maxTokens ?? 800 }),
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, 400);
      if ([400, 404, 422, 501].includes(res.status) && (/tool|function/i.test(text) || res.status !== 404)) {
        noTools().set(providerKey(s), Date.now());
        return { unsupported: true };
      }
      throw new Error(`AI 接口返回 ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[] };
    const m = data.choices?.[0]?.message ?? { content: "" };
    return { unsupported: false, message: { content: m.content ?? null, tool_calls: m.tool_calls?.length ? m.tool_calls : undefined } };
  } finally {
    clearTimeout(timer);
  }
}

/** plain chat for the JSON-mode agent (asks for a JSON object; falls back without response_format) */
export async function chatRaw(messages: { role: "system" | "user" | "assistant"; content: string }[], maxTokens = 800) {
  return chat(messages, { json: true, maxTokens, timeoutMs: 45000 });
}
