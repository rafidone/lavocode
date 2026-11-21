import { readdir } from "node:fs/promises"
import { join, relative } from "node:path"
import { matchGlob, resolveWithin } from "@lavocode/util"
import { z } from "zod"
import type { ToolDefinition } from "./types.js"

const IGNORED = new Set(["node_modules", ".git", "dist", "coverage", ".lavocode", ".DS_Store"])

export const GrepInput = z.object({
  pattern: z.string().min(1),
  path: z.string().default("."),
  include: z.string().optional(),
  fixed: z.boolean().default(false),
  limit: z.number().int().min(1).max(500).default(100),
})

export const GlobInput = z.object({
  pattern: z.string().min(1),
  path: z.string().default("."),
  limit: z.number().int().min(1).max(1000).default(200),
})

async function files(root: string, dir: string, depth = 0): Promise<string[]> {
  if (depth > 16) return []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries.filter((item) => !IGNORED.has(item.name))) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await files(root, path, depth + 1)))
    else if (entry.isFile()) out.push(relative(root, path))
  }
  return out
}

export const grepTool: ToolDefinition<typeof GrepInput> = {
  id: "grep",
  label: "Grep",
  description: "Search file contents with regex or literal text.",
  schema: GrepInput,
  pattern: (input) => `grep(${input.pattern})`,
  async execute(input, ctx) {
    const root = resolveWithin(ctx.root, input.path)
    const regex = input.fixed
      ? new RegExp(input.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")
      : new RegExp(input.pattern, "g")
    const results: string[] = []
    for (const file of await files(ctx.root, root)) {
      if (input.include && !matchGlob(input.include, file)) continue
      const text = await Bun.file(join(ctx.root, file)).text()
      const lines = text.split("\n")
      for (let i = 0; i < lines.length; i++) {
        regex.lastIndex = 0
        if (!regex.test(lines[i]!)) continue
        results.push(`${file}:${i + 1}: ${lines[i]!.trim()}`)
        if (results.length >= input.limit) return results.join("\n")
      }
    }
    return results.length ? results.join("\n") : "No matches"
  },
}

export const globTool: ToolDefinition<typeof GlobInput> = {
  id: "glob",
  label: "Glob",
  description: "Find files by path pattern.",
  schema: GlobInput,
  pattern: (input) => `glob(${input.pattern})`,
  async execute(input, ctx) {
    const root = resolveWithin(ctx.root, input.path)
    const all = await files(ctx.root, root)
    const matches = all.filter((file) => matchGlob(input.pattern, file)).slice(0, input.limit)
    return matches.length ? matches.join("\n") : "No matches"
  },
}
