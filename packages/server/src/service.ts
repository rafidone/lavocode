import { chmod, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { ZodError } from "zod"
import { type Config, type Mode, newId, VERSION, type ProviderId, type PromptInput } from "@lavocode/schema"
import {
  EventBus,
  evaluatePermission,
  loadConfig,
  paths,
  permissionReason,
  PermissionBroker,
  saveConfig,
  SessionStore,
} from "@lavocode/core"
import { checkConnection, listReadyModels } from "@lavocode/providers"
import {
  AgentInfo,
  AnswerInput,
  ConnectInput,
  ContextInput,
  CreateSessionInput,
  FileSearchInput,
  ModeInput,
  ModelInput,
  PermissionInput,
  RenameInput,
  routes,
  SessionDetail,
  SessionListInput,
  ShellInput,
} from "@lavocode/protocol/routes"
import { bashTool, executeTool } from "@lavocode/tools"
import { AGENTS } from "./agents.js"
import { projectContext, searchFiles } from "./project.js"
import { SessionRunner, type RunInput } from "./runner.js"

type Server = ReturnType<typeof Bun.serve>

export type ServiceInfo = {
  url: string
  token: string
  port: number
  pid: number
  startedAt: number
}

export type ServiceOptions = {
  projectPath?: string
  host?: string
  port?: number
  token?: string
  config?: Config
}

export type LavocodeService = {
  readonly server: Server
  readonly info: ServiceInfo
  readonly config: Config
  readonly store: SessionStore
  readonly events: EventBus
  readonly runner: SessionRunner
  promptAndWait(sessionId: string, input: RunInput): Promise<string>
  stop(): Promise<void>
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function errorResponse(message: string, status = 500): Response {
  return json({ error: message }, status)
}

function zodResponse(error: ZodError): Response {
  return json({ error: "Invalid request", issues: error.issues }, 400)
}

function matchPath(pathname: string, pattern: string): Record<string, string> | undefined {
  const actual = pathname.split("/").filter(Boolean)
  const expected = pattern.split("/").filter(Boolean)
  if (actual.length !== expected.length) return undefined
  const params: Record<string, string> = {}
  for (let i = 0; i < expected.length; i++) {
    const part = expected[i]!
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(actual[i]!)
    } else if (part !== actual[i]) {
      return undefined
    }
  }
  return params
}

function authorize(request: Request, token: string): boolean {
  const header = request.headers.get("authorization") ?? ""
  return header === `Bearer ${token}`
}

function publicConfig(config: Config): Config {
  const copy = structuredClone(config)
  for (const provider of Object.values(copy.providers)) {
    if (provider) delete provider.apiKey
  }
  return copy
}

function mergeConfig(current: Config, incoming: Config): Config {
  const providers: Config["providers"] = { ...current.providers }
  for (const [id, provider] of Object.entries(incoming.providers) as Array<
    [keyof Config["providers"], Config["providers"][keyof Config["providers"]]]
  >) {
    if (!provider) continue
    const existing = providers[id] ?? {}
    providers[id] = { ...existing, ...provider, apiKey: provider.apiKey ?? existing.apiKey }
  }
  return { ...current, ...incoming, providers }
}

async function ensureDirectory(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isDirectory()) throw new Error(`Not a directory: ${path}`)
}

type SessionSnapshot = NonNullable<ReturnType<SessionStore["detail"]>>

const AGENT_DETAILS: Record<string, { description: string; mode: AgentInfo["mode"] }> = {
  build: { description: "Implements changes with file edits and shell commands.", mode: "primary" },
  plan: { description: "Explores the codebase and produces a read-only plan.", mode: "primary" },
  general: { description: "Research subagent for focused multistep investigations.", mode: "subagent" },
}

function builtInAgents(): AgentInfo[] {
  return ["build", "plan", "general"].flatMap((id) => {
    const agent = AGENTS[id]
    const details = AGENT_DETAILS[id]
    if (!agent || !details) return []
    return [{ id: agent.id, name: agent.name, description: details.description, mode: details.mode }]
  })
}

