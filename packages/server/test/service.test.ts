import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "@lavocode/schema"
import { startService, type LavocodeService } from "../src/service.js"

const previousHome = process.env.LAVOCODE_HOME
let home: string | undefined
let service: LavocodeService | undefined

afterEach(async () => {
  await service?.stop()
  service = undefined
  if (previousHome === undefined) delete process.env.LAVOCODE_HOME
  else process.env.LAVOCODE_HOME = previousHome
  if (home) await rm(home, { recursive: true, force: true })
  home = undefined
})

describe("local service", () => {
  test("serves authenticated health, models, and session routes", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    service = await startService({
      projectPath,
      config: defaultConfig(),
      token: "test-token",
      port: 0,
    })
    const headers = { authorization: "Bearer test-token" }

    const health = await fetch(`${service.info.url}/health`, { headers })
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true })

    const unauthorized = await fetch(`${service.info.url}/config`)
    expect(unauthorized.status).toBe(401)

    const models = await fetch(`${service.info.url}/models`, { headers })
    expect(models.status).toBe(200)
    expect(Array.isArray(await models.json())).toBe(true)

    const session = await fetch(`${service.info.url}/session`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ projectPath }),
    })
    expect(session.status).toBe(201)
    const detail = (await session.json()) as { id: string; mode: string }
    expect(detail).toMatchObject({ mode: "build" })
    expect(detail.id).toMatch(/^ses_/)
    expect(service.store.projectRoot(detail.id)).toBe(projectPath)

    await rm(projectPath, { recursive: true, force: true })
  })

  test("config updates preserve stored provider keys", async () => {
    home = await mkdtemp(join(tmpdir(), "lavocode-service-"))
    process.env.LAVOCODE_HOME = home
    const projectPath = await mkdtemp(join(tmpdir(), "lavocode-project-"))
    const config = defaultConfig()
    config.providers.openrouter = { enabled: true, apiKey: "secret-key" }
    service = await startService({ projectPath, config, token: "test-token", port: 0 })
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" }

    const current = await fetch(`${service.info.url}/config`, { headers })
    const publicConfig = (await current.json()) as { providers?: Record<string, { apiKey?: string }> }
    expect(publicConfig.providers?.openrouter?.apiKey).toBeUndefined()

    const updated = await fetch(`${service.info.url}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify(publicConfig),
    })
    expect(updated.status).toBe(200)
    expect(service.config.providers.openrouter?.apiKey).toBe("secret-key")

    await rm(projectPath, { recursive: true, force: true })
  })
})
