import { describe, expect, test } from "bun:test"
import { Config, displayModelName, Event, FIREFLY_MODEL_ID, ModelInfo, Session, defaultConfig } from "../src/index.js"

describe("schemas", () => {
  test("config defaults", () => {
    const config = defaultConfig()
    expect(config.version).toBe(1)
    expect(config.defaultModel).toBe("free:vireonix-auto")
    expect(config.theme).toBe("lavocode-mono")
  })

  test("config rejects unsupported provider", () => {
    expect(() => Config.parse({ providers: { mystery: {} } })).toThrow()
  })

  test("event round trip", () => {
    const event: Event = {
      type: "status.updated",
      sessionId: "ses_test",
      text: "Reading files",
    }
    expect(Event.parse(event)).toEqual(event)
  })

  test("reasoning delta event round trip", () => {
    const event: Event = {
      type: "reasoning.delta",
      sessionId: "ses_test",
      text: "Comparing approaches",
    }
    expect(Event.parse(event)).toEqual(event)
  })

  test("session requires a mode", () => {
    expect(() =>
      Session.parse({
        id: "ses_1",
        projectId: "prj_1",
        title: "test",
        agentId: "build",
        status: "idle",
        modelId: "lavocode/free-default",
        createdAt: 1,
        updatedAt: 1,
      }),
    ).toThrow()
  })

  test("official Firefly metadata and display name", () => {
    const firefly = ModelInfo.parse({
      id: FIREFLY_MODEL_ID,
      provider: "lavocode",
      name: "Firefly",
      official: true,
      capabilities: ["coding", "bilingual-bangla-english"],
      contextWindow: 128000,
    })
    expect(firefly.official).toBe(true)
    expect(displayModelName(firefly)).toBe("Firefly Lavocode")
    expect(displayModelName({ ...firefly, official: false })).toBe("Firefly")
    expect(
      displayModelName({
        name: "Vireonix Auto (Free)",
        provider: "free",
      }),
    ).toBe("Vireonix Auto (Free)")
  })
})
