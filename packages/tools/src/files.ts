import { mkdir, rename, unlink, writeFile } from "node:fs/promises"
import { dirname, relative, resolve } from "node:path"
import { resolveWithin, toPosix } from "@lavocode/util"
import { z } from "zod"
import type { ToolDefinition } from "./types.js"

export const ReadInput = z.object({
  path: z.string(),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(2000).default(400),
})

export const WriteInput = z.object({
  path: z.string(),
  content: z.string(),
})

export const EditInput = z.object({
  path: z.string(),
  oldString: z.string().min(1),
  newString: z.string(),
})

export const ApplyPatchInput = z.object({
  patch: z.string().min(1),
})

async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  await writeFile(temp, content)
  await rename(temp, path)
}

// String.prototype.replace treats `$&`, `$1`, and `$$` in the replacement as
// patterns. Splitting on the literal match keeps user-provided replacement text
// verbatim, which is what an exact text edit promises.
function replaceOnce(text: string, oldString: string, newString: string): string {
  const index = text.indexOf(oldString)
  if (index === -1) return text
  return text.slice(0, index) + newString + text.slice(index + oldString.length)
}

function numbered(text: string, offset: number): string {
  return text
    .split("\n")
    .map((line, index) => `${String(offset + index).padStart(5, " ")}  ${line}`)
    .join("\n")
}

export const readTool: ToolDefinition<typeof ReadInput> = {
  id: "read",
  label: "Read",
  description: "Read a text file with optional line range.",
  schema: ReadInput,
  pattern: (input) => `read(${input.path})`,
  async execute(input, ctx) {
    const path = resolveWithin(ctx.root, input.path)
    const file = Bun.file(path)
    if (!(await file.exists())) return `File not found: ${input.path}`
    const lines = (await file.text()).split("\n")
    const start = input.offset ?? 1
    const slice = lines.slice(start - 1, start - 1 + input.limit)
    return numbered(slice.join("\n"), start)
  },
}

export const writeTool: ToolDefinition<typeof WriteInput> = {
  id: "write",
  label: "Write",
  description: "Create or replace a file atomically.",
  schema: WriteInput,
  pattern: (input) => `write(${input.path})`,
  async execute(input, ctx) {
    const path = resolveWithin(ctx.root, input.path)
    await atomicWrite(path, input.content)
    return `Wrote ${input.path}`
  },
}

export const editTool: ToolDefinition<typeof EditInput> = {
  id: "edit",
  label: "Edit",
  description: "Replace one exact block of text in a file.",
  schema: EditInput,
  pattern: (input) => `edit(${input.path})`,
  async execute(input, ctx) {
    const path = resolveWithin(ctx.root, input.path)
    const text = await Bun.file(path).text()
    const count = text.split(input.oldString).length - 1
    if (count === 0) throw new Error(`Block not found in ${input.path}`)
    if (count > 1) throw new Error(`Block is ambiguous in ${input.path} (${count} matches)`)
    await atomicWrite(path, replaceOnce(text, input.oldString, input.newString))
    return `Edited ${input.path}`
  },
}

export type PatchAction = {
  kind: "update" | "add" | "delete"
  path: string
  oldString: string
  newString: string
}

