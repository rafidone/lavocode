import { describe, expect, test } from "bun:test"
import { defaultConfig, type StreamChunk, type StreamInput } from "@lavocode/schema"
import { streamTimeoutMs } from "../src/abort.js"
import { anthropic } from "../src/anthropic.js"
import { gemini } from "../src/gemini.js"
import { clearOpenCodeServiceCache, streamOpenCodeService } from "../src/opencode-service.js"
import { ollama } from "../src/ollama.js"
import {
  checkConnection,
  clearModelCache,
  listModels,
  listReadyModels,
  parseModel,
  streamModel,
  unavailableReason,
} from "../src/index.js"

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

  test("advertises only the curated catalog with Big Pickle first", async () => {
    const models = await listModels(defaultConfig())
    expect(models.find((model) => model.id === "opencode:big-pickle")?.status).toBeDefined()
    expect(models[0]?.id).toBe("opencode:big-pickle")
    expect(models.length).toBeLessThan(20)
    expect(models.some((model) => model.id === "openrouter:google/gemini-2.0-flash-001")).toBe(false)
    expect(models.some((model) => model.id === "gemini:gemini-2.5-flash")).toBe(true)
  })

  test("marks only active, free, tool-capable OpenCode models ready", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname !== "/api/model") return new Response("not found", { status: 404 })
        return Response.json({
          data: [
            {
              modelID: "big-pickle",
              providerID: "opencode",
              status: "active",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
              capabilities: { tools: true },
            },
            {
              modelID: "seaglass-alpha-free",
              providerID: "opencode",
              status: "active",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
              capabilities: { tools: true },
            },
            {
              modelID: "deepseek-v4.1-flash-free",
              providerID: "opencode",
              status: "inactive",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
              capabilities: { tools: true },
            },
            {
              modelID: "hy4-flash-free",
              providerID: "opencode",
              status: "active",
              enabled: true,
              cost: [{ input: 1, output: 1 }],
              capabilities: { tools: true },
            },
          ],
        })
      },
    })
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearModelCache()
    try {
      const config = defaultConfig()
      const models = (await listModels(config)).filter((model) => model.provider === "opencode")
      expect(models.find((model) => model.id === "opencode:big-pickle")?.status).toBe("ready")
      expect(models.find((model) => model.id === "opencode:seaglass-alpha-free")?.status).toBe("ready")
      expect(models.find((model) => model.id === "opencode:deepseek-v4.1-flash-free")?.status).toBe("unavailable")
      expect(models.find((model) => model.id === "opencode:hy4-flash-free")?.status).toBe("unavailable")
      expect(await unavailableReason("opencode:seaglass-alpha-free", config)).toBeUndefined()
      expect(await unavailableReason("opencode:hy4-flash-free", config)).toContain("no longer offers")
    } finally {
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearModelCache()
      server.stop(true)
    }
  })

  test("hides unconfigured and stale models from the ready list", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname !== "/api/model") return new Response("not found", { status: 404 })
        return Response.json({
          data: ["big-pickle", "seaglass-alpha-free", "deepseek-v4.1-flash-free", "hy4-flash-free"].map((modelID) => ({
            modelID,
            providerID: "opencode",
            status: "active",
            enabled: true,
            cost: [{ input: 0, output: 0 }],
            capabilities: { tools: true },
          })),
        })
      },
    })
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearModelCache()
    try {
      const config = defaultConfig()
      config.gatewayURL = "http://127.0.0.1:1"
      for (const provider of ["lavocode", "anthropic", "openai", "gemini", "openrouter", "groq", "ollama"] as const) {
        config.providers[provider] = { enabled: false }
      }
      config.providers.opencode = { enabled: true }
      const ready = await listReadyModels(config)
      expect(ready.map((model) => model.id)).toEqual([
        "opencode:big-pickle",
        "opencode:seaglass-alpha-free",
        "opencode:deepseek-v4.1-flash-free",
        "opencode:hy4-flash-free",
      ])
      expect(ready.every((model) => model.status === "ready")).toBe(true)
      expect(ready.some((model) => model.statusMessage?.includes("No API key"))).toBe(false)
    } finally {
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearModelCache()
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

  test("streams Big Pickle through the local OpenCode service API", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (!request.headers.get("authorization")?.startsWith("Basic ")) {
          return new Response("unauthorized", { status: 401 })
        }
        if (url.pathname === "/api/config") return Response.json({})
        if (url.pathname === "/api/session" && request.method === "POST") {
          return Response.json({ data: { id: "ses_test" } })
        }
        if (url.pathname === "/api/session/ses_test/model") return new Response(null, { status: 204 })
        if (url.pathname === "/api/event") {
          const body = [
            `data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: "ses_test", delta: "HI" } })}`,
            "",
            `data: ${JSON.stringify({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } })}`,
            "",
          ].join("\n")
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/session/ses_test/prompt") return Response.json({ data: {} })
        if (url.pathname === "/api/session/ses_test/interrupt") return Response.json({ ok: true })
        if (url.pathname === "/api/session/ses_test") return Response.json({ ok: true })
        return new Response("not found", { status: 404 })
      },
    })
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearModelCache()
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "opencode:big-pickle",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "Reply with exactly: HI" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "HI")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "stop")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
    } finally {
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearModelCache()
      server.stop(true)
    }
  })

  test("steers conversational prompts and denies the OpenCode question tool", async () => {
    let instruction: unknown
    let permissions: unknown
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (!request.headers.get("authorization")?.startsWith("Basic ")) {
          return new Response("unauthorized", { status: 401 })
        }
        if (url.pathname === "/api/config") return Response.json({})
        if (url.pathname === "/api/session" && request.method === "POST") {
          return Response.json({ data: { id: "ses_test" } })
        }
        if (url.pathname === "/api/session/ses_test/model") return new Response(null, { status: 204 })
        if (url.pathname === "/api/experimental/session/ses_test/instructions/entries/lavocode-conversation") {
          instruction = await request.json()
          return new Response(null, { status: 204 })
        }
        if (url.pathname === "/api/session/ses_test" && request.method === "PATCH") {
          permissions = await request.json()
          return new Response(null, { status: 204 })
        }
        if (url.pathname === "/api/event") {
          const body = [
            `data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: "ses_test", delta: "HI" } })}`,
            "",
            `data: ${JSON.stringify({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } })}`,
            "",
          ].join("\n")
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/session/ses_test/prompt") return Response.json({ data: {} })
        if (url.pathname === "/api/session/ses_test/interrupt") return Response.json({ ok: true })
        if (url.pathname === "/api/session/ses_test") return Response.json({ ok: true })
        return new Response("not found", { status: 404 })
      },
    })
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearModelCache()
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "opencode:big-pickle",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "Can you work on a big project?" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(chunks.some((chunk) => chunk.type === "text.delta" && chunk.text === "HI")).toBe(true)
      expect((instruction as { value?: string } | undefined)?.value).toContain("answer it directly")
      expect((instruction as { value?: string } | undefined)?.value).toContain("do not use the question tool")
      expect((permissions as { permissions?: unknown } | undefined)?.permissions).toEqual([
        { action: "question", resource: "*", effect: "deny" },
      ])
    } finally {
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearModelCache()
      server.stop(true)
    }
  })

  test("keeps a streaming task alive beyond the idle timeout while events arrive", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (!request.headers.get("authorization")?.startsWith("Basic ")) {
          return new Response("unauthorized", { status: 401 })
        }
        if (url.pathname === "/api/config") return Response.json({})
        if (url.pathname === "/api/session" && request.method === "POST") {
          return Response.json({ data: { id: "ses_test" } })
        }
        if (url.pathname === "/api/session/ses_test/model") return new Response(null, { status: 204 })
        if (url.pathname === "/api/event") {
          const encoder = new TextEncoder()
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              // 6 ticks at 120ms intervals outlast the 400ms idle deadline, but
              // every tick refreshes it the way thinking/tool events do.
              for (let index = 0; index < 6; index++) {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: "ses_test", delta: "tick" } })}\n\n`,
                  ),
                )
                await Bun.sleep(120)
              }
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } })}\n\n`,
                ),
              )
              controller.close()
            },
          })
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/session/ses_test/prompt") return Response.json({ data: {} })
        if (url.pathname === "/api/session/ses_test/interrupt") return Response.json({ ok: true })
        if (url.pathname === "/api/session/ses_test") return Response.json({ ok: true })
        return new Response("not found", { status: 404 })
      },
    })
    const previousTimeout = process.env.LAVOCODE_STREAM_TIMEOUT_MS
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.LAVOCODE_STREAM_TIMEOUT_MS = "400"
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearModelCache()
    try {
      const chunks: StreamChunk[] = []
      for await (const chunk of streamModel(
        {
          modelId: "opencode:big-pickle",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "Build something real" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(chunks.filter((chunk) => chunk.type === "text.delta" && chunk.text === "tick")).toHaveLength(6)
      expect(chunks.some((chunk) => chunk.type === "finish" && chunk.reason === "stop")).toBe(true)
      expect(chunks.some((chunk) => chunk.type === "error")).toBe(false)
    } finally {
      if (previousTimeout === undefined) delete process.env.LAVOCODE_STREAM_TIMEOUT_MS
      else process.env.LAVOCODE_STREAM_TIMEOUT_MS = previousTimeout
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearModelCache()
      server.stop(true)
    }
  }, 10_000)

  test("creates OpenCode service sessions in the project directory", async () => {
    let directory: string | undefined
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (!request.headers.get("authorization")?.startsWith("Basic ")) {
          return new Response("unauthorized", { status: 401 })
        }
        if (url.pathname === "/api/config") return Response.json({})
        if (url.pathname === "/api/session" && request.method === "POST") {
          const body = (await request.json()) as { directory?: string }
          directory = body.directory
          return Response.json({ data: { id: "ses_project" } })
        }
        return new Response("not found", { status: 404 })
      },
    })
    const previousURL = process.env.OPENCODE_SERVICE_URL
    const previousPassword = process.env.OPENCODE_SERVICE_PASSWORD
    process.env.OPENCODE_SERVICE_URL = server.url.toString().replace(/\/$/, "")
    process.env.OPENCODE_SERVICE_PASSWORD = "test-password"
    clearOpenCodeServiceCache()
    try {
      const chunks: StreamChunk[] = []
      // The later endpoints are deliberately missing, so the stream ends with an
      // error once the session has been created. Only the directory matters here.
      for await (const chunk of streamOpenCodeService(
        "big-pickle",
        {
          modelId: "opencode:big-pickle",
          projectPath: "/tmp/lavocode-project-root",
          system: "system",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          tools: [],
        },
        defaultConfig(),
      )) {
        chunks.push(chunk)
      }
      expect(directory).toBe("/tmp/lavocode-project-root")
    } finally {
      if (previousURL === undefined) delete process.env.OPENCODE_SERVICE_URL
      else process.env.OPENCODE_SERVICE_URL = previousURL
      if (previousPassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD
      else process.env.OPENCODE_SERVICE_PASSWORD = previousPassword
      clearOpenCodeServiceCache()
      server.stop(true)
    }
  })
})
