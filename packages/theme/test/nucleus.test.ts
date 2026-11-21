import { describe, expect, test } from "bun:test"
import { formatElapsed, NUCLEUS_FRAMES, nucleusFrame } from "../src/index.js"

describe("ping-pong nucleus", () => {
  test("has five cells and eight frames", () => {
    expect(NUCLEUS_FRAMES).toHaveLength(8)
    for (const frame of NUCLEUS_FRAMES) expect(frame.split(" ")).toHaveLength(5)
  })

  test("bounces left to right and back", () => {
    expect(NUCLEUS_FRAMES[0]!).toBe("● • · · ·")
    expect(NUCLEUS_FRAMES[4]!).toBe("· · · · ●")
    expect(NUCLEUS_FRAMES[5]!).toBe("· · · ● •")
    expect(nucleusFrame(8)).toBe(NUCLEUS_FRAMES[0]!)
    expect(nucleusFrame(-1)).toBe(NUCLEUS_FRAMES[7]!)
  })

  test("formats elapsed time", () => {
    expect(formatElapsed(0)).toBe("00:00")
    expect(formatElapsed(65_000)).toBe("01:05")
  })
})
