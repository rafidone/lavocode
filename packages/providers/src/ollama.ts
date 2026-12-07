import type { StreamChunk } from "@lavocode/schema"
import type { ProviderContext } from "./types.js"

export async function* ollama(ctx: ProviderContext): AsyncGenerator<StreamChunk> {
  const messages: unknown[] = [{ role: "system", content: ctx.input.system }]
  for (const message of ctx.input.messages) {
    if (message.role === "tool") {
      const output = message.content
        .filter((part) => part.type === "tool_result")
        .map((part) => (part.type === "tool_result" ? part.content : ""))
        .join("\n")
      messages.push({ role: "tool", content: output })
      continue
    }
    const text = message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("")
    const toolCalls = message.content
      .filter((part) => part.type === "tool_call")
      .map((part) => (part.type === "tool_call" ? { function: { name: part.name, arguments: part.args } } : undefined))
      .filter((call) => call !== undefined)
    messages.push({ role: message.role, content: text, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) })
  }
  const response = await fetch(`${ctx.baseURL.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: ctx.signal,
    body: JSON.stringify({
      model: ctx.model,
      stream: true,
      messages,
      tools: ctx.input.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })),
    }),
  })
  if (!response.ok) {
    yield {
      type: "error",
      message: `Ollama at ${ctx.baseURL} returned ${response.status}. Start Ollama or run /connect ollama <base-url>.`,
    }
    return
  }
  if (!response.body) return
  const reader = response.body.getReader()
  const onAbort = () => void reader.cancel()
  ctx.signal?.addEventListener("abort", onAbort, { once: true })
  const decoder = new TextDecoder()
  let buffer = ""
  let sawToolCall = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (!line.trim()) continue
        let payload: {
          message?: {
            content?: string
            tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>
          }
          done?: boolean
          prompt_eval_count?: number
          eval_count?: number
        }
        try {
          payload = JSON.parse(line)
        } catch {
          continue
        }
        if (payload.message?.content) yield { type: "text.delta", text: payload.message.content }
        if ((payload.message?.tool_calls?.length ?? 0) > 0) sawToolCall = true
        for (const call of payload.message?.tool_calls ?? []) {
          const name = call.function?.name ?? "tool"
          // Date.now() alone collides when the model requests several calls in
          // one chunk. The runner keys tool calls by id, so each must be unique.
          const id = `ollama_${name}_${crypto.randomUUID()}`
          const args = JSON.stringify(call.function?.arguments ?? {})
          yield { type: "tool_call.start", id, name }
          if (args !== "{}") yield { type: "tool_call.delta", id, argsDelta: args }
          yield { type: "tool_call.end", id }
        }
        if (payload.done) {
          const inputTokens = payload.prompt_eval_count ?? 0
          const outputTokens = payload.eval_count ?? 0
          if (inputTokens > 0 || outputTokens > 0) {
            yield { type: "usage", inputTokens, outputTokens }
          }
          yield { type: "finish", reason: sawToolCall ? "tool_calls" : "stop" }
        }
      }
    }
  } finally {
    ctx.signal?.removeEventListener("abort", onAbort)
    reader.releaseLock()
  }
}
