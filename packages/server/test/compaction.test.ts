import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type Event } from "@lavocode/schema"
import { EventBus, PermissionBroker, SessionStore } from "@lavocode/core"
import {
  compactionBuffer,
  compactionDecision,
  compactionThreshold,
  estimateTokens,
  modelContextWindow,
} from "../src/compaction.js"
import { SessionRunner } from "../src/runner.js"

const dirs: string[] = []
const stores: SessionStore[] = []

afterEach(async () => {
  for (const store of stores) store.close()
  stores.length = 0
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "lavocode-compaction-"))
  dirs.push(dir)
  const bus = new EventBus()
  const store = new SessionStore(join(dir, "test.db"), (event) => bus.publish(event))
  stores.push(store)
  return { dir, bus, store }
}

function seedMessages(store: SessionStore, sessionId: string, count = 8) {
  for (let index = 0; index < count; index++) {
    const id = `seed_${index}`
    store.addMessage({
      id,
      sessionId,
      role: index % 2 === 0 ? "user" : "assistant",
      parentId: null,
      createdAt: index + 1,
    })
    store.addPart({
      id: `seed_part_${index}`,
      messageId: id,
      type: "text",
      text: `Earlier turn ${index + 1} with a short note.`,
      toolCallId: null,
      metadata: {},
      createdAt: index + 1,
    })
  }
}

function sse(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`
}

describe("compaction thresholds", () => {
  test("uses the OpenCode 15% buffer with a 16k floor on 32k+ models", () => {
    expect(compactionBuffer(128_000)).toBe(19_200)
    expect(compactionThreshold(128_000)).toBe(108_800)
    expect(compactionBuffer(65_536)).toBe(16_000)
    expect(compactionThreshold(65_536)).toBe(49_536)
    expect(compactionBuffer(32_000)).toBe(16_000)
    expect(compactionThreshold(32_000)).toBe(16_000)
    expect(compactionBuffer(8_000)).toBe(1_200)
    expect(compactionThreshold(8_000)).toBe(6_800)
  })

  test("identifies the curated free-model context windows", () => {
    expect(modelContextWindow("free:vireonix-auto")).toBe(128_000)
    expect(modelContextWindow("free:flm-auto")).toBe(65_536)
    expect(modelContextWindow("free:apiaifree")).toBe(32_000)
    expect(modelContextWindow("custom:unknown")).toBe(200_000)
  })

  test("leaves small prompts and tiny histories alone", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project")
    seedMessages(store, session.id, 3)
    const detail = store.detail(session.id)!
    const decision = compactionDecision({
      contextWindow: 32_000,
      detail,
      promptTokens: estimateTokens("Fix the typo in one line."),
    })
    expect(decision.compact).toBe(false)
    expect(decision.threshold).toBe(16_000)
  })

  test("never compacts again immediately after a durable compaction", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project")
    seedMessages(store, session.id, 12)
    expect(store.compactSession(session.id, { reason: "manual /compact" }).ok).toBe(true)
    const decision = compactionDecision({
      contextWindow: 32_000,
      detail: store.detail(session.id)!,
      promptTokens: 20_000,
    })
    expect(decision.compact).toBe(false)
  })
})

describe("automatic runner compaction", () => {
  test("skips tiny prompts and compacts an oversized prompt with start/end events", async () => {
    const { dir, bus, store } = await setup()
    const session = store.createSession(dir, { modelId: "free:apiaifree" })
    seedMessages(store, session.id, 8)

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
      if (url.includes("api.apiaifree.com/v1/chat/completions")) {
        return new Response(
          sse({ choices: [{ delta: { content: "Done" } }] }) +
            sse({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch

    try {
      const events: Event[] = []
      const unsubscribe = bus.subscribe((event) => events.push(event))
      const config = defaultConfig()
      config.defaultModel = "free:apiaifree"
      const permissions = new PermissionBroker(config, store, bus)
      const runner = new SessionRunner(config, store, bus, permissions)

      await runner.run(session.id, { text: "short question" })
      expect(events.filter((event) => event.type === "session.compacting")).toHaveLength(0)

      const hugePrompt = `Implement the task. ${"context ".repeat(20_000)}`
      await runner.run(session.id, { text: hugePrompt })
      unsubscribe()

      const compacting = events.filter((event) => event.type === "session.compacting")
      expect(compacting.map((event) => (event.type === "session.compacting" ? event.phase : ""))).toEqual([
        "start",
        "end",
      ])
      expect(compacting.every((event) => event.type === "session.compacting" && event.reason.includes("prompt"))).toBe(
        true,
      )
      const compacted = events.find((event) => event.type === "session.compacted")
      expect(compacted?.type === "session.compacted" && compacted.reason).toContain("prompt")
      const detail = store.detail(session.id)!
      expect(detail.parts.some((part) => part.metadata.compacted === true)).toBe(true)
      expect(detail.parts.some((part) => part.text.includes("context context"))).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  }, 30_000)
})
