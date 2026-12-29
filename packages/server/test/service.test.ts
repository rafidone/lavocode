import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "@lavocode/schema"
import { clearModelCache } from "@lavocode/providers"
import { startService, type LavocodeService } from "../src/service.js"

const previousHome = process.env.LAVOCODE_HOME
let home: string | undefined
let service: LavocodeService | undefined
const projects: string[] = []

afterEach(async () => {
  await service?.stop()
  service = undefined
  if (previousHome === undefined) delete process.env.LAVOCODE_HOME
  else process.env.LAVOCODE_HOME = previousHome
  if (home) await rm(home, { recursive: true, force: true })
  home = undefined
  await Promise.all(projects.map((project) => rm(project, { recursive: true, force: true })))
  projects.length = 0
})

describe("local service", () => {
  test("serves authenticated health, models, and session routes", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    service = await startService({
      projectPath,
      config: defaultConfig(),
      token: "test-token",
      port: 0,
    })
    const headers = { authorization: "Bearer test-token" }

    const health = await fetch(`${service.info.url}/health`, { headers })
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true })

    const unauthorized = await fetch(`${service.info.url}/config`)
    expect(unauthorized.status).toBe(401)

    const models = await fetch(`${service.info.url}/models`, { headers })
    expect(models.status).toBe(200)
    expect(Array.isArray(await models.json())).toBe(true)

    const session = await fetch(`${service.info.url}/session`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ projectPath }),
    })
    expect(session.status).toBe(201)
    const detail = (await session.json()) as { id: string; mode: string }
    expect(detail).toMatchObject({ mode: "build" })
    expect(detail.id).toMatch(/^ses_/)
    expect(service.store.projectRoot(detail.id)).toBe(projectPath)

    await rm(projectPath, { recursive: true, force: true })
  })

  test("serves only ready models and honors an explicit model on lazy session creation", async () => {
    clearModelCache()
    const mock = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/v1/models")
          return Response.json({ data: [{ id: "nvidia/nemotron-3-ultra-550b-a55b:free" }] })
        return new Response("not found", { status: 404 })
      },
    })
    try {
      home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
      process.env.LAVOCODE_HOME = home
      const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
      projects.push(projectPath)
      const config = defaultConfig()
      config.gatewayURL = "http://127.0.0.1:1"
      for (const provider of [
        "free",
        "lavocode",
        "anthropic",
        "openai",
        "gemini",
        "openrouter",
        "groq",
        "ollama",
      ] as const) {
        config.providers[provider] = { enabled: false }
      }
      config.providers.openrouter = {
        enabled: true,
        apiKey: "test-key",
        baseURL: mock.url.toString().replace(/\/$/, "") + "/v1",
      }
      service = await startService({ projectPath, config, token: "test-token", port: 0 })
      const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

      const modelsResponse = await fetch(`${service.info.url}/models`, { headers })
      expect(modelsResponse.status).toBe(200)
      const models = (await modelsResponse.json()) as Array<{ id: string; status?: string; statusMessage?: string }>
      const ids = models.map((model) => model.id)
      expect(ids).toContain("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free")
      expect(ids).toContain("openrouter:nvidia/nemotron-3.5-lightning:free")
      expect(ids).toContain("openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free")
      expect(ids).toContain("openrouter:google/gemma-4-31b-it:free")
      expect(ids).toContain("openrouter:google/gemma-4-26b-a4b-it:free")
      expect(ids.every((id) => id.startsWith("openrouter:"))).toBe(true)
      expect(ids.some((id) => id.startsWith("opencode:"))).toBe(false)
      expect(models.every((model) => model.status === "ready")).toBe(true)
      expect(models.some((model) => model.statusMessage?.includes("No API key"))).toBe(false)

      const created = await fetch(`${service.info.url}/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectPath, modelId: "openrouter:nvidia/nemotron-3.5-lightning:free" }),
      })
      expect(created.status).toBe(201)
      const createdSession = (await created.json()) as { id: string; modelId: string }
      expect(createdSession.modelId).toBe("openrouter:nvidia/nemotron-3.5-lightning:free")
      expect(service.store.getSession(createdSession.id)?.modelId).toBe("openrouter:nvidia/nemotron-3.5-lightning:free")
    } finally {
      mock.stop(true)
      clearModelCache()
    }
  }, 30_000)

  test("serves built-in keyless free models with zero API keys configured", async () => {
    clearModelCache()
    try {
      home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
      process.env.LAVOCODE_HOME = home
      const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
      projects.push(projectPath)
      const config = defaultConfig()
      config.gatewayURL = "http://127.0.0.1:1"
      for (const provider of ["lavocode", "anthropic", "openai", "gemini", "openrouter", "groq", "ollama"] as const) {
        config.providers[provider] = { enabled: false }
      }
      service = await startService({ projectPath, config, token: "test-token", port: 0 })
      const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

      const modelsResponse = await fetch(`${service.info.url}/models`, { headers })
      const models = (await modelsResponse.json()) as Array<{
        id: string
        name: string
        status?: string
        statusMessage?: string
      }>
      const free = models.filter((model) => model.id.startsWith("free:"))
      expect(free.map((model) => model.id)).toEqual(["free:vireonix-auto", "free:flm-auto", "free:apiaifree"])
      expect(free.every((model) => model.status === "ready")).toBe(true)
      expect(free.some((model) => /no api key required/i.test(model.statusMessage ?? ""))).toBe(true)
      expect(free.map((model) => model.name)).toEqual(["Vireonix Auto (Free)", "FLM Auto (Free)", "Apiaifree (Free)"])
      expect(free.every((model) => !/no key/i.test(model.name))).toBe(true)
    } finally {
      clearModelCache()
    }
  }, 30_000)

  test("supports model, permissions, export, and clear routes", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    service = await startService({ projectPath, config: defaultConfig(), token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const created = await fetch(`${service.info.url}/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectPath }),
    })
    const session = (await created.json()) as { id: string }
    const id = session.id

    const model = await fetch(`${service.info.url}/session/${id}/model`, {
      method: "POST",
      headers,
      body: JSON.stringify({ modelId: "openai:gpt-4o-mini" }),
    })
    expect(model.status).toBe(200)
    expect((await model.json()) as { modelId: string }).toMatchObject({ modelId: "openai:gpt-4o-mini" })

    const permissions = await fetch(`${service.info.url}/permissions?sessionId=${encodeURIComponent(id)}`, { headers })
    expect(permissions.status).toBe(200)
    const permissionsBody = (await permissions.json()) as { text: string }
    expect(permissionsBody.text).toContain("Permission rules")
    expect(permissionsBody.text).toContain("Session grants")

    service.store.addMessage({ id: "msg-test", sessionId: id, role: "user", parentId: null, createdAt: 1 })
    service.store.addPart({
      id: "part-test",
      messageId: "msg-test",
      type: "text",
      text: "hello export",
      toolCallId: null,
      metadata: {},
      createdAt: 2,
    })

    const exported = await fetch(`${service.info.url}/session/${id}/export`, { headers })
    expect(exported.status).toBe(200)
    const exportBody = (await exported.json()) as { markdown: string }
    expect(exportBody.markdown).toContain("hello export")
    expect(exportBody.markdown).toContain("openai:gpt-4o-mini")

    const cleared = await fetch(`${service.info.url}/session/${id}/clear`, { method: "POST", headers })
    expect(cleared.status).toBe(200)
    expect((await cleared.json()) as { ok: boolean }).toMatchObject({ ok: true })
    expect(service.store.detail(id)?.parts).toHaveLength(0)

    await rm(projectPath, { recursive: true, force: true })
  })

  test("config updates preserve stored provider keys", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    const config = defaultConfig()
    config.providers.openrouter = { enabled: true, apiKey: "secret-key" }
    service = await startService({ projectPath, config, token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const current = await fetch(`${service.info.url}/config`, { headers })
    const publicConfig = (await current.json()) as { providers?: Record<string, { apiKey?: string }> }
    expect(publicConfig.providers?.openrouter?.apiKey).toBeUndefined()

    const updated = await fetch(`${service.info.url}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify(publicConfig),
    })
    expect(updated.status).toBe(200)
    expect(service.config.providers.openrouter?.apiKey).toBe("secret-key")

    await rm(projectPath, { recursive: true, force: true })
  })

  test("lists by stored project root, hides subagents, and renames/deletes sessions", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const firstProject = await mkdtemp(join(tmpdir(), "lavocode-project-a-"))
    const otherProject = await mkdtemp(join(tmpdir(), "lavocode-project-b-"))
    projects.push(firstProject, otherProject)
    service = await startService({
      projectPath: firstProject,
      config: defaultConfig(),
      token: "test-token",
      port: 0,
    })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }
    const create = async (projectPath: string) => {
      const response = await fetch(`${service!.info.url}/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectPath }),
      })
      return ((await response.json()) as { id: string }).id
    }
    const first = await create(firstProject)
    const other = await create(otherProject)
    const subagent = service.store.createSession(firstProject, { title: "Subagent: research" }).id

    const filtered = await fetch(`${service.info.url}/session?projectPath=${encodeURIComponent(firstProject)}`, {
      headers,
    })
    const filteredIds = ((await filtered.json()) as Array<{ id: string }>).map((session) => session.id)
    expect(filteredIds).toContain(first)
    expect(filteredIds).not.toContain(other)
    expect(filteredIds).not.toContain(subagent)

    const all = await fetch(`${service.info.url}/session?all=true`, { headers })
    expect(((await all.json()) as Array<{ id: string }>).map((session) => session.id)).toEqual(
      expect.arrayContaining([first, other, subagent]),
    )

    const renamed = await fetch(`${service.info.url}/session/${first}/rename`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Renamed" }),
    })
    expect(renamed.status).toBe(200)
    expect(((await renamed.json()) as { title: string }).title).toBe("Renamed")

    const deleted = await fetch(`${service.info.url}/session/${first}/delete`, { method: "POST", headers })
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ ok: true })
    expect(service.store.getSession(first)).toBeUndefined()
  })

  test("serves built-in agents and scoped, redacted shell output", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-shell-"))
    projects.push(projectPath)
    await writeFile(join(projectPath, "marker.txt"), "marker-content\n")
    const config = defaultConfig()
    config.permissions = { default: "allow" }
    service = await startService({ projectPath, config, token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const agents = await fetch(`${service.info.url}/agents`, { headers })
    expect(agents.status).toBe(200)
    const listing = (await agents.json()) as Array<{ id: string; mode: string }>
    expect(listing.map((agent) => agent.id)).toEqual(["build", "plan", "general"])
    expect(listing.find((agent) => agent.id === "general")?.mode).toBe("subagent")
    expect(listing.find((agent) => agent.id === "build")?.mode).toBe("primary")

    const shell = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, command: "pwd && cat marker.txt" }),
    })
    expect(shell.status).toBe(200)
    const result = (await shell.json()) as { ok: boolean; output: string }
    expect(result.ok).toBe(true)
    expect(result.output).toContain(projectPath)
    expect(result.output).toContain("marker-content")

    const secret = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, command: "echo sk-fixtureabcdefgh12345678" }),
    })
    const secretResult = (await secret.json()) as { ok: boolean; output: string }
    expect(secretResult.output).not.toContain("sk-fixtureabcdefgh12345678")

    const denied = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, command: "rm -rf /tmp/lavocode-should-not-exist" }),
    })
    expect(await denied.json()).toMatchObject({ ok: false })

    const missingSession = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, command: "pwd", sessionId: "ses_missing" }),
    })
    expect(missingSession.status).toBe(404)
  })

  test("does not execute shell commands denied by permission rules", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-shell-deny-"))
    projects.push(projectPath)
    const config = defaultConfig()
    config.permissions = { default: "deny" }
    service = await startService({ projectPath, config, token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const denied = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, command: "touch denied-marker" }),
    })
    expect(denied.status).toBe(200)
    expect(await denied.json()).toMatchObject({ ok: false })
    expect(await Bun.file(join(projectPath, "denied-marker")).exists()).toBe(false)
  })

  test("gates /shell execution by the session mode", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-shell-mode-"))
    projects.push(projectPath)
    const config = defaultConfig()
    config.permissions = { default: "allow" }
    service = await startService({ projectPath, config, token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const created = await fetch(`${service.info.url}/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectPath }),
    })
    const { id } = (await created.json()) as { id: string }
    const switched = await fetch(`${service.info.url}/session/${id}/mode`, {
      method: "POST",
      headers,
      body: JSON.stringify({ mode: "plan" }),
    })
    expect(switched.status).toBe(200)
    expect(await switched.json()).toMatchObject({ mode: "plan", agentId: "plan" })

    const readOnly = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, sessionId: id, command: "pwd" }),
    })
    expect(await readOnly.json()).toMatchObject({ ok: true })

    for (const command of ["touch blocked.txt", "echo x > blocked.txt", "git commit -m x"]) {
      const denied = await fetch(`${service.info.url}/shell`, {
        method: "POST",
        headers,
        body: JSON.stringify({ path: projectPath, sessionId: id, command }),
      })
      expect(await denied.json()).toMatchObject({ ok: false })
    }
    expect(await Bun.file(join(projectPath, "blocked.txt")).exists()).toBe(false)

    const build = await fetch(`${service.info.url}/session/${id}/mode`, {
      method: "POST",
      headers,
      body: JSON.stringify({ mode: "build" }),
    })
    expect(build.status).toBe(200)
    const allowed = await fetch(`${service.info.url}/shell`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: projectPath, sessionId: id, command: "touch allowed.txt" }),
    })
    expect(await allowed.json()).toMatchObject({ ok: true })
    expect(await Bun.file(join(projectPath, "allowed.txt")).exists()).toBe(true)
  })

  test("blocks mode switches while a prompt is running and honors prompt mode", async () => {
    clearModelCache()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
    const mock = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname
        if (pathname === "/v1/models") {
          return Response.json({ data: [{ id: "free-default", context_length: 128000 }] })
        }
        if (pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
        await gate
        return new Response(
          sse({ choices: [{ delta: { content: "Done" } }] }) +
            sse({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    try {
      home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
      process.env.LAVOCODE_HOME = home
      const projectPath = await mkdtemp(join(tmpdir(), "lavocode-busy-mode-"))
      projects.push(projectPath)
      const config = defaultConfig()
      config.defaultModel = "lavocode/free-default"
      config.gatewayURL = mock.url.toString().replace(/\/$/, "")
      service = await startService({ projectPath, config, token: "test-token", port: 0 })
      const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

      const created = await fetch(`${service.info.url}/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectPath, modelId: "lavocode/free-default" }),
      })
      const { id } = (await created.json()) as { id: string }
      const pending = fetch(`${service.info.url}/session/${id}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Explain the project" }),
      })
      for (let attempt = 0; attempt < 100 && service.store.getSession(id)?.status !== "running"; attempt++) {
        await Bun.sleep(10)
      }
      expect(service.store.getSession(id)?.status).toBe("running")

      const busy = await fetch(`${service.info.url}/session/${id}/mode`, {
        method: "POST",
        headers,
        body: JSON.stringify({ mode: "plan" }),
      })
      expect(busy.status).toBe(409)

      release()
      expect((await pending).status).toBe(200)
      for (let attempt = 0; attempt < 100 && service.store.getSession(id)?.status !== "idle"; attempt++) {
        await Bun.sleep(10)
      }
      expect(service.store.getSession(id)?.mode).toBe("build")

      const promptMode = await fetch(`${service.info.url}/session/${id}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Analyze the project", mode: "plan" }),
      })
      expect(promptMode.status).toBe(200)
      expect(await promptMode.json()).toMatchObject({ mode: "plan", agentId: "plan" })
      for (let attempt = 0; attempt < 100 && service.store.getSession(id)?.status !== "idle"; attempt++) {
        await Bun.sleep(10)
      }
      expect(service.store.getSession(id)).toMatchObject({ mode: "plan", agentId: "plan", status: "idle" })
    } finally {
      release()
      mock.stop(true)
    }
  }, 30_000)

  test("stop closes the session store and can be called twice", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-service-stop-"))
    projects.push(projectPath)
    service = await startService({ projectPath, config: defaultConfig(), token: "test-token", port: 0 })
    const store = service.store
    await service.stop()
    expect(() => store.latestEventSeq()).toThrow()
    await expect(service.stop()).resolves.toBeUndefined()
    service = undefined
  })

  test("rejects a prompt for a running session with 409 and keeps interrupt/clear working", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    projects.push(projectPath)
    service = await startService({ projectPath, config: defaultConfig(), token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }
    const created = await fetch(`${service.info.url}/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectPath }),
    })
    const session = (await created.json()) as { id: string }
    const current = service.store.getSession(session.id)!
    service.store.updateSession({ ...current, status: "running" })

    const busy = await fetch(`${service.info.url}/session/${session.id}/prompt`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "again" }),
    })
    expect(busy.status).toBe(409)
    expect(((await busy.json()) as { error: string }).error).toContain("already running")

    const interrupt = await fetch(`${service.info.url}/session/${session.id}/interrupt`, { method: "POST", headers })
    expect(interrupt.status).toBe(200)
    const cleared = await fetch(`${service.info.url}/session/${session.id}/clear`, { method: "POST", headers })
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toEqual({ ok: true })
  })

  test("connect refreshes models and setModel persists the default model", async () => {
    const ollama = Bun.serve({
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
      home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
      process.env.LAVOCODE_HOME = home
      const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
      projects.push(projectPath)
      const config = defaultConfig()
      config.providers.openrouter = { enabled: true, apiKey: "secret-key" }
      config.providers.ollama = { enabled: true, baseURL: ollama.url.toString().replace(/\/$/, "") }
      service = await startService({ projectPath, config, token: "test-token", port: 0 })
      const headers = { authorization: "Bearer test-token", "content-type": "application/json" }
      const eventTypes: string[] = []
      service.events.subscribe((event) => eventTypes.push(event.type))

      const connected = await fetch(`${service.info.url}/connect`, {
        method: "POST",
        headers,
        body: JSON.stringify({ provider: "ollama" }),
      })
      expect(connected.status).toBe(200)
      const publicConfig = (await connected.json()) as { providers: Record<string, { apiKey?: string }> }
      expect(publicConfig.providers.openrouter?.apiKey).toBeUndefined()
      expect(eventTypes).toContain("models.updated")

      const created = await fetch(`${service.info.url}/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectPath }),
      })
      const session = (await created.json()) as { id: string }
      const setModel = await fetch(`${service.info.url}/session/${session.id}/model`, {
        method: "POST",
        headers,
        body: JSON.stringify({ modelId: "openai:gpt-4o-mini" }),
      })
      expect(setModel.status).toBe(200)
      expect(service.config.defaultModel).toBe("openai:gpt-4o-mini")
      expect(service.config.providers.openrouter?.apiKey).toBe("secret-key")

      const saved = JSON.parse(await Bun.file(join(home!, "config.json")).text()) as {
        defaultModel: string
        providers: Record<string, { apiKey?: string }>
      }
      expect(saved.defaultModel).toBe("openai:gpt-4o-mini")
      expect(saved.providers.openrouter?.apiKey).toBe("secret-key")

      const next = await fetch(`${service.info.url}/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectPath }),
      })
      expect(((await next.json()) as { modelId: string }).modelId).toBe("openai:gpt-4o-mini")
    } finally {
      ollama.stop(true)
    }
  })

  test("lists official Firefly Lavocode first when a hosted endpoint is configured", async () => {
    const previousURL = process.env.LAVOCODE_FIREFLY_URL
    const endpoint = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ data: [{ id: "firefly" }] })
      },
    })
    try {
      process.env.LAVOCODE_FIREFLY_URL = `${endpoint.url}/v1`
      home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
      process.env.LAVOCODE_HOME = home
      const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
      projects.push(projectPath)
      service = await startService({ projectPath, config: defaultConfig(), token: "test-token", port: 0 })
      const headers = { authorization: "Bearer test-token" }

      const models = (await (await fetch(`${service.info.url}/models`, { headers })).json()) as Array<{
        id: string
        name: string
        provider: string
        official?: boolean
        status?: string
      }>
      expect(models[0]).toMatchObject({
        id: "lavocode:firefly",
        name: "Firefly",
        provider: "lavocode",
        official: true,
        status: "ready",
      })
      expect(models.some((model) => model.id === "free:vireonix-auto" && model.status === "ready")).toBe(true)

      const created = await fetch(`${service.info.url}/session`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ projectPath, modelId: "lavocode:firefly" }),
      })
      expect(created.status).toBe(201)
      expect((await created.json()) as { modelId: string }).toMatchObject({ modelId: "lavocode:firefly" })
    } finally {
      if (previousURL === undefined) delete process.env.LAVOCODE_FIREFLY_URL
      else process.env.LAVOCODE_FIREFLY_URL = previousURL
      endpoint.stop(true)
      clearModelCache()
    }
  })

  test("publishes manual compaction lifecycle events", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    projects.push(projectPath)
    service = await startService({ projectPath, config: defaultConfig(), token: "test-token", port: 0 })

    const session = service.store.createSession(projectPath)
    for (let index = 0; index < 6; index++) {
      const id = `compact_${index}`
      service.store.addMessage({
        id,
        sessionId: session.id,
        role: index % 2 === 0 ? "user" : "assistant",
        parentId: null,
        createdAt: index + 1,
      })
      service.store.addPart({
        id: `compact_part_${index}`,
        messageId: id,
        type: "text",
        text: `Turn ${index + 1}: keep this note in the summary.`,
        toolCallId: null,
        metadata: {},
        createdAt: index + 1,
      })
    }

    const events: Array<{ type: string; phase?: string; reason?: string }> = []
    const unsubscribe = service.events.subscribe((event) => events.push(event))
    try {
      const response = await fetch(`${service.info.url}/session/${session.id}/compact`, {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
      })
      expect(response.status).toBe(200)
      const result = (await response.json()) as { ok: boolean; reason?: string }
      expect(result).toMatchObject({ ok: true, reason: "manual /compact" })

      const compacting = events.filter((event) => event.type === "session.compacting")
      expect(compacting.map((event) => event.phase)).toEqual(["start", "end"])
      expect(compacting.every((event) => event.reason === "manual /compact")).toBe(true)
      expect(events.find((event) => event.type === "session.compacted")?.reason).toBe("manual /compact")
    } finally {
      unsubscribe()
    }
  })
})
