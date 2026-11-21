const CELLS = ["●", "•", "·", "·", "·"] as const
const POSITIONS = [0, 1, 2, 3, 4, 3, 2, 1] as const

export const NUCLEUS_FRAMES: readonly string[] = POSITIONS.map((position) =>
  CELLS.map((cell, index) => (index === position ? "●" : index === position + 1 ? "•" : "·")).join(" "),
)

export function nucleusFrame(tick: number): string {
  return NUCLEUS_FRAMES[((tick % NUCLEUS_FRAMES.length) + NUCLEUS_FRAMES.length) % NUCLEUS_FRAMES.length]!
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}
