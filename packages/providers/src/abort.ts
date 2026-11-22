const DEFAULT_TIMEOUT_MS = 60_000

export function streamTimeoutMs(): number {
  const configured = Number(process.env.LAVOCODE_STREAM_TIMEOUT_MS)
  return Number.isFinite(configured) && configured >= 1000 ? configured : DEFAULT_TIMEOUT_MS
}

export type TimeoutSignal = {
  signal: AbortSignal
  timedOut(): boolean
  done(): void
}

export function withTimeoutSignal(external: AbortSignal | undefined, timeoutMs = streamTimeoutMs()): TimeoutSignal {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(external?.reason)

  if (external?.aborted) controller.abort(external.reason)
  else external?.addEventListener("abort", onAbort, { once: true })

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error("Request timed out"))
  }, timeoutMs)
  if (typeof timer.unref === "function") timer.unref()

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    done() {
      clearTimeout(timer)
      external?.removeEventListener("abort", onAbort)
    },
  }
}
