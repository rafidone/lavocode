import type { Message, Part } from "@lavocode/schema"

/**
 * Deterministic structured-state extraction used by durable compaction.
 *
 * The summary is deliberately shaped like a handoff note: it keeps goals,
 * decisions, file paths, commands, errors, and unfinished work while dropping
 * conversational filler. No model call is involved, so `/compact` remains
 * reliable even when a provider is unavailable.
 */

export const COMPACTION_HEADINGS = [
  "## Objective",
  "## Requirements",
  "## Decisions",
  "## Work State",
  "### Completed",
  "### Active",
  "### Blocked",
  "## Next Move",
  "## Relevant Files",
  "## Important Context",
] as const

type SectionKey =
  | "Objective"
  | "Requirements"
  | "Decisions"
  | "Work State"
  | "Completed"
  | "Active"
  | "Blocked"
  | "Next Move"
  | "Relevant Files"
  | "Important Context"

type Buckets = Record<SectionKey, string[]>

type Entry = {
  role: string
  type: Part["type"]
  text: string
  metadata: Record<string, unknown>
}

const PATH_PATTERN =
  /(?:@[a-z0-9-]+\/[a-z0-9-]+)|(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|toml|ya?ml|sh|py|go|rs|sql|css|html|txt)\b/g

const COMMAND_PATTERN = /^(?:\$\s*)?(?:bun|git|npm|pnpm|yarn|node|opencode|lavocode|curl|ls|cd|sudo)\b.*$/i
const URL_PATTERN = /https?:\/\/[^\s)'"}\]]+/
const IDENTIFIER_PATTERN = /\b(?:[A-Z][A-Z0-9_]{2,}|[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+){1,})\b/g

const SECTION_LIMITS: Record<SectionKey, number> = {
  Objective: 6,
  Requirements: 12,
  Decisions: 12,
  "Work State": 2,
  Completed: 10,
  Active: 10,
  Blocked: 6,
  "Next Move": 10,
  "Relevant Files": 14,
  "Important Context": 16,
}

function emptyBuckets(): Buckets {
  return {
    Objective: [],
    Requirements: [],
    Decisions: [],
    "Work State": [],
    Completed: [],
    Active: [],
    Blocked: [],
    "Next Move": [],
    "Relevant Files": [],
    "Important Context": [],
  }
}

function push(buckets: Buckets, key: SectionKey, lines: string[]): void {
  const limit = SECTION_LIMITS[key]
  for (const raw of lines) {
    const line = tidyLine(raw)
    if (!line || buckets[key].includes(line)) continue
    buckets[key].push(line)
    if (buckets[key].length > limit) buckets[key].shift()
  }
}

