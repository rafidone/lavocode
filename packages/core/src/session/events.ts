import type { Event } from "@lavocode/schema"

export type Listener = (event: Event) => void

export class EventBus {
  private readonly listeners = new Set<Listener>()

  publish(event: Event): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        this.listeners.delete(listener)
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  stream(signal?: AbortSignal): AsyncGenerator<Event> {
    const queue: Event[] = []
    let wake: (() => void) | undefined
    const unsubscribe = this.subscribe((event) => {
      queue.push(event)
      wake?.()
      wake = undefined
    })
    const onAbort = () => {
      wake?.()
      wake = undefined
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    return (async function* () {
      try {
        while (!signal?.aborted) {
          while (queue.length > 0) yield queue.shift()!
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      } finally {
        unsubscribe()
        signal?.removeEventListener("abort", onAbort)
      }
    })()
  }
}
