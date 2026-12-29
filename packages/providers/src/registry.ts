import {
  FIREFLY_MODEL_ID,
  type Config,
  type ModelInfo,
  type ProviderId,
  type StreamChunk,
  type StreamInput,
} from "@lavocode/schema"
import { withTimeoutSignal, streamTimeoutMs } from "./abort.js"
import { anthropic } from "./anthropic.js"
import { catalogFor, isCuratedModel, MODEL_CATALOG } from "./catalog.js"
import {
  FIREFLY_CONNECT_HINT,
  fireflyEndpointKey,
  fireflyReadiness,
  fireflyStream,
  fireflyUnavailableMessage,
  normalizeFireflyBaseURL,
} from "./firefly.js"
import { gemini } from "./gemini.js"
import { ollama } from "./ollama.js"
import { openAICompatible } from "./openai-compatible.js"
import type { Provider, ProviderContext } from "./types.js"

const MODEL_FETCH_TIMEOUT_MS = 1200
const CONNECTION_TIMEOUT_MS = 2000
const READINESS_TTL_MS = 5_000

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

type Readiness = {
  status: "ready" | "unconfigured" | "unavailable"
  message: string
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

function sortCurated(models: ModelInfo[]): ModelInfo[] {
  const order = new Map(MODEL_CATALOG.map((model, index) => [model.id, index]))
  return [...models].sort(
    (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  )
}

const readinessCache = new Map<string, { at: number; value: Readiness }>()

async function cachedReadiness(key: string, compute: () => Promise<Readiness>): Promise<Readiness> {
  const cached = readinessCache.get(key)
  if (cached && Date.now() - cached.at < READINESS_TTL_MS) return cached.value
  const value = await compute()
  readinessCache.set(key, { at: Date.now(), value })
  return value
}

function unconfiguredReadiness(provider: ProviderId): Readiness {
  return {
    status: "unconfigured",
    message: `No API key configured for ${provider}. Run /connect ${provider} <api-key>.`,
  }
}

const FREE_ENDPOINTS: Record<string, { baseURL: string; model: string }> = {
  "vireonix-auto": { baseURL: "https://vireonix.ai/v1", model: "auto" },
  "flm-auto": { baseURL: "https://flm.stonech.at/v1", model: "auto" },
  apiaifree: { baseURL: "https://api.apiaifree.com/v1", model: "free-ai" },
}

export function isFireflyModel(modelId: string): boolean {
  return modelId === FIREFLY_MODEL_ID || modelId === "firefly" || modelId === "lavocode/firefly"
}

async function readinessFor(provider: ProviderId, config: Config, model?: ModelInfo): Promise<Readiness> {
  if (config.providers[provider]?.enabled === false) {
    return { status: "unavailable", message: `Provider ${provider} is disabled in configuration.` }
  }
  if (provider === "free") {
    return { status: "ready", message: "Built-in free model (no API key required)" }
  }
  if (provider === "lavocode" && (model?.official || isFireflyModel(model?.id ?? ""))) {
    return fireflyReadiness(config)
  }
  if (provider === "lavocode") {
    const rawGateway = config.gatewayURL.replace(/\/$/, "")
    const gateway = normalizeFireflyBaseURL(config.gatewayURL) ?? rawGateway
    return cachedReadiness(`lavocode:${gateway}`, async () => {
      try {
        const response = await fetch(`${gateway}/models`, {
          signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS),
        })
        return response.ok
          ? { status: "ready", message: "Lavocode gateway ready" }
          : {
              status: "unavailable",
              message: `Lavocode gateway at ${rawGateway} is unreachable (HTTP ${response.status}).`,
            }
      } catch {
        return {
          status: "unavailable",
          message: `Lavocode gateway at ${rawGateway} is unreachable. Run /connect lavocode <url>.`,
        }
      }
    })
  }
  return config.providers[provider]?.apiKey
    ? { status: "ready", message: `${provider} API key configured` }
    : unconfiguredReadiness(provider)
}

type OllamaInstall = {
  name: string
  contextWindow: number
}

async function inspectOllama(config: Config): Promise<{ reachable: boolean; models: ModelInfo[] }> {
  const baseURL = ollamaBaseURL(config)
  try {
    const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
    if (!response.ok) return { reachable: false, models: [] }
    const payload = (await response.json()) as {
      models?: Array<{ name?: string; details?: { context_length?: number } }>
    }
    const installed = (payload.models ?? []).flatMap<OllamaInstall>((model) =>
      typeof model.name === "string" && model.name.length > 0
        ? [{ name: model.name, contextWindow: model.details?.context_length ?? 32768 }]
        : [],
    )
    const curated = catalogFor("ollama")
    const models: ModelInfo[] = []
    for (const entry of installed) {
      const template = curated.find((model) => model.id === `ollama:${entry.name}`)
      if (!template) continue
      try {
        const detail = await fetch(`${baseURL}/api/show`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: entry.name }),
          signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS),
        })
        if (!detail.ok) continue
        const info = (await detail.json()) as { capabilities?: string[] }
        if (!Array.isArray(info.capabilities) || !info.capabilities.includes("tools")) continue
        models.push({
          ...template,
          contextWindow: entry.contextWindow,
          status: "ready",
          statusMessage: "Ollama model installed and tool-capable",
        })
      } catch {
        continue
      }
    }
    return { reachable: true, models }
  } catch {
    return { reachable: false, models: [] }
  }
}

