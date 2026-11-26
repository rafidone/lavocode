import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Config, ModelInfo, ProviderId, StreamChunk, StreamInput } from "@lavocode/schema"
import { withTimeoutSignal, streamTimeoutMs } from "./abort.js"
import { anthropic } from "./anthropic.js"
import { catalogFor, MODEL_CATALOG } from "./catalog.js"
import { gemini } from "./gemini.js"
import { ollama } from "./ollama.js"
import { openAICompatible } from "./openai-compatible.js"
import type { Provider, ProviderContext } from "./types.js"

const MODEL_FETCH_TIMEOUT_MS = 1200
const CONNECTION_TIMEOUT_MS = 2000

export type ConnectionInput = {
  provider: ProviderId
  apiKey?: string
  baseURL?: string
}

export type ConnectionCheck = {
  ok: boolean
  message: string
  models: ModelInfo[]
}

export function parseModel(modelId: string): { provider: ProviderId; model: string } {
  const separator = modelId.indexOf(":")
  if (separator === -1) return { provider: "lavocode", model: modelId }
  return { provider: modelId.slice(0, separator) as ProviderId, model: modelId.slice(separator + 1) }
}

function dedupe(models: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>()
  return models.filter((model) => {
    if (seen.has(model.id)) return false
    seen.add(model.id)
    return true
  })
}

function canonicalModelId(provider: ProviderId, modelId: string): string {
  const known = MODEL_CATALOG.find(
    (model) =>
      model.provider === provider &&
      (model.id === modelId || model.id === `${provider}:${modelId}` || model.id === `${provider}/${modelId}`),
  )
  return known?.id ?? `${provider}:${modelId}`
}

function friendlyModelName(provider: ProviderId, modelId: string): string {
  const known = MODEL_CATALOG.find(
    (model) =>
      model.provider === provider &&
      (model.id === modelId || model.id === `${provider}:${modelId}` || model.id === `${provider}/${modelId}`),
  )
  return known?.name ?? modelId
}

function fromOpenAIModels(provider: ProviderId, models: Array<{ id: string; context_length?: number }>): ModelInfo[] {
  return models
    .filter((model) => typeof model.id === "string" && model.id.length > 0)
    .map((model) => ({
      id: canonicalModelId(provider, model.id),
      provider,
      name: friendlyModelName(provider, model.id),
      contextWindow: model.context_length ?? 128000,
      tools: true,
      reasoning: false,
      costTier: provider === "lavocode" ? "free" : "paid",
    }))
}

async function fetchModels(response: Response): Promise<Array<{ id: string; context_length?: number }>> {
  const payload = (await response.json()) as { data?: Array<{ id: string; context_length?: number }> }
  return payload.data ?? []
}

type OpenCodeModelMeta = { recommendedApi?: string; baseURL?: string; reasoningField?: string }
const opencodeMeta = new Map<string, OpenCodeModelMeta>()
let opencodeCatalogCache: { at: number; models: ModelInfo[] } | undefined
const OPENCODE_CATALOG_TTL_MS = 60_000

function opencodeDbPath(): string {
  const xdg = process.env.XDG_DATA_HOME
  if (xdg) return join(xdg, "opencode", "opencode.db")
  return join(homedir(), ".local", "share", "opencode", "opencode.db")
}

function opencodeApiKey(config: Config): string | undefined {
  return config.providers.opencode?.apiKey || process.env.OPENCODE_API_KEY || undefined
}

function opencodeHeaders(config: Config, sessionID?: string): Record<string, string> {
  const key = opencodeApiKey(config)
  const headers: Record<string, string> = {
    "User-Agent": "opencode/lavocode",
    "x-opencode-client": "lavocode",
  }
  if (sessionID) {
    headers["x-opencode-session-id"] = sessionID
    headers["x-opencode-session"] = sessionID
    headers["x-opencode-request"] = sessionID
  }
  if (key) headers.authorization = `Bearer ${key}`
  return headers
}

