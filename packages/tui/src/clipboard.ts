import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  decodePasteBytes,
  stripAnsiSequences,
  type ClipboardClearResult,
  type ClipboardReadResult,
  type ClipboardService,
  type ClipboardWriteResult,
  type RendererClipboardBoundary,
} from "@opentui/core"

export type { ClipboardClearResult, ClipboardReadResult, ClipboardService, ClipboardWriteResult }

/**
 * OpenCode v2 uses OpenTUI's clipboard service: the native host clipboard and
 * terminal OSC 52. It deliberately does not shell out to wl-copy, wl-paste,
 * xclip, xsel, pbcopy, or pbpaste, which avoids dead or unavailable commands on
 * Wayland, X11, headless, and SSH sessions.
 */
export const createTuiClipboard = (renderer: RendererClipboardBoundary): ClipboardService =>
  createClipboard({
    host: createHostClipboard(),
    terminal: createRendererClipboardAdapter(renderer),
  })

export function normalizeClipboardText(text: string): string {
  return stripAnsiSequences(text).replace(/\0/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

export function normalizePasteBytes(bytes: Uint8Array): string {
  return normalizeClipboardText(decodePasteBytes(bytes))
}

export function clipboardTextFromResult(result: ClipboardReadResult): string | undefined {
  if (result.status === "read") {
    if (result.representation.mimeType !== "text/plain") {
      throw new Error(`Unexpected clipboard MIME type: ${result.representation.mimeType}`)
    }
    const text = normalizeClipboardText(new TextDecoder().decode(result.representation.bytes))
    return text.length > 0 ? text : undefined
  }
  if (result.status === "failed") throw result.error
  if (result.status === "timed-out") throw new Error("Clipboard read timed out")
  if (result.status === "limit-exceeded") {
    throw new Error("Clipboard content exceeded configured read or image conversion limits")
  }
  if (result.status === "unsupported") throw new Error("Clipboard read is not supported on this system")
  return undefined
}

export async function readClipboardText(clipboard: ClipboardService): Promise<string | undefined> {
  const result = await clipboard.read({ preferredTypes: ["text/plain"], selection: "clipboard" })
  return clipboardTextFromResult(result)
}

export async function writeClipboardText(clipboard: ClipboardService, value: string): Promise<void> {
  const text = value.replace(/\0/g, "")
  if (!text) return
  const result = await clipboard.writeText(text, { destination: "all-available", selection: "clipboard" })
  if (result.host.status === "written" || result.terminal.status === "attempted") return
  if (result.host.status === "failed") throw result.host.error
  if (result.host.status === "timed-out") throw new Error("Clipboard write timed out")
  throw new Error(`Clipboard write failed (host: ${result.host.status}, terminal: ${result.terminal.status})`)
}