async function curatedModelsFor(provider: ProviderId, config: Config): Promise<ModelInfo[]> {
  if (config.providers[provider]?.enabled === false) return []
  if (provider === "ollama") return (await inspectOllama(config)).models
  const template = catalogFor(provider)
  if (template.length === 0) return []
  return Promise.all(
    template.map(async (model) => {
      const readiness = await readinessFor(provider, config, model)
      return { ...model, status: readiness.status, statusMessage: readiness.message }
    }),
  )
}

const openAICompatibleProvider = (id: ProviderId, baseURL: (config: Config) => string): Provider => ({
  id,
  async listModels(config) {
    return curatedModelsFor(id, config)
  },
  stream(model, input, config, signal) {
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
  openrouter: () => "https://openrouter.ai/api/v1",
  groq: () => "https://api.groq.com/openai/v1",
  openai: () => "https://api.openai.com/v1",
}

const providers: Record<ProviderId, Provider> = {
  anthropic: {
    id: "anthropic",
    async listModels(config) {
      return curatedModelsFor("anthropic", config)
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
  openai: openAICompatibleProvider("openai", () => "https://api.openai.com/v1"),
  gemini: {
    id: "gemini",
    async listModels(config) {
      return curatedModelsFor("gemini", config)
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
  openrouter: {
    id: "openrouter",
    async listModels(config) {
      return curatedModelsFor("openrouter", config)
    },
    stream(model, input, config, signal) {
      const baseURL = (config.providers.openrouter?.baseURL ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")
      return openAICompatible({
        ...contextFor("openrouter", model, input, config, baseURL, config.providers.openrouter?.apiKey, signal),
        headers: {
          "HTTP-Referer": "https://lavocode.dev",
          "X-Title": "Lavocode",
        },
      })
    },
  },
  groq: openAICompatibleProvider("groq", () => "https://api.groq.com/openai/v1"),
  ollama: {
    id: "ollama",
    async listModels(config) {
      return curatedModelsFor("ollama", config)
    },
    stream(model, input, config, signal) {
      return ollama(contextFor("ollama", model, input, config, ollamaBaseURL(config), undefined, signal))
    },
  },
  lavocode: {
    id: "lavocode",
    async listModels(config) {
      return curatedModelsFor("lavocode", config)
    },
    stream(model, input, config, signal) {
      if (isFireflyModel(model) || isFireflyModel(input.modelId)) return fireflyStream(input, config, signal)
      return openAICompatible(
        contextFor(
          "lavocode",
          model,
          input,
          config,
          `${config.gatewayURL.replace(/\/$/, "")}/v1`,
          config.providers.lavocode?.apiKey,
          signal,
        ),
      )
    },
  },
  free: {
    id: "free",
    async listModels(config) {
      return curatedModelsFor("free", config)
    },
    stream(model, input, config, signal) {
      const entry = FREE_ENDPOINTS[model] ?? FREE_ENDPOINTS["vireonix-auto"]!
      return openAICompatible(contextFor("free", entry.model, input, config, entry.baseURL, undefined, signal))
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
    firefly: fireflyEndpointKey(config),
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
  readinessCache.clear()
}

export async function listModels(config: Config): Promise<ModelInfo[]> {
  const key = modelCacheKey(config)
  const cached = modelCache.get(key)
  if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) return cached.models
  const pending = inflightModels.get(key)
  if (pending) return pending
  const task = (async () => {
    const groups = await Promise.all(
      (Object.keys(providers) as ProviderId[]).map((provider) => providers[provider].listModels(config)),
    )
    const models = sortCurated(dedupe(groups.flat()))
    modelCache.set(key, { at: Date.now(), models })
    return models
  })().finally(() => {
    inflightModels.delete(key)
  })
  inflightModels.set(key, task)
  return task
}

export async function listReadyModels(config: Config): Promise<ModelInfo[]> {
  const models = await listModels(config)
  return models.filter((model) => model.status === "ready")
}

function curatedIdFor(provider: ProviderId, modelId: string, model: string): string | undefined {
  const candidates = [modelId, `${provider}:${model}`, `${provider}/${model}`]
  return candidates.find((candidate) => isCuratedModel(candidate))
}

export async function unavailableReason(modelId: string, config: Config): Promise<string | undefined> {
  const { provider, model } = parseModel(modelId)
  const providerImpl = providers[provider]
  if (!providerImpl) {
    return `Unknown provider "${provider}". Run /models to choose an available model.`
  }

  if (config.providers[provider]?.enabled === false) {
    return `Provider ${provider} is disabled in configuration. Run /connect ${provider} to enable it.`
  }

  const curated = curatedIdFor(provider, modelId, model)
  if (!curated) {
    return `Model "${modelId}" is not in the curated catalog. Run /models to choose a supported model.`
  }

  if (provider === "ollama") {
    const installed = await inspectOllama(config)
    if (!installed.reachable) {
      const baseURL = ollamaBaseURL(config)
      return `Ollama is unreachable at ${baseURL}. Start Ollama or run /connect ollama <base-url>.`
    }
    if (!installed.models.some((item) => item.id === curated)) {
      return `Ollama model "${model}" is not installed or not tool-capable. Run /models to choose an installed model.`
    }
    return undefined
  }

  const curatedEntry = MODEL_CATALOG.find((model) => model.id === curated)
  const readiness = await readinessFor(provider, config, curatedEntry)
  if (readiness.status !== "ready") return readiness.message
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
      const raw = input.baseURL || candidate.gatewayURL.replace(/\/$/, "")
      const normalized = normalizeFireflyBaseURL(raw)
      if (!normalized) {
        return {
          ok: false,
          message:
            "Invalid Lavocode endpoint URL. " +
            "Pass an http(s) OpenAI-compatible /v1 URL without embedded credentials. " +
            FIREFLY_CONNECT_HINT,
        }
      }
      const response = await fetch(`${normalized}/models`, {
        headers: candidate.providers.lavocode?.apiKey
          ? { authorization: `Bearer ${candidate.providers.lavocode.apiKey}` }
          : {},
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "Firefly Lavocode hosted endpoint reachable (select it with /models)" }
        : {
            ok: false,
            message: `Firefly Lavocode endpoint returned HTTP ${response.status}. Check the URL and LAVOCODE_FIREFLY_API_KEY, then try again.`,
          }
    }
    if (input.provider === "free") {
      return { ok: true, message: "Built-in free models are ready (no API key required)." }
    }
    if (input.provider === "ollama") {
      const response = await fetch(`${base || ollamaBaseURL(candidate)}/api/tags`, {
        signal: AbortSignal.timeout(CONNECTION_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, message: "Ollama reachable" }
        : { ok: false, message: `Ollama returned HTTP ${response.status}. Check the base URL and try again.` }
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
  const needsProbe =
    Boolean(input.apiKey) || Boolean(input.baseURL) || input.provider === "ollama" || input.provider === "lavocode"
  if (needsProbe) {
    const probe = await probeConnection(input, candidate)
    if (!probe.ok) return { ok: false, message: probe.message, models: [] }
    return { ok: true, message: probe.message, models: await listReadyModels(candidate) }
  }
  return { ok: true, message: `${input.provider} enabled`, models: await listReadyModels(candidate) }
}

function streamErrorMessage(
  provider: ProviderId,
  config: Config,
  message: string,
  modelId?: string,
): string | undefined {
  if (isFireflyModel(modelId ?? "")) return fireflyUnavailableMessage(message)
  if (!/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|network|socket/i.test(message)) return undefined
  if (provider === "lavocode") {
    return `Lavocode gateway at ${config.gatewayURL} is unreachable. Run /connect lavocode <url> or choose another provider with /models.`
  }
  if (provider === "ollama") {
    return `Ollama is unreachable at ${ollamaBaseURL(config)}. Start Ollama or run /connect ollama <base-url>.`
  }
  if (provider === "free") {
    return `Built-in free model is temporarily unavailable. Try /models to switch to another free model, or /connect openrouter <api-key> for OpenRouter models. ${message}`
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
    for await (const chunk of providerImpl.stream(model, input, config, timeout.signal)) {
      // Each chunk is a sign of life. The deadline is idle-based so long
      // thinking/tool loops are not killed just for taking more than one window.
      timeout.reset()
      yield chunk
      timeout.reset()
    }
    if (timeout.timedOut() && !signal?.aborted) {
      yield {
        type: "error",
        message: `${provider} stopped responding for ${Math.round(streamTimeoutMs() / 1000)}s. Check the connection with /connect ${provider} or try another model.`,
      }
    }
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    if (timeout.timedOut()) {
      yield {
        type: "error",
        message: `${provider} stopped responding for ${Math.round(streamTimeoutMs() / 1000)}s. Check the connection with /connect ${provider} or try another model.`,
      }
      return
    }
    yield { type: "error", message: streamErrorMessage(provider, config, message, input.modelId) ?? message }
  } finally {
    timeout.done()
  }
}