function loadOpenCodeCatalog(): ModelInfo[] {
  const now = Date.now()
  if (opencodeCatalogCache && now - opencodeCatalogCache.at < OPENCODE_CATALOG_TTL_MS) {
    return opencodeCatalogCache.models
  }
  const dbPath = opencodeDbPath()
  if (!existsSync(dbPath)) {
    opencodeCatalogCache = { at: now, models: [] }
    return []
  }
  try {
    const db = new Database(dbPath, { readonly: true })
    try {
      const row = db.query("SELECT value FROM kv WHERE key = ?").get("models-dev:v2:catalog") as
        | { value: string }
        | undefined
      if (!row?.value) {
        opencodeCatalogCache = { at: now, models: [] }
        return []
      }
      const data = JSON.parse(row.value) as { body?: string }
      const body = typeof data.body === "string" ? JSON.parse(data.body) : data.body
      const prov = (body as any)?.opencode
      const models = (prov?.models ?? {}) as Record<string, any>
      const out: ModelInfo[] = []
      for (const [id, m] of Object.entries(models)) {
        if (m?.type !== "chat") continue
        const rec = m.recommended_api as string | undefined
        const recApi = rec ? m.api?.[rec] : undefined
        const baseURL = typeof recApi?.base_url === "string" ? recApi.base_url : undefined
        const reasoningField = recApi?.compatibility?.reasoning_field as string | undefined
        opencodeMeta.set(`opencode:${id}`, { recommendedApi: rec, baseURL, reasoningField })
        const caps = m.capabilities ?? {}
        const limit = m.limit ?? {}
        const textCost = m.cost?.text ?? {}
        const inputPrice = Number(textCost?.input?.price ?? 0)
        const outputPrice = Number(textCost?.output?.price ?? 0)
        const free = inputPrice === 0 && outputPrice === 0
        out.push({
          id: `opencode:${id}`,
          provider: "opencode",
          name: typeof m.name === "string" ? m.name : id,
          contextWindow: Number(limit.context ?? 128000),
          tools: Boolean(caps?.tools?.supported ?? true),
          reasoning: Boolean(caps?.reasoning?.supported ?? false),
          costTier: free ? "free" : "paid",
        })
      }
      opencodeCatalogCache = { at: now, models: out }
      return out
    } finally {
      db.close()
    }
  } catch {
    opencodeCatalogCache = { at: now, models: [] }
    return []
  }
}

const openAICompatibleProvider = (id: ProviderId, baseURL: (config: Config) => string): Provider => ({
  id,
  async listModels(config) {
    const apiKey = config.providers[id]?.apiKey || (id === "opencode" ? opencodeApiKey(config) : undefined)
    if (!apiKey && id !== "lavocode" && id !== "opencode") return []
    if (id === "opencode") {
      const local = loadOpenCodeCatalog()
      const url = `${baseURL(config).replace(/\/$/, "")}/models`
      const headers = opencodeHeaders(config)
      try {
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
        if (!response.ok) return dedupe([...local, ...catalogFor("opencode")])
        const dynamic = fromOpenAIModels("opencode", await fetchModels(response))
        // prefer local OpenCode catalog metadata, then static catalog, then dynamic
        return dedupe([...local, ...catalogFor("opencode"), ...dynamic])
      } catch {
        return dedupe([...local, ...catalogFor("opencode")])
      }
    }
    const url = `${baseURL(config).replace(/\/$/, "")}/models`
    const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {}
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
      // A reachable gateway without a models endpoint can still serve the known
      // catalog. A gateway that cannot be reached at all must not advertise models.
      if (!response.ok) return id === "lavocode" ? catalogFor(id) : []
      const dynamic = fromOpenAIModels(id, await fetchModels(response))
      if (id !== "lavocode") return dynamic
      return dedupe([...catalogFor(id), ...dynamic])
    } catch {
      return []
    }
  },
  stream(model, input, config, signal) {
    if (id === "opencode") {
      const meta = opencodeMeta.get(input.modelId) ?? opencodeMeta.get(`opencode:${model}`)
      const api = meta?.recommendedApi ?? "chat-completions"
      const key = opencodeApiKey(config)
      const base = meta?.baseURL ?? baseURL(config)
      const ctx = contextFor("opencode", model, input, config, base, key, signal)
      ctx.headers = opencodeHeaders(config)
      if (api === "messages") return anthropic(ctx)
      if (api !== "chat-completions") {
        return (async function* () {
          yield {
            type: "error" as const,
            message: `OpenCode model ${input.modelId} uses ${api} API, which is not yet supported in Lavocode.`,
          }
        })()
      }
      return openAICompatible(ctx)
    }
    return openAICompatible(contextFor(id, model, input, config, baseURL(config), config.providers[id]?.apiKey, signal))
  },
})

function contextFor(
  provider: ProviderId,
  model: string,
  input: StreamInput,
  config: Config,
  baseURL: string,
  apiKey?: string,
  signal?: AbortSignal,
): ProviderContext {
  return { provider, model, input, config, baseURL, apiKey, signal }
}

