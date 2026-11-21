import { describe, expect, test } from "bun:test"
import { openapi } from "../src/index.js"
import { routes } from "../src/routes.js"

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
  })
})
