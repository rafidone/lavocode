export type GatewayConfig = {
  upstreamURL: string
  upstreamKey?: string
  allowedModels: string[]
  fallbackModel?: string
  requestsPerMinute: number
}

const MODEL_ALIASES: Record<string, string> = {
  "lavocode/free-default": "qwen/qwen3-coder:free",
  "lavocode/free-coder": "qwen/qwen3-coder:free",
  "lavocode/free-flash": "google/gemini-2.0-flash-001",
}

export const FREE_MODELS = Object.keys(MODEL_ALIASES)

export function configFromEnv(env: Record<string, string | undefined>): GatewayConfig {
  const allowed = env.ALLOWED_MODELS?.split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  return {
    upstreamURL: (env.UPSTREAM_URL ?? "https://openrouter.ai/api/v1").replace(/\/$/, ""),
    ...(env.UPSTREAM_API_KEY || env.OPENROUTER_API_KEY
      ? { upstreamKey: env.UPSTREAM_API_KEY ?? env.OPENROUTER_API_KEY }
      : {}),
    allowedModels: allowed && allowed.length > 0 ? allowed : FREE_MODELS,
    ...(env.FALLBACK_MODEL ? { fallbackModel: env.FALLBACK_MODEL } : {}),
    requestsPerMinute: Number(env.REQUESTS_PER_MINUTE ?? 30),
  }
}

export function resolveModel(model: string, config: GatewayConfig): string | undefined {
  if (!config.allowedModels.includes(model)) return undefined
  return MODEL_ALIASES[model] ?? model
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private lastCleanup = Date.now()

  allow(key: string, limit: number, now = Date.now()): boolean {
    if (now - this.lastCleanup > 60_000) {
      for (const [id, times] of this.hits) {
        const recent = times.filter((time) => now - time < 60_000)
        if (recent.length === 0) this.hits.delete(id)
        else this.hits.set(id, recent)
      }
      this.lastCleanup = now
    }
    const times = this.hits.get(key) ?? []
    const recent = times.filter((time) => now - time < 60_000)
    if (recent.length >= limit) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    return true
  }
}
