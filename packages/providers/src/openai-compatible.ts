import type { StreamChunk, StreamInput } from "@lavocode/schema"
import { fireflyUnavailableMessage } from "./firefly.js"
import { sseLines } from "./sse.js"
import type { ProviderContext } from "./types.js"

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])
const RETRY_DELAYS_MS = [200, 400]

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"))
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error("Aborted"))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

async function fetchCompletion(url: string, init: RequestInit, ctx: ProviderContext): Promise<Response> {
  const attempts = ctx.provider === "free" ? RETRY_DELAYS_MS.length + 1 : 1
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await fetch(url, init)
    if (attempt === attempts - 1 || !RETRYABLE_STATUS.has(response.status)) return response
    if (response.body) await response.body.cancel().catch(() => {})
    await delay(RETRY_DELAYS_MS[attempt] ?? 0, ctx.signal)
  }
  throw new Error("unreachable")
}

function jsonString(value: unknown): string {
  if (typeof value === "string") {
    try {
      JSON.parse(value)
      return value
    } catch {
      return JSON.stringify({ value })
    }
  }
  try {
    return JSON.stringify(value ?? {})
  } catch {
    return "{}"
  }
}

function asText(content: unknown): string {
  return typeof content === "string" ? content : ""
}

export function toMessages(input: StreamInput): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: input.system }]
  for (const message of input.messages) {
    if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool_result") continue
        const id = typeof part.id === "string" && part.id.trim() ? part.id : "tool_call"
        messages.push({ role: "tool", tool_call_id: id, content: asText(part.content) })
      }
      continue
    }

    const text = message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("")

    const toolCalls = message.content.flatMap((part) => {
      if (part.type !== "tool_call") return []
      const name = typeof part.name === "string" && part.name.trim() ? part.name : "tool"
      const id = typeof part.id === "string" && part.id.trim() ? part.id : `call_${name}`
      return [{ id, type: "function" as const, function: { name, arguments: jsonString(part.args) } }]
    })

    if (message.role === "assistant") {
      const value: Record<string, unknown> = {
        role: "assistant",
        content: text.length > 0 ? text : toolCalls.length > 0 ? "" : "",
      }
      if (toolCalls.length > 0) value.tool_calls = toolCalls
      // Skip completely empty assistant messages (no text, no tool calls).
      if (text.length === 0 && toolCalls.length === 0) continue
      messages.push(value)
      continue
    }

    if (message.role === "user") {
      if (!text.trim()) continue
      messages.push({ role: "user", content: text })
    }
  }
  return messages
}

function messageChars(message: Record<string, unknown>): number {
  let total = asText(message.content).length
  const toolCalls = message.tool_calls
  if (Array.isArray(toolCalls)) total += JSON.stringify(toolCalls).length
  if (typeof message.tool_call_id === "string") total += message.tool_call_id.length
  return total
}

export function trimMessagesForPayload(
  messages: Array<Record<string, unknown>>,
  aggressive = false,
): Array<Record<string, unknown>> {
  const maxChars = aggressive ? 24_000 : 80_000
  const keepTail = aggressive ? 8 : 20
  const maxToolResultChars = aggressive ? 600 : 2_000

  const system = messages[0]
  const rest = messages.slice(1).map((message) => {
    if (message.role !== "tool") return { ...message }
    const content = asText(message.content)
    if (content.length <= maxToolResultChars) return { ...message }
    return {
      ...message,
      content: `${content.slice(0, maxToolResultChars)}\n\n[tool result truncated for request size]`,
    }
  })

  const trimmed = system ? [system, ...rest] : rest
  let total = trimmed.reduce((sum, message) => sum + messageChars(message), 0)
  if (total <= maxChars && trimmed.length <= keepTail + 1) return trimmed

  const tail = trimmed.slice(Math.max(1, trimmed.length - keepTail))
  const dropped = Math.max(0, trimmed.length - 1 - tail.length)
  const summary = {
    role: "user",
    content: `[Earlier conversation compacted for provider request size. Dropped ${dropped} older messages; keep using the latest tool results and user request.]`,
  }
  const compacted = system ? [system, summary, ...tail] : [summary, ...tail]
  total = compacted.reduce((sum, message) => sum + messageChars(message), 0)
  while (compacted.length > 3 && total > maxChars) {
    const removed = compacted.splice(2, 1)[0]
    if (removed) total -= messageChars(removed)
  }
  return compacted
}

function payloadError(status: number, message: string): boolean {
  if (status !== 400) return false
  return /context|too large|too many|token|length|payload|request could not be completed|invalid/i.test(message)
}

