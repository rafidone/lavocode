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
import { App, type AppInitialState, type TuiClient } from "../src/app.js"

const session: Session = {
  id: "session-smoke",
  projectId: "project-smoke",
  title: "Smoke test",
  agentId: "build",
  mode: "build",
  status: "idle",
  modelId: "lavocode/free-default",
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

async function createSession(): Promise<Session> {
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

async function renderState(initial: AppInitialState, width = 100): Promise<string> {
  const setup = await testRender(
    () => <App client={client} session={session} projectPath="/workspace" initial={initial} />,
    { width, height: 30 },
  )
  try {
    await setup.flush()
    return setup.captureCharFrame()
  } finally {
    await setup.dispose()
  }
}

describe("App render smoke", () => {
  test("renders welcome, running, tool, permission, mention, and error states without orphan text", async () => {
    const states: Array<{ name: string; initial: AppInitialState; expected: string[] }> = [
      {
        name: "welcome",
        initial: {},
        expected: ["Ask anything…", "shift+tab agents", "ctrl+p commands", "0.0.0-dev"],
      },
      {
        name: "running",
        initial: {
          busy: true,
          status: "Working",
          elapsed: 1000,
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
        expected: ["Smoke test", "+ New session", "Working", "thinking", "esc interrupt"],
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

  test("keeps the welcome screen centered and free of session-strip clutter", async () => {
    const frame = await renderState({})
    expect(frame).not.toContain("+ New session")
    expect(frame).not.toContain("Smoke test")
    expect(frame).not.toContain("█....")
    expect(frame).not.toContain("▄")
    expect(frame).toContain("shift+tab agents")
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
})
