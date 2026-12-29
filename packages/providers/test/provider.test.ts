import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { defaultConfig, displayModelName, type StreamChunk, type StreamInput } from "@lavocode/schema"
import { streamTimeoutMs } from "../src/abort.js"
import { anthropic } from "../src/anthropic.js"
import { gemini } from "../src/gemini.js"
import { ollama } from "../src/ollama.js"
import {
  checkConnection,
  clearModelCache,
  fireflyEndpoint,
  fireflySetupError,
  listModels,
  listReadyModels,
  normalizeFireflyBaseURL,
  parseModel,
  streamModel,
  unavailableReason,
} from "../src/index.js"
import { openAICompatible, toMessages, trimMessagesForPayload } from "../src/openai-compatible.js"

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

  test("flushes a trailing SSE frame without a blank line", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(`data: {"choices":[{"delta":{"content":"tail"}}]}`, {
          headers: { "content-type": "text/event-stream" },
        })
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
      expect(chunks).toContainEqual({ type: "text.delta", text: "tail" })
    } finally {
      server.stop(true)
    }
  })

  test("assigns unique ids to multiple Ollama tool calls in one chunk", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(
          `${JSON.stringify({
            message: {
              tool_calls: [
                { function: { name: "read", arguments: { path: "a.ts" } } },
                { function: { name: "read", arguments: { path: "b.ts" } } },
              ],
            },
            done: true,
          })}\n`,
        )
      },
    })
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of ollama({
        provider: "ollama",
        model: "test",
        input: { modelId: "ollama:test", system: "", messages: [], tools: [] },
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        chunks.push(chunk)
      }
      const ids = chunks.flatMap((chunk) => (chunk.type === "tool_call.start" ? [chunk.id] : []))
      expect(ids).toHaveLength(2)
      expect(new Set(ids).size).toBe(2)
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

  test("emits Ollama tool_calls finish reason only when tools were called", async () => {
    const collect = async (body: string): Promise<StreamChunk[]> => {
      const server = Bun.serve({
        port: 0,
        fetch() {
          return new Response(body)
        },
      })
      try {
        const chunks: StreamChunk[] = []
        for await (const chunk of ollama({
          provider: "ollama",
          model: "test",
          input: { modelId: "ollama:test", system: "", messages: [], tools: [] },
          config: defaultConfig(),
          baseURL: server.url.toString().replace(/\/$/, ""),
        })) {
          chunks.push(chunk)
        }
        return chunks
      } finally {
        server.stop(true)
      }
    }

    const toolCall = JSON.stringify({
      message: { tool_calls: [{ function: { name: "read", arguments: { path: "a.ts" } } }] },
      done: false,
    })
    const done = JSON.stringify({ message: { content: "" }, done: true })
    const toolChunks = await collect(`${toolCall}\n${done}\n`)
    expect(toolChunks.some((chunk) => chunk.type === "tool_call.start")).toBe(true)
    expect(toolChunks).toContainEqual({ type: "finish", reason: "tool_calls" })

    const textChunks = await collect(`${JSON.stringify({ message: { content: "ok" }, done: true })}\n`)
    expect(textChunks).toContainEqual({ type: "finish", reason: "stop" })
  })

  test("emits Anthropic token usage chunks", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        const body =
          `data: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}\n\n` +
          `data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n` +
          `data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of anthropic({
        provider: "anthropic",
        model: "claude-test",
        input: { modelId: "anthropic:claude-test", system: "", messages: [], tools: [] },
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        chunks.push(chunk)
      }
      expect(chunks).toContainEqual({ type: "usage", inputTokens: 12, outputTokens: 7 })
      expect(chunks.filter((chunk) => chunk.type === "usage")).toHaveLength(1)
      expect(chunks).toContainEqual({ type: "finish", reason: "stop" })
    } finally {
      server.stop(true)
    }
  })

  test("lists only installed, tool-capable Ollama models and rejects stale model ids", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname
        if (pathname === "/api/tags") {
          return Response.json({ models: [{ name: "qwen2.5-coder:32b", details: { context_length: 32768 } }] })
        }
        if (pathname === "/api/show") {
          await request.json()
          return Response.json({ capabilities: ["completion", "tools"] })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const config = defaultConfig()
      config.providers.ollama = { enabled: true, baseURL: server.url.toString().replace(/\/$/, "") }
      const models = await listModels(config)
      expect(models.filter((model) => model.provider === "ollama").map((model) => model.id)).toEqual([
        "ollama:qwen2.5-coder:32b",
      ])
      expect(models.some((model) => model.id === "ollama:local-coder:latest")).toBe(false)
      expect(await unavailableReason("ollama:qwen2.5-coder:32b", config)).toBeUndefined()
      expect(await unavailableReason("ollama:qwen2.5-coder:1.5b", config)).toContain("not in the curated catalog")
    } finally {
      server.stop(true)
    }
  })

  test("marks an unreachable Lavocode gateway unavailable instead of hiding it", async () => {
    const config = defaultConfig()
    config.gatewayURL = "http://127.0.0.1:1"
    const models = await listModels(config)
    const gateway = models.find((model) => model.id === "lavocode/free-default")
    expect(gateway?.status).toBe("unavailable")
    expect(await unavailableReason("lavocode/free-default", config)).toContain("unreachable")
  })

  test("advertises curated keyless-free models first alongside OpenRouter and keyed providers", async () => {
    const models = await listModels(defaultConfig())
    expect(models[0]?.id).toBe("lavocode:firefly")
    expect(models[0]).toMatchObject({
      provider: "lavocode",
      name: "Firefly",
      official: true,
      capabilities: ["coding", "bilingual-bangla-english"],
    })
    expect(models.slice(1, 4).map((model) => model.id)).toEqual([
      "free:vireonix-auto",
      "free:flm-auto",
      "free:apiaifree",
    ])
    const free = models.filter((model) => model.provider === "free")
    expect(free.map((model) => model.id)).toEqual(["free:vireonix-auto", "free:flm-auto", "free:apiaifree"])
    expect(free.map((model) => model.name)).toEqual(["Vireonix Auto (Free)", "FLM Auto (Free)", "Apiaifree (Free)"])
    expect(free.every((model) => !/no key/i.test(model.name))).toBe(true)
    expect(models.some((model) => model.provider === ("opencode" as any))).toBe(false)
    expect(models.some((model) => model.id.startsWith("opencode:"))).toBe(false)
    expect(models.some((model) => model.id === "openrouter:nvidia/nemotron-3.5-lightning:free")).toBe(true)
    expect(models.some((model) => model.id === "openrouter:google/gemma-4-31b-it:free")).toBe(true)
    expect(models.length).toBeLessThan(30)
    expect(models.some((model) => model.id === "openrouter:google/gemini-2.0-flash-001")).toBe(false)
  })

  test("built-in free models are ready with no API key configured", async () => {
    const config = defaultConfig()
    const models = await listModels(config)
    const free = models.filter((model) => model.provider === "free")
    expect(free.length).toBeGreaterThanOrEqual(3)
    expect(free.every((model) => model.status === "ready")).toBe(true)
    expect(free.every((model) => /no api key required/i.test(model.statusMessage ?? ""))).toBe(true)
    for (const model of free) expect(await unavailableReason(model.id, config)).toBeUndefined()
    expect(await unavailableReason("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", config)).toContain(
      "No API key configured",
    )
  })

  test("legacy opencode sessions/config model ids are not selectable curated models", async () => {
    const config = defaultConfig()
    expect(config.defaultModel).toBe("free:vireonix-auto")
    expect(await unavailableReason("opencode:big-pickle", config)).toContain("Unknown provider")
  })

  test("sanitizes OpenAI-compatible messages for tool-call history", () => {
    const messages = toMessages({
      modelId: "free:vireonix-auto",
      system: "sys",
      messages: [
        { role: "user", content: [{ type: "text", text: "build it" }] },
        {
          role: "assistant",
          content: [
            { type: "text", text: "working" },
            { type: "tool_call", id: "call_1", name: "write", args: { path: "a.ts", content: "x" } },
          ],
        },
        { role: "tool", content: [{ type: "tool_result", id: "call_1", content: "ok", ok: true }] },
        { role: "assistant", content: [{ type: "text", text: "" }] },
        { role: "user", content: [{ type: "text", text: "   " }] },
      ],
      tools: [],
    })

    expect(messages[0]).toEqual({ role: "system", content: "sys" })
    expect(messages[1]).toEqual({ role: "user", content: "build it" })
    expect(messages[2]).toEqual({
      role: "assistant",
      content: "working",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "write", arguments: '{"path":"a.ts","content":"x"}' } },
      ],
    })
    expect(messages[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "ok" })
    // empty assistant/user messages are dropped
    expect(messages).toHaveLength(4)
    expect(JSON.stringify(messages)).not.toContain("metadata")
  })

  test("trims oversized payload history and keeps recent tool context", () => {
    const messages: Array<Record<string, unknown>> = [{ role: "system", content: "sys" }]
    for (let i = 0; i < 40; i++) {
      messages.push({
        role: "assistant",
        content: "",
        tool_calls: [{ id: `c${i}`, type: "function", function: { name: "bash", arguments: '{"command":"echo hi"}' } }],
      })
      messages.push({ role: "tool", tool_call_id: `c${i}`, content: `result-${i} ${"x".repeat(5000)}` })
    }
    const trimmed = trimMessagesForPayload(messages, true)
    expect(trimmed[0]).toEqual({ role: "system", content: "sys" })
    expect(
      trimmed.some((m) => typeof m.content === "string" && m.content.includes("Earlier conversation compacted")),
    ).toBe(true)
    // aggressive trim keeps tail and truncates tool results
    const toolMessages = trimmed.filter((m) => m.role === "tool")
    expect(toolMessages.length).toBeLessThan(20)
    expect(toolMessages.every((m) => String(m.content).length < 2000)).toBe(true)
    const total = JSON.stringify(trimmed).length
    expect(total).toBeLessThan(30_000)
  })

  test("retries free OpenAI-compatible request on payload 400 with trimmed history", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>
        bodies.push(body)
        if (bodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: "The request could not be completed" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"ok"}}]}\n\n` +
            `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
            `data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    try {
      const bigMessages: StreamInput["messages"] = []
      for (let i = 0; i < 30; i++) {
        bigMessages.push({
          role: "assistant",
          content: [{ type: "tool_call", id: `call_${i}`, name: "bash", args: { command: "echo hi" } }],
        })
        bigMessages.push({
          role: "tool",
          content: [{ type: "tool_result", id: `call_${i}`, content: `out-${i} ${"y".repeat(4000)}`, ok: true }],
        })
      }
      const chunks: StreamChunk[] = []
      for await (const chunk of openAICompatible({
        provider: "free",
        model: "vireonix-auto",
        baseURL: server.url.toString().replace(/\/$/, "") + "/v1",
        input: {
          modelId: "free:vireonix-auto",
          system: "sys",
          messages: [{ role: "user", content: [{ type: "text", text: "go" }] }, ...bigMessages],
          tools: [{ name: "bash", description: "bash", parameters: { type: "object", properties: {} } }],
        },
        config: defaultConfig(),
      })) {
        chunks.push(chunk)
      }
      expect(bodies).toHaveLength(2)
      const firstLen = JSON.stringify(bodies[0]?.messages).length
      const secondLen = JSON.stringify(bodies[1]?.messages).length
      expect(secondLen).toBeLessThan(firstLen)
      const firstToolCalls = JSON.stringify(bodies[0]?.messages)
      expect(firstToolCalls).toContain('"arguments":"{\\"command\\":\\"echo hi\\"}"')
      expect(chunks.some((c) => c.type === "text.delta" && c.text === "ok")).toBe(true)
      expect(chunks.some((c) => c.type === "error")).toBe(false)
      expect(chunks.some((c) => c.type === "finish")).toBe(true)
    } finally {
      server.stop(true)
    }
  })

  test("verifies connection details before accepting them", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        return new URL(request.url).pathname === "/v1/models"
          ? Response.json({ data: [{ id: "verified-model" }] })
          : new Response("not found", { status: 404 })
      },
    })
    try {
      const config = defaultConfig()
      const baseURL = server.url.toString().replace(/\/$/, "")
      const ok = await checkConnection(config, { provider: "lavocode", baseURL })
      expect(ok.ok).toBe(true)
      expect(ok.models.some((model) => model.id === "lavocode/free-default" && model.status === "ready")).toBe(true)
      const bad = await checkConnection(config, { provider: "lavocode", baseURL: "http://127.0.0.1:1" })
      expect(bad.ok).toBe(false)
      expect(bad.message).toContain("unreachable")
    } finally {
      server.stop(true)
    }
  })

  test("uses a 15 minute idle deadline for model streams by default", () => {
    const previousTimeout = process.env.LAVOCODE_STREAM_TIMEOUT_MS
    delete process.env.LAVOCODE_STREAM_TIMEOUT_MS
    try {
      expect(streamTimeoutMs()).toBe(900_000)
    } finally {
      if (previousTimeout !== undefined) process.env.LAVOCODE_STREAM_TIMEOUT_MS = previousTimeout
    }
  })

  test("emits a clear error when a provider stops responding", async () => {
    const previousTimeout = process.env.LAVOCODE_STREAM_TIMEOUT_MS
    process.env.LAVOCODE_STREAM_TIMEOUT_MS = "1000"
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Promise<Response>(() => {})
      },
    })
    try {
      const config = defaultConfig()
      config.gatewayURL = server.url.toString().replace(/\/$/, "")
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
      expect(chunks.some((chunk) => chunk.type === "error" && chunk.message.includes("stopped responding"))).toBe(true)
    } finally {
      server.stop(true)
      if (previousTimeout === undefined) delete process.env.LAVOCODE_STREAM_TIMEOUT_MS
      else process.env.LAVOCODE_STREAM_TIMEOUT_MS = previousTimeout
    }
  })

  test("emits Gemini token usage chunks", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        const body =
          `data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n` +
          `data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":4}}\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of gemini({
        provider: "gemini",
        model: "test",
        input: { modelId: "gemini:test", system: "", messages: [], tools: [] },
        config: defaultConfig(),
        baseURL: server.url.toString().replace(/\/$/, ""),
      })) {
        chunks.push(chunk)
      }
      expect(chunks).toContainEqual({ type: "usage", inputTokens: 9, outputTokens: 4 })
      expect(chunks.filter((chunk) => chunk.type === "usage")).toHaveLength(1)
      expect(chunks).toContainEqual({ type: "finish", reason: "stop" })
    } finally {
      server.stop(true)
    }
  })

  test("surfaces 429 free-usage limit as a clean actionable error", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "FreeUsageLimitError",
              message: "Free usage limit reached for this model.",
            },
          }),
          { status: 429, headers: { "content-type": "application/json" } },
        )
      },
    })
    try {
      const config = {
        ...defaultConfig(),
        defaultModel: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
        providers: {
          ...defaultConfig().providers,
          openrouter: { enabled: true, apiKey: "test-key", baseURL: server.url.toString().replace(/\/$/, "") + "/v1" },
        },
      }
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        config,
      )) {
        chunks.push(chunk)
      }
      const err = chunks.find((c): c is Extract<StreamChunk, { type: "error" }> => c.type === "error")
      expect(err?.message).toContain("usage/rate limit")
      expect(err?.message).toContain("nvidia/nemotron-3-ultra-550b-a55b:free")
      expect(err?.message).toContain("/models")
      expect(err?.message).not.toContain('{"type":"error"')
      expect(err?.message).not.toContain("opencode")
    } finally {
      server.stop(true)
    }
  })

  test("streams a built-in keyless free model without an API key", async () => {
    const originalFetch = globalThis.fetch
    let authorization: string | undefined = "unset"
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
      if (url.includes("vireonix.ai/v1/chat/completions")) {
        authorization = (init?.headers as Record<string, string> | undefined)?.authorization
        const body =
          `data: {"choices":[{"delta":{"content":"free works"}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n` +
          `data: [DONE]\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return originalFetch(input, init)
    }) as typeof fetch
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "free:vireonix-auto",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "free works")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "stop")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
      expect(authorization).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("retries transient free endpoint failures before succeeding", async () => {
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
      if (url.includes("vireonix.ai/v1/chat/completions")) {
        calls++
        if (calls === 1) return new Response("temporary", { status: 503 })
        const body =
          `data: {"choices":[{"delta":{"content":"recovered"}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
          `data: [DONE]\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return originalFetch(input, init)
    }) as typeof fetch
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "free:vireonix-auto",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(calls).toBe(2)
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "recovered")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("waits for a late tool name and keeps split arguments intact", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
      if (url.includes("vireonix.ai/v1/chat/completions")) {
        const body =
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"late_1","function":{"arguments":"{\\"path\\":"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"read","arguments":"\\"a.txt\\"}"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n` +
          `data: [DONE]\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return originalFetch(input, init)
    }) as typeof fetch
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "free:vireonix-auto",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "read a.txt" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      const starts = chunks.filter((chunk) => chunk.type === "tool_call.start")
      const ends = chunks.filter((chunk) => chunk.type === "tool_call.end")
      const args = chunks
        .filter((chunk) => chunk.type === "tool_call.delta")
        .map((chunk) => (chunk.type === "tool_call.delta" ? chunk.argsDelta : ""))
        .join("")
      expect(starts).toEqual([{ type: "tool_call.start", id: "late_1", name: "read" }])
      expect(ends).toEqual([{ type: "tool_call.end", id: "late_1" }])
      expect(args).toBe('{"path":"a.txt"}')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("keeps tool calls correlated when providers omit the index", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
      if (url.includes("vireonix.ai/v1/chat/completions")) {
        const body =
          `data: {"choices":[{"delta":{"tool_calls":[{"id":"no_index","function":{"name":"read","arguments":"{\\"path\\":"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{"tool_calls":[{"id":"no_index","function":{"arguments":"\\"a.txt\\"}"}}]}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n` +
          `data: [DONE]\n\n`
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return originalFetch(input, init)
    }) as typeof fetch
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "free:vireonix-auto",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "read a.txt" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      const args = chunks
        .filter((chunk) => chunk.type === "tool_call.delta")
        .map((chunk) => (chunk.type === "tool_call.delta" ? chunk.argsDelta : ""))
        .join("")
      expect(chunks.filter((chunk) => chunk.type === "tool_call.start")).toHaveLength(1)
      expect(args).toBe('{"path":"a.txt"}')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("streams OpenRouter free model through OpenAI-compatible provider", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/v1/models")
          return Response.json({ data: [{ id: "nvidia/nemotron-3-ultra-550b-a55b:free" }] })
        if (url.pathname === "/v1/chat/completions") {
          const body =
            `data: {"choices":[{"delta":{"content":"hello from openrouter"}}]}\n\n` +
            `data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n` +
            `data: [DONE]\n\n`
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const config = {
        ...defaultConfig(),
        defaultModel: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
        providers: {
          ...defaultConfig().providers,
          openrouter: { enabled: true, apiKey: "test-key", baseURL: server.url.toString().replace(/\/$/, "") + "/v1" },
        },
      }

      const models = await listReadyModels(config)
      expect(models.some((model) => model.id === "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free")).toBe(true)

      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        config,
      )) {
        chunks.push(chunk)
      }
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "hello from openrouter")).toBe(true)
      expect(
        chunks.some((chunk) => chunk.type === "usage" && chunk.inputTokens === 3 && chunk.outputTokens === 4),
      ).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "stop")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
    } finally {
      server.stop(true)
    }
  })
})

