import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises"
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
  path: z.string().min(1).describe("Path to the file to write to"),
  content: z.string().describe("Content to write to the file"),
})

export const EditInput = z.object({
  path: z.string().min(1).describe("Path to the file to edit"),
  oldString: z.string().min(1).describe("Exact text to replace, including indentation and line breaks"),
  newString: z.string().describe("Replacement text"),
  replaceAll: z.boolean().optional().default(false).describe("Replace every exact occurrence instead of requiring one"),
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

const QUOTE_MAP: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
}
const DASH_MAP: Record<string, string> = {
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
}
const SPACE_MAP: Record<string, string> = {
  "\u00a0": " ",
  "\u2000": " ",
  "\u2001": " ",
  "\u2002": " ",
  "\u2003": " ",
  "\u2004": " ",
  "\u2005": " ",
  "\u2006": " ",
  "\u2007": " ",
  "\u2008": " ",
  "\u2009": " ",
  "\u200a": " ",
  "\u202f": " ",
  "\u205f": " ",
  "\u3000": " ",
}

export type NormalizedText = { value: string; positions: number[] }

/**
 * Normalize only the differences that commonly appear when text is copied from
 * a rendered file (smart quotes, long dashes, exotic spaces, CRLF, trailing
 * whitespace). Positions map every normalized character back to the source so
 * the replacement can preserve the file's original bytes.
 */
export function normalizeForMatch(text: string): NormalizedText {
  let value = ""
  const positions: number[] = []
  for (let index = 0; index < text.length; ) {
    const char = text[index]!
    if (char === "\r" && text[index + 1] === "\n") {
      value += "\n"
      positions.push(index)
      index += 2
      continue
    }
    if (char === "\r") {
      value += "\n"
      positions.push(index)
      index += 1
      continue
    }
    if ((char === " " || char === "\t") && isTrailingWhitespace(text, index)) {
      index += 1
      continue
    }
    const next = QUOTE_MAP[char] ?? DASH_MAP[char] ?? SPACE_MAP[char] ?? char
    value += next
    positions.push(index)
    index += 1
  }
  return { value, positions }
}

function isTrailingWhitespace(text: string, index: number): boolean {
  for (let cursor = index; cursor < text.length; cursor++) {
    const char = text[cursor]!
    if (char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029") return true
    if (char !== " " && char !== "\t") return false
  }
  return true
}

export type TextRange = { start: number; end: number }

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let position = 0
  while ((position = text.indexOf(needle, position)) !== -1) {
    count += 1
    position += needle.length
  }
  return count
}

function exactRanges(text: string, needle: string): TextRange[] {
  if (!needle) return []
  const ranges: TextRange[] = []
  let position = 0
  while ((position = text.indexOf(needle, position)) !== -1) {
    ranges.push({ start: position, end: position + needle.length })
    position += needle.length
  }
  return ranges
}

function fallbackRanges(text: string, oldString: string): TextRange[] {
  const haystack = normalizeForMatch(text)
  const needle = normalizeForMatch(oldString)
  if (!needle.value) return []
  return exactRanges(haystack.value, needle.value).flatMap((match) => {
    const first = haystack.positions[match.start]
    const last = haystack.positions[match.end - 1]
    if (first === undefined || last === undefined) return []
    // A CRLF pair normalizes to one character, so the mapped end must include
    // both source bytes or a trailing blank line survives the replacement.
    const end = text[last] === "\r" && text[last + 1] === "\n" ? last + 2 : last + 1
    return [{ start: first, end }]
  })
}

function replaceRanges(text: string, ranges: TextRange[], replacement: string): string {
  let result = text
  for (const range of [...ranges].reverse()) {
    result = result.slice(0, range.start) + replacement + result.slice(range.end)
  }
  return result
}

function explicitLineEndingEdit(oldString: string, newString: string): boolean {
  return oldString !== newString && oldString.replace(/\r/g, "") === newString.replace(/\r/g, "")
}

function replacementFor(text: string, oldString: string, newString: string): string {
  if (explicitLineEndingEdit(oldString, newString)) return newString
  const crlf = countOccurrences(text, "\r\n")
  const lf = countOccurrences(text.replace(/\r\n/g, ""), "\n")
  if (crlf > lf) return newString.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n")
  if (lf > crlf) return newString.replace(/\r\n/g, "\n")
  return newString
}

function normalizedLines(text: string): string[] {
  return normalizeForMatch(text)
    .value.split("\n")
    .map((line) => line.normalize("NFC").trim())
}

function similarity(left: string, right: string): number {
  if (!left || !right) return 0
  const words = new Set(left.split(/\W+/).filter((word) => /[\p{L}\p{N}]/u.test(word)))
  const matches = right.split(/\W+/).filter((word) => words.has(word)).length
  const longest = Math.max(left.length, right.length)
  return longest === 0 ? 0 : (matches * 2 + (left === right ? 4 : 0)) / longest
}

export function closestLines(text: string, oldString: string): string {
  const wanted = normalizedLines(oldString).filter((line) => /[\p{L}\p{N}]/u.test(line))
  const lines = normalizedLines(text)
  if (wanted.length === 0 || lines.length === 0) return ""
  const indices: number[] = []
  for (const needle of wanted) {
    let best = -1
    let score = 0
    lines.forEach((line, index) => {
      const candidate = similarity(needle, line)
      if (candidate > score) {
        score = candidate
        best = index
      }
    })
    if (best >= 0) indices.push(best)
  }
  if (indices.length === 0) return ""
  const start = Math.min(...indices)
  const end = Math.min(lines.length, Math.max(...indices) + 12)
  return [
    "The closest lines in the file:",
    ...lines.slice(start, end).map((line, offset) => `${start + offset + 1}: ${line}`),
  ].join("\n")
}

type DiffOp = { kind: " " | "-" | "+"; line: string; oldLine: number; newLine: number }

function diffOperations(before: string, after: string): DiffOp[] {
  const oldLines = before.split("\n")
  const newLines = after.split("\n")
  const ops: DiffOp[] = []
  const maxCells = 400_000
  if (oldLines.length * newLines.length <= maxCells) {
    const table: Uint32Array[] = Array.from({ length: oldLines.length + 1 }, () => new Uint32Array(newLines.length + 1))
    for (let i = oldLines.length - 1; i >= 0; i--) {
      for (let j = newLines.length - 1; j >= 0; j--) {
        table[i]![j] =
          oldLines[i] === newLines[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
      }
    }
    let i = 0
    let j = 0
    let oldLine = 1
    let newLine = 1
    while (i < oldLines.length && j < newLines.length) {
      if (oldLines[i] === newLines[j]) {
        ops.push({ kind: " ", line: oldLines[i]!, oldLine: oldLine++, newLine: newLine++ })
        i++
        j++
      } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
        ops.push({ kind: "-", line: oldLines[i]!, oldLine: oldLine++, newLine })
        i++
      } else {
        ops.push({ kind: "+", line: newLines[j]!, oldLine, newLine: newLine++ })
        j++
      }
    }
    while (i < oldLines.length) ops.push({ kind: "-", line: oldLines[i++]!, oldLine: oldLine++, newLine })
    while (j < newLines.length) ops.push({ kind: "+", line: newLines[j++]!, oldLine, newLine: newLine++ })
    return ops
  }

  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  )
    suffix++
  for (let index = 0; index < prefix; index++)
    ops.push({ kind: " ", line: oldLines[index]!, oldLine: index + 1, newLine: index + 1 })
  for (let index = prefix; index < oldLines.length - suffix; index++)
    ops.push({ kind: "-", line: oldLines[index]!, oldLine: index + 1, newLine: prefix + 1 })
  for (let index = prefix; index < newLines.length - suffix; index++)
    ops.push({ kind: "+", line: newLines[index]!, oldLine: prefix + 1, newLine: index + 1 })
  for (let offset = suffix; offset > 0; offset--) {
    const line = oldLines[oldLines.length - offset]!
    ops.push({
      kind: " ",
      line,
      oldLine: oldLines.length - offset + 1,
      newLine: newLines.length - offset + 1,
    })
  }
  return ops
}