export async function* openAICompatible(ctx: ProviderContext): AsyncGenerator<StreamChunk> {
  const headers: Record<string, string> = { "content-type": "application/json", ...ctx.headers }
  if (ctx.apiKey && !headers.authorization) headers.authorization = `Bearer ${ctx.apiKey}`

  const baseMessages = toMessages(ctx.input)
  const attempts = [trimMessagesForPayload(baseMessages, false), trimMessagesForPayload(baseMessages, true)]
  let response: Response | undefined
  let raw = ""
  let parsedMessage = ""
  let errorType = ""

  for (let index = 0; index < attempts.length; index++) {
    const messages = attempts[index]!
    response = await fetchCompletion(
      `${ctx.baseURL.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers,
        signal: ctx.signal,
        body: JSON.stringify({
          model: ctx.model,
          stream: true,
          messages,
          tools: ctx.input.tools.map((tool) => ({ type: "function", function: tool })),
          ...(ctx.input.temperature === undefined ? {} : { temperature: ctx.input.temperature }),
          ...(ctx.input.maxTokens === undefined ? {} : { max_tokens: ctx.input.maxTokens }),
        }),
      },
      ctx,
    )
    if (response.ok) break

    raw = (await response.text()).slice(0, 500)
    parsedMessage = ""
    errorType = ""
    try {
      const obj = JSON.parse(raw) as { error?: { message?: string; type?: string } | string; message?: string }
      if (typeof obj.error === "string") parsedMessage = obj.error
      else if (obj.error && typeof obj.error === "object") {
        parsedMessage = typeof obj.error.message === "string" ? obj.error.message : ""
        errorType = typeof obj.error.type === "string" ? obj.error.type : ""
      } else if (typeof obj.message === "string") parsedMessage = obj.message
    } catch {}

    const canRetry = index === 0 && payloadError(response.status, `${parsedMessage} ${raw}`)
    if (!canRetry) break
    if (response.body) await response.body.cancel().catch(() => {})
    response = undefined
  }

  if (!response || !response.ok) {
    const status = response?.status ?? 400
    if (ctx.firefly) {
      yield { type: "error", message: fireflyUnavailableMessage(`HTTP ${status}`) }
    } else if (ctx.provider === "lavocode") {
      yield {
        type: "error",
        message: `Lavocode gateway at ${ctx.baseURL} is unavailable or misconfigured (HTTP ${status}). Run /connect lavocode <url>. ${parsedMessage || raw}`,
      }
    } else if (status === 401 || status === 403) {
      yield {
        type: "error",
        message: `${ctx.provider} rejected the API key (HTTP ${status}). Run /connect ${ctx.provider} <api-key>.`,
      }
    } else if (status === 429) {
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
    } else if (ctx.provider === "free" && status >= 500) {
      yield {
        type: "error",
        message: `Built-in free model is temporarily unavailable (HTTP ${status}). Try /models to switch to another free model, or /connect openrouter <api-key>. ${parsedMessage || raw}`,
      }
    } else {
      yield { type: "error", message: `${ctx.provider} returned ${status}: ${parsedMessage || raw}` }
    }
    return
  }

  type ToolState = { id: string; name?: string; args: string; started: boolean; ended: boolean }
  const toolCalls = new Map<string, ToolState>()
  let syntheticIndex = 0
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
      // Some providers omit `index` or send the name/id in a later chunk. Key
      // by index when present and buffer the call until its name is known so
      // the runner never receives a call named "tool".
      const key = typeof call.index === "number" ? String(call.index) : (call.id ?? `auto_${syntheticIndex++}`)
      const state: ToolState = toolCalls.get(key) ?? {
        id: call.id ?? `call_${key}`,
        name: undefined,
        args: "",
        started: false,
        ended: false,
      }
      if (!toolCalls.has(key)) toolCalls.set(key, state)
      if (!state.started && call.id) state.id = call.id
      if (call.function?.name && !state.name) state.name = call.function.name
      if (call.function?.arguments) state.args += call.function.arguments
      if (state.name && !state.started) {
        state.started = true
        yield { type: "tool_call.start", id: state.id, name: state.name }
        if (state.args) yield { type: "tool_call.delta", id: state.id, argsDelta: state.args }
      } else if (state.started && call.function?.arguments) {
        yield { type: "tool_call.delta", id: state.id, argsDelta: call.function.arguments }
      }
    }
    if (choice.finish_reason) {
      for (const state of toolCalls.values()) {
        if (!state.started) {
          state.started = true
          yield { type: "tool_call.start", id: state.id, name: state.name ?? "tool" }
          if (state.args) yield { type: "tool_call.delta", id: state.id, argsDelta: state.args }
        }
        if (!state.ended) {
          state.ended = true
          yield { type: "tool_call.end", id: state.id }
        }
      }
      yield {
        type: "finish",
        reason:
          choice.finish_reason === "tool_calls" ? "tool_calls" : choice.finish_reason === "length" ? "length" : "stop",
      }
    }
  }
}
