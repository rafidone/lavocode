import { readdir } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { resolveWithin } from "@lavocode/util"
import { AGENTS } from "./agents.js"

const IGNORED = new Set(["node_modules", ".git", "dist", "coverage", ".lavocode", ".DS_Store"])
const AGENT_NAMES = new Set(Object.keys(AGENTS))
const contextCache = new Map<string, { at: number; text: string }>()
const CONTEXT_CACHE_TTL_MS = 30_000

async function readIfExists(path: string): Promise<string | undefined> {
  const file = Bun.file(path)
  if (!(await file.exists())) return undefined
  return file.text()
}

export async function projectContext(projectPath: string): Promise<string> {
  const root = resolve(projectPath)
  const cached = contextCache.get(root)
  if (cached && Date.now() - cached.at < CONTEXT_CACHE_TTL_MS) return cached.text
  const sections: string[] = []
  let current = root
  while (true) {
    const text = await readIfExists(join(current, "AGENTS.md"))
    if (text) sections.push(`# AGENTS.md (${relative(current, root) || "."})\n\n${text}`)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  const nested = await walkAgents(root, root, 0)
  sections.push(...nested)
  const text = sections.join("\n\n---\n\n")
  contextCache.set(root, { at: Date.now(), text })
  return text
}

async function walkAgents(root: string, dir: string, depth: number): Promise<string[]> {
  if (depth > 6) return []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries.filter((item) => !IGNORED.has(item.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const path = join(dir, entry.name)
    const text = await readIfExists(join(path, "AGENTS.md"))
    if (text) out.push(`# AGENTS.md (${relative(root, path)})\n\n${text}`)
    out.push(...(await walkAgents(root, path, depth + 1)))
  }
  return out
}

export async function searchFiles(projectPath: string, query?: string): Promise<string[]> {
  const root = resolve(projectPath)
  const matches: string[] = []
  await walk(root, root, 0, query ?? "", matches)
  return matches.sort((a, b) => a.localeCompare(b)).slice(0, 200)
}

export async function expandMentions(projectPath: string, text: string): Promise<string> {
  const refs = [...new Set([...text.matchAll(/@([\w./\\-]+)/g)].map((match) => match[1]!))]
    .filter((ref) => !AGENT_NAMES.has(ref))
    .slice(0, 12)
  const blocks: string[] = []
  for (const ref of refs) {
    try {
      const file = Bun.file(resolveWithin(projectPath, ref))
      if (!(await file.exists())) continue
      blocks.push(`@${ref}\n${(await file.text()).slice(0, 12_000)}`)
    } catch {
      continue
    }
  }
  return blocks.join("\n\n---\n\n")
}

async function walk(root: string, dir: string, depth: number, query: string, out: string[]): Promise<void> {
  if (depth > 12 || out.length >= 500) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries.filter((item) => !IGNORED.has(item.name))) {
    const path = join(dir, entry.name)
    const rel = relative(root, path)
    if (entry.isDirectory()) {
      await walk(root, path, depth + 1, query, out)
    } else if (!query || rel.toLowerCase().includes(query.toLowerCase())) {
      out.push(rel)
    }
  }
}