const openAIBaseURLs: Partial<Record<ProviderId, (config: Config) => string>> = {
  lavocode: (config) => `${config.gatewayURL}/v1`,
  opencode: () => "https://opencode.ai/inference/openai/v1",
  openrouter: () => "https://openrouter.ai/api/v1",
  groq: () => "https://api.groq.com/openai/v1",
  openai: () => "https://api.openai.com/v1",
}

const providers: Record<ProviderId, Provider> = {
  lavocode: openAICompatibleProvider("lavocode", (config) => `${config.gatewayURL}/v1`),
  opencode: openAICompatibleProvider("opencode", () => "https://opencode.ai/inference/openai/v1"),
  openrouter: openAICompatibleProvider("openrouter", () => "https://openrouter.ai/api/v1"),
  groq: openAICompatibleProvider("groq", () => "https://api.groq.com/openai/v1"),
  openai: openAICompatibleProvider("openai", () => "https://api.openai.com/v1"),
  gemini: {
    id: "gemini",
    async listModels(config) {
      const apiKey = config.providers.gemini?.apiKey
      if (!apiKey) return []
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
        if (!response.ok) return []
        const payload = (await response.json()) as { models?: Array<{ name?: string }> }
        return (payload.models ?? [])
          .map((model) => model.name?.replace(/^models\//, ""))
          .filter((model): model is string => Boolean(model))
          .map((modelId) => ({
            id: canonicalModelId("gemini", modelId),
            provider: "gemini" as const,
            name: friendlyModelName("gemini", modelId),
            contextWindow: 1048576,
            tools: true,
            reasoning: false,
            costTier: "free" as const,
          }))
      } catch {
        return []
      }
    },
    stream(model, input, config, signal) {
      return gemini(
        contextFor(
          "gemini",
          model,
          input,
          config,
          "https://generativelanguage.googleapis.com",
          config.providers.gemini?.apiKey,
          signal,
        ),
      )
    },
  },
  anthropic: {
    id: "anthropic",
    async listModels(config) {
      const apiKey = config.providers.anthropic?.apiKey
      if (!apiKey) return []
      try {
        const response = await fetch("https://api.anthropic.com/v1/models", {
          headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS),
        })
        if (!response.ok) return []
        const payload = (await response.json()) as { data?: Array<{ id: string }> }
        return (payload.data ?? []).map((model) => ({
          id: canonicalModelId("anthropic", model.id),
          provider: "anthropic" as const,
          name: friendlyModelName("anthropic", model.id),
          contextWindow: 200000,
          tools: true,
          reasoning: true,
          costTier: "paid" as const,
        }))
      } catch {
        return []
      }
    },
    stream(model, input, config, signal) {
      return anthropic(
        contextFor(
          "anthropic",
          model,
          input,
          config,
          "https://api.anthropic.com",
          config.providers.anthropic?.apiKey,
          signal,
        ),
      )
    },
  },
  ollama: {
    id: "ollama",
    async listModels(config) {
      const baseURL = ollamaBaseURL(config)
      try {
        const response = await fetch(`${baseURL}/api/tags`, {
          signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS),
        })
        if (!response.ok) return []
        const payload = (await response.json()) as {
          models?: Array<{ name: string; details?: { context_length?: number } }>
        }
        return (payload.models ?? [])
          .filter((model) => typeof model.name === "string" && model.name.length > 0)
          .map((model) => ({
            id: `ollama:${model.name}`,
            provider: "ollama" as const,
            name: model.name,
            contextWindow: model.details?.context_length ?? 32768,
            tools: true,
            reasoning: false,
            costTier: "local" as const,
          }))
      } catch {
        return []
      }
    },
    stream(model, input, config, signal) {
      return ollama(contextFor("ollama", model, input, config, ollamaBaseURL(config), undefined, signal))
    },
  },
}

function ollamaBaseURL(config: Config): string {
  return (config.providers.ollama?.baseURL ?? "http://127.0.0.1:11434").replace(/\/$/, "")
}

export function getProvider(id: ProviderId): Provider {
  return providers[id]
}

const modelCache = new Map<string, { at: number; models: ModelInfo[] }>()
const inflightModels = new Map<string, Promise<ModelInfo[]>>()
const MODEL_CACHE_TTL_MS = 30_000

