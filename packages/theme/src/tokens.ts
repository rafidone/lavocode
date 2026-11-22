export const theme = {
  background: "#0b0d10",
  surface: "#12161b",
  surfaceRaised: "#1a2028",
  border: "#313a45",
  borderStrong: "#667482",
  text: "#f2f4f7",
  textMuted: "#9aa7b4",
  textFaint: "#66727f",
  accent: "#6aa6f5",
  accentSoft: "#2c4d74",
  focusBackground: "#1d3450",
  focusText: "#e6f0ff",
  inverseText: "#080b0f",
  inverseBackground: "#edf1f5",
  error: "#e58b84",
  success: "#84cca0",
  warning: "#d8ad68",
} as const

export type Theme = typeof theme
