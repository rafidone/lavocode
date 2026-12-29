import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { LavocodeClient } from "@lavocode/client"
import { ProviderId, VERSION } from "@lavocode/schema"
import { readServiceInfo, startService, type LavocodeService } from "@lavocode/server"

const args = process.argv.slice(2)

type Connection = {
  client: LavocodeClient
  url: string
  token: string
  service?: LavocodeService
}

function printVersion() {
  console.log(`lavocode ${VERSION}`)
}

function printHelp() {
  console.log(`lavocode ${VERSION}

Usage:
  lavocode [path]                  Start the terminal UI
  lavocode run "task" [--yes]      Run one task without the UI
  lavocode serve [--port N]        Start the local service
  lavocode models                  List available models (including Firefly status)
  lavocode firefly                 Check Firefly Lavocode readiness and setup
  lavocode connect <provider> <key> Connect a provider
  lavocode doctor                  Show environment diagnostics
  lavocode update                  Update Lavocode
  lavocode --session <id>          Open a session in the terminal UI
  lavocode --continue              Continue the most recent session
  lavocode --version               Print version
  lavocode --help                  Print help

Only the "lavocode" command is installed. There are no aliases.`)
}

async function ask(question: string): Promise<string> {
  process.stdout.write(question)
  return new Promise((resolveAnswer) => {
    let value = ""
    process.stdin.setEncoding("utf8")
    const onData = (chunk: string) => {
      value += chunk
      if (value.includes("\n")) {
        process.stdin.off("data", onData)
        process.stdin.pause()
        resolveAnswer(value.trim())
      }
    }
    process.stdin.on("data", onData)
    process.stdin.resume()
  })
}

async function askSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return ask(question)
  process.stdout.write(question)
  return new Promise((resolveAnswer) => {
    let value = ""
    const stdin = process.stdin
    stdin.setRawMode?.(true)
    stdin.setEncoding("utf8")
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode?.(false)
          stdin.off("data", onData)
          stdin.pause()
          process.stdout.write("\n")
          resolveAnswer(value.trim())
          return
        }
        if (char === "\u0003") {
          stdin.setRawMode?.(false)
          process.exit(130)
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1)
          process.stdout.write("\b \b")
          continue
        }
        value += char
        process.stdout.write("*")
      }
    }
    stdin.on("data", onData)
    stdin.resume()
  })
}

async function withConnection(projectPath: string, fn: (connection: Connection) => Promise<void>): Promise<void> {
  const info = await readServiceInfo()
  if (info) {
    await fn({ client: new LavocodeClient(info.url, info.token), url: info.url, token: info.token })
    return
  }
  const service = await startService({ projectPath })
  process.once("exit", () => service.server.stop(true))
  try {
    await fn({
      client: new LavocodeClient(service.info.url, service.info.token),
      url: service.info.url,
      token: service.info.token,
      service,
    })
  } finally {
    await service.stop()
  }
}

function lavocodeHome(): string {
  return process.env.LAVOCODE_HOME || join(homedir(), ".lavocode")
}

function runningFromBun(): boolean {
  return /^bun(?:-[^.]+)?(?:\.exe)?$/.test(basename(process.execPath))
}

function tuiLauncher(): { command: string; args: string[] } {
  const override = process.env.LAVOCODE_TUI_BIN
  if (override) return { command: override, args: [] }
  if (runningFromBun()) {
    return { command: process.execPath, args: [fileURLToPath(new URL("../../tui/src/main.ts", import.meta.url))] }
  }
  const name = process.platform === "win32" ? "lavocode-tui.exe" : "lavocode-tui"
  return { command: join(lavocodeHome(), "bin", name), args: [] }
}

type LaunchFlags = { sessionId?: string; continueSession: boolean; rest: string[] }

function parseLaunchFlags(values: string[]): LaunchFlags {
  let sessionId: string | undefined
  let continueSession = false
  const rest: string[] = []
  for (let index = 0; index < values.length; index++) {
    const item = values[index]!
    if (item === "--session") {
      const value = values[++index]
      if (!value) throw new Error("--session requires a session id")
      sessionId = value
      continue
    }
    if (item.startsWith("--session=")) {
      const value = item.slice("--session=".length)
      if (!value) throw new Error("--session requires a session id")
      sessionId = value
      continue
    }
    if (item === "--continue") {
      continueSession = true
      continue
    }
    rest.push(item)
  }
  return { sessionId, continueSession, rest }
}

async function recentSessionId(client: LavocodeClient, projectPath: string): Promise<string | undefined> {
  const local = await client.listSessions({ projectPath })
  if (local[0]) return local[0].id
  return (await client.listSessions())[0]?.id
}

