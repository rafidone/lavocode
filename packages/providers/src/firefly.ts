import type { Config, StreamChunk, StreamInput } from "@lavocode/schema"
import { openAICompatible } from "./openai-compatible.js"
import type { ProviderContext } from "./types.js"

const MODEL_FETCH_TIMEOUT_MS = 1_200
const DEFAULT_FIREFLY_MODEL = "firefly"

export type FireflyReadiness = {
  status: "ready" | "unconfigured" | "unavailable"
  message: string
}

export type FireflyEndpoint = {
  baseURL: string
  model: string
  apiKey?: string
  timeoutMs?: number
  source: "env" | "lavocode-config"
}

export const FIREFLY_CONNECT_HINT =
  "Set LAVOCODE_FIREFLY_URL to a hosted OpenAI-compatible /v1 endpoint (for example " +
  "https://router.huggingface.co/v1 or your Google Colab/Kaggle tunnel /v1), or run " +
  "/connect lavocode <https://.../v1>. Optionally set LAVOCODE_FIREFLY_MODEL, " +
  "LAVOCODE_FIREFLY_TIMEOUT_MS and LAVOCODE_FIREFLY_API_KEY; see docs/firefly.md for the " +
  "Colab/Kaggle -> Hugging Face -> Lavocode setup. Other built-in free models and Plan mode " +
  "remain usable - use /models to switch models or /mode for read-only planning."

export const FIREFLY_UNCONFIGURED_MESSAGE = `The official Firefly Lavocode cloud endpoint is not live/configured yet. ${FIREFLY_CONNECT_HINT}`

function sanitizeDetail(detail: string): string {
  return detail
    .replace(/https?:\/\/\S+/gi, "<endpoint>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240)
}

export function fireflyUnavailableMessage(detail?: string): string {
  const suffix = detail?.trim() ? ` (${sanitizeDetail(detail)})` : ""
  return (
    `The official Firefly Lavocode cloud endpoint is not live/configured yet or is unreachable${suffix}. ` +
    FIREFLY_CONNECT_HINT
  )
}

/** Normalize a hosted endpoint into an OpenAI-compatible base URL ending in `/v1`. */
export function normalizeFireflyBaseURL(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (!url.hostname || url.username || url.password) return undefined
  const path = url.pathname.replace(/\/+$/, "")
  const base = path.endsWith("/chat/completions") ? path.slice(0, -"/chat/completions".length) : path
  url.pathname = !base || base === "/chat/completions" ? "/v1" : base.endsWith("/v1") ? base : `${base}/v1`
  url.search = ""
  url.hash = ""
  return url.toString().replace(/\/+$/, "")
}

/** Distinguish a malformed endpoint URL from an endpoint that simply has not been set. */
export function fireflySetupError(config: Config): string | undefined {
  const raw = process.env.LAVOCODE_FIREFLY_URL?.trim() || config.providers.lavocode?.baseURL?.trim()
  if (!raw || normalizeFireflyBaseURL(raw)) return undefined
  return (
    "The Firefly Lavocode endpoint URL is invalid: use an http(s) OpenAI-compatible base or /v1 URL " +
    '(for example "https://router.huggingface.co/v1"), without embedded credentials. ' +
    FIREFLY_CONNECT_HINT
  )
}

export function fireflyTimeoutMs(): number | undefined {
  const raw = process.env.LAVOCODE_FIREFLY_TIMEOUT_MS?.trim()
  if (!raw) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return undefined
  return Math.min(300_000, Math.max(1_000, Math.round(value)))
}

export function fireflyEndpoint(config: Config): FireflyEndpoint | undefined {
  const envURL = process.env.LAVOCODE_FIREFLY_URL?.trim()
  const configuredURL = envURL || config.providers.lavocode?.baseURL?.trim()
  const baseURL = configuredURL ? normalizeFireflyBaseURL(configuredURL) : undefined
  if (!baseURL) return undefined
  return {
    baseURL,
    model: process.env.LAVOCODE_FIREFLY_MODEL?.trim() || DEFAULT_FIREFLY_MODEL,
    apiKey: process.env.LAVOCODE_FIREFLY_API_KEY?.trim() || config.providers.lavocode?.apiKey,
    timeoutMs: fireflyTimeoutMs(),
    source: envURL ? "env" : "lavocode-config",
  }
}

export function fireflyEndpointKey(config: Config): string {
  const endpoint = fireflyEndpoint(config)
  if (!endpoint) return "none"
  return JSON.stringify({
    baseURL: endpoint.baseURL,
    model: endpoint.model,
    timeoutMs: endpoint.timeoutMs ?? null,
    apiKey: Boolean(endpoint.apiKey),
    source: endpoint.source,
  })
}

export async function fireflyReadiness(config: Config): Promise<FireflyReadiness> {
  const invalid = fireflySetupError(config)
  if (invalid) return { status: "unavailable", message: invalid }
  const endpoint = fireflyEndpoint(config)
  if (!endpoint) return { status: "unconfigured", message: FIREFLY_UNCONFIGURED_MESSAGE }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs ?? MODEL_FETCH_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}
    const response = await fetch(`${endpoint.baseURL}/models`, { headers, signal: controller.signal })
    // Some Colab tunnels and hosted adapters do not implement /models but still
    // serve OpenAI-compatible /chat/completions.
    if (response.ok || response.status === 404) {
      return { status: "ready", message: "Official Firefly Lavocode cloud endpoint ready" }
    }
    const detail =
      response.status === 401 || response.status === 403
        ? `HTTP ${response.status} - set LAVOCODE_FIREFLY_API_KEY for a protected endpoint`
        : `HTTP ${response.status}`
    return { status: "unavailable", message: fireflyUnavailableMessage(detail) }
  } catch (error) {
    const detail = endpoint.timeoutMs && controller.signal.aborted ? "request timed out" : "unreachable"
    return {
      status: "unavailable",
      message: fireflyUnavailableMessage(error instanceof Error ? `${detail}: ${error.message}` : detail),
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function* fireflyStream(
  input: StreamInput,
  config: Config,
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  const invalid = fireflySetupError(config)
  if (invalid) {
    yield { type: "error", message: invalid }
    return
  }
  const endpoint = fireflyEndpoint(config)
  if (!endpoint) {
    yield { type: "error", message: FIREFLY_UNCONFIGURED_MESSAGE }
    return
  }

  let timedOut = false
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted) controller.abort(signal.reason)
  else signal?.addEventListener("abort", onAbort, { once: true })
  const timer = endpoint.timeoutMs
    ? setTimeout(() => {
        timedOut = true
        controller.abort(new Error("Firefly request timed out"))
      }, endpoint.timeoutMs)
    : undefined

  const ctx: ProviderContext = {
    provider: "lavocode",
    model: endpoint.model,
    input,
    config,
    baseURL: endpoint.baseURL,
    apiKey: endpoint.apiKey,
    signal: controller.signal,
    firefly: true,
  }

  try {
    yield* openAICompatible(ctx)
  } catch (error) {
    if (signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    yield { type: "error", message: fireflyUnavailableMessage(timedOut ? "request timed out" : message) }
  } finally {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }
}