function modelCacheKey(config: Config): string {
  return JSON.stringify({
    gatewayURL: config.gatewayURL,
    providers: Object.fromEntries(
      (Object.keys(providers) as ProviderId[]).map((id) => [
        id,
        {
          enabled: config.providers[id]?.enabled !== false,
          apiKey: Boolean(config.providers[id]?.apiKey),
          baseURL: config.providers[id]?.baseURL ?? "",
        },
      ]),
    ),
  })
}

export function clearModelCache() {
  modelCache.clear()
  inflightModels.clear()
}

export async function listModels(config: Config): Promise<ModelInfo[]> {
  const key = modelCacheKey(config)
  const cached = modelCache.get(key)
  if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) return cached.models
  const pending = inflightModels.get(key)
  if (pending) return pending
  const task = (async () => {
    const groups = await Promise.all(
      (Object.keys(providers) as ProviderId[]).map(async (id) => {
        const setting = config.providers[id]
        if (setting?.enabled === false) return []
        if (id !== "lavocode" && id !== "ollama" && id !== "opencode" && !setting?.apiKey) return []
        return providers[id].listModels(config)
      }),
    )
    const models = dedupe(groups.flat())
    modelCache.set(key, { at: Date.now(), models })
    return models
  })().finally(() => {
    inflightModels.delete(key)
  })
  inflightModels.set(key, task)
  return task
}

async function fetchOllamaNames(baseURL: string): Promise<string[]> {
  try {
    const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
    if (!response.ok) return []
    const payload = (await response.json()) as { models?: Array<{ name?: string }> }
    return (payload.models ?? []).map((model) => model.name).filter((name): name is string => Boolean(name))
  } catch {
    return []
  }
}

export async function unavailableReason(modelId: string, config: Config): Promise<string | undefined> {
  const { provider } = parseModel(modelId)
  const providerImpl = providers[provider]
  if (!providerImpl) {
    return `Unknown provider "${provider}". Run /models to choose an available model.`
  }

  const setting = config.providers[provider]
  if (setting?.enabled === false) {
    return `Provider ${provider} is disabled in configuration. Run /connect ${provider} to enable it.`
  }

  if (provider === "lavocode") {
    const baseURL = config.gatewayURL.replace(/\/$/, "")
    if (!baseURL) return "Lavocode gateway is not configured. Run /connect lavocode <url>."
    const models = await listModels(config)
    if (models.some((item) => item.provider === "lavocode")) return undefined
    return `Lavocode gateway at ${baseURL} is unreachable. Run /connect lavocode <url> or choose another provider with /models.`
  }

  if (provider === "ollama") {
    const baseURL = ollamaBaseURL(config)
    let installed: string[]
    try {
      const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = (await response.json()) as { models?: Array<{ name?: string }> }
      installed = (payload.models ?? []).map((model) => model.name).filter((name): name is string => Boolean(name))
    } catch {
      return `Ollama is unreachable at ${baseURL}. Start Ollama or run /connect ollama <base-url>.`
    }
    const requested = modelId.startsWith("ollama:") ? modelId.slice("ollama:".length) : modelId
    if (!installed.includes(requested) && !installed.includes(`${requested}:latest`)) {
      return `Ollama model "${requested}" is not installed. Run /models to choose an installed model.`
    }
    return undefined
  }

  if (provider === "opencode") {
    const models = await listModels(config)
    if (models.some((item) => item.provider === "opencode")) return undefined
    return "OpenCode provider is unreachable. Check your connection or run /connect opencode <api-key>."
  }

  if (!setting?.apiKey) {
    return `No API key configured for ${provider}. Run /connect ${provider} <api-key>.`
  }
  return undefined
}

function candidateConfig(config: Config, input: ConnectionInput): Config {
  const providersConfig = { ...config.providers }
  const existing = providersConfig[input.provider] ?? {}
  providersConfig[input.provider] = {
    ...existing,
    enabled: true,
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    ...(input.baseURL ? { baseURL: input.baseURL } : {}),
  }
  return {
    ...config,
    ...(input.provider === "lavocode" && input.baseURL ? { gatewayURL: input.baseURL } : {}),
    providers: providersConfig,
  }
}

