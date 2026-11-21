import { configFromEnv, FREE_MODELS, RateLimiter, resolveModel, type GatewayConfig } from "./core.js"

type Env = {
  UPSTREAM_URL?: string
  UPSTREAM_API_KEY?: string
  OPENROUTER_API_KEY?: string
  ALLOWED_MODELS?: string
  FALLBACK_MODEL?: string
  REQUESTS_PER_MINUTE?: string
}

const limiter = new RateLimiter()

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders() },
  })
}

function corsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type, x-lavocode-install",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  }
}

function apiError(message: string, status = 400, type = "invalid_request_error") {
  return json({ error: { message, type, code: status } }, status)
}

function clientId(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-lavocode-install") ??
    "anonymous"
  )
}

function modelList(config: GatewayConfig): Response {
  const allowed = new Set(config.allowedModels)
  return json({
    object: "list",
    data: FREE_MODELS.filter((id) => allowed.has(id)).map((id) => ({
      id,
      object: "model",
      created: 0,
      owned_by: "lavocode",
    })),
  })
}

async function callUpstream(model: string, payload: Record<string, unknown>, config: GatewayConfig): Promise<Response> {
  const requestFor = (requestedModel: string) =>
    fetch(`${config.upstreamURL}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.upstreamKey}`,
        "HTTP-Referer": "https://lavocode.dev",
        "X-Title": "Lavocode",
      },
      body: JSON.stringify({ ...payload, model: requestedModel, stream: payload.stream ?? true }),
    })
  try {
    const response = await requestFor(model)
    if (response.ok || !config.fallbackModel) return response
  } catch (error) {
    if (!config.fallbackModel) throw error
  }
  const fallback = resolveModel(config.fallbackModel, config) ?? config.fallbackModel
  if (fallback === model) throw new Error("Upstream request failed")
  return requestFor(fallback)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() })
    }
    const url = new URL(request.url)
    const config = configFromEnv(env as Record<string, string | undefined>)

    if (url.pathname === "/health") {
      return json({ ok: true, configured: Boolean(config.upstreamKey), models: config.allowedModels.length })
    }

    if (url.pathname === "/v1/models" && request.method === "GET") {
      return modelList(config)
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      if (!config.upstreamKey)
        return apiError("Gateway is not configured with an upstream API key", 503, "server_error")
      if (!limiter.allow(clientId(request), config.requestsPerMinute)) {
        return apiError("Rate limit exceeded", 429, "rate_limit_error")
      }
      let payload: Record<string, unknown>
      try {
        payload = (await request.json()) as Record<string, unknown>
      } catch {
        return apiError("Request body must be valid JSON")
      }
      if (typeof payload.model !== "string") return apiError("model is required")
      if (!Array.isArray(payload.messages)) return apiError("messages must be an array")
      const upstreamModel = resolveModel(payload.model, config)
      if (!upstreamModel) return apiError(`Model is not allowed: ${payload.model}`)
      try {
        const response = await callUpstream(upstreamModel, payload, config)
        const headers = new Headers({
          "content-type": response.headers.get("content-type") ?? "application/json",
          "cache-control": "no-cache, no-transform",
          ...corsHeaders(),
        })
        return new Response(response.body, { status: response.status, headers })
      } catch (error) {
        return apiError(error instanceof Error ? error.message : String(error), 502, "server_error")
      }
    }

    return apiError("Not found", 404)
  },
}
