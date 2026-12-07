import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Config, StreamChunk, StreamInput } from "@lavocode/schema"
import { z } from "zod"

type ServiceStatus = {
  status: "ready" | "unconfigured" | "unavailable"
  message: string
}

type ServiceCredentials = {
  url: string
  authorization: string
}

type ServiceEvent = {
  type: string
  data?: Record<string, unknown>
}

export type OpenCodeServiceCatalog = {
  status: ServiceStatus["status"]
  message: string
  ids: Set<string>
}

const ServiceFile = z.object({
  url: z.string().min(1).optional(),
  password: z.string().min(1),
})

const ServiceEventSchema = z.object({
  type: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
})

const ServiceModelSchema = z.object({
  modelID: z.string(),
  providerID: z.string(),
  status: z.string().optional(),
  enabled: z.boolean().optional(),
  cost: z.array(z.object({ input: z.number().optional(), output: z.number().optional() }).passthrough()).optional(),
  capabilities: z.object({ tools: z.boolean().optional() }).passthrough().optional(),
})

const ServiceCatalogSchema = z.object({
  data: z.array(ServiceModelSchema),
})

const READINESS_TTL_MS = 5_000
const REQUEST_TIMEOUT_MS = 1_500
const EVENT_SUBSCRIBE_DELAY_MS = 100
const CONVERSATION_INSTRUCTION_KEY = "lavocode-conversation"
const CONVERSATION_INSTRUCTION = [
  "Lavocode session guidance:",
  "If the latest user message is conversational (a greeting, a yes/no capability question, or casual chat)",
  "and does not reference files, code, commands, or a concrete task, answer it directly in one short reply.",
  "Do not call tools, do not use the question tool, and do not ask clarifying questions when a reasonable",
  "interpretation is available. Only use tools when the request needs file, shell, or project access.",
].join(" ")
// Session rules layer on top of the agent's defaults, so this only removes the
// question tool without widening access to anything else.
const SERVICE_PERMISSIONS = [
  // Lavocode has no UI for the service's question tool. Allowing it can leave a
  // session waiting for an answer that never arrives, which looks like a hang.
  { action: "question", resource: "*", effect: "deny" },
] as const

let credentialsCache: { at: number; value?: ServiceCredentials } | undefined
let readinessCache: { at: number; value: ServiceStatus } | undefined
let catalogCache: { at: number; value: OpenCodeServiceCatalog } | undefined

export function clearOpenCodeServiceCache(): void {
  credentialsCache = undefined
  readinessCache = undefined
  catalogCache = undefined
}

function stateServicePath(): string {
  const stateHome = process.env.XDG_STATE_HOME
  return stateHome
    ? join(stateHome, "opencode", "service.json")
    : join(homedir(), ".local", "state", "opencode", "service.json")
}

function configServicePath(): string {
  const configHome = process.env.XDG_CONFIG_HOME
  return configHome
    ? join(configHome, "opencode", "service.json")
    : join(homedir(), ".config", "opencode", "service.json")
}