export function unifiedDiff(path: string, before: string, after: string): string {
  if (before === after) return ""
  const ops = diffOperations(before, after)
  const changed = ops.flatMap((op, index) => (op.kind === " " ? [] : [index]))
  if (changed.length === 0) return ""
  const context = 3
  const groups: Array<{ start: number; end: number }> = []
  for (const index of changed) {
    const last = groups.at(-1)
    if (last && index - last.end <= context * 2) last.end = index
    else groups.push({ start: index, end: index })
  }

  const blocks = groups.map((group) => {
    const start = Math.max(0, group.start - context)
    const end = Math.min(ops.length, group.end + context + 1)
    const slice = ops.slice(start, end)
    const first = slice[0]!
    const oldStart = first.oldLine
    const newStart = first.newLine
    const oldCount = slice.filter((op) => op.kind !== "+").length
    const newCount = slice.filter((op) => op.kind !== "-").length
    return [
      `@@ -${oldStart}${oldCount === 1 ? "" : `,${oldCount}`} +${newStart}${newCount === 1 ? "" : `,${newCount}`} @@`,
      ...slice.map((op) => `${op.kind}${op.line}`),
    ].join("\n")
  })

  return [`--- ${path}`, `+++ ${path}`, ...blocks].join("\n")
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
  description:
    "Writes a file to the local filesystem, overwriting if one exists. Missing parent directories are created automatically. Use this tool to create new files or overwrite existing files. For partial changes, use the edit tool instead.",
  schema: WriteInput,
  pattern: (input) => `write(${input.path})`,
  async execute(input, ctx) {
    const path = resolveWithin(ctx.root, input.path)
    const existing = await stat(path).catch(() => undefined)
    if (existing?.isDirectory()) throw new Error(`Path is a directory, not a file: ${input.path}`)
    await atomicWrite(path, input.content)
    return `${existing?.isFile() ? "Wrote" : "Created"} file successfully: ${input.path}`
  },
}

