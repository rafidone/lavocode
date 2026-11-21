import { rm } from "node:fs/promises"
import { join } from "node:path"

const PLATFORM_PACKAGES = [
  "@opentui/core-darwin-x64",
  "@opentui/core-darwin-arm64",
  "@opentui/core-linux-x64",
  "@opentui/core-linux-x64-musl",
  "@opentui/core-linux-arm64",
  "@opentui/core-linux-arm64-musl",
  "@opentui/core-win32-x64",
  "@opentui/core-win32-arm64",
]

function currentPlatformPackage(): string | undefined {
  const libc = process.env.OPENTUI_LIBC === "musl" ? "musl" : "glibc"
  const key =
    process.platform === "linux" ? `${process.platform}-${process.arch}-${libc}` : `${process.platform}-${process.arch}`

  const packages: Record<string, string> = {
    "darwin-x64": "@opentui/core-darwin-x64",
    "darwin-arm64": "@opentui/core-darwin-arm64",
    "linux-x64-glibc": "@opentui/core-linux-x64",
    "linux-x64-musl": "@opentui/core-linux-x64-musl",
    "linux-arm64-glibc": "@opentui/core-linux-arm64",
    "linux-arm64-musl": "@opentui/core-linux-arm64-musl",
    "win32-x64": "@opentui/core-win32-x64",
    "win32-arm64": "@opentui/core-win32-arm64",
  }

  return packages[key]
}

const current = currentPlatformPackage()
const external = PLATFORM_PACKAGES.filter((name) => name !== current)
const root = join(import.meta.dir, "..")
const outdir = join(root, "dist")

await rm(outdir, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: [join(root, "src", "index.ts")],
  outdir,
  target: "bun",
  external,
})

for (const log of result.logs) console.log(String(log))
if (!result.success) process.exit(1)

console.log(`Built @lavocode/tui for ${current ?? process.platform}`)
