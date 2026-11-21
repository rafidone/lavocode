import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventBus, PermissionBroker, SessionStore } from "@lavocode/core"
import { defaultConfig } from "@lavocode/schema"
import {
  applyPatchTool,
  bashTool,
  editTool,
  executeTool,
  globTool,
  grepTool,
  parsePatch,
  readTool,
  writeTool,
} from "../src/index.js"
import type { ToolContext } from "../src/types.js"

const dirs: string[] = []
const stores: SessionStore[] = []

afterEach(async () => {
  for (const store of stores) store.close()
  stores.length = 0
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function setup(mode: "build" | "plan" = "build", defaultDecision: "allow" | "ask" | "deny" = "allow") {
  const dir = await mkdtemp(join(tmpdir(), "lavocode-tools-"))
  dirs.push(dir)
  await mkdir(join(dir, "src"), { recursive: true })
  await writeFile(join(dir, "src", "a.ts"), "const value = 1\n")
  const bus = new EventBus()
  const store = new SessionStore(join(dir, "test.db"), (event) => bus.publish(event))
  stores.push(store)
  const session = store.createSession(dir, { mode })
  const config = { ...defaultConfig(), permissions: { default: defaultDecision } }
  const ctx: ToolContext = {
    config,
    store,
    permissions: new PermissionBroker(config, store, bus),
    root: dir,
    sessionId: session.id,
  }
  return { dir, ctx, session }
}

describe("file tools", () => {
  test("reads files with line numbers", async () => {
    const { ctx } = await setup()
    const result = await executeTool(readTool, { path: "src/a.ts" }, ctx)
    expect(result.ok).toBe(true)
    expect(result.result).toContain("const value = 1")
  })

  test("writes and edits files", async () => {
    const { ctx, dir } = await setup()
    await executeTool(writeTool, { path: "src/b.ts", content: "const b = 2\n" }, ctx)
    expect(await Bun.file(join(dir, "src", "b.ts")).text()).toBe("const b = 2\n")
    const edited = await executeTool(editTool, { path: "src/b.ts", oldString: "2", newString: "3" }, ctx)
    expect(edited.ok).toBe(true)
    expect(await Bun.file(join(dir, "src", "b.ts")).text()).toBe("const b = 3\n")
  })

  test("parses and applies patches", async () => {
    const { ctx, dir } = await setup()
    const patch = `*** Begin Patch
*** Update File: src/a.ts
@@
-const value = 1
+const value = 9
*** End Patch`
    expect(parsePatch(patch)[0]?.newString).toBe("const value = 9")
    const result = await executeTool(applyPatchTool, { patch }, ctx)
    expect(result.ok).toBe(true)
    expect(await Bun.file(join(dir, "src", "a.ts")).text()).toContain("const value = 9")
  })
})

describe("search and shell tools", () => {
  test("greps and globs files", async () => {
    const { ctx } = await setup()
    const grep = await executeTool(grepTool, { pattern: "value" }, ctx)
    expect(grep.result).toContain("src/a.ts:1")
    const glob = await executeTool(globTool, { pattern: "src/*.ts" }, ctx)
    expect(glob.result).toContain("src/a.ts")
  })

  test("runs bash commands", async () => {
    const { ctx } = await setup()
    const result = await executeTool(bashTool, { command: "printf lavocode-test" }, ctx)
    expect(result.result).toContain("lavocode-test")
  })
})

describe("permission-gated execution", () => {
  test("denies mutations in plan mode", async () => {
    const { ctx, dir } = await setup("plan", "allow")
    const result = await executeTool(writeTool, { path: "src/plan.ts", content: "no" }, ctx)
    expect(result.ok).toBe(false)
    expect(result.result).toBe("Permission denied")
    expect(await Bun.file(join(dir, "src", "plan.ts")).exists()).toBe(false)
  })
})
