import { ACTIVE_FRAMES, ACTIVE_FRAME_MS } from "@lavocode/theme"

/**
 * A scheduler abstraction lets tests drive frames deterministically without
 * waiting on wall-clock timers.
 */
export type FrameScheduler = {
  schedule: (callback: () => void, intervalMs: number) => () => void
}

export const realFrameScheduler: FrameScheduler = {
  schedule(callback, intervalMs) {
    const timer = setInterval(callback, intervalMs)
    return () => clearInterval(timer)
  },
}

export type FrameClock = {
  start: () => void
  stop: () => void
}

/**
 * One shared tick drives every active indicator so status rows stay in
 * lockstep. `stop` resets the phase to the first frame, which keeps the
 * rendered glyph stable as soon as work completes, fails, or is interrupted.
 */
export function createFrameClock(
  onTick: (tick: number) => void,
  scheduler: FrameScheduler = realFrameScheduler,
): FrameClock {
  let cancel: (() => void) | undefined
  let tick = 0

  const emit = () => onTick(tick)

  return {
    start() {
      if (cancel) return
      emit()
      cancel = scheduler.schedule(() => {
        tick = (tick + 1) % ACTIVE_FRAMES.length
        emit()
      }, ACTIVE_FRAME_MS)
    },
    stop() {
      if (!cancel && tick === 0) return
      cancel?.()
      cancel = undefined
      tick = 0
      emit()
    },
  }
}
