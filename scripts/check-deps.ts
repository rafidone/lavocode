import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const roots = ["packages", "services"]

const forbidden: Record<string, string[]> = {
  schema: ["core", "tools", "providers", "protocol", "server", "client", "cli", "tui"],
  util: ["core", "tools", "providers", "protocol", "server", "client", "cli", "tui"],
  theme: ["core", "tools", "providers", "protocol", "server", "client", "cli", "tui"],
  core: ["protocol", "server", "client", "cli", "tui"],
  tools: ["protocol", "server", "client", "cli", "tui"],
  providers: ["core", "tools", "protocol", "server", "client", "cli", "tui"],
  protocol: ["core", "tools", "providers", "server", "client", "cli", "tui"],
  server: ["client", "cli", "tui"],
  client: ["core", "tools", "providers", "server", "cli", "tui"],
  cli: ["tools", "providers", "tui"],
  tui: ["core", "tools", "providers", "server", "cli"],
}

function files(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (name === "node_modules" || name === "dist") continue
    if (stat.isDirectory()) out.push(...files(path))
    else if (/\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

const packageName = (path: string) => {
  const match = path.match(/^(?:packages|services)\/([^/]+)\//)
  return match?.[1]
}

const violations: string[] = []

for (const root of roots) {
  for (const file of files(root)) {
    const source = readFileSync(file, "utf8")
    const from = packageName(file)
    if (!from || !(from in forbidden)) continue
    for (const to of forbidden[from] ?? []) {
      const pattern = new RegExp(`from\\s+["']@lavocode/${to}(?:/|["'])`)
      if (pattern.test(source)) violations.push(`${file}: ${from} must not import ${to}`)
    }
  }
}

if (violations.length > 0) {
  console.error("Dependency direction violations:")
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}

console.log("Dependency direction OK")
