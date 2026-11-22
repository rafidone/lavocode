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

  test("listSessions sends optional projectPath and all query params", async () => {
    const urls: string[] = []
    mockFetch((url) => {
      urls.push(url)
      return Response.json([])
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")

    expect(await client.listSessions()).toEqual([])
    expect(urls.at(-1)).toBe("http://127.0.0.1:1234/session")
    await client.listSessions({ projectPath: "/tmp/project" })
    expect(urls.at(-1)).toBe("http://127.0.0.1:1234/session?projectPath=%2Ftmp%2Fproject")
    await client.listSessions({ all: true })
    expect(urls.at(-1)).toBe("http://127.0.0.1:1234/session?all=true")
    await client.listSessions({ projectPath: "/tmp/project", all: true })
    expect(urls.at(-1)).toBe("http://127.0.0.1:1234/session?projectPath=%2Ftmp%2Fproject&all=true")
  })

  test("renameSession and deleteSession call the session mutation routes", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    mockFetch((url, init) => {
      calls.push({ url, init })
      return Response.json(calls.length === 1 ? { id: "ses_1", title: "Renamed" } : { ok: true })
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")

    expect(await client.renameSession("ses 1", { title: "Renamed" })).toMatchObject({ title: "Renamed" })
    expect(calls[0]?.url).toBe("http://127.0.0.1:1234/session/ses%201/rename")
    expect(calls[0]?.init?.method).toBe("POST")
    expect(calls[0]?.init?.body).toBe('{"title":"Renamed"}')

    expect(await client.deleteSession("ses 1")).toEqual({ ok: true })
    expect(calls[1]?.url).toBe("http://127.0.0.1:1234/session/ses%201/delete")
    expect(calls[1]?.init?.method).toBe("POST")
  })

  test("agents and shell call the typed endpoints", async () => {
    mockFetch((url, init) => {
      if (url.endsWith("/agents")) {
        return Response.json([{ id: "build", name: "Build", description: "Builds", mode: "primary" }])
      }
      expect(url).toBe("http://127.0.0.1:1234/shell")
      expect(init?.method).toBe("POST")
      expect(JSON.parse(String(init?.body))).toEqual({ path: "/tmp/project", command: "pwd", sessionId: "ses_1" })
      return Response.json({ ok: true, output: "/tmp/project\n" })
    })
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")

    expect(await client.agents()).toMatchObject([{ id: "build", mode: "primary" }])
    expect(await client.shell({ path: "/tmp/project", command: "pwd", sessionId: "ses_1" })).toEqual({
      ok: true,
      output: "/tmp/project\n",
    })
  })

  test("ApiError uses the server's JSON error message for 409 responses", async () => {
    mockFetch(() => Response.json({ error: "Session ses_1 is already running" }, { status: 409 }))
    const client = new LavocodeClient("http://127.0.0.1:1234", "test-token")
    await expect(client.prompt("ses_1", { text: "again" })).rejects.toMatchObject({
      status: 409,
      message: "Session ses_1 is already running",
    })
  })
})
