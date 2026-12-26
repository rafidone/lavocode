import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type Config } from "@lavocode/schema"
import { EventBus } from "../src/session/events.js"
import { SessionStore } from "../src/session/store.js"
import { evaluatePermission, permissionReason, PLAN_MODE_DENIAL, planModeDenies } from "../src/permission/engine.js"
import { PermissionBroker } from "../src/permission/broker.js"
import { lavocodeRoot } from "../src/safety.js"

const dirs: string[] = []
const stores: SessionStore[] = []

afterEach(async () => {
  for (const store of stores) store.close()
  stores.length = 0
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function setup(config: Config = defaultConfig()) {
  const dir = await mkdtemp(join(tmpdir(), "lavocode-permission-"))
  dirs.push(dir)
  const bus = new EventBus()
  const store = new SessionStore(join(dir, "test.db"), (event) => bus.publish(event))
  stores.push(store)
  const session = store.createSession(dir)
  return { bus, store, session, config }
}

describe("permission engine", () => {
  test("allows read-only tools and asks for writes", async () => {
    const { config, store, session } = await setup()
    expect(evaluatePermission(config, store, { sessionId: session.id, tool: "read", pattern: "read(src/a.ts)" })).toBe(
      "allow",
    )
    expect(
      evaluatePermission(config, store, { sessionId: session.id, tool: "write", pattern: "write(src/a.ts)" }),
    ).toBe("ask")
  })

  test("denies destructive commands and plan-mode mutations", async () => {
    const { config, store, session } = await setup()
    expect(
      evaluatePermission(config, store, { sessionId: session.id, tool: "bash", pattern: "bash(rm -rf /tmp/x)" }),
    ).toBe("deny")
    expect(
      evaluatePermission(config, store, { sessionId: session.id, tool: "edit", pattern: "edit(a.ts)" }, "plan"),
    ).toBe("deny")
  })

  test("Plan mode allows inspection and read-only shell commands", async () => {
    const { config, store, session } = await setup()
    const readOnly = [
      { tool: "read" as const, pattern: "read(src/a.ts)" },
      { tool: "grep" as const, pattern: "grep(const)" },
      { tool: "glob" as const, pattern: "glob(src/**)" },
      { tool: "bash" as const, pattern: "bash(ls -la)" },
      { tool: "bash" as const, pattern: "bash(git status --short)" },
      { tool: "bash" as const, pattern: "bash(git diff)" },
      { tool: "task" as const, pattern: "task(general)" },
    ]
    for (const request of readOnly) {
      expect(evaluatePermission(config, store, { sessionId: session.id, ...request }, "plan")).toBe("allow")
    }
  })

  test("Plan mode hard-blocks mutations even with grants and permissive config", async () => {
    const permissive = {
      ...defaultConfig(),
      permissions: { default: "allow", rules: { "*": "allow" } } as Config["permissions"],
    }
    const { config, store, session } = await setup(permissive)
    store.grantPermission(session.id, "write(*)")
    store.grantPermission(session.id, "bash(*)")
    const mutations = [
      { tool: "write" as const, pattern: "write(src/a.ts)" },
      { tool: "edit" as const, pattern: "edit(src/a.ts)" },
      { tool: "apply_patch" as const, pattern: "apply_patch(src/a.ts)" },
      { tool: "bash" as const, pattern: "bash(touch src/new.ts)" },
      { tool: "bash" as const, pattern: "bash(npm test)" },
      { tool: "bash" as const, pattern: "bash(git commit -m x)" },
      { tool: "bash" as const, pattern: "bash(echo x > src/a.ts)" },
    ]
    for (const request of mutations) {
      expect(evaluatePermission(config, store, { sessionId: session.id, ...request }, "plan")).toBe("deny")
      expect(planModeDenies(request.tool, request.pattern)).toBe(true)
    }
    // Build mode still honors the exact same grants and permissive rules.
    expect(
      evaluatePermission(config, store, { sessionId: session.id, tool: "write", pattern: "write(src/a.ts)" }),
    ).toBe("allow")
  })

  test("Plan mode broker denies mutations without prompting", async () => {
    const { bus, store, session } = await setup()
    store.updateSession({ ...session, mode: "plan" })
    const broker = new PermissionBroker(defaultConfig(), store, bus)
    let prompts = 0
    bus.subscribe((event) => {
      if (event.type === "permission.requested") prompts++
    })
    const answer = await broker.request({
      sessionId: session.id,
      tool: "write",
      pattern: "write(src/a.ts)",
      reason: "",
    })
    expect(answer.decision).toBe("deny")
    expect(prompts).toBe(0)
    expect(PLAN_MODE_DENIAL).toContain("Build mode")
  })

  test("session grants allow previously asked actions", async () => {
    const { config, store, session } = await setup()
    store.grantPermission(session.id, "bash(npm test)")
    expect(evaluatePermission(config, store, { sessionId: session.id, tool: "bash", pattern: "bash(npm test)" })).toBe(
      "allow",
    )
    expect(permissionReason("deny", "bash(rm x)")).toContain("Blocked")
  })

  test("denies Lavocode self-modification even with broad allow rules", async () => {
    const permissive = {
      ...defaultConfig(),
      permissions: { default: "allow", rules: { "*": "allow" } } as Config["permissions"],
    }
    const { config, store, session } = await setup(permissive)
    const root = lavocodeRoot()
    expect(root).toBeTruthy()
    store.grantPermission(session.id, "write(*)")
    expect(
      evaluatePermission(config, store, {
        sessionId: session.id,
        tool: "write",
        pattern: `write(${join(root!, "package.json")})`,
      }),
    ).toBe("deny")
  })

  test("destructive commands stay denied even with broad allow rules", async () => {
    const permissive = {
      ...defaultConfig(),
      permissions: { default: "allow", rules: { "*": "allow" } } as Config["permissions"],
    }
    const { config, store, session } = await setup(permissive)
    store.grantPermission(session.id, "bash(*)")
    expect(
      evaluatePermission(config, store, { sessionId: session.id, tool: "bash", pattern: "bash(rm -rf /tmp/x)" }),
    ).toBe("deny")
  })

  test("broker publishes and resolves a prompt", async () => {
    const { bus, store, session } = await setup()
    const broker = new PermissionBroker(defaultConfig(), store, bus)
    const events: string[] = []
    let requestId = ""
    bus.subscribe((event) => {
      events.push(event.type)
      if (event.type === "permission.requested") requestId = event.request.id
    })
    const pending = broker.request({
      sessionId: session.id,
      tool: "write",
      pattern: "write(a.ts)",
      reason: "",
    })
    expect(events).toContain("permission.requested")
    expect(broker.answer(requestId, "allow", true)).toBe(true)
    const answer = await pending
    expect(answer.decision).toBe("allow")
    expect(answer.remember).toBe(true)
    expect(store.hasGrant(session.id, "write(a.ts)")).toBe(true)
  })

  test("interrupting one session does not cancel other sessions", async () => {
    const { bus, store, session } = await setup()
    const other = store.createSession(store.projectRoot(session.id)!)
    const broker = new PermissionBroker(defaultConfig(), store, bus)
    const ids: string[] = []
    bus.subscribe((event) => {
      if (event.type === "permission.requested" && event.request.tool === "write") ids.push(event.request.id)
    })
    const first = broker.request({ sessionId: session.id, tool: "write", pattern: "write(a.ts)", reason: "" })
    const second = broker.request({ sessionId: other.id, tool: "write", pattern: "write(b.ts)", reason: "" })
    broker.cancelSession(session.id)
    expect((await first).decision).toBe("deny")

    let secondResolved = false
    void second.then(() => {
      secondResolved = true
    })
    await Bun.sleep(0)
    expect(secondResolved).toBe(false)
    expect(broker.answer(ids[1]!, "allow", false)).toBe(true)
    expect((await second).decision).toBe("allow")
  })
})
