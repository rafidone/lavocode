import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"

type JsonRecord = Record<string, unknown>

const root = join(import.meta.dir, "..")
const rootPkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string }
const version = rootPkg.version

async function readJson(path: string): Promise<JsonRecord> {
  return JSON.parse(await readFile(path, "utf8")) as JsonRecord
}

function fail(message: string): never {
  throw new Error(message)
}

const versionSource = (await readFile(join(root, "packages/schema/src/version.ts"), "utf8")).trim()
if (versionSource !== `export const VERSION = "${version}"`) {
  fail(`packages/schema/src/version.ts does not match package.json version ${version}`)
}

const openapi = (await readJson(join(root, "packages/client/src/generated/openapi.json"))) as {
  info?: { version?: string }
}
if (openapi.info?.version !== version) {
  fail(`packages/client/src/generated/openapi.json does not match package.json version ${version}`)
}

for (const directory of ["packages", "services", "npm"]) {
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const path = join(root, directory, entry.name, "package.json")
    if (!(await Bun.file(path).exists())) continue

    const pkg = await readJson(path)
    if (pkg.version !== version) fail(`${path} has version ${String(pkg.version)}; expected ${version}`)

    if (pkg.name !== "lavocode" || !pkg.optionalDependencies || typeof pkg.optionalDependencies !== "object") continue
    const optional = pkg.optionalDependencies as Record<string, string>
    for (const [name, value] of Object.entries(optional)) {
      if (value !== version) fail(`${path} optional dependency ${name} has version ${value}; expected ${version}`)
    }
  }
}

console.log(`Version sources agree on ${version}`)
