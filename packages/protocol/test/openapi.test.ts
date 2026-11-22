import { describe, expect, test } from "bun:test"
import { openapi } from "../src/index.js"
import { AgentInfo, routes } from "../src/routes.js"

describe("protocol", () => {
  test("routes cover the service contract", () => {
    expect(routes.health.path).toBe("/health")
    expect(routes.events.stream).toBe(true)
    expect(routes.sessionPrompt.method).toBe("POST")
  })

  test("openapi document includes every route path", () => {
    const document = openapi("1.0.0")
    expect(document.info.title).toBe("Lavocode API")
    expect(Object.keys(document.paths)).toContain("/session/{id}/prompt")
    expect(Object.keys(document.paths)).toContain("/events")
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining(["/agents", "/shell", "/session/{id}/rename", "/session/{id}/delete"]),
    )
    const list = document.paths["/session"]?.get as { parameters?: Array<{ required: boolean }> }
    expect(list.parameters?.every((parameter) => parameter.required === false)).toBe(true)
  })

  test("new route schemas validate the API contracts", () => {
    expect(routes.sessionList.query?.parse({})).toMatchObject({ all: false })
    expect(routes.sessionList.query?.parse({ all: "false" })).toMatchObject({ all: false })
    expect(routes.sessionList.query?.parse({ projectPath: "/tmp/project", all: "true" })).toMatchObject({
      projectPath: "/tmp/project",
      all: true,
    })
    expect(routes.sessionRename.body?.parse({ title: "Renamed" })).toEqual({ title: "Renamed" })
    expect(routes.shell.body?.parse({ path: "/tmp", command: "pwd" })).toEqual({ path: "/tmp", command: "pwd" })
    expect(
      AgentInfo.parse({ id: "general", name: "General", description: "Research", mode: "subagent" }),
    ).toMatchObject({
      mode: "subagent",
    })
    expect(() => AgentInfo.parse({ id: "x", name: "X", description: "", mode: "other" })).toThrow()
  })
})
