export const theme = {
  background: "#080808",
  surface: "#101010",
  surfaceRaised: "#161616",
  border: "#303030",
  borderStrong: "#5a5a5a",
  text: "#e8e8e8",
  textMuted: "#8a8a8a",
  textFaint: "#5c5c5c",
  accent: "#ffffff",
  inverseText: "#050505",
  inverseBackground: "#e8e8e8",
  error: "#cfcfcf",
  success: "#f5f5f5",
} as const

export type Theme = typeof theme
