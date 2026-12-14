import { describe, expect, test } from "bun:test"
import { ACTIVE_FRAMES, ACTIVE_FRAME_MS } from "@lavocode/theme"
import { createFrameClock, type FrameScheduler } from "../src/animation.js"

function manualScheduler() {
  let callback: (() => void) | undefined
  let scheduledMs: number | undefined
  let cancels = 0
  const scheduler: FrameScheduler = {
    schedule(next, intervalMs) {
      callback = next
      scheduledMs = intervalMs
      return () => {
        cancels++
        callback = undefined
      }
    },
  }
  return {
    scheduler,
    scheduledMs: () => scheduledMs,
    cancels: () => cancels,
    running: () => Boolean(callback),
    tick: () => callback?.(),
  }
}

describe("frame clock", () => {
  test("advances one frame per interval and wraps at the end of the sweep", () => {
    const manual = manualScheduler()
    const ticks: number[] = []
    const clock = createFrameClock((tick) => ticks.push(tick), manual.scheduler)

    clock.start()
    expect(ticks).toEqual([0])
    expect(manual.scheduledMs()).toBe(ACTIVE_FRAME_MS)

    for (let index = 0; index < ACTIVE_FRAMES.length; index++) manual.tick()
    expect(ticks).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0])
  })

  test("stops immediately and resets to the first frame", () => {
    const manual = manualScheduler()
    const ticks: number[] = []
    const clock = createFrameClock((tick) => ticks.push(tick), manual.scheduler)

    clock.start()
    manual.tick()
    manual.tick()
    expect(manual.running()).toBe(true)

    clock.stop()
    expect(ticks).toEqual([0, 1, 2, 0])
    expect(manual.cancels()).toBe(1)
    expect(manual.running()).toBe(false)

    manual.tick()
    expect(ticks).toEqual([0, 1, 2, 0])
  })

  test("does not stack intervals and tolerates repeated stops", () => {
    const manual = manualScheduler()
    const ticks: number[] = []
    const clock = createFrameClock((tick) => ticks.push(tick), manual.scheduler)

    clock.start()
    clock.start()
    manual.tick()
    clock.stop()
    clock.stop()
    expect(ticks).toEqual([0, 1, 0])
    expect(manual.cancels()).toBe(1)
  })
})
