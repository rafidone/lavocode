export type Theme = {
  background: string
  surface: string
  surfaceRaised: string
  border: string
  borderStrong: string
  divider: string
  text: string
  textMuted: string
  textFaint: string
  accent: string
  accentSoft: string
  focusBackground: string
  focusText: string
  inverseText: string
  inverseBackground: string
  error: string
  success: string
  warning: string
  greeting: string
  userRail: string
  assistantRail: string
  section: string
  workingDot: string
  codeBackground: string
  codeBorder: string
  codeGutter: string
  syntaxKeyword: string
  syntaxString: string
  syntaxNumber: string
  syntaxComment: string
  syntaxFunction: string
  syntaxType: string
  phaseThinking: string
  phaseThought: string
  phaseExplore: string
  phaseAction: string
}

const lavocodeMono: Theme = {
  background: "#090b10",
  surface: "#10151d",
  surfaceRaised: "#171e29",
  border: "#2b3646",
  borderStrong: "#53657b",
  divider: "#223044",
  text: "#f4f7fb",
  textMuted: "#a8b5c6",
  textFaint: "#6e7c8f",
  accent: "#8aa9ff",
  accentSoft: "#2d4570",
  focusBackground: "#1f3657",
  focusText: "#f2f7ff",
  inverseText: "#0a0d13",
  inverseBackground: "#eaf0fb",
  error: "#ff8f8f",
  success: "#8fd6ad",
  warning: "#e7bd76",
  greeting: "#dbe6ff",
  userRail: "#6f8bb8",
  assistantRail: "#9db4ff",
  section: "#9db4ff",
  workingDot: "#ffffff",
  codeBackground: "#0d121a",
  codeBorder: "#355170",
  codeGutter: "#6b819b",
  syntaxKeyword: "#c9a9ff",
  syntaxString: "#a8dc9f",
  syntaxNumber: "#efc27d",
  syntaxComment: "#74879c",
  syntaxFunction: "#89d4e8",
  syntaxType: "#f5d294",
  phaseThinking: "#c9a9ff",
  phaseThought: "#b9a5f2",
  phaseExplore: "#89d4e8",
  phaseAction: "#8fd6ad",
}

const opencode: Theme = {
  background: "#0d1117",
  surface: "#161b22",
  surfaceRaised: "#1f2630",
  border: "#30363d",
  borderStrong: "#484f58",
  divider: "#21262d",
  text: "#e6edf3",
  textMuted: "#8b949e",
  textFaint: "#6e7681",
  accent: "#58a6ff",
  accentSoft: "#1f3d5c",
  focusBackground: "#264466",
  focusText: "#ffffff",
  inverseText: "#0d1117",
  inverseBackground: "#e6edf3",
  error: "#f85149",
  success: "#3fb950",
  warning: "#d29922",
  greeting: "#79c0ff",
  userRail: "#58a6ff",
  assistantRail: "#a371f7",
  section: "#58a6ff",
  workingDot: "#ffffff",
  codeBackground: "#0b0f14",
  codeBorder: "#30363d",
  codeGutter: "#6e7681",
  syntaxKeyword: "#ff7b72",
  syntaxString: "#a5d6ff",
  syntaxNumber: "#ffa657",
  syntaxComment: "#8b949e",
  syntaxFunction: "#d2a8ff",
  syntaxType: "#79c0ff",
  phaseThinking: "#d2a8ff",
  phaseThought: "#bc8cff",
  phaseExplore: "#79c0ff",
  phaseAction: "#3fb950",
}

