import { describe, expect, test } from "bun:test"
import type {
  ClipboardClearResult,
  ClipboardReadResult,
  ClipboardService,
  ClipboardWriteResult,
} from "../src/clipboard.js"
import {
  clipboardTextFromResult,
  normalizeClipboardText,
  normalizePasteBytes,
  readClipboardText,
  writeClipboardText,
} from "../src/clipboard.js"

const encoder = new TextEncoder()

function fakeService(
  input: {
    read?: () => ClipboardReadResult | Promise<ClipboardReadResult>
    write?: (text: string) => ClipboardWriteResult | Promise<ClipboardWriteResult>
  } = {},
) {
  const writes: string[] = []
  const service: ClipboardService = {
    async read() {
      return input.read?.() ?? { status: "empty" }
    },
    async writeText(text) {
      writes.push(text)
      return (
        input.write?.(text) ?? {
          host: { status: "written" },
          terminal: { status: "not-attempted", capability: "unknown" },
        }
      )
    },
    async clear(): Promise<ClipboardClearResult> {
      return { host: { status: "cleared" }, terminal: { status: "not-attempted", capability: "unknown" } }
    },
    async dispose() {},
  }
  return { service, writes }
}

describe("clipboard helpers", () => {
  test("normalizes ANSI, CRLF, CR-only, and NUL text", () => {
    expect(normalizeClipboardText("\x1b[31mone\x1b[0m\r\ntwo\rthree\0")).toBe("one\ntwo\nthree")
    expect(normalizePasteBytes(encoder.encode("\x1b]0;title\x07a\r\nb\rc\0"))).toBe("a\nb\nc")
  })

  test("decodes text/plain clipboard reads and maps failure statuses", () => {
    expect(
      clipboardTextFromResult({
        status: "read",
        representation: { mimeType: "text/plain", bytes: encoder.encode("line 1\r\nline 2") },
      }),
    ).toBe("line 1\nline 2")
    expect(clipboardTextFromResult({ status: "empty" })).toBeUndefined()
    expect(() => clipboardTextFromResult({ status: "unsupported" })).toThrow("Clipboard read is not supported")
    expect(() => clipboardTextFromResult({ status: "timed-out" })).toThrow("Clipboard read timed out")
    expect(() => clipboardTextFromResult({ status: "limit-exceeded" })).toThrow("exceeded configured read")
    expect(() => clipboardTextFromResult({ status: "failed", error: new Error("boom") })).toThrow("boom")
    expect(() =>
      clipboardTextFromResult({
        status: "read",
        representation: { mimeType: "image/png", bytes: encoder.encode("png") },
      }),
    ).toThrow("Unexpected clipboard MIME type: image/png")
  })

  test("reads only plain text from the clipboard selection", async () => {
    const { service } = fakeService({
      read: () => ({
        status: "read",
        representation: { mimeType: "text/plain", bytes: encoder.encode("paste me") },
      }),
    })
    expect(await readClipboardText(service)).toBe("paste me")
  })

  test("writes to all available destinations and strips NUL characters", async () => {
    const { service, writes } = fakeService()
    await writeClipboardText(service, "copy\0 me")
    expect(writes).toEqual(["copy me"])
  })

  test("accepts host writes or queued OSC 52 attempts", async () => {
    const host = fakeService({
      write: () => ({
        host: { status: "written" },
        terminal: { status: "not-attempted", capability: "unknown" },
      }),
    })
    await expect(writeClipboardText(host.service, "host")).resolves.toBeUndefined()

    const terminal = fakeService({
      write: () => ({ host: { status: "unsupported" }, terminal: { status: "attempted", capability: "unknown" } }),
    })
    await expect(writeClipboardText(terminal.service, "terminal")).resolves.toBeUndefined()
  })

  test("reports failed writes with both backend statuses", async () => {
    const { service } = fakeService({
      write: () => ({
        host: { status: "unsupported" },
        terminal: { status: "local-failure", capability: "unsupported" },
      }),
    })
    await expect(writeClipboardText(service, "failure")).rejects.toThrow(
      "Clipboard write failed (host: unsupported, terminal: local-failure)",
    )
  })
})
