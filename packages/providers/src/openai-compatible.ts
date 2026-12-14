import type { StreamChunk, StreamInput } from "@lavocode/schema"
import { sseLines } from "./sse.js"
import type { ProviderContext } from "./types.js"

function toMessages(input: StreamInput): unknown[] {
  const messages: unknown[] = [{ role: "system", content: input.system }]
  for (const message of input.messages) {
    if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type === "tool_result") {
          messages.push({ role: "tool", tool_call_id: part.id, content: part.content })
        }
      }
      continue
    }
    const text = message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("")
    const toolCalls = message.content
      .filter((part) => part.type === "tool_call")
      .map((part) =>
        part.type === "tool_call"
          ? { id: part.id, type: "function", function: { name: part.name, arguments: JSON.stringify(part.args) } }
          : null,
      )
      .filter(Boolean)
    const value: Record<string, unknown> = { role: message.role, content: text || null }
    if (toolCalls.length > 0) value.tool_calls = toolCalls
    messages.push(value)
  }
  return messages
}

export async function* openAICompatible(ctx: ProviderContext): AsyncGenerator<StreamChunk> {
  const headers: Record<string, string> = { "content-type": "application/json", ...ctx.headers }
  if (ctx.apiKey && !headers.authorization) headers.authorization = `Bearer ${ctx.apiKey}`
  const response = await fetch(`${ctx.baseURL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers,
    signal: ctx.signal,
    body: JSON.stringify({
      model: ctx.model,
      stream: true,
      messages: toMessages(ctx.input),
      tools: ctx.input.tools.map((tool) => ({ type: "function", function: tool })),
      ...(ctx.input.temperature === undefined ? {} : { temperature: ctx.input.temperature }),
      ...(ctx.input.maxTokens === undefined ? {} : { max_tokens: ctx.input.maxTokens }),
    }),
  })
  if (!response.ok) {
    const raw = (await response.text()).slice(0, 500)
    let parsedMessage = ""
    let errorType = ""
    try {
      const obj = JSON.parse(raw) as { error?: { message?: string; type?: string } | string; message?: string }
      if (typeof obj.error === "string") parsedMessage = obj.error
      else if (obj.error && typeof obj.error === "object") {
        parsedMessage = typeof obj.error.message === "string" ? obj.error.message : ""
        errorType = typeof obj.error.type === "string" ? obj.error.type : ""
      } else if (typeof obj.message === "string") parsedMessage = obj.message
    } catch {}

    if (ctx.provider === "lavocode") {
      yield {
        type: "error",
        message: `Lavocode gateway at ${ctx.baseURL} is unavailable or misconfigured (HTTP ${response.status}). Run /connect lavocode <url>. ${parsedMessage || raw}`,
      }
    } else if (response.status === 401 || response.status === 403) {
      yield {
        type: "error",
        message: `${ctx.provider} rejected the API key (HTTP ${response.status}). Run /connect ${ctx.provider} <api-key>.`,
      }
    } else if (response.status === 429) {
      const limit =
        /freeusage|free usage|usage limit|quota|rate.?limit/i.test(`${errorType} ${parsedMessage}`) ||
        /freeusage|free usage|usage limit|quota|rate.?limit/i.test(raw)
      if (limit) {
        yield {
          type: "error",
          message: `${ctx.provider} model "${ctx.model}" hit a usage/rate limit (HTTP 429). ${parsedMessage ? parsedMessage + " " : ""}Try /models to switch to another available model or /connect ${ctx.provider} with your own key.`,
        }
      } else {
        yield {
          type: "error",
          message: `${ctx.provider} rate limited the request (HTTP 429). ${parsedMessage || raw.slice(0, 200)} Try again shortly or switch models with /models.`,
        }
      }
    } else {
      yield { type: "error", message: `${ctx.provider} returned ${response.status}: ${parsedMessage || raw}` }
    }
    return
  }

  const toolArgs = new Map<number, string>()
  const toolMeta = new Map<number, { id: string; name: string }>()
  let usageEmitted = false
  for await (const line of sseLines(response, ctx.signal)) {
    if (line === "[DONE]") break
    let payload: {
      choices?: Array<{
        delta?: {
          content?: string
          reasoning_content?: string
          reasoning?: string
          tool_calls?: Array<{
            index: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        finish_reason?: string | null
      }>
      usage?: {
        prompt_tokens?: number
        completion_tokens?: number
        input_tokens?: number
        output_tokens?: number
      }
    }
    try {
      payload = JSON.parse(line)
    } catch {
      continue
    }
    if (!usageEmitted && payload.usage) {
      const inputTokens = payload.usage.prompt_tokens ?? payload.usage.input_tokens ?? 0
      const outputTokens = payload.usage.completion_tokens ?? payload.usage.output_tokens ?? 0
      if (inputTokens > 0 || outputTokens > 0) {
        usageEmitted = true
        yield { type: "usage", inputTokens, outputTokens }
      }
    }
    const choice = payload.choices?.[0]
    if (!choice) continue
    if (choice.delta?.content) yield { type: "text.delta", text: choice.delta.content }
    const reasoning = choice.delta?.reasoning_content ?? choice.delta?.reasoning
    if (reasoning) yield { type: "reasoning.delta", text: reasoning }
    for (const call of choice.delta?.tool_calls ?? []) {
      const index = call.index
      const meta = toolMeta.get(index) ?? { id: call.id ?? `call_${index}`, name: call.function?.name ?? "tool" }
      if (!toolMeta.has(index)) {
        toolMeta.set(index, meta)
        toolArgs.set(index, "")
        yield { type: "tool_call.start", id: meta.id, name: meta.name }
      }
      if (call.function?.arguments) {
        const delta = call.function.arguments
        toolArgs.set(index, (toolArgs.get(index) ?? "") + delta)
        yield { type: "tool_call.delta", id: meta.id, argsDelta: delta }
      }
    }
    if (choice.finish_reason) {
      for (const [index, meta] of toolMeta) {
        void index
        yield { type: "tool_call.end", id: meta.id }
      }
      yield {
        type: "finish",
        reason:
          choice.finish_reason === "tool_calls" ? "tool_calls" : choice.finish_reason === "length" ? "length" : "stop",
      }
    }
  }
}
