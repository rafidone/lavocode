const CELLS = ["●", "•", "·", "·", "·"] as const
const POSITIONS = [0, 1, 2, 3, 4, 3, 2, 1] as const

export const NUCLEUS_FRAMES: readonly string[] = POSITIONS.map((position) =>
  CELLS.map((cell, index) => (index === position ? "●" : index === position + 1 ? "•" : "·")).join(" "),
)

export function nucleusFrame(tick: number): string {
  return NUCLEUS_FRAMES[((tick % NUCLEUS_FRAMES.length) + NUCLEUS_FRAMES.length) % NUCLEUS_FRAMES.length]!
}

// A restrained five-cell track with one bright dot and a soft trailing dot.
// The glyphs carry the motion; color is applied by the renderer so the working
// indicator can stay strictly #ffffff.
const WORKING_POSITIONS = [0, 1, 2, 3, 4, 4, 3, 2, 1] as const
const WORKING_CELLS = [0, 1, 2, 3, 4] as const

export const WORKING_FRAMES: readonly string[] = WORKING_POSITIONS.map((position) =>
  WORKING_CELLS.map((index) => {
    if (index === position) return "●"
    if (index === position + 1) return "•"
    return "·"
  }).join(" "),
)

export function workingDots(tick: number): string {
  return WORKING_FRAMES[((tick % WORKING_FRAMES.length) + WORKING_FRAMES.length) % WORKING_FRAMES.length]!
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}
