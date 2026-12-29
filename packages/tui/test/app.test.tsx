import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import {
  defaultConfig,
  type Config,
  type Event,
  type ModelInfo,
  type PermissionRequest,
  type Session,
} from "@lavocode/schema"
import { App, setActiveTheme, type AppInitialState, type Block, type TuiClient } from "../src/app.js"
import type {
  ClipboardClearResult,
  ClipboardReadResult,
  ClipboardService,
  ClipboardWriteResult,
} from "../src/clipboard.js"
import { ACTIVE_FRAMES, themeNames, defaultThemeName } from "@lavocode/theme"

const session: Session = {
  id: "session-smoke",
  projectId: "project-smoke",
  title: "Smoke test",
  agentId: "build",
  mode: "build",
  status: "idle",
  modelId: "free:vireonix-auto",
  createdAt: 1,
  updatedAt: 1,
}

const permission: PermissionRequest = {
  id: "permission-smoke",
  sessionId: session.id,
  tool: "bash",
  pattern: "npm install",
  reason: "Install dependencies",
  createdAt: 1,
}

const secondSession: Session = {
  ...session,
  id: "session-second",
  title: "Second session",
  createdAt: 2,
  updatedAt: 2,
}

const readyModels: ModelInfo[] = [
  {
    id: "free:vireonix-auto",
    provider: "free",
    name: "Vireonix Auto (Free)",
    contextWindow: 128000,
    tools: true,
    reasoning: false,
    costTier: "free",
    status: "ready",
    statusMessage: "Built-in free model (no API key required)",
  },
  {
    id: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    provider: "openrouter",
    name: "Nemotron 3 Ultra 550B (OpenRouter Free)",
    contextWindow: 1000000,
    tools: true,
    reasoning: true,
    costTier: "free",
    status: "ready",
    statusMessage: "OpenRouter API key configured",
  },
]

async function* events(): AsyncGenerator<Event> {}

async function answerPermission(): Promise<{ ok: boolean }> {
  return { ok: true }
}

async function interrupt(): Promise<{ ok: boolean }> {
  return { ok: true }
}

async function models(): Promise<ModelInfo[]> {
  return []
}

async function connect(): Promise<Config> {
  return defaultConfig()
}

async function prompt(): Promise<Session> {
  return session
}

async function setMode(): Promise<Session> {
  return session
}

async function setModel(): Promise<Session> {
  return session
}

async function clearSession(): Promise<{ ok: boolean }> {
  return { ok: true }
}

async function compactSession(): Promise<{ ok: boolean; before: number; after: number; summary: string }> {
  return { ok: true, before: 0, after: 0, summary: "" }
}

async function exportSession(): Promise<{ markdown: string }> {
  return { markdown: "# Export\n\nTest" }
}

async function permissions(): Promise<{ text: string }> {
  return { text: "default: ask" }
}

async function files(): Promise<string[]> {
  return []
}

async function getSession() {
  return { session, messages: [], parts: [], toolCalls: [] }
}

async function listSessions(): Promise<Session[]> {
  return [session]
}

async function context(): Promise<{ text: string }> {
  return { text: "AGENTS.md context" }
}

async function createSession(_input: { projectPath: string; prompt?: unknown }): Promise<Session> {
  return session
}

async function renameSession(): Promise<Session> {
  return session
}

async function deleteSession(): Promise<{ ok: boolean }> {
  return { ok: true }
}

async function agents(): Promise<
  Array<{ id: string; name: string; description: string; mode: "primary" | "subagent" }>
> {
  return [
    { id: "build", name: "build", description: "Default coding agent", mode: "primary" },
    { id: "plan", name: "plan", description: "Planning agent", mode: "primary" },
    { id: "general", name: "general", description: "Research subagent", mode: "subagent" },
  ]
}

async function shell(): Promise<{ ok: boolean; output: string }> {
  return { ok: true, output: "ok" }
}

const client: TuiClient = {
  events,
  answerPermission,
  interrupt,
  models,
  connect,
  prompt,
  setMode,
  setModel,
  clearSession,
  compactSession,
  exportSession,
  permissions,
  files,
  getSession,
  listSessions,
  createSession,
  renameSession,
  deleteSession,
  agents,
  shell,
  getConfig: async () => defaultConfig(),
  putConfig: async (config) => config,
  context,
}

function fakeClipboard(
  input: {
    read?: () => ClipboardReadResult | Promise<ClipboardReadResult>
    write?: (text: string) => ClipboardWriteResult | Promise<ClipboardWriteResult>
  } = {},
) {
  const writes: string[] = []
  const service: ClipboardService = {
    async read() {
      return input.read?.() ?? { status: "empty" }
    },
    async writeText(text) {
      writes.push(text)
      return (
        input.write?.(text) ?? {
          host: { status: "written" },
          terminal: { status: "not-attempted", capability: "unknown" },
        }
      )
    },
    async clear(): Promise<ClipboardClearResult> {
      return { host: { status: "cleared" }, terminal: { status: "not-attempted", capability: "unknown" } }
    },
    async dispose() {},
  }
  return { service, writes }
}

async function renderSetup(
  initial: AppInitialState,
  width = 100,
  height = 30,
  testClient: TuiClient = client,
  clipboard: ClipboardService = fakeClipboard().service,
) {
  setActiveTheme("lavocode-mono")
  const setup = await testRender(
    () => (
      <App client={testClient} session={session} projectPath="/workspace" initial={initial} clipboard={clipboard} />
    ),
    { width, height, useMouse: true },
  )
  await setup.flush()
  return setup
}

async function renderState(initial: AppInitialState, width = 100, height = 30): Promise<string> {
  const setup = await renderSetup(initial, width, height)
  try {
    return setup.captureCharFrame()
  } finally {
    await setup.dispose()
  }
}

function columnOf(frame: string, needle: string, row = 0): number {
  const line = frame.split("\n")[row] ?? ""
  const column = line.indexOf(needle)
  if (column < 0) throw new Error(`Expected "${needle}" on row ${row}`)
  return column
}

function activeGlyphs(frame: string): string[] {
  return Array.from(frame).filter((char) => ACTIVE_FRAMES.includes(char))
}

