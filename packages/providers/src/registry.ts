import type { Config, ModelInfo, ProviderId, StreamChunk, StreamInput } from "@lavocode/schema"
import { anthropic } from "./anthropic.js"
import { catalogFor, MODEL_CATALOG } from "./catalog.js"
import { gemini } from "./gemini.js"
import { ollama } from "./ollama.js"
import { openAICompatible } from "./openai-compatible.js"
import type { Provider, ProviderContext } from "./types.js"

export function parseModel(modelId: string): { provider: ProviderId; model: string } {
  const separator = modelId.indexOf(":")
  if (separator === -1) return { provider: "lavocode", model: modelId }
  return { provider: modelId.slice(0, separator) as ProviderId, model: modelId.slice(separator + 1) }
}

const openAICompatibleProvider = (id: ProviderId, baseURL: (config: Config) => string): Provider => ({
  id,
  async listModels(config) {
    if (!config.providers[id]?.apiKey && id !== "lavocode") return []
    try {
      const response = await fetch(`${baseURL(config).replace(/\/$/, "")}/models`, {
        headers: config.providers[id]?.apiKey ? { authorization: `Bearer ${config.providers[id]!.apiKey!}` } : {},
        signal: AbortSignal.timeout(2000),
      })
      if (!response.ok) return catalogFor(id)
      const payload = (await response.json()) as { data?: Array<{ id: string; context_length?: number }> }
      return (payload.data ?? []).map((item) => ({
        id: `${id}:${item.id}`,
        provider: id,
        name: item.id,
        contextWindow: item.context_length ?? 128000,
        tools: true,
        reasoning: false,
        costTier: id === "lavocode" ? "free" : "paid",
      }))
    } catch {
      return catalogFor(id)
    }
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

const providers: Record<ProviderId, Provider> = {
  lavocode: openAICompatibleProvider("lavocode", (config) => `${config.gatewayURL}/v1`),
  openrouter: openAICompatibleProvider("openrouter", () => "https://openrouter.ai/api/v1"),
  groq: openAICompatibleProvider("groq", () => "https://api.groq.com/openai/v1"),
  openai: openAICompatibleProvider("openai", () => "https://api.openai.com/v1"),
  gemini: {
    id: "gemini",
    async listModels(config) {
      return config.providers.gemini?.apiKey ? catalogFor("gemini") : []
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
      return config.providers.anthropic?.apiKey ? catalogFor("anthropic") : []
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
      const baseURL = config.providers.ollama?.baseURL ?? "http://127.0.0.1:11434"
      try {
        const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(1000) })
        if (!response.ok) return []
        const payload = (await response.json()) as { models?: Array<{ name: string }> }
        return (payload.models ?? []).map((item) => ({
          id: `ollama:${item.name}`,
          provider: "ollama",
          name: item.name,
          contextWindow: 32768,
          tools: true,
          reasoning: false,
          costTier: "local",
        }))
      } catch {
        return []
      }
    },
    stream(model, input, config, signal) {
      return ollama(
        contextFor(
          "ollama",
          model,
          input,
          config,
          config.providers.ollama?.baseURL ?? "http://127.0.0.1:11434",
          undefined,
          signal,
        ),
      )
    },
  },
}

export function getProvider(id: ProviderId): Provider {
  return providers[id]
}

export async function listModels(config: Config): Promise<ModelInfo[]> {
  const groups = await Promise.all(
    (Object.keys(providers) as ProviderId[]).map(async (id) => {
      const setting = config.providers[id]
      if (setting?.enabled === false) return []
      if (id !== "lavocode" && id !== "ollama" && !setting?.apiKey) return []
      return providers[id].listModels(config)
    }),
  )
  const dynamic = groups.flat()
  const dynamicIds = new Set(dynamic.map((model) => model.id))
  const fallback = MODEL_CATALOG.filter((model) => !dynamicIds.has(model.id))
  const enabledFallback = fallback.filter((model) => {
    if (model.provider === "lavocode") return config.providers.lavocode?.enabled !== false
    return config.providers[model.provider]?.apiKey !== undefined
  })
  return [...dynamic, ...enabledFallback]
}

export async function unavailableReason(modelId: string, config: Config): Promise<string | undefined> {
  const { provider } = parseModel(modelId)
  if (!providers[provider]) {
    return `Unknown provider "${provider}". Run /models to choose an available model.`
  }

  const setting = config.providers[provider]
  if (setting?.enabled === false) {
    return `Provider ${provider} is disabled in configuration. Run /connect ${provider} to enable it.`
  }

  if (provider === "lavocode") {
    const baseURL = config.gatewayURL.replace(/\/$/, "")
    if (!baseURL) return "Lavocode gateway is not configured. Run /connect lavocode <url>."
    try {
      const response = await fetch(`${baseURL}/v1/models`, { signal: AbortSignal.timeout(1200) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return undefined
    } catch {
      return `Lavocode gateway at ${baseURL} is unreachable. Run /connect lavocode <url> or choose another provider with /models.`
    }
  }

  if (provider === "ollama") {
    const baseURL = (setting?.baseURL ?? "http://127.0.0.1:11434").replace(/\/$/, "")
    try {
      const response = await fetch(`${baseURL}/api/tags`, { signal: AbortSignal.timeout(1200) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return undefined
    } catch {
      return `Ollama is unreachable at ${baseURL}. Start Ollama or run /connect ollama <base-url>.`
    }
  }

  if (!setting?.apiKey) {
    return `No API key configured for ${provider}. Run /connect ${provider} <api-key>.`
  }
  return undefined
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
  const stream = providerImpl.stream(model, input, config, signal)
  try {
    for await (const chunk of stream) yield chunk
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    if (provider === "lavocode" && /fetch failed|ECONNREFUSED|ENOTFOUND|timeout/i.test(message)) {
      yield {
        type: "error",
        message: `Lavocode gateway at ${config.gatewayURL} is unreachable. Run /connect lavocode <url> or choose another provider with /models.`,
      }
      return
    }
    if (provider === "ollama" && /fetch failed|ECONNREFUSED|ENOTFOUND|timeout/i.test(message)) {
      yield {
        type: "error",
        message: `Ollama is unreachable at ${config.providers.ollama?.baseURL ?? "http://127.0.0.1:11434"}. Start Ollama or run /connect ollama <base-url>.`,
      }
      return
    }
    yield { type: "error", message }
  }
}
