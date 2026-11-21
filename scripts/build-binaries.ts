import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import solidPlugin from "@opentui/solid/bun-plugin"
import { binaryName, currentTargetKey, RELEASE_TARGETS, type ReleaseTarget } from "./targets.js"

const args = process.argv.slice(2)
const requested = process.env.LAVOCODE_TARGET
const selected: ReleaseTarget[] = args.includes("--all")
  ? RELEASE_TARGETS
  : requested && requested !== "current"
    ? RELEASE_TARGETS.filter((target) => target.key === requested)
    : RELEASE_TARGETS.filter((target) => target.key === currentTargetKey())

if (selected.length === 0) {
  const available = RELEASE_TARGETS.map((target) => target.key).join(", ")
  throw new Error(`Unknown target "${requested ?? currentTargetKey()}". Available targets: ${available}`)
}

const root = join(import.meta.dir, "..")
const outRoot = join(root, "dist", "binaries")
await mkdir(outRoot, { recursive: true })

async function checksum(path: string): Promise<string> {
  const bytes = await readFile(path)
  return createHash("sha256").update(bytes).digest("hex")
}

async function build(entrypoint: string, outfile: string, target: ReleaseTarget, plugins: Bun.BunPlugin[] = []) {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    target: "bun",
    minify: true,
    plugins,
    compile: {
      target: target.bunTarget,
      outfile,
      autoloadBunfig: false,
      autoloadDotenv: false,
    },
  })
  if (!result.success) {
    const details = result.logs.map((log) => String(log)).join("\n")
    throw new Error(`Failed to build ${outfile}:\n${details}`)
  }
  if (target.extension === "") await chmod(outfile, 0o755)
  console.log(`Built ${outfile}`)
}

const manifest: Array<{ target: string; binary: string; tui: string; sha256: Record<string, string> }> = []

for (const target of selected) {
  const dir = join(outRoot, target.key)
  await mkdir(dir, { recursive: true })
  const cli = join(dir, binaryName("lavocode", target))
  const tui = join(dir, binaryName("lavocode-tui", target))

  await build(join(root, "packages/cli/src/index.ts"), cli, target)
  await build(join(root, "packages/tui/src/main.ts"), tui, target, [solidPlugin])

  manifest.push({
    target: target.key,
    binary: binaryName("lavocode", target),
    tui: binaryName("lavocode-tui", target),
    sha256: {
      [binaryName("lavocode", target)]: await checksum(cli),
      [binaryName("lavocode-tui", target)]: await checksum(tui),
    },
  })
}

await writeFile(join(outRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Wrote ${join(outRoot, "manifest.json")}`)