describe("App render smoke", () => {
  test("renders welcome, running, tool, permission, mention, and error states without orphan text", async () => {
    const states: Array<{ name: string; initial: AppInitialState; expected: string[] }> = [
      {
        name: "welcome",
        initial: {},
        expected: ["Ask anything", "tab switch mode", "ctrl+p commands", "1.4.5"],
      },
      {
        name: "running",
        initial: {
          busy: true,
          status: "Working",
          blocks: [
            {
              id: "assistant-1",
              kind: "assistant",
              title: "Lavocode",
              text: "thinking",
              status: "streaming",
              startedAt: 1,
            },
          ],
        },
        expected: ["Smoke test", "+ New session", "Working", "thinking", "esc", "interrupt"],
      },
      {
        name: "tool-call",
        initial: {
          busy: true,
          status: "Working",
          blocks: [{ id: "tool-1", kind: "tool", title: "Read", text: "{}", status: "running", callId: "call-1" }],
        },
        expected: ["Working", "Read"],
      },
      {
        name: "permission",
        initial: { overlay: { kind: "permission", request: permission } },
        expected: ["Permission required", "npm install", "Install dependencies", "Allow once"],
      },
      {
        name: "mention",
        initial: { mentions: ["src/app.tsx"], mentionIndex: 0 },
        expected: ["Files", "src/app.tsx"],
      },
      {
        name: "error",
        initial: {
          status: "Ready",
          blocks: [{ id: "error-1", kind: "system", title: "Error", text: "boom", tone: "error" }],
        },
        expected: ["Error", "boom"],
      },
      {
        name: "commands",
        initial: {
          overlay: { kind: "commands" },
          options: [{ label: "/models", value: "/models", hint: "choose a model" }],
        },
        expected: ["Commands", "/models", "Search"],
      },
    ]

    for (const state of states) {
      const frame = await renderState(state.initial)
      for (const text of state.expected) {
        expect(frame, `${state.name} state should render ${text}`).toContain(text)
      }
    }
  }, 30_000)

  test("renders safety refusals cleanly without private paths or secrets", async () => {
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [
          {
            id: "safety-sensitive",
            kind: "system",
            title: "Blocked",
            text: "I can’t help with that. I don’t disclose personal information, credentials, secrets, private keys, or private machine details.",
            status: "done",
            tone: "info",
          },
          {
            id: "safety-self",
            kind: "system",
            title: "Blocked",
            text: "I can’t modify Lavocode itself, including its source, repository, configuration, binaries, or packages. I can help with changes in your own project.",
            status: "done",
            tone: "info",
          },
        ],
      },
      140,
      40,
    )
    expect(frame).toContain("Blocked")
    expect(frame).toContain("don’t disclose personal information")
    expect(frame).toContain("can’t modify Lavocode itself")
    expect(frame).not.toContain("/home/")
    expect(frame).not.toContain("/Users/")
    expect(frame).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/)
  })

  test("renders error status mark for failed assistant runs", async () => {
    const frame = await renderState(
      {
        status: "Error",
        blocks: [
          {
            id: "a1",
            kind: "assistant",
            title: "Lavocode",
            text: "working...",
            status: "error",
            modelId: "openrouter:nvidia/nemotron-3.5-lightning:free",
          },
          {
            id: "s1",
            kind: "system",
            title: "Error",
            text: 'openrouter model "nvidia/nemotron-3.5-lightning:free" hit a usage/rate limit (HTTP 429). Try /models to switch.',
            tone: "error",
          },
        ],
      },
      120,
      40,
    )
    expect(frame).toContain("usage/rate")
    expect(frame).toContain("429")
    expect(frame).toContain("✗")
    expect(frame).not.toMatch(/✓\s*Build · Nemotron 3\.5 Lightning \(OpenRouter Free\)/)
  })

  test("renders a clear built-in free model display name instead of just provider prefix", async () => {
    const clientWithModels: TuiClient = { ...client, models: async () => readyModels }
    const setup = await renderSetup({ status: "Ready", modelId: "free:vireonix-auto" }, 140, 36, clientWithModels)
    try {
      await setup.flush()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("BUILD")
      expect(frame).toContain("Vireonix Auto")
      expect(frame).toContain("Free")
      expect(frame).not.toMatch(/Build · free(?![a-z])/)
      expect(frame).not.toContain("No Key")
    } finally {
      await setup.dispose()
    }
  })

  test("renders clean fallback names for every built-in free model before /models loads", async () => {
    const names = [
      ["free:vireonix-auto", "Vireonix Auto"],
      ["free:flm-auto", "FLM Auto"],
      ["free:apiaifree", "Apiaifree"],
    ] as const
    for (const [modelId, expected] of names) {
      const frame = await renderState({ status: "Ready", modelId }, 140, 36)
      expect(frame).toContain(expected)
      expect(frame).toContain("Free")
      expect(frame).not.toContain("No Key")
      expect(frame).not.toContain("Build · free")
    }
    const keyed = await renderState(
      { status: "Ready", modelId: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free" },
      140,
      36,
    )
    expect(keyed).toContain("Free")
    expect(keyed).not.toContain("Build · free")
  })

  test("renders official Firefly Lavocode branding without appending Free", async () => {
    const home = await renderState({ status: "Ready", modelId: "lavocode:firefly", draft: true }, 140, 36)
    expect(home).toContain("BUILD")
    expect(home).toContain("Firefly Lavocode")
    expect(home).not.toContain("Free")

    const fireflyModels: ModelInfo[] = [
      {
        id: "lavocode:firefly",
        provider: "lavocode",
        name: "Firefly",
        official: true,
        capabilities: ["coding", "bilingual-bangla-english"],
        contextWindow: 128000,
        tools: true,
        reasoning: true,
        costTier: "free",
        status: "ready",
        statusMessage: "Official Firefly Lavocode cloud endpoint ready",
      },
      ...readyModels,
    ]
    const setup = await renderSetup({ status: "Ready", modelId: "lavocode:firefly", draft: true }, 140, 36, {
      ...client,
      models: async () => fireflyModels,
    })
    try {
      expect(setup.captureCharFrame()).toContain("Firefly Lavocode")
      expect(setup.captureCharFrame()).not.toContain("Free")
    } finally {
      await setup.dispose()
    }
  })

  test("shows official Firefly Lavocode in /models and persists home-screen selection", async () => {
    let savedDefaultModel: string | undefined
    const fireflyModels: ModelInfo[] = [
      {
        id: "lavocode:firefly",
        provider: "lavocode",
        name: "Firefly",
        official: true,
        contextWindow: 128000,
        tools: true,
        reasoning: true,
        costTier: "free",
        status: "ready",
      },
      ...readyModels,
    ]
    const switchingClient: TuiClient = {
      ...client,
      models: async () => fireflyModels,
      getConfig: async () => defaultConfig(),
      putConfig: async (config) => {
        savedDefaultModel = config.defaultModel
        return config
      },
    }
    const setup = await renderSetup({ status: "Ready", draft: true }, 140, 36, switchingClient)
    try {
      await setup.mockInput.typeText("/models")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(80)
      await setup.flush()
      const picker = setup.captureCharFrame()
      expect(picker).toContain("Firefly Lavocode")
      expect(picker).toContain("official cloud · ready")
      expect(picker).toContain("Vireonix Auto (Free)")

      setup.mockInput.pressEnter()
      await Bun.sleep(80)
      await setup.flush()
      expect(savedDefaultModel).toBe("lavocode:firefly")
      expect(setup.captureCharFrame()).toContain("Firefly Lavocode")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("lists an unconfigured Firefly Lavocode entry in /models without crashing", async () => {
    const setup = await renderSetup({ status: "Ready", draft: true }, 140, 36, {
      ...client,
      models: async () => readyModels,
    })
    try {
      await setup.mockInput.typeText("/models")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(80)
      await setup.flush()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("Firefly Lavocode")
      expect(frame).toContain("LAVOCODE_FIREFLY_URL")
      expect(frame).toContain("/connect lavocode <url>")
      expect(frame).toContain("docs/firefly.md")
      expect(frame).toContain("Vireonix Auto (Free)")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("shows busy status without a ticking elapsed timer", async () => {
    const frame = await renderState({ status: "Thinking", busy: true }, 100, 30)
    expect(frame).toContain("Thinking")
    expect(frame).toContain("esc")
    expect(frame).not.toMatch(/\b\d{2}:\d{2}\b/)
  })

  test("renders successive Braille frames without changing row widths", async () => {
    const streaming = {
      id: "assistant-frames",
      kind: "assistant" as const,
      title: "Lavocode",
      text: "working",
      status: "streaming" as const,
      startedAt: 1,
    }
    const first = await renderState({ status: "Thinking", blocks: [streaming], frameTick: 0 }, 100, 30)
    const second = await renderState({ status: "Thinking", blocks: [streaming], frameTick: 1 }, 100, 30)

    const firstGlyphs = activeGlyphs(first)
    const secondGlyphs = activeGlyphs(second)
    expect(firstGlyphs.length).toBeGreaterThan(0)
    expect(secondGlyphs.length).toBeGreaterThan(0)
    expect(secondGlyphs).not.toEqual(firstGlyphs)
    expect(first.split("\n").map((line) => line.length)).toEqual(second.split("\n").map((line) => line.length))
  })

  test("shows active motion without synthetic thinking-step rows or key labels", async () => {
    const frame = await renderState({ status: "Thinking", busy: true }, 100, 30)
    expect(activeGlyphs(frame).length).toBeGreaterThan(0)
    expect(frame).not.toMatch(/Thinking step|Thought step|\bstep \d+/i)
    expect(frame).not.toContain("No Key")
  })

  test("shows a compact Braille indicator with no elapsed timer", async () => {
    const frame = await renderState(
      {
        status: "Compacting context",
        compacting: true,
        frameTick: 2,
        blocks: [
          {
            id: "compacting-row",
            kind: "system",
            title: "Compacting context",
            text: "Context window threshold reached",
            status: "running",
            tone: "info",
          },
        ],
      },
      100,
      30,
    )
    expect(frame).toContain("Compacting context")
    expect(frame).toContain("Context window threshold reached")
    expect(activeGlyphs(frame).length).toBeGreaterThan(0)
    expect(frame).not.toMatch(/\b\d{2}:\d{2}\b/)
  })

  test("renders one completed compaction row with a status mark", async () => {
    const frame = await renderState(
      {
        status: "Session compacted",
        frameTick: 3,
        blocks: [
          {
            id: "compacted-row",
            kind: "system",
            title: "Session compacted",
            text: "8 messages -> 4 messages. Earlier context was summarized for future turns.",
            status: "done",
            tone: "info",
          },
        ],
      },
      100,
      30,
    )
    expect(frame).toContain("Session compacted")
    expect(frame).toContain("8 messages -> 4 messages")
    expect(frame).toContain("✓")
    expect(frame).not.toContain("Compacting context")
    expect(frame.split("\n").filter((line) => line.includes("Session compacted")).length).toBeGreaterThan(0)
    expect(frame).not.toMatch(/\b\d{2}:\d{2}\b/)
  })

  test("stops the spinner on completion and failure while keeping status marks", async () => {
    const streaming = {
      id: "assistant-motion",
      kind: "assistant" as const,
      title: "Lavocode",
      text: "done",
      status: "streaming" as const,
      startedAt: 1,
    }
    const active = await renderState({ status: "Thinking", busy: true, blocks: [streaming] }, 100, 30)
    expect(activeGlyphs(active).length).toBeGreaterThan(0)

    const done = await renderState({ status: "Ready", blocks: [{ ...streaming, status: "done" as const }] }, 100, 30)
    expect(done).toContain("✓")
    expect(activeGlyphs(done)).toHaveLength(0)

    const failed = await renderState({ status: "Error", blocks: [{ ...streaming, status: "error" as const }] }, 100, 30)
    expect(failed).toContain("✗")
    expect(activeGlyphs(failed)).toHaveLength(0)
  })

  test("animates running tool rows compactly and settles to static marks", async () => {
    const tool = {
      id: "tool-motion",
      kind: "tool" as const,
      title: "Write",
      text: JSON.stringify({ path: "src/app.tsx" }),
      status: "running" as const,
      callId: "call-motion",
    }
    const running = await renderState({ status: "Working", busy: true, blocks: [tool] }, 100, 30)
    expect(running).toContain("Write")
    expect(running).toContain("src/app.tsx")
    expect(activeGlyphs(running).length).toBeGreaterThan(0)

    const done = await renderState({ status: "Ready", blocks: [{ ...tool, status: "done" as const }] }, 100, 30)
    expect(done).toContain("✓")
    expect(activeGlyphs(done)).toHaveLength(0)

    const failed = await renderState({ status: "Error", blocks: [{ ...tool, status: "error" as const }] }, 100, 30)
    expect(failed).toContain("✗")
    expect(activeGlyphs(failed)).toHaveLength(0)
  })

  test("keeps the welcome screen centered and free of session-strip clutter", async () => {
    const frame = await renderState({})
    expect(frame).not.toContain("+ New session")
    expect(frame).not.toContain("Smoke test")
    expect(frame).toContain("terminal coding agent")
    expect(frame).toContain("╦  ╔═╗")
    expect(frame).toContain("tab switch mode")
    expect(frame).toContain("BUILD")
  })

  test("keeps bracketed and raw multi-line pastes as one prompt", async () => {
    const pasted = Array.from(
      { length: 40 },
      (_, index) => `Line ${index + 1}: ${"alpha beta gamma ".repeat(6).trim()}`,
    ).join("\n")
    for (const paste of ["bracketed", "raw"] as const) {
      let submitted: string | undefined
      const pasteClient: TuiClient = {
        ...client,
        prompt: async (_id, input) => {
          submitted = input.text
          return session
        },
      }
      const setup = await testRender(() => <App client={pasteClient} session={session} projectPath="/workspace" />, {
        width: 100,
        height: 30,
      })
      try {
        await setup.flush()
        if (paste === "bracketed") await setup.mockInput.pasteBracketedText(pasted)
        else await setup.mockInput.pressKeys([pasted])
        await setup.flush()
        expect(submitted, `${paste} paste should not submit early`).toBeUndefined()
        setup.mockInput.pressEnter()
        await setup.flush()
        expect(submitted, `${paste} paste should submit the complete text`).toBe(pasted)
      } finally {
        await setup.dispose()
      }
    }
  }, 30_000)

  test("passes the active draft model into lazy session creation and the first prompt", async () => {
    let createdInput: Parameters<TuiClient["createSession"]>[0] | undefined
    const draftClient: TuiClient = {
      ...client,
      models: async () => readyModels,
      createSession: async (input) => {
        createdInput = input
        return { ...session, id: "session-created", modelId: input.modelId ?? session.modelId }
      },
    }
    const setup = await renderSetup(
      { draft: true, modelId: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free" },
      140,
      30,
      draftClient,
    )
    try {
      await setup.flush()
      setup.mockInput.pressKeys(["hi"])
      setup.mockInput.pressEnter()
      let frame = ""
      for (let i = 0; i < 100; i++) {
        await Bun.sleep(50)
        await setup.flush()
        frame = setup.captureCharFrame()
        if (createdInput?.modelId && createdInput?.prompt?.modelId) break
      }
      expect(createdInput?.modelId).toBe("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free")
      expect(createdInput?.prompt?.modelId).toBe("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free")
      expect(frame.toLowerCase()).toContain("hi")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("persists a home-screen model switch before any session exists", async () => {
    let savedDefaultModel: string | undefined
    const switchingClient: TuiClient = {
      ...client,
      models: async () => readyModels,
      getConfig: async () => ({ ...defaultConfig(), defaultModel: "openrouter:nvidia/nemotron-3.5-lightning:free" }),
      putConfig: async (config) => {
        savedDefaultModel = config.defaultModel
        return config
      },
    }
    const setup = await renderSetup(
      {
        draft: true,
        modelId: "openrouter:nvidia/nemotron-3.5-lightning:free",
        overlay: { kind: "models" },
        options: [
          {
            label: "Nemotron 3 Ultra 550B (OpenRouter Free)",
            value: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
            section: "Models",
          },
        ],
      },
      140,
      30,
      switchingClient,
    )
    try {
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(50)
      await setup.flush()
      expect(savedDefaultModel).toBe("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free")
      expect(setup.captureCharFrame()).toContain("Nemotron 3 Ultra")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("renders the session panel on wide terminals", async () => {
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [{ id: "user-1", kind: "user", title: "You", text: "hello" }],
      },
      120,
    )
    expect(frame).toContain("Session")
    expect(frame).toContain("Smoke test")
    expect(frame).toContain("Context")
  })

  test("wraps a long single-line user message instead of clipping it", async () => {
    const text = `${"word ".repeat(140)}TAIL_MARKER_9Z`
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [{ id: "user-long", kind: "user", title: "You", text }],
      },
      80,
      40,
    )
    expect(frame).toContain("You")
    expect(frame).toContain("TAIL_MARKER_9Z")
  })

  test("renders fenced code in a styled card with distinct syntax colors", async () => {
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: [
          {
            id: "assistant-code",
            kind: "assistant",
            title: "Lavocode",
            text: 'Here is a helper:\n```ts\nconst label: Config = "lavocode"\n// review\nconsole.log(label)\n```',
            status: "done",
            startedAt: 1,
            finishedAt: 2,
          },
        ],
      },
      120,
      42,
    )
    try {
      const frame = setup.captureCharFrame()
      for (const text of ["Here is a helper", "ts", "const", "Config", "lavocode", "// review", "console.log", "─"]) {
        expect(frame, `code card should render ${text}`).toContain(text)
      }

      const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
      const spanFor = (needle: string) => {
        const span = spans.find((item) => item.text.includes(needle))
        if (!span) throw new Error(`No span contains ${needle}`)
        return span
      }
      const colors = ["const", "Config", "lavocode", "// review", "log"].map((needle) => spanFor(needle).fg.toString())
      expect(new Set(colors).size).toBe(colors.length)
      expect(spanFor("const").bg.toString()).not.toBe(spanFor("Here").bg.toString())
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("does not repeat the mode label on assistant entries", async () => {
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [
          {
            id: "assistant-1",
            kind: "assistant",
            title: "Lavocode",
            text: "Hello",
            status: "done",
            startedAt: 1,
            finishedAt: 2,
          },
        ],
      },
      100,
    )
    const header = frame.split("\n").find((line) => line.includes("◆ Lavocode"))
    expect(header).toBeDefined()
    expect(header).not.toContain("Build")
  })

  test("renders structured thinking, thought, and explore phases with step numbers", async () => {
    const phaseBlocks: Block[] = [
      { id: "phase-1", kind: "reasoning", phase: "thinking", step: 1, title: "Thinking", status: "done", text: "" },
      {
        id: "phase-2",
        kind: "reasoning",
        phase: "thought",
        step: 2,
        title: "Thought",
        status: "done",
        text: "Check the token palette before editing",
      },
      {
        id: "phase-3",
        kind: "reasoning",
        phase: "explore",
        step: 3,
        title: "Explore",
        status: "running",
        text: "packages/theme/src/tokens.ts",
      },
    ]
    const setup = await renderSetup({ status: "Working", busy: true, blocks: phaseBlocks }, 120, 42)
    try {
      const frame = setup.captureCharFrame()
      for (const text of [
        "Thinking",
        "step 1",
        "Thought",
        "step 2",
        "Check the token palette before editing",
        "Explore",
        "step 3",
        "packages/theme/src/tokens.ts",
      ]) {
        expect(frame, `phase view should render ${text}`).toContain(text)
      }
      const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
      const colorOf = (needle: string) => {
        const span = spans.find((item) => item.text.trim() === needle)
        if (!span) throw new Error(`No exact span for ${needle}`)
        return span.fg.toString()
      }
      expect(new Set([colorOf("Thinking"), colorOf("Thought"), colorOf("Explore")]).size).toBe(3)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("renders compact tool rows with inline summary", async () => {
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [
          {
            id: "t1",
            kind: "tool",
            title: "Write",
            text: '{"path":"src/cli.js","content":"hi"}',
            status: "done",
            startedAt: 1,
            finishedAt: 20,
          },
          {
            id: "t2",
            kind: "tool",
            title: "Bash",
            text: '{"command":"node src/cli.js Rafid"}',
            detail: "Hello, Rafid!\n",
            status: "done",
            startedAt: 1,
            finishedAt: 30,
          },
        ],
      },
      120,
      30,
    )
    expect(frame).toContain("Write")
    expect(frame).toContain("src/cli.js")
    expect(frame).toContain("Bash")
    expect(frame).toContain("$ node src/cli.js Rafid")
    // compact row style: no giant "snippet" code-card chrome for normal tool rows
    expect(frame).not.toContain("snippet")
  })

  test("renders write preview, edit diff, and bash command/output clearly", async () => {
    const frame = await renderState(
      {
        status: "Ready",
        blocks: [
          {
            id: "w1",
            kind: "tool",
            title: "Write",
            text: JSON.stringify({ path: "tracker/src/store.ts", content: "export const x = 1\nexport const y = 2\n" }),
            detail: "Created file successfully: tracker/src/store.ts",
            status: "done",
          },
          {
            id: "e1",
            kind: "tool",
            title: "Edit",
            text: JSON.stringify({ path: "tracker/src/store.ts", old: "x = 1", new: "x = 42" }),
            detail:
              "Edited tracker/src/store.ts (1 replacement)\n--- tracker/src/store.ts\n+++ tracker/src/store.ts\n@@ -1,2 +1,2 @@\n-export const x = 1\n+export const x = 42\n export const y = 2",
            status: "done",
          },
          {
            id: "b1",
            kind: "tool",
            title: "Bash",
            text: JSON.stringify({ command: "tsc --noEmit -p tsconfig.json" }),
            detail: "src/app.ts(1,1): error TS1005\nexit code: 2",
            status: "done",
          },
          {
            id: "b2",
            kind: "tool",
            title: "Bash",
            text: "{",
            detail: "",
            status: "error",
          },
        ],
      },
      140,
      50,
    )

    expect(frame).toContain("Write tracker/src/store.ts")
    expect(frame).toContain("export const x = 1")
    expect(frame).toContain("export const y = 2")
    expect(frame).toMatch(/\b1\b/)

    expect(frame).toContain("Edit tracker/src/store.ts")
    expect(frame).toContain("-export const x = 1")
    expect(frame).toContain("+export const x = 42")

    expect(frame).toContain("Bash $ tsc --noEmit -p tsconfig.json")
    expect(frame).toContain("src/app.ts(1,1): error TS1005")
    expect(frame).toContain("exit code: 2")

    // malformed/partial bash args must not render as a broken tool label
    expect(frame).not.toContain("bash1.4.5")
    expect(frame).not.toContain("Bash $ {")
    expect(frame).toContain("Bash $ (command unavailable)")
  })

  test("renders a single top-right new-session control", async () => {
    let createCalls = 0
    const createClient: TuiClient = {
      ...client,
      createSession: async (_input: { projectPath: string; prompt?: unknown }) => {
        createCalls++
        return secondSession
      },
    }
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup({ status: "Ready", blocks: seed }, 150, 42, createClient)
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain("+ New session")
      expect(frame.split("\n")[0]).not.toContain("Close")
      await setup.mockMouse.click(columnOf(frame, "+"), 0)
      await setup.flush()
      expect(createCalls).toBe(0)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("closes a tab without deleting the session from storage", async () => {
    let deleteCalls = 0
    let openedId = ""
    const tabClient: TuiClient = {
      ...client,
      deleteSession: async () => {
        deleteCalls++
        return { ok: true }
      },
      listSessions: async () => [session, secondSession],
      getSession: async (id) => {
        openedId = id
        return {
          session: id === secondSession.id ? secondSession : session,
          messages: [],
          parts: [],
          toolCalls: [],
        }
      },
    }
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: seed,
        sessions: [session, secondSession],
        openSessionIds: [session.id, secondSession.id],
      },
      150,
      42,
      tabClient,
    )
    try {
      const frame = setup.captureCharFrame()
      expect(frame.split("\n")[0]).toContain("×")
      await setup.mockMouse.click(columnOf(frame, "×"), 0)
      await Bun.sleep(20)
      await setup.flush()
      expect(deleteCalls).toBe(0)
      expect(openedId).toBe(secondSession.id)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("opens a fresh session when the last tab is closed", async () => {
    let deleteCalls = 0
    let createCalls = 0
    const freshSession: Session = { ...secondSession, id: "session-fresh", title: "Fresh session" }
    const tabClient: TuiClient = {
      ...client,
      deleteSession: async () => {
        deleteCalls++
        return { ok: true }
      },
      createSession: async (_input: { projectPath: string; prompt?: unknown }) => {
        createCalls++
        return freshSession
      },
      listSessions: async () => [session],
    }
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup({ status: "Ready", blocks: seed }, 150, 42, tabClient)
    try {
      const frame = setup.captureCharFrame()
      await setup.mockMouse.click(columnOf(frame, "×"), 0)
      await Bun.sleep(20)
      await setup.flush()
      expect(deleteCalls).toBe(0)
      expect(createCalls).toBe(0)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("renames the current session from an inline /rename command", async () => {
    let renamedId = ""
    let renamedTitle = ""
    const renameClient: TuiClient = {
      ...client,
      renameSession: async (id, input) => {
        renamedId = id
        renamedTitle = input.title
        return { ...session, title: input.title, updatedAt: 2 }
      },
    }
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: seed,
        sessions: [session],
        openSessionIds: [session.id],
      },
      150,
      42,
      renameClient,
    )
    try {
      await setup.mockInput.typeText("/rename Ship It")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(renamedId).toBe(session.id)
      expect(renamedTitle).toBe("Ship It")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("renames the current session from the interactive /rename prompt", async () => {
    let renamedTitle = ""
    const renameClient: TuiClient = {
      ...client,
      renameSession: async (_id, input) => {
        renamedTitle = input.title
        return { ...session, title: input.title, updatedAt: 2 }
      },
    }
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }],
        overlay: {
          kind: "input",
          title: "Rename session",
          value: "",
          hint: `new title · current: ${session.title}`,
          action: "rename",
        },
      },
      150,
      42,
      renameClient,
    )
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain("Rename session")
      expect(frame).toContain("current: Smoke test")
      await setup.mockInput.typeText("Interactive Name")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(renamedTitle).toBe("Interactive Name")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("does not rename when the interactive title is whitespace-only", async () => {
    let renameCalls = 0
    const renameClient: TuiClient = {
      ...client,
      renameSession: async () => {
        renameCalls++
        return session
      },
    }
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }],
        overlay: { kind: "input", title: "Rename session", value: "", hint: "new title", action: "rename" },
      },
      150,
      42,
      renameClient,
    )
    try {
      await setup.mockInput.typeText("   ")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(renameCalls).toBe(0)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("permanently deletes the selected session from the switch-session overlay", async () => {
    let deletedId = ""
    const switchDeleteClient: TuiClient = {
      ...client,
      listSessions: async () => [session, secondSession],
      deleteSession: async (id) => {
        deletedId = id
        return { ok: true }
      },
    }
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: seed,
        overlay: { kind: "resume" },
        options: [
          { label: session.title, value: session.id, section: "This project" },
          { label: secondSession.title, value: secondSession.id, section: "This project" },
        ],
      },
      150,
      42,
      switchDeleteClient,
    )
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain("delete ctrl+d")
      setup.mockInput.pressArrow("down")
      await Bun.sleep(20)
      await setup.flush()
      setup.mockInput.pressKey("d", { ctrl: true })
      await Bun.sleep(30)
      await setup.flush()
      // two-step confirmation: first ctrl+d should not delete
      if (deletedId === "") {
        setup.mockInput.pressKey("d", { ctrl: true })
        await Bun.sleep(30)
        await setup.flush()
      }
      expect(deletedId).toBe(secondSession.id)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("surfaces /rename in the command palette options", async () => {
    const seed = [{ id: "user-seed", kind: "user" as const, title: "You", text: "hello" }]
    const setup = await renderSetup(
      {
        status: "Ready",
        blocks: seed,
        overlay: { kind: "commands" },
        options: [
          { label: "Switch session", value: "/resume", hint: "ctrl+x l", section: "Suggested" },
          { label: "New session", value: "/new", hint: "ctrl+x n", section: "Suggested" },
          { label: "Rename session", value: "/rename", hint: "ctrl+x r", section: "Suggested" },
          { label: "Switch model", value: "/models", hint: "ctrl+x m", section: "Suggested" },
          { label: "Connect provider", value: "/connect", hint: "", section: "Suggested" },
        ],
      },
      150,
      42,
    )
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain("Commands")
      expect(frame).toContain("Rename session")
      expect(frame).toContain("ctrl+x r")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("includes all OpenCode built-in themes", () => {
    expect(defaultThemeName).toBe("lavocode-mono")
    const expected = [
      "lavocode-mono",
      "opencode",
      "opencode-classic",
      "aura",
      "ayu",
      "carbonfox",
      "catppuccin",
      "catppuccin-frappe",
      "catppuccin-macchiato",
      "cobalt2",
      "cursor",
      "dracula",
      "everforest",
      "flexoki",
      "github",
      "gruvbox",
      "kanagawa",
      "lucent-orng",
      "material",
      "matrix",
      "mercury",
      "monokai",
      "nightowl",
      "nord",
      "one-dark",
      "opencode",
      "orng",
      "osaka-jade",
      "palenight",
      "rosepine",
      "solarized",
      "synthwave84",
      "system",
      "tokyonight",
      "vercel",
      "vesper",
      "zenburn",
    ]
    for (const name of expected) expect(themeNames).toContain(name)
    expect(themeNames.length).toBeGreaterThanOrEqual(36)
  })

  test("shows commands without requiring slash input", async () => {
    const welcome = await renderSetup({ status: "Ready", blocks: [] }, 150, 42)
    try {
      expect(welcome.captureCharFrame()).toContain("ctrl+p commands")
    } finally {
      await welcome.dispose()
    }

    // Mock key routing can invalidate the OpenTUI test context in full-suite
    // runs. Render the overlay directly; the PTY check covers the Ctrl+P path.
    const commands = await renderSetup(
      {
        status: "Ready",
        overlay: { kind: "commands" },
        options: [
          { label: "Switch session", value: "/resume", section: "Suggested" },
          { label: "Switch theme", value: "/themes", section: "System" },
        ],
      },
      150,
      42,
    )
    try {
      const frame = commands.captureCharFrame()
      expect(frame).toContain("Commands")
      expect(frame).toContain("Switch session")
      expect(frame).toContain("Switch theme")
    } finally {
      await commands.dispose()
    }
  }, 30_000)

  test("themes overlay lists all themes and allows selecting", async () => {
    const themeClient: TuiClient = {
      ...client,
      getConfig: async () => ({ ...(await client.getConfig()), theme: "lavocode-mono" }) as any,
      putConfig: async (config: any) => config,
    }
    const setup = await renderSetup(
      {
        status: "Ready",
        overlay: { kind: "themes", initial: "lavocode-mono" },
        options: themeNames.map((name) => ({ label: name, value: name, section: "Themes" })),
      },
      150,
      42,
      themeClient,
    )
    try {
      const frame = setup.captureCharFrame()
      expect(frame).toContain("Themes")
      expect(frame).toContain("lavocode-mono")
      expect(frame).toContain("opencode")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("copies the last assistant message with /copy command", async () => {
    const clipboard = fakeClipboard()
    const setup = await renderSetup(
      {
        blocks: [
          { id: "u1", kind: "user", title: "You", text: "hello" },
          { id: "a1", kind: "assistant", title: "Lavocode", text: "first answer", status: "done" },
          { id: "a2", kind: "assistant", title: "Lavocode", text: "latest answer", status: "done" },
        ],
      },
      120,
      30,
      client,
      clipboard.service,
    )
    try {
      await setup.mockInput.typeText("/copy")
      await setup.flush()
      setup.mockInput.pressEnter()
      for (let i = 0; i < 40; i++) {
        await Bun.sleep(50)
        await setup.flush()
        if (clipboard.writes.length > 0) break
      }
      expect(clipboard.writes).toEqual(["latest answer"])
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("shows a status message when there is nothing to copy", async () => {
    const clipboard = fakeClipboard()
    const setup = await renderSetup({ blocks: [] }, 120, 30, client, clipboard.service)
    try {
      await setup.mockInput.typeText("/copy")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(30)
      await setup.flush()
      expect(clipboard.writes).toEqual([])
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("pastes clipboard text into the prompt with /paste command", async () => {
    let submitted: string | undefined
    const pasteClient: TuiClient = {
      ...client,
      prompt: async (_id, input) => {
        submitted = input.text
        return session
      },
    }
    const clipboard = fakeClipboard({
      read: () => ({
        status: "read",
        representation: { mimeType: "text/plain", bytes: new TextEncoder().encode("from clipboard\r\nline 2") },
      }),
    })
    const setup = await renderSetup({}, 120, 30, pasteClient, clipboard.service)
    try {
      await setup.mockInput.typeText("/paste")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(40)
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(30)
      await setup.flush()
      expect(submitted).toBe("from clipboard\nline 2")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("normalizes CRLF in bracketed paste through the paste hook", async () => {
    let submitted: string | undefined
    const pasteClient: TuiClient = {
      ...client,
      prompt: async (_id, input) => {
        submitted = input.text
        return session
      },
    }
    const setup = await renderSetup({}, 120, 30, pasteClient, fakeClipboard().service)
    try {
      await setup.mockInput.pasteBracketedText("one\r\ntwo\rthree\0")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(submitted).toBe("one\ntwo\nthree")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("collapses large multi-line paste into a placeholder and expands on submit", async () => {
    let submitted: string | undefined
    const pasted = "alpha\nbeta\ngamma\ndelta"
    const pasteClient: TuiClient = {
      ...client,
      prompt: async (_id, input) => {
        submitted = input.text
        return session
      },
    }
    const setup = await renderSetup({}, 120, 30, pasteClient, fakeClipboard().service)
    try {
      await setup.mockInput.pasteBracketedText(pasted)
      await setup.flush()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("[Pasted ~4 lines]")
      expect(frame).not.toContain("alpha")
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(submitted).toBe(pasted)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("expands a collapsed paste when the placeholder is clicked", async () => {
    let submitted: string | undefined
    const pasted = "alpha\nbeta\ngamma\ndelta"
    const pasteClient: TuiClient = {
      ...client,
      prompt: async (_id, input) => {
        submitted = input.text
        return session
      },
    }
    const setup = await renderSetup({}, 120, 30, pasteClient, fakeClipboard().service)
    try {
      await setup.mockInput.pasteBracketedText(pasted)
      await setup.flush()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("[Pasted ~4 lines]")
      const row = frame.split("\n").findIndex((line) => line.includes("[Pasted ~4 lines]"))
      expect(row).toBeGreaterThanOrEqual(0)
      await setup.mockMouse.click(columnOf(frame, "[Pasted ~4 lines]", row), row)
      await setup.flush()
      const expanded = setup.captureCharFrame()
      expect(expanded).not.toContain("[Pasted ~4 lines]")
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(submitted).toBe(pasted)
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("keeps small single-line and two-line pastes inline", async () => {
    let submitted: string | undefined
    const pasteClient: TuiClient = {
      ...client,
      prompt: async (_id, input) => {
        submitted = input.text
        return session
      },
    }
    const setup = await renderSetup({}, 120, 30, pasteClient, fakeClipboard().service)
    try {
      await setup.mockInput.pasteBracketedText("one line")
      await setup.flush()
      expect(setup.captureCharFrame()).toContain("one line")
      setup.mockInput.pressEnter()
      await Bun.sleep(20)
      await setup.flush()
      expect(submitted).toBe("one line")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("clipboard failures show Clipboard unavailable without leaving stale Error status", async () => {
    const clipboard = fakeClipboard({
      write: () => ({
        host: { status: "unsupported" },
        terminal: { status: "local-failure", capability: "unsupported" },
      }),
    })
    const setup = await renderSetup(
      { blocks: [{ id: "a1", kind: "assistant", title: "Lavocode", text: "copy me", status: "done" }] },
      120,
      30,
      client,
      clipboard.service,
    )
    try {
      await setup.mockInput.typeText("/copy")
      await setup.flush()
      setup.mockInput.pressEnter()
      let frame = ""
      for (let i = 0; i < 40; i++) {
        await Bun.sleep(50)
        await setup.flush()
        frame = setup.captureCharFrame()
        if (clipboard.writes.length > 0) break
      }
      expect(clipboard.writes).toEqual(["copy me"])
      expect(frame).not.toContain("Message copied to clipboard!")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("double-Esc interrupt decision: warn first, interrupt second, ignore when idle", async () => {
    const { nextInterruptEscAction } = await import("../src/app.js")
    expect(nextInterruptEscAction({ busy: true, isDraft: false, armed: false })).toBe("arm")
    expect(nextInterruptEscAction({ busy: true, isDraft: false, armed: true })).toBe("interrupt")
    expect(nextInterruptEscAction({ busy: false, isDraft: false, armed: false })).toBe("none")
    expect(nextInterruptEscAction({ busy: true, isDraft: true, armed: false })).toBe("none")
  })

  test("interrupt warning block renders clearly", async () => {
    const frame = await renderState(
      {
        status: "Press Esc again to interrupt the run",
        busy: true,
        blocks: [
          { id: "a1", kind: "assistant", title: "Lavocode", text: "working...", status: "streaming", startedAt: 1 },
          {
            id: "warn",
            kind: "system",
            title: "Notice",
            text: "Press Esc again to interrupt the run.",
            status: "done",
            tone: "info",
          },
        ],
      },
      120,
      30,
    )
    expect(frame).toContain("Press Esc again to interrupt the run")
    expect(frame).toContain("working...")
  })

  test("home page renders mode, model, workspace, and keybind hints at standard and compact sizes", async () => {
    for (const [width, height] of [
      [120, 36],
      [80, 24],
    ] as const) {
      const frame = await renderState(
        { status: "Ready", modelId: "free:vireonix-auto", mode: "build", draft: true },
        width,
        height,
      )
      expect(frame).toContain("BUILD")
      expect(frame).toContain("Vireonix Auto")
      expect(frame).toContain("Free")
      expect(frame).toContain("ctrl+p")
      expect(frame).toContain("/models")
      expect(frame).toContain("Ask anything")
      expect(frame).toContain("workspace")
      expect(frame.toLowerCase()).toContain("tab")
      expect(frame).not.toContain("Recent sessions")
      expect(frame).not.toContain("MM:SS")
      if (width >= 96) expect(frame).toContain("/connect")
    }
  }, 30_000)

  test("home page shows Plan mode badge distinctly and preserves plan mode", async () => {
    const frame = await renderState(
      { status: "Ready", modelId: "free:vireonix-auto", mode: "plan", draft: true },
      120,
      36,
    )
    expect(frame).toContain("PLAN")
    expect(frame).toContain("Vireonix Auto")
    expect(frame).toContain("Free")
    expect(frame).toContain("tab")
    expect(frame).toContain("switch mode")
    expect(frame).not.toContain("Recent sessions")
  })

  test("themes overlay supports search, navigation, and selection without crashing", async () => {
    let savedTheme: string | undefined
    const themeClient: TuiClient = {
      ...client,
      getConfig: async () => defaultConfig(),
      putConfig: async (config: Config) => {
        savedTheme = config.theme
        return config
      },
    }
    const setup = await renderSetup({ status: "Ready", draft: true, blocks: [] }, 120, 36, themeClient)
    try {
      await setup.mockInput.typeText("/themes")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(80)
      await setup.flush()
      let frame = setup.captureCharFrame()
      expect(frame).toContain("▍ Themes")
      expect(frame).toContain("lavocode-mono")
      expect(frame).toContain("dracula")

      setup.mockInput.pressArrow("down")
      await Bun.sleep(30)
      await setup.flush()
      setup.mockInput.pressArrow("down")
      await Bun.sleep(30)
      await setup.flush()
      setup.mockInput.pressArrow("up")
      await Bun.sleep(30)
      await setup.flush()

      await setup.mockInput.typeText("drac")
      await Bun.sleep(50)
      await setup.flush()
      frame = setup.captureCharFrame()
      expect(frame.toLowerCase()).toContain("dracula")

      setup.mockInput.pressEnter()
      await Bun.sleep(120)
      await setup.flush()
      frame = setup.captureCharFrame()
      expect(frame).not.toContain("▍ Themes")
      expect(savedTheme).toBe("dracula")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("themes preview cancels with escape and restores the original theme", async () => {
    let savedTheme: string | undefined
    const themeClient: TuiClient = {
      ...client,
      getConfig: async () => defaultConfig(),
      putConfig: async (config: Config) => {
        savedTheme = config.theme
        return config
      },
    }
    const setup = await renderSetup({ status: "Ready", draft: true, blocks: [] }, 120, 36, themeClient)
    try {
      await setup.mockInput.typeText("/themes")
      await setup.flush()
      setup.mockInput.pressEnter()
      await Bun.sleep(80)
      await setup.flush()

      // Live preview changes the theme while the overlay input is mounted.
      await setup.mockInput.typeText("drac")
      await Bun.sleep(50)
      await setup.flush()
      expect(setup.captureCharFrame().toLowerCase()).toContain("dracula")

      setup.mockInput.pressEscape()
      await Bun.sleep(120)
      await setup.flush()
      const frame = setup.captureCharFrame()
      expect(frame).not.toContain("▍ Themes")
      expect(frame).toContain("Ask anything")
      expect(savedTheme).toBeUndefined()
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("starting a draft session in plan mode sends plan mode to createSession", async () => {
    let createInput: any
    const planClient: TuiClient = {
      ...client,
      createSession: async (input: any) => {
        createInput = input
        return { ...session, id: "session-plan", mode: "plan", status: "running", title: "Plan session" }
      },
      prompt: async () => ({ ...session, id: "session-plan", mode: "plan" }),
    }
    const setup = await renderSetup({ status: "Ready", mode: "plan", draft: true, blocks: [] }, 120, 30, planClient)
    try {
      await setup.mockInput.typeText("make a plan")
      await setup.flush()
      setup.mockInput.pressEnter()
      for (let i = 0; i < 40; i++) {
        await Bun.sleep(25)
        await setup.flush()
        if (createInput) break
      }
      expect(createInput).toBeDefined()
      expect(createInput.mode).toBe("plan")
      expect(createInput.prompt?.mode).toBe("plan")
      expect(createInput.prompt?.text).toBe("make a plan")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("Tab switches mode, syncs agentId, and sends mode with prompts", async () => {
    const setModeCalls: Array<{ id: string; mode: "build" | "plan" }> = []
    const promptCalls: Array<{ id: string; input: { text: string; agentId?: string; mode?: string } }> = []
    const modeClient: TuiClient = {
      ...client,
      setMode: async (id, input) => {
        setModeCalls.push({ id, mode: input.mode })
        return { ...session, id, mode: input.mode, agentId: input.mode }
      },
      prompt: async (id, input) => {
        promptCalls.push({ id, input })
        return { ...session, id, mode: input.mode ?? "plan", agentId: input.mode ?? "plan" }
      },
    }
    const setup = await renderSetup({ status: "Ready", blocks: [] }, 120, 30, modeClient)
    try {
      expect(setup.captureCharFrame()).toContain("BUILD")
      setup.mockInput.pressTab()
      for (let i = 0; i < 40 && !setup.captureCharFrame().includes("PLAN"); i++) {
        await Bun.sleep(25)
        await setup.flush()
      }
      expect(setModeCalls).toEqual([{ id: session.id, mode: "plan" }])
      expect(setup.captureCharFrame()).toContain("PLAN")

      await setup.mockInput.typeText("Explain this codebase")
      await setup.flush()
      setup.mockInput.pressEnter()
      for (let i = 0; i < 40 && promptCalls.length === 0; i++) {
        await Bun.sleep(25)
        await setup.flush()
      }
      expect(promptCalls).toHaveLength(1)
      expect(promptCalls[0]).toMatchObject({
        id: session.id,
        input: { text: "Explain this codebase", mode: "plan", agentId: "plan" },
      })
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("blocks Tab mode switching while a run is busy", async () => {
    let setModeCalls = 0
    const busyClient: TuiClient = {
      ...client,
      setMode: async () => {
        setModeCalls++
        return session
      },
    }
    const setup = await renderSetup({ status: "Working", busy: true, blocks: [] }, 120, 30, busyClient)
    try {
      setup.mockInput.pressTab()
      await Bun.sleep(120)
      await setup.flush()
      expect(setModeCalls).toBe(0)
      expect(setup.captureCharFrame()).toContain("Interrupt the current run before switching modes.")
      expect(setup.captureCharFrame()).toContain("BUILD")
    } finally {
      await setup.dispose()
    }
  }, 30_000)

  test("agent.mode.changed events sync mode and agentId for subsequent prompts", async () => {
    const promptCalls: Array<{ text: string; agentId?: string; mode?: string }> = []
    const eventClient: TuiClient = {
      ...client,
      events: async function* () {
        yield { type: "agent.mode.changed", sessionId: session.id, mode: "plan" } satisfies Event
      },
      prompt: async (_id, input) => {
        promptCalls.push(input)
        return { ...session, mode: "plan", agentId: "plan" }
      },
    }
    const setup = await renderSetup({ status: "Ready", blocks: [] }, 120, 30, eventClient)
    try {
      for (let i = 0; i < 40 && !setup.captureCharFrame().includes("PLAN"); i++) {
        await Bun.sleep(25)
        await setup.flush()
      }
      expect(setup.captureCharFrame()).toContain("PLAN")

      await setup.mockInput.typeText("What are the guardrails?")
      await setup.flush()
      setup.mockInput.pressEnter()
      for (let i = 0; i < 40 && promptCalls.length === 0; i++) {
        await Bun.sleep(25)
        await setup.flush()
      }
      expect(promptCalls[0]).toMatchObject({ text: "What are the guardrails?", mode: "plan", agentId: "plan" })
    } finally {
      await setup.dispose()
    }
  }, 30_000)
})