export function parsePatch(patch: string): PatchAction[] {
  const normalized = patch.replace(/\r\n/g, "\n")
  const blocks = normalized.split(/^\*\*\* (?:Begin|End) Patch$/m).filter((block) => block.trim())
  const actions: PatchAction[] = []
  for (const block of blocks) {
    const lines = block.split("\n")
    let kind: PatchAction["kind"] | undefined
    let path: string | undefined
    let oldLines: string[] = []
    let newLines: string[] = []
    const flush = () => {
      if (path && kind) {
        if (kind === "add") actions.push({ kind, path, oldString: "", newString: newLines.join("\n") })
        else if (kind === "delete") actions.push({ kind, path, oldString: oldLines.join("\n"), newString: "" })
        else if (oldLines.length > 0)
          actions.push({ kind, path, oldString: oldLines.join("\n"), newString: newLines.join("\n") })
      }
      kind = undefined
      path = undefined
      oldLines = []
      newLines = []
    }
    for (const line of lines) {
      const header = line.match(/^\*\*\* (Update|Add|Delete) File:\s*(.+)$/)
      if (header) {
        flush()
        kind = header[1] === "Add" ? "add" : header[1] === "Delete" ? "delete" : "update"
        path = header[2]!.trim()
        continue
      }
      if (line.startsWith("***")) continue
      if (line.startsWith("@@")) continue
      if (line.startsWith("-")) oldLines.push(line.slice(1))
      else if (line.startsWith("+")) newLines.push(line.slice(1))
      else if (line.startsWith(" ")) {
        oldLines.push(line.slice(1))
        newLines.push(line.slice(1))
      }
    }
    flush()
  }
  if (actions.length === 0) {
    const json = JSON.parse(normalized) as { path: string; oldString: string; newString: string }
    return [{ ...json, kind: "update" }]
  }
  return actions
}

export const applyPatchTool: ToolDefinition<typeof ApplyPatchInput> = {
  id: "apply_patch",
  label: "Edit",
  description: "Apply a diff-style patch to one or more files.",
  schema: ApplyPatchInput,
  pattern: (input, ctx) => {
    const root = resolve(ctx?.root ?? process.cwd())
    const paths = parsePatch(input.patch).map((action) =>
      ctx ? toPosix(relative(root, resolveWithin(root, action.path))) || "." : action.path,
    )
    return `apply_patch(${paths.join(", ") || "unknown"})`
  },
  async execute(input, ctx) {
    const actions = parsePatch(input.patch)
    const originals = new Map<string, string | undefined>()
    const working = new Map<string, string | undefined>()
    const order: string[] = []
    const seen = new Set<string>()

    const track = (path: string) => {
      if (seen.has(path)) return
      seen.add(path)
      order.push(path)
    }
    // Read each path once, but validate every action against the content the
    // patch has produced so far. Nothing is written until every action is known
    // to apply, so a bad block cannot leave half a multi-file patch on disk.
    const currentText = async (path: string): Promise<string | undefined> => {
      if (!originals.has(path)) {
        const file = Bun.file(path)
        originals.set(path, (await file.exists()) ? await file.text() : undefined)
      }
      return working.has(path) ? working.get(path) : originals.get(path)
    }

    for (const action of actions) {
      const path = resolveWithin(ctx.root, action.path)
      track(path)
      const current = await currentText(path)
      if (action.kind === "add") {
        if (current !== undefined) throw new Error(`File already exists: ${action.path}`)
        working.set(path, action.newString)
        continue
      }
      if (current === undefined) throw new Error(`File not found: ${action.path}`)
      if (action.kind === "delete") {
        if (action.oldString && !current.includes(action.oldString))
          throw new Error(`Patch block not found in ${action.path}`)
        working.set(path, undefined)
        continue
      }
      const count = current.split(action.oldString).length - 1
      if (count === 0) throw new Error(`Patch block not found in ${action.path}`)
      if (count > 1) throw new Error(`Patch block is ambiguous in ${action.path} (${count} matches)`)
      working.set(path, replaceOnce(current, action.oldString, action.newString))
    }

    const applied: string[] = []
    try {
      for (const path of order) {
        const before = originals.get(path)
        const after = working.get(path)
        if (before === after) continue
        if (after === undefined) await unlink(path)
        else await atomicWrite(path, after)
        applied.push(path)
      }
    } catch (error) {
      // Put back every file that was already written before the failure.
      for (const path of applied.reverse()) {
        const before = originals.get(path)
        try {
          if (before === undefined) await unlink(path)
          else await atomicWrite(path, before)
        } catch {
          // Best effort: keep the original failure and let the caller report it.
        }
      }
      throw error
    }
    return `Applied patch to ${order.length} file(s)`
  },
}
