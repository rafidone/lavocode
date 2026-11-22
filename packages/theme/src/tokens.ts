export const theme = {
  background: "#080808",
  surface: "#101010",
  surfaceRaised: "#161616",
  border: "#303030",
  borderStrong: "#5a5a5a",
  text: "#eeeeee",
  textMuted: "#808080",
  textFaint: "#5c5c5c",
  accent: "#5c9cf5",
  accentSoft: "#294a73",
  focusBackground: "#1b2c44",
  focusText: "#dce9ff",
  inverseText: "#050505",
  inverseBackground: "#e8e8e8",
  error: "#e28b82",
  success: "#81c995",
  warning: "#d7a55a",
} as const

export type Theme = typeof theme
