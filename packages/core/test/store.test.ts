import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Event } from "@lavocode/schema"
import { EventBus } from "../src/session/events.js"
import { admitPrompt } from "../src/session/inbox.js"
import { SessionStore } from "../src/session/store.js"

const dirs: string[] = []
const stores: SessionStore[] = []

afterEach(async () => {
  for (const store of stores) store.close()
  stores.length = 0
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "lavocode-store-"))
  dirs.push(dir)
  const bus = new EventBus()
  const store = new SessionStore(join(dir, "test.db"), (event) => bus.publish(event))
  stores.push(store)
  return { store, bus }
}

describe("SessionStore", () => {
  test("creates and reads sessions with project roots", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project", { title: "Build" })
    expect(store.getSession(session.id)?.title).toBe("Build")
    expect(store.projectRoot(session.id)).toBe("/tmp/project")
    expect(store.listSessions()).toHaveLength(1)
  })

  test("enqueue is idempotent and pending can be delivered", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project")
    const input = {
      sessionId: session.id,
      projectPath: "/tmp/project",
      text: "hello",
      agentId: "build",
      idempotencyKey: "idem-1",
    }
    const first = admitPrompt(store, input)
    const second = admitPrompt(store, input)
    expect(first).toBe(second)
    expect(store.pending(session.id)).toHaveLength(1)
    for (const item of store.pending(session.id)) store.deliver(item.id)
    expect(store.pending(session.id)).toHaveLength(0)
  })

  test("falls back legacy opencode session models to the built-in free default", async () => {
    const { store } = await setup()
    const legacy = store.createSession("/tmp/project", { modelId: "opencode:big-pickle" })
    expect(legacy.modelId).toBe("free:vireonix-auto")
    expect(store.getSession(legacy.id)?.modelId).toBe("free:vireonix-auto")

    // Simulate an old DB row written before migration.
    store.db.query("UPDATE sessions SET model_id = ? WHERE id = ?").run("opencode:deepseek-v4.1-flash-free", legacy.id)
    expect(store.getSession(legacy.id)?.modelId).toBe("free:vireonix-auto")
    expect(store.listSessions()[0]?.modelId).toBe("free:vireonix-auto")
  })

  test("events support replay after a sequence", async () => {
    const { store, bus } = await setup()
    const published: string[] = []
    bus.subscribe((event) => published.push(event.type))
    const session = store.createSession("/tmp/project")
    const baseline = store.events().length
    store.appendEvent({ type: "status.updated", sessionId: session.id, text: "one" })
    store.appendEvent({ type: "status.updated", sessionId: session.id, text: "two" })
    expect(published).toContain("session.created")
    const all = store.events(session.id, baseline)
    expect(all).toHaveLength(2)
    expect(store.events(session.id, baseline + 1).map((event) => event.type)).toEqual(["status.updated"])
  })

  test("detail returns messages, parts, and tool calls", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project")
    store.addMessage({ id: "msg_1", sessionId: session.id, role: "user", parentId: null, createdAt: 1 })
    store.addPart({
      id: "part_1",
      messageId: "msg_1",
      type: "text",
      text: "hello",
      toolCallId: null,
      metadata: {},
      createdAt: 1,
    })
    store.addToolCall({
      id: "call_1",
      sessionId: session.id,
      messageId: "msg_1",
      tool: "read",
      label: "Read",
      args: { path: "a.ts" },
      status: "running",
      createdAt: 1,
      finishedAt: null,
    })
    const detail = store.detail(session.id)
    expect(detail?.messages).toHaveLength(1)
    expect(detail?.parts).toHaveLength(1)
    expect(detail?.toolCalls).toHaveLength(1)
  })

  test("tool call events are persisted for replay", async () => {
    const { store } = await setup()
    const session = store.createSession("/tmp/project")
    store.addToolCall({
      id: "call_1",
      sessionId: session.id,
      messageId: "msg_1",
      tool: "read",
      label: "Read",
      args: { path: "a.ts" },
      status: "running",
      createdAt: 1,
      finishedAt: null,
    })
    store.finishToolCall("call_1", "completed", "ok")
    expect(store.events().map((event) => event.type)).toEqual(
      expect.arrayContaining(["tool.call.started", "tool.call.finished"]),
    )
  })

  test("lists sessions by stored project root and hides subagents by default", async () => {
    const { store } = await setup()
    const first = store.createSession("/tmp/project-one")
    const other = store.createSession("/tmp/project-two")
    const child = store.createSession("/tmp/project-one", { title: "Subagent: research" })

    expect(store.listSessions().map((session) => session.id)).toEqual(expect.arrayContaining([first.id, other.id]))
    expect(store.listSessions().map((session) => session.id)).not.toContain(child.id)
    expect(store.listSessions({ projectPath: "/tmp/project-one" }).map((session) => session.id)).toEqual([first.id])
    expect(
      store
        .listSessions({ projectPath: "/tmp/project-one", all: true })
        .map((session) => session.id)
        .sort(),
    ).toEqual([first.id, child.id].sort())
    expect(store.listSessions({ all: true })).toHaveLength(3)
  })

  test("renames and deletes sessions with their dependent rows", async () => {
    const { store, bus } = await setup()
    const session = store.createSession("/tmp/project")
    const published: string[] = []
    bus.subscribe((event) => published.push(event.type))

    expect(store.renameSession(session.id, "Renamed")?.title).toBe("Renamed")
    expect(store.getSession(session.id)?.title).toBe("Renamed")
    expect(published).toContain("session.updated")

    store.addMessage({ id: "msg_1", sessionId: session.id, role: "user", parentId: null, createdAt: 1 })
    store.addPart({
      id: "part_1",
      messageId: "msg_1",
      type: "text",
      text: "hello",
      toolCallId: null,
      metadata: {},
      createdAt: 2,
    })
    expect(store.deleteSession(session.id)).toBe(true)
    expect(store.getSession(session.id)).toBeUndefined()
    expect(store.detail(session.id)).toBeUndefined()
    expect(store.pending(session.id)).toEqual([])
    expect(store.deleteSession(session.id)).toBe(false)
  })

  test("compacts old history into structured state and keeps recent turns", async () => {
    const { store, bus } = await setup()
    const session = store.createSession("/tmp/project")
    const published: Event[] = []
    bus.subscribe((event) => published.push(event))

    const messages = [
      [
        "user",
        "Objective: implement threshold-gated compaction in packages/core/src/session/store.ts\nReference: https://example.com/first\nReference: https://example.com/second",
      ],
      ["user", "Must preserve exact error string: Model response stalled (no progress for 90s)."],
      ["assistant", "Decision: reuse the shared Braille clock instead of a second timer."],
      ["tool", "Error: bun run typecheck failed in packages/tools/src/files.ts"],
      ["assistant", "Completed the store extraction helper."],
      ["user", "Next: add tests for the server threshold helper."],
      ["assistant", "Keep recent turn A"],
      ["user", "Keep recent turn B"],
    ] as const

    messages.forEach(([role, text], index) => {
      const id = `msg_${index + 1}`
      store.addMessage({ id, sessionId: session.id, role, parentId: null, createdAt: index + 1 })
      store.addPart({
        id: `part_${index + 1}`,
        messageId: id,
        type: "text",
        text,
        toolCallId: null,
        metadata: {},
        createdAt: index + 1,
      })
    })

    const result = store.compactSession(session.id, { reason: "manual /compact", keepRecent: 2 })
    expect(result.ok).toBe(true)
    expect(result.before).toBe(8)
    expect(result.after).toBe(3)

    const detail = store.detail(session.id)
    const summary = detail?.parts.find((part) => part.metadata.compacted === true)?.text ?? ""
    for (const heading of [
      "## Objective",
      "## Requirements",
      "## Decisions",
      "## Work State",
      "### Completed",
      "### Active",
      "### Blocked",
      "## Next Move",
      "## Relevant Files",
      "## Important Context",
    ]) {
      expect(summary).toContain(heading)
    }
    expect(summary).toContain("packages/core/src/session/store.ts")
    expect(summary).toContain("Model response stalled (no progress for 90s).")
    expect(summary).toContain("Decision: reuse the shared Braille clock")
    expect(summary).toContain("Compaction reason: manual /compact")
    expect(summary).toContain("https://example.com/first")
    expect(summary).toContain("https://example.com/second")
    expect(detail?.parts.some((part) => part.text === "Keep recent turn A")).toBe(true)
    expect(detail?.parts.some((part) => part.text === "Keep recent turn B")).toBe(true)
    expect(published).toContainEqual({
      type: "session.compacted",
      sessionId: session.id,
      before: 8,
      after: 3,
      summary,
      reason: "manual /compact",
    })
  })

  test("closing the store is idempotent", async () => {
    const { store } = await setup()
    store.close()
    expect(() => store.close()).not.toThrow()
  })
})