describe("Firefly official model", () => {
  const envKeys = [
    "LAVOCODE_FIREFLY_URL",
    "LAVOCODE_FIREFLY_MODEL",
    "LAVOCODE_FIREFLY_TIMEOUT_MS",
    "LAVOCODE_FIREFLY_API_KEY",
  ] as const
  let saved: Record<string, string | undefined> = {}

  const clearEnv = () => {
    for (const key of envKeys) delete process.env[key]
  }

  const input = (modelId = "lavocode:firefly"): StreamInput => ({
    modelId,
    system: "system",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
  })

  const chunksFor = async (modelId: string, config = defaultConfig()): Promise<StreamChunk[]> => {
    const chunks: StreamChunk[] = []
    for await (const chunk of streamModel(input(modelId), config)) chunks.push(chunk)
    return chunks
  }

  const friendlyMessageAssertions = (message: string) => {
    expect(message).toContain("Firefly Lavocode")
    expect(message).toMatch(/LAVOCODE_FIREFLY_URL/)
    expect(message).toContain("/connect lavocode <")
    expect(message).toContain("docs/firefly.md")
    expect(message).toMatch(/Plan mode/i)
    expect(message).toMatch(/\/models/)
  }

  // Bun runs tests in a file sequentially; clearing env before/after each test
  // keeps Firefly readiness deterministic without affecting other suites.
  beforeEach(() => {
    saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    clearEnv()
  })

  afterEach(() => {
    clearEnv()
    for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value
    clearModelCache()
  })

  test("is first in the catalog with official Lavocode branding and coding + bilingual capabilities", async () => {
    const catalog = await listModels(defaultConfig())
    const firefly = catalog[0]!
    expect(firefly).toMatchObject({
      id: "lavocode:firefly",
      provider: "lavocode",
      name: "Firefly",
      official: true,
      status: "unconfigured",
      capabilities: ["coding", "bilingual-bangla-english"],
    })
    expect(displayModelName(firefly)).toBe("Firefly Lavocode")
    expect(displayModelName(firefly)).not.toContain("Free")
    expect(catalog.filter((model) => model.provider === "free").map((model) => model.id)).toEqual([
      "free:vireonix-auto",
      "free:flm-auto",
      "free:apiaifree",
    ])
  })

  test("fails gracefully with an actionable message when the endpoint is not configured", async () => {
    const config = defaultConfig()
    const models = await listModels(config)
    const firefly = models.find((model) => model.id === "lavocode:firefly")!
    expect(firefly.status).toBe("unconfigured")
    friendlyMessageAssertions(firefly.statusMessage ?? "")

    const reason = await unavailableReason("lavocode:firefly", config)
    expect(reason).toBe(firefly.statusMessage)
    friendlyMessageAssertions(reason ?? "")
    friendlyMessageAssertions((await unavailableReason("firefly", config)) ?? "")

    const chunks = await chunksFor("lavocode:firefly", config)
    const error = chunks.find((chunk): chunk is Extract<StreamChunk, { type: "error" }> => chunk.type === "error")
    expect(error).toBeDefined()
    friendlyMessageAssertions(error?.message ?? "")
    expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "error")).toBe(false)
  })

  test("streams OpenAI-compatible chat completions from a configured hosted endpoint", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        const body =
          `data: {"choices":[{"delta":{"content":"নমস্কার from Firefly"}}]}\n\n` +
          `data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":5}}\n\n` +
          `data: [DONE]\n\n`
        if (url.pathname === "/v1/chat/completions") {
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        return Response.json({ data: [{ id: "firefly-hosted" }] })
      },
    })
    try {
      process.env.LAVOCODE_FIREFLY_URL = `${server.url}/v1/chat/completions`
      process.env.LAVOCODE_FIREFLY_MODEL = "org/firefly-hosted"
      process.env.LAVOCODE_FIREFLY_TIMEOUT_MS = "10000"
      const config = defaultConfig()
      const models = await listModels(config)
      const firefly = models.find((model) => model.id === "lavocode:firefly")!
      expect(firefly.status).toBe("ready")
      expect(await unavailableReason("lavocode:firefly", config)).toBeUndefined()

      const chunks = await chunksFor("lavocode:firefly", config)
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text.includes("নমস্কার"))).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "stop")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
    } finally {
      server.stop(true)
    }
  })

  test("sends the configured model and optional auth to a hosted endpoint", async () => {
    const seen: Array<{ path: string; model: unknown; auth: string | undefined }> = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        const auth = request.headers.get("authorization") ?? undefined
        if (url.pathname === "/v1/chat/completions") {
          const body = (await request.json()) as { model?: unknown }
          seen.push({ path: url.pathname, model: body.model, auth })
          return new Response(
            `data: {"choices":[{"delta":{"content":"ok"}}]}\n\n` +
              `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        }
        return Response.json({ data: [] })
      },
    })
    try {
      process.env.LAVOCODE_FIREFLY_URL = `${server.url}`
      process.env.LAVOCODE_FIREFLY_MODEL = "org/firefly-qwen"
      process.env.LAVOCODE_FIREFLY_API_KEY = "hosted-token"
      const chunks = await chunksFor("lavocode:firefly")
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "ok")).toBe(true)
      expect(seen).toEqual([{ path: "/v1/chat/completions", model: "org/firefly-qwen", auth: "Bearer hosted-token" }])
      expect(normalizeFireflyBaseURL(`${server.url}/v1/chat/completions`)).toBe(`${server.url}/v1`)
    } finally {
      server.stop(true)
    }
  })

  test("fails gracefully on an unreachable or erroring endpoint without leaking URLs", async () => {
    process.env.LAVOCODE_FIREFLY_URL = "http://127.0.0.1:1/v1?token=secret-value"
    const config = defaultConfig()
    const firefly = (await listModels(config)).find((model) => model.id === "lavocode:firefly")!
    expect(firefly.status).toBe("unavailable")
    friendlyMessageAssertions(firefly.statusMessage ?? "")
    expect(firefly.statusMessage).not.toContain("secret-value")

    const reason = await unavailableReason("lavocode:firefly", config)
    friendlyMessageAssertions(reason ?? "")
    expect(reason).not.toContain("secret-value")

    const chunks = await chunksFor("lavocode:firefly", config)
    const error = chunks.find((chunk): chunk is Extract<StreamChunk, { type: "error" }> => chunk.type === "error")
    expect(error).toBeDefined()
    friendlyMessageAssertions(error?.message ?? "")
    expect(error?.message).not.toContain("secret-value")
  })

  test("refresh readiness when the endpoint environment changes", async () => {
    const config = defaultConfig()
    expect((await listModels(config)).find((model) => model.id === "lavocode:firefly")?.status).toBe("unconfigured")
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ data: [] })
      },
    })
    try {
      process.env.LAVOCODE_FIREFLY_URL = `${server.url}/v1`
      expect((await listModels(config)).find((model) => model.id === "lavocode:firefly")?.status).toBe("ready")
      delete process.env.LAVOCODE_FIREFLY_URL
      expect((await listModels(config)).find((model) => model.id === "lavocode:firefly")?.status).toBe("unconfigured")
    } finally {
      server.stop(true)
    }
  })

  test("validates endpoint URLs and distinguishes invalid config from not configured", async () => {
    const config = defaultConfig()
    expect(normalizeFireflyBaseURL("https://host.example/v1")).toBe("https://host.example/v1")
    expect(normalizeFireflyBaseURL("https://host.example/")).toBe("https://host.example/v1")
    expect(normalizeFireflyBaseURL("https://host.example/v1/chat/completions?token=secret")).toBe(
      "https://host.example/v1",
    )
    expect(normalizeFireflyBaseURL("https://host.example/chat/completions")).toBe("https://host.example/v1")
    expect(normalizeFireflyBaseURL("https://user:pass@host.example/v1")).toBeUndefined()
    expect(normalizeFireflyBaseURL("ftp://host.example/v1")).toBeUndefined()
    expect(normalizeFireflyBaseURL("not-a-url")).toBeUndefined()
    expect(fireflySetupError(config)).toBeUndefined()

    process.env.LAVOCODE_FIREFLY_URL = "https://user:supersecret@host.example/v1"
    const invalid = fireflySetupError(config) ?? ""
    expect(invalid).toContain("invalid")
    expect(invalid).not.toContain("supersecret")
    expect(fireflyEndpoint(config)).toBeUndefined()
    const firefly = (await listModels(config)).find((model) => model.id === "lavocode:firefly")!
    expect(firefly.status).toBe("unavailable")
    expect(firefly.statusMessage).toContain("invalid")
    expect(firefly.statusMessage).not.toContain("supersecret")

    const chunks = await chunksFor("lavocode:firefly", config)
    expect(chunks.some((chunk) => chunk.type === "error" && chunk.message.includes("invalid"))).toBe(true)
  })

  test("sends auth headers on readiness probes and explains 401/403 responses", async () => {
    const seenAuth: Array<string | undefined> = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seenAuth.push(request.headers.get("authorization") ?? undefined)
        if (request.headers.get("authorization") !== "Bearer hosted-token") {
          return new Response("unauthorized", { status: 401 })
        }
        return Response.json({ data: [{ id: "firefly" }] })
      },
    })
    try {
      process.env.LAVOCODE_FIREFLY_URL = `${server.url}/v1`
      const config = defaultConfig()
      const blocked = (await listModels(config)).find((model) => model.id === "lavocode:firefly")!
      expect(blocked.status).toBe("unavailable")
      expect(blocked.statusMessage).toContain("LAVOCODE_FIREFLY_API_KEY")
      expect(seenAuth.at(-1)).toBeUndefined()

      process.env.LAVOCODE_FIREFLY_API_KEY = "hosted-token"
      clearModelCache()
      const ready = (await listModels(config)).find((model) => model.id === "lavocode:firefly")!
      expect(ready.status).toBe("ready")
      expect(seenAuth.at(-1)).toBe("Bearer hosted-token")
    } finally {
      server.stop(true)
    }
  })

  test("/connect lavocode normalizes a /v1 URL and refuses malformed URLs", async () => {
    const paths: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        paths.push(new URL(request.url).pathname)
        return Response.json({ data: [{ id: "firefly" }] })
      },
    })
    try {
      const config = defaultConfig()
      const ok = await checkConnection(config, { provider: "lavocode", baseURL: `${server.url}/v1` })
      expect(ok.ok).toBe(true)
      expect(ok.message).toContain("Firefly Lavocode")
      expect(ok.models.some((model) => model.id === "lavocode:firefly" && model.status === "ready")).toBe(true)
      expect(paths.length).toBeGreaterThan(0)
      expect(paths.every((path) => path === "/v1/models")).toBe(true)

      const bad = await checkConnection(config, { provider: "lavocode", baseURL: "https://user:pass@host.example/v1" })
      expect(bad.ok).toBe(false)
      expect(bad.message).toContain("Invalid Lavocode endpoint URL")
      expect(bad.message).not.toContain("pass")
    } finally {
      server.stop(true)
    }
  })

  test("resolves a Firefly endpoint from lavocode provider config and streams tool calls", async () => {
    const requests: string[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/v1/chat/completions") {
          const body = (await request.json()) as { stream?: boolean }
          requests.push(`/v1/chat/completions stream=${body.stream}`)
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read","arguments":"{\\"path\\":\\"README.md\\"}"}}]}}]}\n\n` +
              `data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        }
        return Response.json({ data: [{ id: "firefly" }] })
      },
    })
    try {
      const config = defaultConfig()
      config.providers.lavocode = { enabled: true, baseURL: `${server.url}/v1/chat/completions` }
      expect(fireflyEndpoint(config)?.source).toBe("lavocode-config")
      expect((await listModels(config)).find((model) => model.id === "lavocode:firefly")?.status).toBe("ready")
      const chunks = await chunksFor("lavocode:firefly", config)
      expect(chunks).toContainEqual({ type: "tool_call.start", id: "call_1", name: "read" })
      expect(chunks).toContainEqual({ type: "tool_call.end", id: "call_1" })
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "tool_calls")).toBe(true)
      expect(requests).toEqual(["/v1/chat/completions stream=true"])
    } finally {
      server.stop(true)
    }
  })
})