async function launchTuiProcess(connection: Connection, projectPath: string, sessionId?: string) {
  const launcher = tuiLauncher()
  try {
    const env: Record<string, string | undefined> = {
      ...process.env,
      LAVOCODE_URL: connection.url,
      LAVOCODE_TOKEN: connection.token,
      LAVOCODE_PROJECT: projectPath,
    }
    if (sessionId) env.LAVOCODE_SESSION = sessionId
    else delete env.LAVOCODE_SESSION
    const child = Bun.spawn([launcher.command, ...launcher.args], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env,
    })
    const code = await child.exited
    if (code !== 0) process.exitCode = code
  } catch (error) {
    throw new Error(`Unable to start the Lavocode interface: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function commandServe(rest: string[]) {
  const pathArgs: string[] = []
  let port: number | undefined
  for (let index = 0; index < rest.length; index++) {
    const item = rest[index]!
    if (item === "--port") {
      port = Number(rest[++index])
      continue
    }
    if (item.startsWith("--port=")) {
      port = Number(item.slice("--port=".length))
      continue
    }
    if (!item.startsWith("--")) pathArgs.push(item)
  }
  const projectPath = resolve(pathArgs[0] ?? process.cwd())
  const service = await startService({ projectPath, port: port && Number.isFinite(port) ? port : undefined })
  console.log(`lavocode service listening on ${service.info.url}`)
  console.log(`token: ${service.info.token}`)
  const shutdown = async () => {
    await service.stop()
    process.exit(0)
  }
  process.on("SIGINT", () => void shutdown())
  process.on("SIGTERM", () => void shutdown())
}

const FIREFLY_MODEL_ID = "lavocode:firefly"
const FIREFLY_SETUP_LINES = [
  "Set up a cloud endpoint (zero local GPU/PyTorch):",
  '  export LAVOCODE_FIREFLY_URL="https://your-firefly-endpoint.example/v1"',
  "  # or inside Lavocode: /connect lavocode https://your-firefly-endpoint.example/v1",
  "  # optional: LAVOCODE_FIREFLY_MODEL, LAVOCODE_FIREFLY_TIMEOUT_MS, LAVOCODE_FIREFLY_API_KEY",
  "  python3 docs/firefly/smoke_endpoint.py && python3 docs/firefly/eval_firefly.py",
  "  Cloud notebook + browser steps: docs/firefly.md",
]

async function commandModels() {
  await withConnection(process.cwd(), async ({ client }) => {
    const models = await client.models()
    if (models.length === 0) {
      console.log("No models available. Connect a provider or start Ollama.")
      return
    }
    const width = Math.max(...models.map((model) => model.id.length), FIREFLY_MODEL_ID.length)
    for (const model of models) {
      const status = model.status ?? "unknown"
      const message = model.statusMessage && status !== "ready" ? ` - ${model.statusMessage}` : ""
      console.log(`${model.id.padEnd(width)}  ${model.name}  [${model.costTier}] [${status}]${message}`)
    }
    if (!models.some((model) => model.id === FIREFLY_MODEL_ID)) {
      console.log(`${FIREFLY_MODEL_ID.padEnd(width)}  Firefly Lavocode  [official] [not configured]`)
      console.log("  Set LAVOCODE_FIREFLY_URL or run /connect lavocode <url>; see docs/firefly.md.")
    }
  })
}

async function commandFirefly() {
  await withConnection(process.cwd(), async ({ client }) => {
    const models = await client.models()
    const firefly = models.find((model) => model.id === FIREFLY_MODEL_ID)
    const freeModels = models
      .filter((model) => model.status === "ready" && model.costTier === "free" && !model.official)
      .map((model) => model.name)
    console.log(`Firefly Lavocode (${FIREFLY_MODEL_ID})   ${firefly ? "ready" : "not configured"}`)
    if (firefly) {
      console.log("Select it in the TUI with /models (official, no Free badge).")
      console.log("Validate the endpoint: python3 docs/firefly/smoke_endpoint.py")
      console.log("Scored eval:           python3 docs/firefly/eval_firefly.py")
    } else {
      for (const line of FIREFLY_SETUP_LINES) console.log(line)
    }
    console.log(
      `Ready now without Firefly: ${freeModels.join(", ") || "Vireonix Auto (Free), FLM Auto (Free), Apiaifree (Free)"} + Plan mode (/mode).`,
    )
  })
}

async function commandConnect(rest: string[]) {
  const provider = rest[0]
  const parsed = ProviderId.safeParse(provider)
  if (!parsed.success) {
    console.error(
      "Usage: lavocode connect <free|lavocode|openrouter|gemini|groq|ollama|openai|anthropic> [api-key|url]",
    )
    process.exitCode = 1
    return
  }
  const isURLProvider = parsed.data === "lavocode" || parsed.data === "ollama"
  const value = rest[1]
  if (isURLProvider && !value) {
    console.error(`Usage: lavocode connect ${parsed.data} <url>${parsed.data === "lavocode" ? " [api-key]" : ""}`)
    process.exitCode = 1
    return
  }
  let apiKey = isURLProvider ? rest[2] : value
  if (!apiKey && !isURLProvider) apiKey = await askSecret(`API key for ${parsed.data}: `)
  if (!apiKey && parsed.data === "lavocode") apiKey = process.env.LAVOCODE_FIREFLY_API_KEY?.trim()
  await withConnection(process.cwd(), async ({ client }) => {
    try {
      await client.connect({
        provider: parsed.data,
        ...(isURLProvider ? { baseURL: value } : {}),
        ...(apiKey ? { apiKey } : {}),
      })
      console.log(`Connected ${parsed.data}`)
      if (parsed.data === "lavocode") {
        console.log("Select Firefly Lavocode with /models, then run python3 docs/firefly/smoke_endpoint.py")
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  })
}

async function commandRun(rest: string[]) {
  const autoApprove = rest.includes("--yes")
  const text = rest
    .filter((item) => item !== "--yes")
    .join(" ")
    .trim()
  if (!text) {
    console.error('Usage: lavocode run "task" [--yes]')
    process.exitCode = 1
    return
  }
  const projectPath = process.cwd()
  await withConnection(projectPath, async ({ client }) => {
    const session = await client.createSession({ projectPath })
    const controller = new AbortController()
    let received = false
    let markReady: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      markReady = resolve
    })
    const consume = (async () => {
      try {
        for await (const event of client.events(controller.signal)) {
          markReady?.()
          markReady = undefined
          if ("sessionId" in event && event.sessionId && event.sessionId !== session.id) continue
          if (event.type === "model.stream.delta") {
            received = true
            process.stdout.write(event.text)
          }
          if (event.type === "tool.call.started") {
            process.stderr.write(`\n[${event.call.label}] ${JSON.stringify(event.call.args)}\n`)
          }
          if (event.type === "permission.requested") {
            await client.answerPermission(event.request.id, {
              decision: autoApprove ? "allow" : "deny",
              remember: false,
            })
          }
          if (event.type === "error.raised") process.stderr.write(`\nerror: ${event.message}\n`)
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error
      }
    })()

    // Subscribe before prompting so the first deltas are not missed, but never
    // wait forever if the event stream itself fails to open.
    await Promise.race([ready, consume])
    await client.prompt(session.id, { text })

    // Poll the authoritative session status as a fallback. If a terminal event
    // is dropped or missed, the CLI still exits instead of hanging on `pending`.
    while (true) {
      const current = await client.getSession(session.id)
      if (current.session.status !== "running") break
      await Bun.sleep(200)
    }
    controller.abort()
    await consume
    if (!received) process.stdout.write("\n(no output)\n")
    else process.stdout.write("\n")
  })
}

async function commandDoctor() {
  const home = lavocodeHome()
  const service = await readServiceInfo()
  console.log(`lavocode     ${VERSION}`)
  console.log(`home         ${home}`)
  console.log(`config       ${join(home, "config.json")}`)
  console.log(`database     ${join(home, "lavocode.db")}`)
  console.log(`service      ${service ? `${service.url} (reachable)` : "not running"}`)
  if (service) {
    await withConnection(process.cwd(), async ({ client }) => {
      try {
        const config = await client.getConfig()
        const models = await client.models()
        console.log(`gateway      ${config.gatewayURL}`)
        console.log(`models       ${models.length}`)
        console.log(
          `firefly      ${models.some((model) => model.id === FIREFLY_MODEL_ID) ? "ready" : "not configured (run lavocode firefly)"}`,
        )
        console.log(`providers    ${Object.keys(config.providers).join(", ")}`)
      } catch (error) {
        console.log(`api          error: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }
}