const tokyonight: Theme = {
  background: "#1a1b26",
  surface: "#1f2335",
  surfaceRaised: "#24283b",
  border: "#3b4261",
  borderStrong: "#565f89",
  divider: "#292e42",
  text: "#c0caf5",
  textMuted: "#9aa5ce",
  textFaint: "#565f89",
  accent: "#7aa2f7",
  accentSoft: "#2a3b66",
  focusBackground: "#364a82",
  focusText: "#c0caf5",
  inverseText: "#1a1b26",
  inverseBackground: "#c0caf5",
  error: "#f7768e",
  success: "#9ece6a",
  warning: "#e0af68",
  greeting: "#7dcfff",
  userRail: "#7aa2f7",
  assistantRail: "#bb9af7",
  section: "#7aa2f7",
  workingDot: "#ffffff",
  codeBackground: "#16161e",
  codeBorder: "#3b4261",
  codeGutter: "#565f89",
  syntaxKeyword: "#bb9af7",
  syntaxString: "#9ece6a",
  syntaxNumber: "#ff9e64",
  syntaxComment: "#565f89",
  syntaxFunction: "#7aa2f7",
  syntaxType: "#2ac3de",
  phaseThinking: "#bb9af7",
  phaseThought: "#9d7cd8",
  phaseExplore: "#7dcfff",
  phaseAction: "#9ece6a",
}

const dracula: Theme = {
  background: "#282a36",
  surface: "#2f3241",
  surfaceRaised: "#343746",
  border: "#44475a",
  borderStrong: "#6272a4",
  divider: "#383a4a",
  text: "#f8f8f2",
  textMuted: "#bfc5d9",
  textFaint: "#6272a4",
  accent: "#bd93f9",
  accentSoft: "#4c3f66",
  focusBackground: "#5a4b7a",
  focusText: "#f8f8f2",
  inverseText: "#282a36",
  inverseBackground: "#f8f8f2",
  error: "#ff5555",
  success: "#50fa7b",
  warning: "#f1fa8c",
  greeting: "#8be9fd",
  userRail: "#ff79c6",
  assistantRail: "#bd93f9",
  section: "#bd93f9",
  workingDot: "#ffffff",
  codeBackground: "#21222c",
  codeBorder: "#44475a",
  codeGutter: "#6272a4",
  syntaxKeyword: "#ff79c6",
  syntaxString: "#f1fa8c",
  syntaxNumber: "#bd93f9",
  syntaxComment: "#6272a4",
  syntaxFunction: "#50fa7b",
  syntaxType: "#8be9fd",
  phaseThinking: "#bd93f9",
  phaseThought: "#ff79c6",
  phaseExplore: "#8be9fd",
  phaseAction: "#50fa7b",
}

const nord: Theme = {
  background: "#2e3440",
  surface: "#343b49",
  surfaceRaised: "#3b4252",
  border: "#4c566a",
  borderStrong: "#616e88",
  divider: "#434c5e",
  text: "#eceff4",
  textMuted: "#d8dee9",
  textFaint: "#7b88a1",
  accent: "#88c0d0",
  accentSoft: "#3f5d6a",
  focusBackground: "#4b6470",
  focusText: "#eceff4",
  inverseText: "#2e3440",
  inverseBackground: "#eceff4",
  error: "#bf616a",
  success: "#a3be8c",
  warning: "#ebcb8b",
  greeting: "#8fbcbb",
  userRail: "#81a1c1",
  assistantRail: "#88c0d0",
  section: "#88c0d0",
  workingDot: "#ffffff",
  codeBackground: "#272d38",
  codeBorder: "#4c566a",
  codeGutter: "#7b88a1",
  syntaxKeyword: "#81a1c1",
  syntaxString: "#a3be8c",
  syntaxNumber: "#b48ead",
  syntaxComment: "#616e88",
  syntaxFunction: "#88c0d0",
  syntaxType: "#8fbcbb",
  phaseThinking: "#b48ead",
  phaseThought: "#81a1c1",
  phaseExplore: "#88c0d0",
  phaseAction: "#a3be8c",
}

export const themes: Record<string, Theme> = {
  "lavocode-mono": lavocodeMono,
  opencode: opencode,
  tokyonight: tokyonight,
  dracula: dracula,
  nord: nord,
}

export const themeNames = Object.keys(themes)
export const defaultThemeName = "lavocode-mono"

export function getTheme(name: string | undefined): Theme {
  if (name && themes[name]) return themes[name]
  return themes[defaultThemeName]!
}

/** Default theme export for backward compatibility. */
export const theme = lavocodeMono