async function readJsonFile(path: string): Promise<Record<string, unknown>> {
  if (!existsSync(path)) return {}
  try {
    const value: unknown = JSON.parse(await Bun.file(path).text())
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function normalizeServiceURL(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"]
    if (!loopback.includes(url.hostname)) return undefined
    return url.toString().replace(/\/$/, "")
  } catch {
    return undefined
  }
}

async function serviceCredentials(): Promise<ServiceCredentials | undefined> {
  const now = Date.now()
  if (credentialsCache && now - credentialsCache.at < READINESS_TTL_MS) return credentialsCache.value

  const state = await readJsonFile(stateServicePath())
  const config = await readJsonFile(configServicePath())
  const parsed = ServiceFile.safeParse({ ...config, ...state })
  const url = normalizeServiceURL(
    process.env.OPENCODE_SERVICE_URL ?? (parsed.success ? parsed.data.url : undefined) ?? "",
  )
  const password = process.env.OPENCODE_SERVICE_PASSWORD ?? (parsed.success ? parsed.data.password : undefined)
  const value = url && password ? { url, authorization: basicAuthorization(password) } : undefined
  credentialsCache = { at: now, value }
  return value
}

function basicAuthorization(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
}

async function serviceFetch(
  credentials: ServiceCredentials,
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
): Promise<Response> {
  return fetch(`${credentials.url}${path}`, {
    ...init,
    headers: {
      authorization: credentials.authorization,
      ...init.headers,
    },
  })
}

export async function opencodeServiceStatus(): Promise<ServiceStatus> {
  const cached = readinessCache
  if (cached && Date.now() - cached.at < READINESS_TTL_MS) return cached.value

  const credentials = await serviceCredentials()
  let value: ServiceStatus
  if (!credentials) {
    value = {
      status: "unconfigured",
      message: "OpenCode service is not configured. Start OpenCode with `opencode serve`.",
    }
  } else {
    try {
      const response = await serviceFetch(credentials, "/api/config", {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      value = response.ok
        ? { status: "ready", message: "OpenCode service ready" }
        : {
            status: "unavailable",
            message: `OpenCode service returned HTTP ${response.status}. Start OpenCode with \`opencode serve\`.`,
          }
    } catch {
      value = {
        status: "unavailable",
        message: "OpenCode service is unreachable. Start OpenCode with `opencode serve`.",
      }
    }
  }
  readinessCache = { at: Date.now(), value }
  return value
}

export async function opencodeServiceCatalog(): Promise<OpenCodeServiceCatalog> {
  const cached = catalogCache
  if (cached && Date.now() - cached.at < READINESS_TTL_MS) return cached.value

  const credentials = await serviceCredentials()
  let value: OpenCodeServiceCatalog
  if (!credentials) {
    value = {
      status: "unconfigured",
      message: "OpenCode service is not configured. Start OpenCode with `opencode serve`.",
      ids: new Set(),
    }
  } else {
    try {
      const response = await serviceFetch(credentials, "/api/model", {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!response.ok) {
        value = {
          status: "unavailable",
          message: `OpenCode service returned HTTP ${response.status} while listing models. Start OpenCode with \`opencode serve\`.`,
          ids: new Set(),
        }
      } else {
        const parsed = ServiceCatalogSchema.safeParse(await response.json())
        if (!parsed.success) {
          value = {
            status: "unavailable",
            message: "OpenCode service returned an unexpected model catalog. Start OpenCode with `opencode serve`.",
            ids: new Set(),
          }
        } else {
          const ids = new Set<string>()
          for (const model of parsed.data.data) {
            const free = (model.cost ?? []).some((cost) => cost.input === 0 && cost.output === 0)
            if (
              model.providerID !== "opencode" ||
              model.status !== "active" ||
              model.enabled !== true ||
              !free ||
              model.capabilities?.tools !== true
            ) {
              continue
            }
            ids.add(model.modelID)
          }
          value = { status: "ready", message: "OpenCode free model ready", ids }
        }
      }
    } catch {
      value = {
        status: "unavailable",
        message: "OpenCode service is unreachable. Start OpenCode with `opencode serve`.",
        ids: new Set(),
      }
    }
  }
  catalogCache = { at: Date.now(), value }
  return value
}

function lastUserText(input: StreamInput): string {
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const message = input.messages[index]
    if (message?.role !== "user") continue
    const text = message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
      .trim()
    if (text) return text
  }
  return ""
}

async function createServiceSession(
  credentials: ServiceCredentials,
  directory: string,
  signal: AbortSignal,
): Promise<string> {
  const response = await serviceFetch(credentials, "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ directory, title: "Lavocode" }),
    signal,
  })
  if (!response.ok) throw new Error(`OpenCode service returned HTTP ${response.status}`)
  const payload = (await response.json()) as { data?: { id?: string } }
  const id = payload.data?.id
  if (!id) throw new Error("OpenCode service did not return a session")
  return id
}

async function selectServiceModel(
  credentials: ServiceCredentials,
  sessionId: string,
  model: string,
  signal: AbortSignal,
): Promise<void> {
  const response = await serviceFetch(credentials, `/api/session/${encodeURIComponent(sessionId)}/model`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: { id: model, providerID: "opencode" } }),
    signal,
  })
  if (!response.ok) throw new Error(`OpenCode service rejected model ${model} (HTTP ${response.status})`)
}

/**
 * Make the remote session behave well for a TUI without its own tool UI.
 * Both requests are best-effort so older service versions keep working.
 */
async function prepareServiceSession(
  credentials: ServiceCredentials,
  sessionId: string,
  signal: AbortSignal,
): Promise<void> {
  const encoded = encodeURIComponent(sessionId)
  const requests = [
    serviceFetch(
      credentials,
      `/api/experimental/session/${encoded}/instructions/entries/${encodeURIComponent(CONVERSATION_INSTRUCTION_KEY)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: CONVERSATION_INSTRUCTION }),
        signal,
      },
    ),
    serviceFetch(credentials, `/api/session/${encoded}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissions: SERVICE_PERMISSIONS }),
      signal,
    }),
  ]
  const results = await Promise.allSettled(requests)
  for (const result of results) {
    if (result.status === "fulfilled") {
      try {
        await result.value.body?.cancel()
      } catch {}
    }
  }
}

