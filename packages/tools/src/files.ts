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
    await atomicWrite(path, text.replace(input.oldString, input.newString))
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
    for (const action of actions) {
      const path = resolveWithin(ctx.root, action.path)
      if (action.kind === "add") {
        if (await Bun.file(path).exists()) throw new Error(`File already exists: ${action.path}`)
        await atomicWrite(path, action.newString)
        continue
      }
      const text = await Bun.file(path).text()
      if (action.kind === "delete") {
        if (action.oldString && !text.includes(action.oldString))
          throw new Error(`Patch block not found in ${action.path}`)
        await unlink(path)
        continue
      }
      if (!text.includes(action.oldString)) throw new Error(`Patch block not found in ${action.path}`)
      await atomicWrite(path, text.replace(action.oldString, action.newString))
    }
    return `Applied patch to ${actions.length} file(s)`
  },
}
