import type { StreamChunk } from "@lavocode/schema"
import { sseLines } from "./sse.js"
import type { ProviderContext } from "./types.js"

export async function* gemini(ctx: ProviderContext): AsyncGenerator<StreamChunk> {
  const key = ctx.apiKey ? `?alt=sse&key=${encodeURIComponent(ctx.apiKey)}` : "?alt=sse"
  const toolNames = new Map<string, string>()
  for (const message of ctx.input.messages) {
    for (const part of message.content) {
      if (part.type === "tool_call") toolNames.set(part.id, part.name)
    }
  }
  const response = await fetch(
    `${ctx.baseURL.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(ctx.model)}:streamGenerateContent${key}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: ctx.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: ctx.input.system }] },
        contents: ctx.input.messages.map((message) => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: message.content.map((part) => {
            if (part.type === "text") return { text: part.text }
            if (part.type === "tool_call") {
              return { functionCall: { name: part.name, args: part.args } }
            }
            return {
              functionResponse: {
                name: toolNames.get(part.id) ?? "tool",
                response: { output: part.content },
              },
            }
          }),
        })),
        tools: ctx.input.tools.length
          ? [
              {
                functionDeclarations: ctx.input.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.parameters,
                })),
              },
            ]
          : undefined,
      }),
    },
  )
  if (!response.ok) {
    yield { type: "error", message: `Gemini returned ${response.status}: ${await response.text()}` }
    return
  }
  let counter = 0
  let usageEmitted = false
  for await (const line of sseLines(response, ctx.signal)) {
    let payload: {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args: Record<string, unknown> } }> }
        finishReason?: string
      }>
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
    }
    try {
      payload = JSON.parse(line)
    } catch {
      continue
    }
    for (const part of payload.candidates?.[0]?.content?.parts ?? []) {
      if (part.text) yield { type: "text.delta", text: part.text }
      if (part.functionCall) {
        const id = `gemini_call_${counter++}`
        const args = JSON.stringify(part.functionCall.args)
        yield { type: "tool_call.start", id, name: part.functionCall.name }
        if (args !== "{}") yield { type: "tool_call.delta", id, argsDelta: args }
        yield { type: "tool_call.end", id }
      }
    }
    const usage = payload.usageMetadata
    if (!usageEmitted && usage && ((usage.promptTokenCount ?? 0) > 0 || (usage.candidatesTokenCount ?? 0) > 0)) {
      usageEmitted = true
      yield {
        type: "usage",
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: usage.candidatesTokenCount ?? 0,
      }
    }
    const reason = payload.candidates?.[0]?.finishReason
    if (reason)
      yield { type: "finish", reason: reason === "STOP" ? "stop" : reason === "MAX_TOKENS" ? "length" : "tool_calls" }
  }
}