function eventStreamURL(): string {
  const url = new URL("http://opencode.local/api/event")
  for (const type of [
    "session.text.delta",
    "session.reasoning.delta",
    "session.usage.updated",
    "session.step.ended",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
  ]) {
    url.searchParams.append("types", type)
  }
  return `${url.pathname}${url.search}`
}

async function* readServiceEvents(response: Response, signal: AbortSignal): AsyncGenerator<ServiceEvent> {
  const reader = response.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder()
  let buffer = ""
  let dataLines: string[] = []

  const parseFrame = (): ServiceEvent | undefined => {
    const data = dataLines.join("\n")
    dataLines = []
    if (!data) return undefined
    try {
      const parsed = ServiceEventSchema.safeParse(JSON.parse(data))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf("\n")
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "")
        buffer = buffer.slice(newline + 1)
        if (!line) {
          const event = parseFrame()
          if (event) yield event
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart())
        }
        newline = buffer.indexOf("\n")
      }
    }
    const event = parseFrame()
    if (event && !signal.aborted) yield event
  } finally {
    try {
      await reader.cancel()
    } catch {}
  }
}

function numericToken(data: Record<string, unknown>, key: "input" | "output"): number {
  const tokens = data.tokens
  if (!tokens || typeof tokens !== "object") return 0
  const value = (tokens as Record<string, unknown>)[key]
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

async function cleanupServiceSession(
  credentials: ServiceCredentials,
  sessionId: string,
  interrupted: boolean,
): Promise<void> {
  try {
    if (interrupted) {
      await serviceFetch(credentials, `/api/session/${encodeURIComponent(sessionId)}/interrupt`, {
        method: "POST",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    }
    await serviceFetch(credentials, `/api/session/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {}
}

export async function* streamOpenCodeService(
  model: string,
  input: StreamInput,
  config: Config,
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  void config
  const credentials = await serviceCredentials()
  if (!credentials) {
    yield {
      type: "error",
      message: "OpenCode service is not configured. Start OpenCode with `opencode serve`, then try again.",
    }
    return
  }

  const operation = new AbortController()
  const forwardAbort = () => operation.abort(signal?.reason)
  if (signal?.aborted) forwardAbort()
  else signal?.addEventListener("abort", forwardAbort, { once: true })

  let sessionId: string | undefined
  let usageEmitted = false
  let finishEmitted = false
  try {
    sessionId = await createServiceSession(credentials, input.projectPath ?? process.cwd(), operation.signal)
    await selectServiceModel(credentials, sessionId, model, operation.signal)
    await prepareServiceSession(credentials, sessionId, operation.signal)
    await Bun.sleep(EVENT_SUBSCRIBE_DELAY_MS)

    const events = await serviceFetch(credentials, eventStreamURL(), { signal: operation.signal })
    if (!events.ok) throw new Error(`OpenCode service event stream returned HTTP ${events.status}`)

    const text = lastUserText(input)
    if (!text) throw new Error("No user prompt was provided to OpenCode")

    const prompt = await serviceFetch(credentials, `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: operation.signal,
    })
    if (!prompt.ok) throw new Error(`OpenCode service rejected the prompt (HTTP ${prompt.status})`)

    for await (const event of readServiceEvents(events, operation.signal)) {
      if (event.data?.sessionID !== sessionId) continue
      switch (event.type) {
        case "session.text.delta": {
          const delta = event.data.delta
          if (typeof delta === "string" && delta) yield { type: "text.delta", text: delta }
          break
        }
        case "session.reasoning.delta": {
          const delta = event.data.delta
          if (typeof delta === "string" && delta) yield { type: "reasoning.delta", text: delta }
          break
        }
        case "session.usage.updated":
        case "session.step.ended": {
          if (usageEmitted) break
          const inputTokens = numericToken(event.data, "input")
          const outputTokens = numericToken(event.data, "output")
          if (inputTokens > 0 || outputTokens > 0) {
            usageEmitted = true
            yield { type: "usage", inputTokens, outputTokens }
          }
          break
        }
        case "session.execution.succeeded":
        case "session.execution.interrupted": {
          finishEmitted = true
          yield { type: "finish", reason: "stop" }
          return
        }
        case "session.execution.failed": {
          yield { type: "error", message: "OpenCode could not complete the prompt. Check the OpenCode service logs." }
          return
        }
        default:
          break
      }
    }
    if (!finishEmitted && !operation.signal.aborted) yield { type: "finish", reason: "stop" }
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    yield { type: "error", message }
  } finally {
    signal?.removeEventListener("abort", forwardAbort)
    const interrupted = signal?.aborted === true
    operation.abort()
    if (sessionId) await cleanupServiceSession(credentials, sessionId, interrupted)
  }
}
