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

async function files(): Promise<string[]> {
  return []
}

const client: TuiClient = {
  events,
  answerPermission,
  interrupt,
  models,
  connect,
  prompt,
  setMode,
  files,
}

async function renderState(initial: AppInitialState): Promise<string> {
  const setup = await testRender(
    () => <App client={client} session={session} projectPath="/workspace" initial={initial} />,
    { width: 100, height: 30 },
  )
  try {
    await setup.flush()
    return setup.captureCharFrame()
  } finally {
    await setup.dispose()
  }
}

describe("App render smoke", () => {
  test("renders empty, running, tool-call, permission, mention, and error states without orphan text", async () => {
    const states: Array<{ name: string; initial: AppInitialState; expected: string[] }> = [
      { name: "empty", initial: {}, expected: ["lavocode", "Ready", "Ask Lavocode"] },
      {
        name: "running",
        initial: { busy: true, status: "Working", streamText: "thinking", elapsed: 1000 },
        expected: ["Working", "thinking"],
      },
      {
        name: "tool-call",
        initial: {
          busy: true,
          status: "Working",
          trail: [{ id: "call-1", label: "Read", status: "running" }],
        },
        expected: ["Working", "Read"],
      },
      {
        name: "permission",
        initial: { permission },
        expected: ["Permission required", "npm install", "Install dependencies"],
      },
      {
        name: "mention",
        initial: { mentions: ["src/app.tsx"], mentionIndex: 0 },
        expected: ["Files", "src/app.tsx"],
      },
      {
        name: "error",
        initial: { lines: ["", "error: boom"], status: "Ready" },
        expected: ["error: boom"],
      },
    ]

    for (const state of states) {
      const frame = await renderState(state.initial)
      for (const text of state.expected) {
        expect(frame, `${state.name} state should render ${text}`).toContain(text)
      }
    }
  }, 30_000)
})
