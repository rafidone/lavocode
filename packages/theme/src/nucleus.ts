/**
 * Motion tokens for active work in the TUI.
 *
 * Each frame is a single-width Braille glyph, so a row never reflows while it
 * spins. The sequence rotates steadily around a circle instead of ping-ponging
 * through dot densities, which keeps motion smooth at small terminal sizes.
 * All indicators share one tick; tool rows read a slower phase of the same
 * sweep so they feel alive without competing with the primary spinner.
 */
const SWEEP = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const

export const ACTIVE_FRAMES: readonly string[] = SWEEP

/** 80ms per frame gives a calm 800ms revolution that never flickers. */
export const ACTIVE_FRAME_MS = 80

const TOOL_PHASES = [0, 2, 4, 6, 8] as const
export const TOOL_FRAMES: readonly string[] = TOOL_PHASES.map((index) => SWEEP[index]!)

export function frameAt(frames: readonly string[], tick: number): string {
  const length = frames.length
  return frames[((tick % length) + length) % length]!
}

export function activeFrame(tick: number): string {
  return frameAt(ACTIVE_FRAMES, tick)
}

export function toolFrame(tick: number): string {
  // Two ticks per tool frame keeps compact rows subtle while sharing the same
  // 800ms revolution as the primary indicator.
  return frameAt(TOOL_FRAMES, Math.floor(tick / 2))
}
