// A long idle deadline, not a total wall-clock deadline. Streaming chunks
// refresh it, so a multi-step project build can run well past this duration
// as long as the provider keeps reporting activity.
const DEFAULT_TIMEOUT_MS = 900_000

export function streamTimeoutMs(): number {
  const configured = Number(process.env.LAVOCODE_STREAM_TIMEOUT_MS)
  return Number.isFinite(configured) && configured >= 1000 ? configured : DEFAULT_TIMEOUT_MS
}

export type TimeoutSignal = {
  signal: AbortSignal
  timedOut(): boolean
  reset(): void
  done(): void
}

export function withTimeoutSignal(external: AbortSignal | undefined, timeoutMs = streamTimeoutMs()): TimeoutSignal {
  const controller = new AbortController()
  let timedOut = false
  let finished = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = () => controller.abort(external?.reason)

  if (external?.aborted) controller.abort(external.reason)
  else external?.addEventListener("abort", onAbort, { once: true })

  const arm = () => {
    if (finished || timedOut || controller.signal.aborted) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error("Request timed out"))
    }, timeoutMs)
    if (typeof timer.unref === "function") timer.unref()
  }
  arm()

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    reset: arm,
    done() {
      finished = true
      clearTimeout(timer)
      external?.removeEventListener("abort", onAbort)
    },
  }
}
