#!/usr/bin/env node
"use strict"

const { spawn } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")

const args = process.argv.slice(2)
const extension = process.platform === "win32" ? ".exe" : ""

function platformKey() {
  const os = process.platform === "win32" ? "windows" : process.platform
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return `${os}-${arch}`
}

function fail(message) {
  console.error(`lavocode: ${message}`)
  process.exit(1)
}

function isFile(value) {
  try {
    return fs.statSync(value).isFile()
  } catch {
    return false
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

function readPackageName(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name
  } catch {
    return undefined
  }
}

function isLavocodeRoot(root) {
  return readPackageName(root) === "lavocode"
}

function binaryCandidate(directory, source) {
  const commandName = `lavocode${extension}`
  const tuiName = `lavocode-tui${extension}`
  for (const base of [path.join(directory, "bin"), directory]) {
    const command = path.join(base, commandName)
    if (!isFile(command)) continue
    const tui = path.join(base, tuiName)
    return { command, args, tui: isFile(tui) ? tui : undefined, source }
  }
  return undefined
}

function installedCandidate() {
  try {
    const directory = path.dirname(require.resolve(`lavocode-${platformKey()}/package.json`))
    return binaryCandidate(directory, "platform package")
  } catch {
    return undefined
  }
}

function overrideCandidate() {
  const explicit = process.env.LAVOCODE_BIN
  if (!explicit) return undefined
  const command = path.resolve(explicit)
  if (!isFile(command)) fail(`LAVOCODE_BIN does not exist: ${command}`)
  const tui = path.join(path.dirname(command), `lavocode-tui${extension}`)
  return { command, args, tui: isFile(tui) ? tui : undefined, source: "override" }
}

function localRoots() {
  return unique([path.resolve(__dirname, "..", "..", ".."), process.cwd()]).filter(isLavocodeRoot)
}

function localCandidate() {
  for (const root of localRoots()) {
    const candidate = binaryCandidate(path.join(root, "dist", "binaries", platformKey()), "local binary")
    if (candidate) return candidate
  }
  return undefined
}

function findBun() {
  const explicit = process.env.LAVOCODE_BUN
  if (explicit && isFile(explicit)) return explicit
  if (/^bun(?:-[^.]+)?(?:\.exe)?$/i.test(path.basename(process.execPath))) return process.execPath

  const install = process.env.BUN_INSTALL
  if (install) {
    const candidate = path.join(install, "bin", `bun${extension}`)
    if (isFile(candidate)) return candidate
  }
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory) continue
    for (const name of ["bun", "bun.exe"]) {
      const candidate = path.join(directory, name)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

function sourceCandidate() {
  const bun = findBun()
  if (!bun) return undefined
  for (const root of localRoots()) {
    const cli = path.join(root, "packages", "cli", "src", "index.ts")
    if (!isFile(cli)) continue
    return { command: bun, args: ["run", `--cwd=${root}`, cli, ...args], tui: undefined, source: "Bun source" }
  }
  return undefined
}

const launch = overrideCandidate() ?? installedCandidate() ?? localCandidate() ?? sourceCandidate()
if (!launch) {
  fail("no runnable binary found. Install the npm package, run `bun run binaries`, or install Bun and run from source.")
}

if (launch.tui && !process.env.LAVOCODE_TUI_BIN) process.env.LAVOCODE_TUI_BIN = launch.tui

const child = spawn(launch.command, launch.args, { stdio: "inherit", env: process.env })

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal))
}

child.on("error", (error) => {
  console.error(`lavocode: ${error.message}`)
  process.exitCode = 1
})

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exitCode = code ?? 1
})
