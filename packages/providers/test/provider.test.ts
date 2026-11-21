import { describe, expect, test } from "bun:test"
import { defaultConfig, type StreamChunk, type StreamInput } from "@lavocode/schema"
import { anthropic } from "../src/anthropic.js"
import { gemini } from "../src/gemini.js"
import { ollama } from "../src/ollama.js"
import { parseModel, streamModel } from "../src/index.js"

describe("provider registry", () => {
  test("parses provider prefixes", () => {
    expect(parseModel("lavocode/free-default")).toEqual({ provider: "lavocode", model: "lavocode/free-default" })
    expect(parseModel("free-default")).toEqual({ provider: "lavocode", model: "free-default" })
    expect(parseModel("openrouter:qwen/qwen3-coder:free")).toEqual({
      provider: "openrouter",
      model: "qwen/qwen3-coder:free",
    })
  })

  test("normalizes OpenAI-compatible SSE streams", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        const body =
          `data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n` +
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"{\\"path\\":"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n` +
          `data: [DONE]\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      const config = { ...defaultConfig(), gatewayURL: server.url.toString().replace(/\/$/, "") }
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "lavocode/free-default",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        config,
      )) {
        chunks.push(chunk)
      }
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "Hello")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "tool_call.start" && chunk.name === "read")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "tool_call.delta" && chunk.argsDelta.includes("a.ts"))).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "tool_calls")).toBe(true)
    } finally {
      server.stop(true)
    }
  })

  test("keeps Anthropic tool-call ids and block stops aligned", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        const body =
          `data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_42","name":"read"}}\n\n` +
          `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n` +
          `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"a.ts\\"}"}}\n\n` +
          `data: {"type":"content_block_stop","index":0}\n\n` +
          `data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of anthropic({
        model: "claude-test",
        input: { modelId: "anthropic:claude-test", system: "", messages: [], tools: [] },
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        chunks.push(chunk)
      }
      expect(chunks).toContainEqual({ type: "tool_call.start", id: "call_42", name: "read" })
      expect(chunks.some((chunk) => chunk.type === "tool_call.delta" && chunk.id === "call_42")).toBe(true)
      expect(chunks).toContainEqual({ type: "tool_call.end", id: "call_42" })
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "tool_calls")).toBe(true)
    } finally {
      server.stop(true)
    }
  })

  test("uses the original function name for Gemini tool responses", async () => {
    type GeminiBody = { contents?: Array<{ parts?: Array<{ functionResponse?: { name?: string } }> }> }
    let body: GeminiBody = {}
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        body = (await request.json()) as GeminiBody
        return new Response(`data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        })
      },
    })
    try {
      const input: StreamInput = {
        modelId: "gemini:test",
        system: "",
        messages: [
          { role: "assistant", content: [{ type: "tool_call", id: "call_1", name: "read", args: { path: "a.ts" } }] },
          { role: "tool", content: [{ type: "tool_result", id: "call_1", content: "file", ok: true }] },
        ],
        tools: [],
      }
      for await (const _chunk of gemini({
        model: "test",
        input,
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        // Drain the stream so the request body is available.
      }
      expect(body.contents?.[1]?.parts?.[0]?.functionResponse?.name).toBe("read")
    } finally {
      server.stop(true)
    }
  })

  test("sends Ollama tool calls and results as structured messages", async () => {
    type OllamaBody = {
      messages?: Array<{ role?: string; tool_calls?: Array<{ function?: { name?: string } }> }>
    }
    let body: OllamaBody = {}
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        body = (await request.json()) as OllamaBody
        return new Response(`${JSON.stringify({ message: { content: "ok" }, done: true })}\n`)
      },
    })
    try {
      const input: StreamInput = {
        modelId: "ollama:test",
        system: "system",
        messages: [
          { role: "user", content: [{ type: "text", text: "read a.ts" }] },
          { role: "assistant", content: [{ type: "tool_call", id: "call_1", name: "read", args: { path: "a.ts" } }] },
          { role: "tool", content: [{ type: "tool_result", id: "call_1", content: "file", ok: true }] },
        ],
        tools: [],
      }
      for await (const _chunk of ollama({
        model: "test",
        input,
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        // Drain the stream so the request body is available.
      }
      expect(body.messages?.[2]?.tool_calls?.[0]?.function?.name).toBe("read")
      expect(body.messages?.[3]?.role).toBe("tool")
    } finally {
      server.stop(true)
    }
  })
})