function exportMarkdown(detail: SessionSnapshot): string {
  const lines: string[] = [
    `# ${detail.session.title}`,
    "",
    `- Session: \`${detail.session.id}\``,
    `- Agent: \`${detail.session.agentId}\``,
    `- Mode: \`${detail.session.mode}\``,
    `- Model: \`${detail.session.modelId}\``,
    `- Created: ${new Date(detail.session.createdAt).toISOString()}`,
    "",
  ]
  for (const message of detail.messages) {
    const parts = detail.parts
      .filter((part) => part.messageId === message.id)
      .sort((left, right) => left.createdAt - right.createdAt)
    if (parts.length === 0) continue
    if (message.role === "user") {
      const text = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (text) lines.push(`## User`, "", text, "")
      continue
    }
    if (message.role === "assistant") {
      const text = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (text) lines.push(`## Assistant`, "", text, "")
      for (const part of parts.filter((item) => item.type === "tool_call")) {
        const name = String(part.metadata.name ?? "tool")
        lines.push(`- Tool: \`${name}\` ${part.text}`)
      }
      if (parts.some((part) => part.type === "tool_call")) lines.push("")
      continue
    }
    for (const part of parts.filter((item) => item.type === "tool_result")) {
      const ok = part.metadata.ok === true
      lines.push(`- Tool result (${ok ? "ok" : "error"}): ${part.text.replaceAll("\n", " ")}`)
    }
  }
  return `${lines.join("\n").trimEnd()}\n`
}

function permissionsSummary(config: Config, store: SessionStore, sessionId?: string): string {
  const permissions = config.permissions as Record<string, unknown>
  const rules: Record<string, string> = {}
  for (const [key, value] of Object.entries(permissions)) {
    if (key === "default" || key === "rules") continue
    if (value === "allow" || value === "ask" || value === "deny") rules[key] = value
  }
  const nested = permissions.rules as Record<string, string> | undefined
  if (nested) Object.assign(rules, nested)

  const lines = ["Permission rules", ""]
  if (typeof permissions.default === "string") lines.push(`default: ${permissions.default}`)
  for (const [pattern, decision] of Object.entries(rules).sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`${pattern}: ${decision}`)
  }
  if (lines.length === 2) lines.push("default: ask")

  lines.push("", "Session grants")
  const grants = store.permissionGrants(sessionId)
  if (grants.length === 0) lines.push("(none)")
  else for (const grant of grants) lines.push(`allow: ${grant}`)
  return `${lines.join("\n")}\n`
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new Error("Request body must be valid JSON")
  }
}

function sseResponse(stream: AsyncGenerator<string>, signal: AbortSignal): Response {
  const encoder = new TextEncoder()
  let closed = false
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of stream) {
          if (closed || signal.aborted) break
          controller.enqueue(encoder.encode(chunk))
        }
      } catch {
        // Client disconnects are normal for event streams.
      } finally {
        if (!closed) {
          closed = true
          try {
            controller.close()
          } catch {
            // Already closed.
          }
        }
      }
    },
    cancel() {
      closed = true
    },
  })
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  })
}

async function* eventSource(store: SessionStore, events: EventBus, request: Request, afterSeq: number) {
  const live = events.stream(request.signal)
  yield ": connected\n\n"
  yield `data: ${JSON.stringify({ type: "status.updated", sessionId: "", text: "connected" })}\n\n`
  // `after=0` means live-only: the TUI loads history through getSession.
  const replayAfter = afterSeq > 0 ? afterSeq : store.latestEventSeq()
  for (const event of store.events(undefined, replayAfter)) {
    yield `data: ${JSON.stringify(event)}\n\n`
  }
  for await (const event of live) {
    yield `data: ${JSON.stringify(event)}\n\n`
  }
}

