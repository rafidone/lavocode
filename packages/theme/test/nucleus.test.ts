import { describe, expect, test } from "bun:test"
import { ACTIVE_FRAMES, ACTIVE_FRAME_MS, activeFrame, frameAt, theme, TOOL_FRAMES, toolFrame } from "../src/index.js"

describe("active motion tokens", () => {
  test("uses a smooth single-width Braille sweep with no elapsed clock", () => {
    expect(ACTIVE_FRAME_MS).toBe(80)
    expect(ACTIVE_FRAMES).toHaveLength(10)
    expect(new Set(ACTIVE_FRAMES).size).toBe(10)
    for (const frame of ACTIVE_FRAMES) {
      expect(frame).toMatch(/^[\u2800-\u28ff]$/)
      expect(frame).not.toMatch(/\d/)
    }
  })

  test("advances frames evenly and wraps in both directions", () => {
    expect(activeFrame(0)).toBe(ACTIVE_FRAMES[0])
    expect(activeFrame(1)).toBe(ACTIVE_FRAMES[1])
    expect(activeFrame(9)).toBe(ACTIVE_FRAMES[9])
    expect(activeFrame(10)).toBe(ACTIVE_FRAMES[0])
    expect(activeFrame(-1)).toBe(ACTIVE_FRAMES[9])
    expect(frameAt(ACTIVE_FRAMES, 20)).toBe(ACTIVE_FRAMES[0])
  })

  test("keeps compact tool rows on a slower phase of the same sweep", () => {
    expect(theme.workingDot).toBe("#ffffff")
    expect(TOOL_FRAMES).toHaveLength(5)
    expect(new Set(TOOL_FRAMES).size).toBe(5)
    for (const frame of TOOL_FRAMES) expect(ACTIVE_FRAMES).toContain(frame)
    expect(toolFrame(0)).toBe(ACTIVE_FRAMES[0])
    expect(toolFrame(1)).toBe(ACTIVE_FRAMES[0])
    expect(toolFrame(2)).toBe(ACTIVE_FRAMES[2])
    expect(toolFrame(8)).toBe(ACTIVE_FRAMES[8])
    expect(toolFrame(10)).toBe(TOOL_FRAMES[0])
    expect(toolFrame(-1)).toBe(TOOL_FRAMES[4])
  })
})
