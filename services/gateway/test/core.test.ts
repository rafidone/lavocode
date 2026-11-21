import { describe, expect, test } from "bun:test"
import { configFromEnv, RateLimiter, resolveModel } from "../src/core.js"

describe("gateway core", () => {
  test("reads configuration from env", () => {
    const config = configFromEnv({
      UPSTREAM_URL: "https://example.test/v1/",
      OPENROUTER_API_KEY: "secret",
      ALLOWED_MODELS: "lavocode/free-default, custom/model",
      REQUESTS_PER_MINUTE: "5",
    })
    expect(config.upstreamURL).toBe("https://example.test/v1")
    expect(config.upstreamKey).toBe("secret")
    expect(config.allowedModels).toEqual(["lavocode/free-default", "custom/model"])
    expect(config.requestsPerMinute).toBe(5)
  })

  test("resolves only allowlisted models", () => {
    const config = configFromEnv({})
    expect(resolveModel("lavocode/free-default", config)).toBe("qwen/qwen3-coder:free")
    expect(resolveModel("gpt-4.1", config)).toBeUndefined()
  })

  test("rate limits per client", () => {
    const limiter = new RateLimiter()
    expect(limiter.allow("ip-1", 2, 0)).toBe(true)
    expect(limiter.allow("ip-1", 2, 1)).toBe(true)
    expect(limiter.allow("ip-1", 2, 2)).toBe(false)
    expect(limiter.allow("ip-2", 2, 2)).toBe(true)
    expect(limiter.allow("ip-1", 2, 61_000)).toBe(true)
  })
})