export async function startService(options: ServiceOptions = {}): Promise<LavocodeService> {
  const projectPath = options.projectPath ? resolve(options.projectPath) : process.cwd()
  await ensureDirectory(projectPath)
  const config = options.config ?? (await loadConfig(projectPath))
  const events = new EventBus()
  const store = new SessionStore(paths.database, (event) => events.publish(event))
  const permissions = new PermissionBroker(config, store, events)
  const runner = new SessionRunner(config, store, events, permissions)
  const token = options.token ?? process.env.LAVOCODE_TOKEN ?? crypto.randomUUID().replaceAll("-", "")
  const host = options.host ?? "127.0.0.1"

  async function route(request: Request, pathname: string): Promise<Response> {
    const method = request.method
    const url = new URL(request.url)

    if (matchPath(pathname, routes.health.path) && method === routes.health.method) {
      return json({ ok: true, version: VERSION })
    }

    if (matchPath(pathname, routes.configGet.path)) {
      if (method === "GET") return json(publicConfig(config))
      if (method === "PUT") {
        const parsed = routes.configPut.body!.parse(await readJson(request))
        Object.assign(config, mergeConfig(config, parsed))
        await saveConfig(config)
        return json(publicConfig(config))
      }
    }

    if (matchPath(pathname, routes.sessionCreate.path) && method === routes.sessionCreate.method) {
      const input = CreateSessionInput.parse(await readJson(request))
      await ensureDirectory(resolve(input.projectPath))
      const modelId = input.modelId ?? input.prompt?.modelId ?? config.defaultModel
      const mode = input.mode ?? input.prompt?.mode
      const session = store.createSession(resolve(input.projectPath), { modelId, mode })
      if (input.prompt) {
        const prompt: PromptInput = {
          ...input.prompt,
          sessionId: session.id,
          projectPath: resolve(input.prompt.projectPath ?? input.projectPath),
          modelId,
          ...(mode ? { mode } : {}),
        }
        store.enqueue(newId("inb"), session.id, "prompt", prompt)
        void runner.run(session.id, prompt as RunInput).catch((error) => {
          events.publish({
            type: "error.raised",
            sessionId: session.id,
            message: error instanceof Error ? error.message : String(error),
          })
        })
      }
      return json(session, 201)
    }

    if (matchPath(pathname, routes.sessionList.path) && method === routes.sessionList.method) {
      const input = SessionListInput.parse(Object.fromEntries(url.searchParams))
      return json(
        store.listSessions({
          projectPath: input.projectPath ? resolve(input.projectPath) : undefined,
          all: input.all,
        }),
      )
    }

    const getParams = matchPath(pathname, routes.sessionGet.path)
    if (getParams && method === routes.sessionGet.method) {
      const detail = store.detail(getParams.id!)
      return detail ? json(SessionDetail.parse(detail)) : errorResponse("Session not found", 404)
    }

    const renameParams = matchPath(pathname, routes.sessionRename.path)
    if (renameParams && method === routes.sessionRename.method) {
      const input = RenameInput.parse(await readJson(request))
      const session = store.renameSession(renameParams.id!, input.title)
      return session ? json(session) : errorResponse("Session not found", 404)
    }

    const deleteParams = matchPath(pathname, routes.sessionDelete.path)
    if (deleteParams && method === routes.sessionDelete.method) {
      return json({ ok: store.deleteSession(deleteParams.id!) })
    }

    const promptParams = matchPath(pathname, routes.sessionPrompt.path)
    if (promptParams && method === routes.sessionPrompt.method) {
      // Parse the body before checking status: reading the request is async, so
      // a concurrent prompt could start running in the meantime. Re-checking
      // afterwards prevents admitting a prompt that this request can no longer
      // execute, which used to leave a stale inbox row behind.
      const raw = await readJson(request)
      const input = routes.sessionPrompt.body!.parse(raw)
      const session = store.getSession(promptParams.id!)
      if (!session) return errorResponse("Session not found", 404)
      if (session.status === "running" || runner.busy(session.id)) {
        return errorResponse(
          `Session ${session.id} is already running. Interrupt it or wait for it to finish before sending another prompt.`,
          409,
        )
      }
      const prompt: PromptInput = {
        ...input,
        sessionId: session.id,
        projectPath: store.projectRoot(session.id)!,
      }
      store.enqueue(input.idempotencyKey ?? newId("inb"), session.id, "prompt", prompt)
      // run() reserves the controller synchronously, so this request either
      // starts the turn or is rejected before another handler can interleave.
      void runner.run(session.id, input as RunInput).catch((error) => {
        events.publish({
          type: "error.raised",
          sessionId: session.id,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return json(store.getSession(session.id))
    }

    const modeParams = matchPath(pathname, routes.sessionMode.path)
    if (modeParams && method === routes.sessionMode.method) {
      const input = ModeInput.parse(await readJson(request))
      if (!store.getSession(modeParams.id!)) return errorResponse("Session not found", 404)
      if (runner.busy(modeParams.id!)) {
        return errorResponse("Session is still running. Interrupt it before changing mode.", 409)
      }
      runner.setMode(modeParams.id!, input.mode as Mode)
      return json(store.getSession(modeParams.id!))
    }

    const modelParams = matchPath(pathname, routes.sessionModel.path)
    if (modelParams && method === routes.sessionModel.method) {
      const input = ModelInput.parse(await readJson(request))
      const session = store.setSessionModel(modelParams.id!, input.modelId)
      if (!session) return errorResponse("Session not found", 404)
      config.defaultModel = input.modelId
      await saveConfig(config)
      return json(session)
    }

    const clearParams = matchPath(pathname, routes.sessionClear.path)
    if (clearParams && method === routes.sessionClear.method) {
      runner.interrupt(clearParams.id!)
      return json({ ok: store.clearSession(clearParams.id!) })
    }

    const compactParams = matchPath(pathname, routes.sessionCompact.path)
    if (compactParams && method === routes.sessionCompact.method) {
      const id = compactParams.id!
      if (!store.getSession(id)) return errorResponse("Session not found", 404)
      if (runner.busy?.(id)) return errorResponse("Session is still running. Interrupt it before compacting.", 409)
      const reason = "manual /compact"
      events.publish({ type: "session.compacting", sessionId: id, phase: "start", reason })
      try {
        return json(store.compactSession(id, { reason }))
      } finally {
        events.publish({ type: "session.compacting", sessionId: id, phase: "end", reason })
      }
    }

    const exportParams = matchPath(pathname, routes.sessionExport.path)
    if (exportParams && method === routes.sessionExport.method) {
      const detail = store.detail(exportParams.id!)
      return detail ? json({ markdown: exportMarkdown(detail) }) : errorResponse("Session not found", 404)
    }

    const interruptParams = matchPath(pathname, routes.sessionInterrupt.path)
    if (interruptParams && method === routes.sessionInterrupt.method) {
      runner.interrupt(interruptParams.id!)
      return json({ ok: true })
    }

    const answerParams = matchPath(pathname, routes.permissionAnswer.path)
    if (answerParams && method === routes.permissionAnswer.method) {
      const input = AnswerInput.parse(await readJson(request))
      return json({ ok: permissions.answer(answerParams.id!, input.decision, input.remember) })
    }

    if (matchPath(pathname, routes.modelsList.path) && method === routes.modelsList.method) {
      return json(await listReadyModels(config))
    }

    if (matchPath(pathname, routes.agents.path) && method === routes.agents.method) {
      return json(builtInAgents())
    }

    const shellParams = matchPath(pathname, routes.shell.path)
    if (shellParams && method === routes.shell.method) {
      const input = ShellInput.parse(await readJson(request))
      if (input.sessionId && !store.getSession(input.sessionId)) return errorResponse("Session not found", 404)
      const cwd = resolve(input.path)
      try {
        await ensureDirectory(cwd)
      } catch (error) {
        return errorResponse(error instanceof Error ? error.message : String(error), 400)
      }
      const sessionId = input.sessionId ?? newId("shl")
      const mode = input.sessionId ? (store.getSession(input.sessionId)?.mode ?? "build") : "build"
      const pattern = `bash(${input.command.trim()})`
      const decision = evaluatePermission(config, store, { sessionId, tool: "bash", pattern }, mode)
      if (decision === "deny") return json({ ok: false, output: permissionReason(decision, pattern) })
      if (decision === "ask" && !input.sessionId) {
        return json({
          ok: false,
          output: `${permissionReason(decision, pattern)}. Pass a sessionId for interactive approval or allow bash in permissions.`,
        })
      }
      const execution = await executeTool(
        bashTool,
        { command: input.command },
        {
          config,
          store,
          permissions,
          root: cwd,
          sessionId,
          mode,
        },
      )
      return json({ ok: execution.ok, output: execution.result })
    }

    if (matchPath(pathname, routes.connect.path) && method === routes.connect.method) {
      const input = ConnectInput.parse(await readJson(request))
      const verified = await checkConnection(config, {
        provider: input.provider as ProviderId,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
        ...(input.baseURL ? { baseURL: input.baseURL } : {}),
      })
      if (!verified.ok) return errorResponse(verified.message, 400)
      if (input.provider === "lavocode" && input.baseURL) config.gatewayURL = input.baseURL
      const providerKey = input.provider as ProviderId
      const provider = config.providers[providerKey] ?? {}
      if (input.apiKey) provider.apiKey = input.apiKey
      if (input.baseURL) provider.baseURL = input.baseURL
      provider.enabled = true
      config.providers[providerKey] = provider
      await saveConfig(config)
      events.publish({ type: "models.updated", models: verified.models })
      return json(publicConfig(config))
    }

    if (matchPath(pathname, routes.projectContext.path) && method === routes.projectContext.method) {
      const input = ContextInput.parse(Object.fromEntries(url.searchParams))
      return json({ text: await projectContext(resolve(input.path)) })
    }

    if (matchPath(pathname, routes.fileSearch.path) && method === routes.fileSearch.method) {
      const input = FileSearchInput.parse(Object.fromEntries(url.searchParams))
      return json(await searchFiles(resolve(input.path), input.query))
    }

    if (matchPath(pathname, routes.permissionsGet.path) && method === routes.permissionsGet.method) {
      const input = PermissionInput.parse(Object.fromEntries(url.searchParams))
      if (input.sessionId && !store.getSession(input.sessionId)) return errorResponse("Session not found", 404)
      return json({ text: permissionsSummary(config, store, input.sessionId) })
    }

    if (matchPath(pathname, routes.events.path) && method === routes.events.method) {
      const after = Number(url.searchParams.get("after") ?? 0)
      return sseResponse(eventSource(store, events, request, Number.isFinite(after) ? after : 0), request.signal)
    }

    return errorResponse("Not found", 404)
  }

  const server = Bun.serve({
    hostname: host,
    port: options.port ?? 0,
    // Event streams are intentionally long-lived. Bun's 10s default idle
    // timeout used to print warnings straight over the fullscreen TUI.
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (!authorize(request, token)) return errorResponse("Unauthorized", 401)
      try {
        return await route(request, url.pathname)
      } catch (error) {
        if (error instanceof ZodError) return zodResponse(error)
        return errorResponse(error instanceof Error ? error.message : String(error))
      }
    },
  })

  const info: ServiceInfo = {
    url: server.url.toString().replace(/\/$/, ""),
    token,
    port: server.port!,
    pid: process.pid,
    startedAt: Date.now(),
  }
  await Bun.write(paths.service, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 })
  await chmod(paths.service, 0o600).catch(() => {})

  let stopped = false
  return {
    server,
    info,
    config,
    store,
    events,
    runner,
    promptAndWait(sessionId, input) {
      store.enqueue(newId("inb"), sessionId, "prompt", input)
      return runner.run(sessionId, input)
    },
    async stop() {
      if (stopped) return
      stopped = true
      server.stop(true)
      store.close()
      await Bun.write(paths.service, "")
    },
  }
}

export async function readServiceInfo(): Promise<ServiceInfo | undefined> {
  const file = Bun.file(paths.service)
  if (!(await file.exists())) return undefined
  try {
    const info = (await file.json()) as ServiceInfo
    if (!info.url || !info.token) return undefined
    const response = await fetch(`${info.url}/health`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1000),
    })
    return response.ok ? info : undefined
  } catch {
    return undefined
  }
}
