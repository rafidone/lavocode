import { afterEach, describe, expect, test } from "bun:test"
import { ApiError, LavocodeClient } from "../src/index.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch
}

describe("LavocodeClient", () => {
  test("sends the bearer token and parses JSON responses", async () => {
    mockFetch((url, init) => {
      expect(url).toBe("http://127.0.0.1:1234/health")
      expect(init?.headers).toMatchObject({ authorization: "Bearer test-token" })
      return new Response(JSON.stringify({ ok: true, version: "0.0.0-dev" }), {
        headers: { "content-type": "application/json" },
      })
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")
    expect(await client.health()).toEqual({ ok: true, version: "0.0.0-dev" })
  })

  test("surfaces non-ok responses as ApiError", async () => {
    mockFetch(() => new Response("Unauthorized", { status: 401 }))
    const client = new LavocodeClient("http://127.0.0.1:1234", "bad-token")
    await expect(client.health()).rejects.toMatchObject({ status: 401 })
    await expect(client.health()).rejects.toBeInstanceOf(ApiError)
  })

  test("parses server-sent event streams with a replay cursor", async () => {
    const body = `data: ${JSON.stringify({ type: "status.updated", sessionId: "ses_1", text: "connected" })}\n\n`
    mockFetch((url) => {
      expect(url).toBe("http://127.0.0.1:1234/events?after=7")
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")
    const events = []
    for await (const event of client.events(undefined, 7)) events.push(event)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: "status.updated", text: "connected" })
  })

  test("does not subscribe with an already-aborted signal", async () => {
    mockFetch(() => {
      throw new Error("fetch should not be called")
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")
    const controller = new AbortController()
    controller.abort()
    const events = []
    for await (const event of client.events(controller.signal)) events.push(event)
    expect(events).toHaveLength(0)
  })
})
