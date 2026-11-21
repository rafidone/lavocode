import { chmod, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { ZodError } from "zod"
import { type Config, type Mode, newId, VERSION, type ProviderId, type PromptInput } from "@lavocode/schema"
import { EventBus, loadConfig, paths, PermissionBroker, saveConfig, SessionStore } from "@lavocode/core"
import { listModels } from "@lavocode/providers"
import {
  AnswerInput,
  ConnectInput,
  ContextInput,
  CreateSessionInput,
  FileSearchInput,
  ModeInput,
  routes,
  SessionDetail,
} from "@lavocode/protocol/routes"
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
  yield ": connected\n\n"
  yield `data: ${JSON.stringify({ type: "status.updated", sessionId: "", text: "connected" })}\n\n`
  for (const event of store.events(undefined, afterSeq)) {
    yield `data: ${JSON.stringify(event)}\n\n`
  }
  for await (const event of events.stream(request.signal)) {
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
      const session = store.createSession(resolve(input.projectPath))
      return json(session, 201)
    }

    if (matchPath(pathname, routes.sessionList.path) && method === routes.sessionList.method) {
      return json(store.listSessions())
    }

    const getParams = matchPath(pathname, routes.sessionGet.path)
    if (getParams && method === routes.sessionGet.method) {
      const detail = store.detail(getParams.id!)
      return detail ? json(SessionDetail.parse(detail)) : errorResponse("Session not found", 404)
    }

    const promptParams = matchPath(pathname, routes.sessionPrompt.path)
    if (promptParams && method === routes.sessionPrompt.method) {
      const session = store.getSession(promptParams.id!)
      if (!session) return errorResponse("Session not found", 404)
      const raw = await readJson(request)
      const input = routes.sessionPrompt.body!.parse(raw)
      const prompt: PromptInput = {
        ...input,
        sessionId: session.id,
        projectPath: store.projectRoot(session.id)!,
      }
      store.enqueue(input.idempotencyKey ?? newId("inb"), session.id, "prompt", prompt)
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
      runner.setMode(modeParams.id!, input.mode as Mode)
      return json(store.getSession(modeParams.id!))
    }

    const interruptParams = matchPath(pathname, routes.sessionInterrupt.path)
    if (interruptParams && method === routes.sessionInterrupt.method) {
      runner.interrupt(interruptParams.id!)
      return json({ ok: true })
    }

    const permissionParams = matchPath(pathname, routes.permissionAnswer.path)
    if (permissionParams && method === routes.permissionAnswer.method) {
      const input = AnswerInput.parse(await readJson(request))
      return json({ ok: permissions.answer(permissionParams.id!, input.decision, input.remember) })
    }

    if (matchPath(pathname, routes.modelsList.path) && method === routes.modelsList.method) {
      return json(await listModels(config))
    }

    if (matchPath(pathname, routes.connect.path) && method === routes.connect.method) {
      const input = ConnectInput.parse(await readJson(request))
      if (input.provider === "lavocode" && input.baseURL) config.gatewayURL = input.baseURL
      const providerKey = input.provider as ProviderId
      const provider = config.providers[providerKey] ?? {}
      if (input.apiKey) provider.apiKey = input.apiKey
      if (input.baseURL) provider.baseURL = input.baseURL
      provider.enabled = true
      config.providers[providerKey] = provider
      await saveConfig(config)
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

    if (matchPath(pathname, routes.events.path) && method === routes.events.method) {
      const after = Number(url.searchParams.get("after") ?? 0)
      return sseResponse(eventSource(store, events, request, Number.isFinite(after) ? after : 0), request.signal)
    }

    return errorResponse("Not found", 404)
  }

  const server = Bun.serve({
    hostname: host,
    port: options.port ?? 0,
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
      server.stop(true)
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
