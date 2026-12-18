import { createHash } from "node:crypto"
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { archiveName, binaryName, currentTargetKey, RELEASE_TARGETS, type ReleaseTarget } from "./targets.js"

type JsonRecord = Record<string, unknown>

type RunOptions = {
  cwd?: string
  env?: Record<string, string | undefined>
}

const root = join(import.meta.dir, "..")
const args = process.argv.slice(2)
const versionArg = args.indexOf("--version")
const version =
  (versionArg >= 0 ? args[versionArg + 1] : undefined) ??
  process.env.LAVOCODE_VERSION ??
  ((await readJson(join(root, "package.json"))) as { version: string }).version
const skipChecks = args.includes("--skip-checks")
const skipBuild = args.includes("--skip-build")
const buildAll = args.includes("--all")
const publish = args.includes("--publish")
const targetArg = args.indexOf("--target")
const requestedTarget = (targetArg >= 0 ? args[targetArg + 1] : undefined) ?? process.env.LAVOCODE_TARGET
const targetKey = requestedTarget && requestedTarget !== "current" ? requestedTarget : currentTargetKey()
const selectedTargets: ReleaseTarget[] = buildAll
  ? RELEASE_TARGETS
  : RELEASE_TARGETS.filter((target) => target.key === targetKey)

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`Invalid version "${version}". Use semantic versions such as 0.1.0.`)
}
if (selectedTargets.length === 0) {
  const available = RELEASE_TARGETS.map((target) => target.key).join(", ")
  throw new Error(`Unknown target "${targetKey}". Available targets: ${available}`)
}

async function readJson(path: string): Promise<JsonRecord> {
  return JSON.parse(await readFile(path, "utf8")) as JsonRecord
}

async function writeJson(path: string, value: JsonRecord): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function run(command: string, commandArgs: string[], options: RunOptions = {}) {
  const proc = Bun.spawn([command, ...commandArgs], {
    cwd: options.cwd ?? root,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} failed (${code}):\n${stdout}\n${stderr}`)
  }
  return { stdout, stderr }
}

async function checksum(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex")
}

async function packageJsonPaths(): Promise<string[]> {
  const paths = [join(root, "package.json")]
  for (const directory of ["packages", "services", "npm"]) {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(root, directory, entry.name, "package.json")
      if (await Bun.file(path).exists()) paths.push(path)
    }
  }
  return paths
}

async function setVersion() {
  for (const path of await packageJsonPaths()) {
    const pkg = await readJson(path)
    pkg.version = version
    if (pkg.name === "lavocode" && pkg.optionalDependencies && typeof pkg.optionalDependencies === "object") {
      const optional = pkg.optionalDependencies as Record<string, string>
      for (const name of Object.keys(optional)) optional[name] = version
    }
    await writeJson(path, pkg)
  }
  await writeFile(join(root, "packages/schema/src/version.ts"), `export const VERSION = "${version}"\n`)
  console.log(`Set version to ${version}`)
}

async function verifyClean() {
  const status = (await run("git", ["status", "--porcelain"])).stdout.trim()
  if (status) throw new Error("Working tree is not clean. Commit changes before releasing.")
}

async function packageBinaries() {
  const releaseRoot = join(root, "dist", "release")
  await rm(releaseRoot, { recursive: true, force: true })
  await mkdir(releaseRoot, { recursive: true })

  await cp(join(root, "LICENSE"), join(root, "npm", "lavocode", "LICENSE"))
  for (const target of RELEASE_TARGETS) {
    const binDir = join(root, "npm", `lavocode-${target.key}`, "bin")
    await mkdir(binDir, { recursive: true })
    for (const file of await readdir(binDir)) {
      if (file.startsWith("lavocode")) await rm(join(binDir, file), { force: true })
    }
  }

  for (const target of selectedTargets) {
    const source = join(root, "dist", "binaries", target.key)
    const names = [binaryName("lavocode", target), binaryName("lavocode-tui", target)]
    const archive = join(releaseRoot, archiveName(version, target))
    if (target.archive === "tar.gz") {
      await run("tar", ["-czf", archive, "-C", source, ...names])
    } else {
      await rm(archive, { force: true })
      await run("zip", ["-q", archive, ...names], { cwd: source })
    }
    console.log(`Packaged ${archive}`)

    const npmDir = join(root, "npm", `lavocode-${target.key}`, "bin")
    await mkdir(npmDir, { recursive: true })
    for (const name of names) await cp(join(source, name), join(npmDir, name))
  }

  const files = (await readdir(releaseRoot)).filter((name) => name !== "SHA256SUMS").sort()
  const lines: string[] = []
  for (const name of files) lines.push(`${await checksum(join(releaseRoot, name))}  ${name}`)
  await writeFile(join(releaseRoot, "SHA256SUMS"), `${lines.join("\n")}\n`)
  console.log(`Wrote ${join(releaseRoot, "SHA256SUMS")}`)
}

async function publishNpm() {
  if (!process.env.NPM_TOKEN) throw new Error("NPM_TOKEN is required for --publish")
  if (selectedTargets.length !== RELEASE_TARGETS.length) {
    throw new Error("Publishing requires a full release. Run with --all.")
  }
  for (const target of RELEASE_TARGETS) {
    await run("npm", ["publish", "--access", "public"], {
      cwd: join(root, "npm", `lavocode-${target.key}`),
      env: { NODE_AUTH_TOKEN: process.env.NPM_TOKEN },
    })
  }
  await run("npm", ["publish", "--access", "public"], {
    cwd: join(root, "npm", "lavocode"),
    env: { NODE_AUTH_TOKEN: process.env.NPM_TOKEN },
  })
}

if (!skipChecks) await verifyClean()
await setVersion()
await run("bun", ["run", "generate"])
if (!skipChecks) await run("bun", ["run", "check"])
if (!skipBuild) {
  await run("bun", ["run", "scripts/build-binaries.ts", ...(buildAll ? ["--all"] : [])], {
    env: buildAll || !requestedTarget ? undefined : { LAVOCODE_TARGET: targetKey },
  })
}
await packageBinaries()
if (publish) await publishNpm()
else console.log("npm publishing is manual; pass --publish with NPM_TOKEN only when explicitly requested")
console.log(`Release ${version} is ready in dist/release`)