async function probeConnection(input: ConnectionInput, candidate: Config): Promise<{ ok: boolean; message: string }> {
  const base = (input.baseURL ?? "").replace(/\/$/, "")
  try {
    if (input.provider === "lavocode") {
      const response = await fetch(`${base || candidate.gatewayURL.replace(/\/$/, "")}/v1/models`, {
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "Lavocode gateway reachable" }
        : { ok: false, message: `Lavocode gateway returned HTTP ${response.status}. Check the URL and try again.` }
    }
    if (input.provider === "ollama") {
      const response = await fetch(`${base || ollamaBaseURL(candidate)}/api/tags`, {
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "Ollama reachable" }
        : { ok: false, message: `Ollama returned HTTP ${response.status}. Check the base URL and try again.` }
    }
    if (input.provider === "opencode") {
      const url = `${base || "https://opencode.ai/inference/openai/v1"}/models`
      const key = candidate.providers.opencode?.apiKey
      const response = await fetch(url, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "OpenCode provider reachable" }
        : { ok: false, message: `OpenCode provider returned HTTP ${response.status}. Check the connection or API key.` }
    }
    if (input.provider === "gemini") {
      const apiKey = candidate.providers.gemini?.apiKey ?? ""
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS) },
      )
      return response.ok
        ? { ok: true, message: "Gemini key accepted" }
        : { ok: false, message: `Gemini rejected the key (HTTP ${response.status}). Run /connect gemini <api-key>.` }
    }
    if (input.provider === "anthropic") {
      const response = await fetch("https://api.anthropic.com/v1/models", {
        headers: {
          "x-api-key": candidate.providers.anthropic?.apiKey ?? "",
          "anthropic-version": "2023-06-01",
        },
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "Anthropic key accepted" }
        : {
            ok: false,
            message: `Anthropic rejected the key (HTTP ${response.status}). Run /connect anthropic <api-key>.`,
          }
    }
    const url = openAIBaseURLs[input.provider]?.(candidate)
    if (!url) return { ok: false, message: `Unsupported provider: ${input.provider}` }
    const response = await fetch(`${url.replace(/\/$/, "")}/models`, {
      headers: { authorization: `Bearer ${candidate.providers[input.provider]?.apiKey ?? ""}` },
      signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
    })
    return response.ok
      ? { ok: true, message: `${input.provider} key accepted` }
      : {
          ok: false,
          message: `${input.provider} rejected the key (HTTP ${response.status}). Run /connect ${input.provider} <api-key>.`,
        }
  } catch {
    return {
      ok: false,
      message: `${input.provider} is unreachable. Check the URL, network, or API key and try again.`,
    }
  }
}

export async function checkConnection(config: Config, input: ConnectionInput): Promise<ConnectionCheck> {
  const candidate = candidateConfig(config, input)
  if (input.apiKey || input.baseURL) {
    const probe = await probeConnection(input, candidate)
    if (!probe.ok) return { ok: false, message: probe.message, models: [] }
    return { ok: true, message: probe.message, models: await listModels(candidate) }
  }
  return { ok: true, message: `${input.provider} enabled`, models: await listModels(candidate) }
}

function streamErrorMessage(provider: ProviderId, config: Config, message: string): string | undefined {
  if (!/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|network|socket/i.test(message)) return undefined
  if (provider === "lavocode") {
    return `Lavocode gateway at ${config.gatewayURL} is unreachable. Run /connect lavocode <url> or choose another provider with /models.`
  }
  if (provider === "ollama") {
    return `Ollama is unreachable at ${ollamaBaseURL(config)}. Start Ollama or run /connect ollama <base-url>.`
  }
  return `${provider} is unreachable. Check the API key or base URL with /connect ${provider}. ${message}`
}

export async function* streamModel(
  input: StreamInput,
  config: Config,
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  const { provider, model } = parseModel(input.modelId)
  const providerImpl = providers[provider]
  if (!providerImpl) {
    yield { type: "error", message: `Unknown provider: ${provider}` }
    return
  }
  const timeout = withTimeoutSignal(signal)
  try {
    for await (const chunk of providerImpl.stream(model, input, config, timeout.signal)) yield chunk
    if (timeout.timedOut() && !signal?.aborted) {
      yield {
        type: "error",
        message: `${provider} did not respond within ${Math.round(streamTimeoutMs() / 1000)}s. Check the connection with /connect ${provider} or try another model.`,
      }
    }
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    if (timeout.timedOut()) {
      yield {
        type: "error",
        message: `${provider} stopped responding. Check the connection with /connect ${provider} or try another model.`,
      }
      return
    }
    yield { type: "error", message: streamErrorMessage(provider, config, message) ?? message }
  } finally {
    timeout.done()
  }
}
