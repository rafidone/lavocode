import { describe, expect, test } from "bun:test"
import { globToRegExp, isInside, matchGlob, redact, redactText, resolveWithin, withRetry } from "../src/index.js"

describe("path utilities", () => {
  test("resolves paths inside a workspace", () => {
    expect(resolveWithin("/tmp/project", "src/a.ts")).toBe("/tmp/project/src/a.ts")
    expect(resolveWithin("/tmp/project", "/tmp/project/src/a.ts")).toBe("/tmp/project/src/a.ts")
    expect(isInside("/tmp/project", "/tmp/project/src/a.ts")).toBe(true)
    expect(isInside("/tmp/project", "/tmp/other/a.ts")).toBe(false)
  })

  test("rejects paths that escape the workspace", () => {
    expect(() => resolveWithin("/tmp/project", "../secret")).toThrow("Path escapes workspace")
    expect(() => resolveWithin("/tmp/project", "/etc/passwd")).toThrow("Path escapes workspace")
  })

  test("matches glob patterns", () => {
    expect(globToRegExp("src/**/*.ts").test("src/a/b/c.ts")).toBe(true)
    expect(matchGlob("*.json", "config.json")).toBe(true)
    expect(matchGlob("*.ts", "config.json")).toBe(false)
    expect(matchGlob("test?/[ab].ts", "test1/a.ts")).toBe(true)
  })
})

describe("redaction", () => {
  test("redacts secret fields and key patterns", () => {
    expect(
      redact({
        apiKey: "sk-fixtureabcd1234",
        authorization: "Bearer token123",
        nested: { password: "hunter2" },
        safe: "value",
      }),
    ).toEqual({
      apiKey: "[redacted]",
      authorization: "[redacted]",
      nested: { password: "[redacted]" },
      safe: "value",
    })
    expect(redactText("token sk-fixtureabcdefghij and Bearer fixture.token")).toBe(
      "token [redacted] and Bearer [redacted]",
    )
  })
})

describe("withRetry", () => {
  test("returns a successful result", async () => {
    expect(await withRetry(async () => 42)).toBe(42)
  })

  test("retries failures and respects shouldRetry", async () => {
    let attempts = 0
    const result = await withRetry(
      async () => {
        attempts++
        if (attempts < 2) throw new Error("temporary")
        return "ok"
      },
      { retries: 2, baseDelayMs: 0 },
    )
    expect(result).toBe("ok")
    expect(attempts).toBe(2)

    let skipped = 0
    await expect(
      withRetry(
        async () => {
          skipped++
          throw new Error("fatal")
        },
        { retries: 2, shouldRetry: () => false },
      ),
    ).rejects.toThrow("fatal")
    expect(skipped).toBe(1)
  })
})
