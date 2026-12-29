import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const ENV_KEYS = [
  "LAVOCODE_FIREFLY_URL",
  "LAVOCODE_FIREFLY_MODEL",
  "LAVOCODE_FIREFLY_TIMEOUT_MS",
  "LAVOCODE_FIREFLY_API_KEY",
]
const homes: string[] = []

function isolatedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "lavocode-cli-firefly-"))
  homes.push(home)
  return home
}

async function runCLI(args: string[], home: string, extraEnv: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, LAVOCODE_HOME: home }
  for (const key of ENV_KEYS) delete env[key]
  Object.assign(env, extraEnv)
  const child = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, output: stdout + stderr }
}

afterEach(() => {
  while (homes.length > 0) rmSync(homes.pop()!, { recursive: true, force: true })
})

describe("Firefly CLI helpers", async () => {
  test("models keeps the three free models ready and shows Firefly setup when unconfigured", async () => {
    const home = isolatedHome()
    const result = await runCLI(["models"], home)
    expect(result.code).toBe(0)
    expect(result.output).toContain("free:vireonix-auto  Vireonix Auto (Free)")
    expect(result.output).toContain("free:flm-auto       FLM Auto (Free)")
    expect(result.output).toContain("free:apiaifree      Apiaifree (Free)")
    expect(result.output).toContain("lavocode:firefly    Firefly Lavocode  [official] [not configured]")
    expect(result.output).toContain("LAVOCODE_FIREFLY_URL")
    expect(result.output).toContain("docs/firefly.md")
  })

  test("firefly reports readiness, setup commands, and immediate free + Plan fallback", async () => {
    const home = isolatedHome()
    const result = await runCLI(["firefly"], home)
    expect(result.code).toBe(0)
    expect(result.output).toContain("Firefly Lavocode (lavocode:firefly)   not configured")
    expect(result.output).toContain("export LAVOCODE_FIREFLY_URL=")
    expect(result.output).toContain("/connect lavocode")
    expect(result.output).toContain("python3 docs/firefly/smoke_endpoint.py")
    expect(result.output).toContain("python3 docs/firefly/eval_firefly.py")
    expect(result.output).toContain("docs/firefly.md")
    expect(result.output).toContain("Vireonix Auto (Free), FLM Auto (Free), Apiaifree (Free)")
    expect(result.output).toContain("Plan mode (/mode)")
  })

  test("help documents the firefly helper", async () => {
    const result = await runCLI(["--help"], isolatedHome())
    expect(result.code).toBe(0)
    expect(result.output).toContain("lavocode firefly")
  })

  test("connect lavocode validates and persists a /v1 endpoint for Firefly", async () => {
    const seenAuth: Array<string | undefined> = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seenAuth.push(request.headers.get("authorization") ?? undefined)
        if (new URL(request.url).pathname === "/v1/models") {
          return Response.json({ data: [{ id: "firefly" }] })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const home = isolatedHome()
      const url = `${server.url.toString().replace(/\/$/, "")}/v1`
      const connected = await runCLI(["connect", "lavocode", url, "hosted-token"], home)
      expect(connected.code, connected.output).toBe(0)
      expect(connected.output).toContain("Connected lavocode")
      expect(connected.output).toContain("/models")
      expect(connected.output).toContain("smoke_endpoint.py")
      expect(seenAuth).toContain("Bearer hosted-token")
      expect(seenAuth.filter(Boolean).every((value) => value === "Bearer hosted-token")).toBe(true)

      const status = await runCLI(["firefly"], home)
      expect(status.code).toBe(0)
      expect(status.output).toContain("Firefly Lavocode (lavocode:firefly)   ready")
      expect(status.output).not.toContain("hosted-token")

      const models = await runCLI(["models"], home)
      expect(models.output).toContain("lavocode:firefly")
      expect(models.output).toContain("Firefly  [free] [ready]")
    } finally {
      server.stop(true)
    }
  })

  test("firefly reports invalid URLs without leaking credentials", async () => {
    const result = await runCLI(["firefly"], isolatedHome(), {
      LAVOCODE_FIREFLY_URL: "https://user:supersecret@example.invalid/v1",
    })
    expect(result.code).toBe(0)
    expect(result.output).toContain("not configured")
    expect(result.output).toContain("LAVOCODE_FIREFLY_URL")
    expect(result.output).not.toContain("supersecret")
  })

  test("connect lavocode rejects an unreachable endpoint without persisting it", async () => {
    const home = isolatedHome()
    const result = await runCLI(["connect", "lavocode", "https://user:supersecret@127.0.0.1:1/v1"], home)
    expect(result.code).toBe(1)
    expect(result.output).toContain("Invalid Lavocode endpoint URL")
    expect(result.output).not.toContain("supersecret")
  })
})