async function commandUpdate() {
  if (!runningFromBun()) {
    console.log("Standalone installs update with the installer:")
    console.log("  curl -fsSL https://lavocode.dev/install | bash")
    return
  }
  console.log("Updating lavocode to the latest version...")
  const proc = Bun.spawn([process.execPath, "add", "-g", "lavocode@latest"], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "ignore",
  })
  const code = await proc.exited
  if (code !== 0) process.exitCode = code
  else console.log("Update complete. Restart your terminal if lavocode is not on PATH.")
}

async function main() {
  if (args.includes("--version")) return printVersion()
  if (args.includes("--help") || args.includes("-h")) return printHelp()
  let launch: LaunchFlags
  try {
    launch = parseLaunchFlags(args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    return
  }
  const [command, ...rest] = launch.rest

  if (command === "serve") return commandServe(rest)
  if (command === "models") return commandModels()
  if (command === "firefly") return commandFirefly()
  if (command === "connect") return commandConnect(rest)
  if (command === "run") return commandRun(rest)
  if (command === "doctor") return commandDoctor()
  if (command === "update") return commandUpdate()

  const projectPath = resolve(command && !command.startsWith("-") ? command : process.cwd())
  await withConnection(projectPath, async (connection) => {
    let sessionId = launch.sessionId
    if (!sessionId && launch.continueSession) {
      sessionId = await recentSessionId(connection.client, projectPath)
      if (!sessionId) {
        console.error("No session found to continue")
        process.exitCode = 1
        return
      }
    }
    await launchTuiProcess(connection, projectPath, sessionId)
  })
}

await main()
