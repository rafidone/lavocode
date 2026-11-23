import { describe, expect, test } from "bun:test"
import { formatElapsed, NUCLEUS_FRAMES, nucleusFrame, theme, WORKING_FRAMES, workingDots } from "../src/index.js"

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

  test("working dots use a smooth nine-frame track with a pure-white token", () => {
    expect(theme.workingDot).toBe("#ffffff")
    expect(WORKING_FRAMES).toHaveLength(9)
    for (const frame of WORKING_FRAMES) {
      expect(frame.split(" ")).toHaveLength(5)
      expect(frame).toMatch(/^[●•· ]+$/)
    }
    expect(workingDots(0)).toBe("● • · · ·")
    expect(workingDots(4)).toBe("· · · · ●")
    expect(workingDots(9)).toBe(WORKING_FRAMES[0]!)
    expect(workingDots(-1)).toBe(WORKING_FRAMES[8]!)
  })

  test("formats elapsed time", () => {
    expect(formatElapsed(0)).toBe("00:00")
    expect(formatElapsed(65_000)).toBe("01:05")
  })
})