function tidyLine(raw: string): string {
  const line = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*]\s+/, "")
  if (!line) return ""
  return line.length > 320 ? `${line.slice(0, 317)}...` : line
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** Reuse an earlier structured summary so repeated compaction never loses state. */
function absorbPreviousSummary(buckets: Buckets, summary: string): void {
  let section: SectionKey | undefined
  let subsection: SectionKey | undefined
  for (const raw of summary.split(/\r?\n/)) {
    const line = raw.trim()
    const heading = line.match(/^(#{2,3})\s+(.+?)\s*$/)
    if (heading) {
      const name = heading[2] as SectionKey
      if (name === "Work State") {
        section = "Work State"
        subsection = undefined
      } else if (name in buckets) {
        section = name
        subsection = name === "Completed" || name === "Active" || name === "Blocked" ? name : undefined
      } else {
        section = undefined
        subsection = undefined
      }
      continue
    }
    if (!line || !section) continue
    if (subsection && subsection !== section) push(buckets, subsection, [line])
    else if (line.startsWith("Compaction reason:")) push(buckets, "Important Context", [line])
    else push(buckets, section, [line])
  }
}

function extractArtifacts(text: string): string[] {
  return [...new Set([...text.matchAll(PATH_PATTERN)].map((match) => match[0]))]
}

function classify(entry: Entry, isFirstUserText: boolean, buckets: Buckets): void {
  const text = entry.text
  const lines = splitLines(text)
  if (lines.length === 0) return

  const artifacts = extractArtifacts(text)
  if (artifacts.length > 0) push(buckets, "Relevant Files", artifacts)

  if (entry.type === "tool_call") {
    const name = typeof entry.metadata.name === "string" ? entry.metadata.name : "tool"
    push(buckets, "Completed", [`Used ${name}.`])
    const args = lines.join(" ").slice(0, 240)
    if (args) push(buckets, "Important Context", [`Tool ${name} args: ${args}`])
    return
  }

  if (entry.type === "tool_result") {
    const failed = entry.metadata.ok === false
    const summary = lines.slice(0, 3)
    if (failed) push(buckets, "Blocked", [`Tool result failed: ${summary[0]}`])
    else push(buckets, "Completed", [`Tool result: ${summary[0]}`])
    push(buckets, "Important Context", summary.filter((line) => ERROR_PATTERN.test(line)).slice(0, 2))
    return
  }

  for (const line of lines) {
    if (line.startsWith("Compaction reason:")) {
      push(buckets, "Important Context", [line])
      continue
    }
    if (COMMAND_PATTERN.test(line) || URL_PATTERN.test(line)) {
      push(buckets, "Important Context", [line])
      continue
    }
    if (ERROR_PATTERN.test(line)) {
      push(buckets, "Important Context", [line])
      if (/fail|error|blocked|unable|cannot/i.test(line)) push(buckets, "Blocked", [line])
      continue
    }
    if (REQ_PATTERN.test(line)) {
      push(buckets, "Requirements", [line])
      continue
    }
    if (DECISION_PATTERN.test(line)) {
      push(buckets, "Decisions", [line])
      continue
    }
    if (NEXT_PATTERN.test(line)) {
      push(buckets, "Next Move", [line])
      continue
    }
    if (DONE_PATTERN.test(line)) {
      push(buckets, "Completed", [line])
      continue
    }
    if (ACTIVE_PATTERN.test(line)) {
      push(buckets, "Active", [line])
      continue
    }
    if (isFirstUserText) {
      push(buckets, "Objective", [line.slice(0, 320)])
      if (line.length > 320) push(buckets, "Objective", [line.slice(320, 640)])
    }
  }

  const identifiers = [...new Set([...text.matchAll(IDENTIFIER_PATTERN)].map((match) => match[0]))].filter((item) =>
    /^[A-Z][A-Z0-9_]{2,}$/.test(item),
  )
  if (identifiers.length > 0) push(buckets, "Important Context", [`Identifiers: ${identifiers.slice(0, 8).join(", ")}`])
}

const ERROR_PATTERN =
  /\b(error|failed|failure|exception|stale|invalid|blocked|unable|cannot|denied|unavailable|timeout|stalled)\b/i
const REQ_PATTERN =
  /^(?:[-*]|\d+[.)])?\s*(?:must|do not|don't|never|always|require|required|preserve|avoid|only|should|need to|keep)\b/i
const DECISION_PATTERN =
  /\b(decided|decision|chose|choose|using|use instead|reuse|rather than|instead of|kept|keep .* untouched|default|configured)\b/i
const NEXT_PATTERN = /\b(next|next move|todo|to do|remaining|follow[- ]?up|then|continue|after this)\b/i
const DONE_PATTERN =
  /\b(completed|complete|done|finished|verified|passed|created|changed|fixed|committed|pushed|green)\b/i
const ACTIVE_PATTERN = /\b(active|currently|working on|in progress|implementing|designing|planning|building|active)\b/i

export function buildCompactionSummary(messages: Message[], parts: Part[], options: { reason?: string } = {}): string {
  const buckets = emptyBuckets()
  const byMessage = new Map<string, Part[]>()
  for (const part of parts) {
    const list = byMessage.get(part.messageId) ?? []
    list.push(part)
    byMessage.set(part.messageId, list)
  }

  let firstUserText = true
  for (const message of messages) {
    const messageParts = byMessage.get(message.id) ?? []
    const compacted = messageParts.find((part) => part.metadata.compacted === true && part.type === "text")
    if (compacted) absorbPreviousSummary(buckets, compacted.text)
    for (const part of messageParts) {
      if (part.type !== "text" && part.type !== "reasoning" && part.type !== "tool_call" && part.type !== "tool_result")
        continue
      const entry: Entry = {
        role: message.role,
        type: part.type,
        text: part.text,
        metadata: part.metadata,
      }
      classify(entry, message.role === "user" && firstUserText, buckets)
      if (message.role === "user" && firstUserText) firstUserText = false
    }
  }

  if (options.reason) push(buckets, "Important Context", [`Compaction reason: ${options.reason}`])

  const render = (key: SectionKey, lines: string[]): string[] => [
    `## ${key}`,
    ...(lines.length ? lines : ["- None recorded."]),
  ]
  const workState = [
    "## Work State",
    "### Completed",
    ...(buckets.Completed.length ? buckets.Completed : ["- None recorded."]),
    "### Active",
    ...(buckets.Active.length ? buckets.Active : ["- None recorded."]),
    "### Blocked",
    ...(buckets.Blocked.length ? buckets.Blocked : ["- None recorded."]),
  ]

  return [
    ...render("Objective", buckets.Objective),
    ...render("Requirements", buckets.Requirements),
    ...render("Decisions", buckets.Decisions),
    ...workState,
    ...render("Next Move", buckets["Next Move"]),
    ...render("Relevant Files", buckets["Relevant Files"]),
    ...render("Important Context", buckets["Important Context"]),
  ].join("\n")
}
