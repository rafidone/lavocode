function frameData(part: string): string[] {
  const values: string[] = []
  for (const line of part.split("\n")) {
    if (line.startsWith("data: ")) values.push(line.slice(6))
  }
  return values
}

export async function* sseLines(response: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!response.body) throw new Error("Response has no body")
  const reader = response.body.getReader()
  const onAbort = () => {
    // Cancelling a fetch body can reject with AbortError after this generator has
    // already been closed. Swallow it here so Bun does not print a DOMException
    // dump over the full-screen TUI during `esc` interrupts.
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener("abort", onAbort, { once: true })
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
      const parts = buffer.split("\n\n")
      buffer = parts.pop() ?? ""
      for (const part of parts) {
        for (const line of frameData(part)) yield line
      }
    }
    // Some servers close the connection without a final blank line. Emit the
    // remaining frame instead of silently dropping the last event.
    buffer += decoder.decode().replace(/\r\n/g, "\n")
    if (buffer.trim()) {
      for (const line of frameData(buffer)) yield line
    }
  } catch (error) {
    if (!signal?.aborted && !(error instanceof Error && error.name === "AbortError")) throw error
  } finally {
    signal?.removeEventListener("abort", onAbort)
    try {
      reader.releaseLock()
    } catch {
      // The stream may already be released after an abort.
    }
  }
}