export const editTool: ToolDefinition<typeof EditInput> = {
  id: "edit",
  label: "Edit",
  description:
    "Edit the contents of a file by finding and replacing exact text. When editing text from Read output, preserve the exact indentation (tabs or spaces) and omit the line-number prefix, such as `1: `. Never include the prefix in oldString or newString. Write line breaks as \\n; the file's existing CRLF or LF line endings are matched and preserved. To change line endings themselves, make oldString and newString differ only in \\r; that edit applies to the exact block.",
  schema: EditInput,
  pattern: (input) => `edit(${input.path})`,
  async execute(input, ctx) {
    if (input.oldString === input.newString) {
      throw new Error("No changes to apply: oldString and newString are identical.")
    }
    if (!input.oldString) {
      throw new Error("oldString must not be empty. Use write to create or overwrite a file.")
    }
    const path = resolveWithin(ctx.root, input.path)
    const existing = await stat(path).catch(() => undefined)
    if (existing?.isDirectory()) throw new Error(`Path is a directory, not a file: ${input.path}`)
    if (!existing?.isFile()) throw new Error(`File not found: ${input.path}`)
    const original = await Bun.file(path).text()

    let ranges = exactRanges(original, input.oldString)
    let fuzzy = false
    if (ranges.length === 0) {
      ranges = fallbackRanges(original, input.oldString)
      fuzzy = ranges.length > 0
    }
    if (ranges.length === 0) {
      const alreadyApplied =
        input.newString.trim().length >= 20 &&
        normalizeForMatch(original).value.includes(normalizeForMatch(input.newString).value)
      const hint = closestLines(original, input.oldString)
      const message = alreadyApplied
        ? "newString is already in the file, so this edit may already be applied."
        : `Could not find oldString in ${input.path}. It must match exactly, including whitespace and indentation.`
      throw new Error(hint ? `${message} ${hint}` : message)
    }
    if (ranges.length > 1 && !input.replaceAll) {
      throw new Error(
        `Found ${ranges.length} matches for oldString, but expected exactly one. Add more surrounding context to make oldString unique, or set replaceAll to true to replace every occurrence.`,
      )
    }

    const replacement = replacementFor(original, input.oldString, input.newString)
    const updated =
      fuzzy || input.replaceAll
        ? replaceRanges(original, ranges, replacement)
        : replaceRanges(original, [ranges[0]!], replacement)
    if (updated === original) {
      throw new Error(`No changes to apply: the edit leaves ${input.path} unchanged.`)
    }
    await atomicWrite(path, updated)
    const diff = unifiedDiff(input.path, original, updated)
    return `Edited ${input.path} (${ranges.length} replacement${ranges.length === 1 ? "" : "s"})${diff ? `\n${diff}` : ""}`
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
      const index = current.indexOf(action.oldString)
      working.set(path, current.slice(0, index) + action.newString + current.slice(index + action.oldString.length))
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
