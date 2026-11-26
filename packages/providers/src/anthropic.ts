import type { StreamChunk } from "@lavocode/schema"
import { sseLines } from "./sse.js"
import type { ProviderContext } from "./types.js"

export async function* anthropic(ctx: ProviderContext): AsyncGenerator<StreamChunk> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    ...(ctx.headers ?? {}),
  }
  if (ctx.apiKey && !headers["x-api-key"] && !headers.authorization) headers["x-api-key"] = ctx.apiKey
  const messages = ctx.input.messages.map((message) => {
    if (message.role === "tool") {
      return {
        role: "user",
        content: message.content.map((part) =>
          part.type === "tool_result"
            ? { type: "tool_result", tool_use_id: part.id, content: part.content, is_error: !part.ok }
            : { type: "text", text: "" },
        ),
      }
    }
    return {
      role: message.role,
      content: message.content.map((part) => {
        if (part.type === "text") return { type: "text", text: part.text }
        if (part.type === "tool_call") {
          return { type: "tool_use", id: part.id, name: part.name, input: part.args }
        }
        return { type: "text", text: "" }
      }),
    }
  })
  const response = await fetch(`${ctx.baseURL.replace(/\/$/, "")}/v1/messages`, {
    method: "POST",
    headers,
    signal: ctx.signal,
    body: JSON.stringify({
      model: ctx.model,
      stream: true,
      max_tokens: ctx.input.maxTokens ?? 8192,
      system: ctx.input.system,
      messages,
      tools: ctx.input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
    }),
  })
  if (!response.ok) {
    yield { type: "error", message: `Anthropic returned ${response.status}: ${await response.text()}` }
    return
  }
  const toolIds = new Map<number, string>()
  let lastToolId: string | undefined
  let inputTokens = 0
  let outputTokens = 0
  let usageEmitted = false
  for await (const line of sseLines(response, ctx.signal)) {
    let payload: {
      type: string
      index?: number
      content_block?: { type: string; id?: string; name?: string }
      delta?: { type: string; text?: string; partial_json?: string; stop_reason?: string }
      message?: { usage?: { input_tokens?: number } }
      usage?: { output_tokens?: number }
    }
    try {
      payload = JSON.parse(line)
    } catch {
      continue
    }
    if (payload.message?.usage?.input_tokens !== undefined) inputTokens = payload.message.usage.input_tokens
    if (payload.usage?.output_tokens !== undefined) outputTokens = payload.usage.output_tokens
    if (payload.type === "content_block_start" && payload.content_block?.type === "tool_use") {
      const id = payload.content_block.id ?? "tool"
      const index = payload.index ?? toolIds.size
      toolIds.set(index, id)
      lastToolId = id
      yield { type: "tool_call.start", id, name: payload.content_block.name ?? "tool" }
    }
    if (payload.delta?.type === "text_delta" && payload.delta.text) {
      yield { type: "text.delta", text: payload.delta.text }
    }
    if (payload.delta?.type === "input_json_delta" && payload.delta.partial_json) {
      const id = (payload.index === undefined ? undefined : toolIds.get(payload.index)) ?? lastToolId
      if (id) yield { type: "tool_call.delta", id, argsDelta: payload.delta.partial_json }
    }
    if (payload.type === "content_block_stop" && payload.index !== undefined) {
      const id = toolIds.get(payload.index)
      if (id) {
        toolIds.delete(payload.index)
        if (lastToolId === id) lastToolId = [...toolIds.values()].at(-1)
        yield { type: "tool_call.end", id }
      }
    }
    if (payload.type === "message_delta" && payload.delta?.stop_reason) {
      if (!usageEmitted && (inputTokens > 0 || outputTokens > 0)) {
        usageEmitted = true
        yield { type: "usage", inputTokens, outputTokens }
      }
      const reason = payload.delta.stop_reason
      yield {
        type: "finish",
        reason: reason === "tool_use" ? "tool_calls" : reason === "max_tokens" ? "length" : "stop",
      }
    }
  }
  if (!usageEmitted && (inputTokens > 0 || outputTokens > 0)) yield { type: "usage", inputTokens, outputTokens }
}
