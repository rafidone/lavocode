export async function* sseLines(response: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!response.body) throw new Error("Response has no body")
  const reader = response.body.getReader()
  const onAbort = () => void reader.cancel()
  signal?.addEventListener("abort", onAbort, { once: true })
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split("\n\n")
      buffer = parts.pop() ?? ""
      for (const part of parts) {
        for (const line of part.split("\n")) {
          if (line.startsWith("data: ")) yield line.slice(6)
        }
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort)
    reader.releaseLock()
  }
}
