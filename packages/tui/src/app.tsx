import { createEffect, createMemo, createSignal, For, onCleanup, onMount } from "solid-js"
import {
  createCliRenderer,
  CliRenderEvents,
  SyntaxStyle,
  TextAttributes,
  type InputRenderable,
  type MouseEvent,
  type PasteEvent,
  type ScrollBoxRenderable,
  type SelectRenderable,
  type TextareaRenderable,
} from "@opentui/core"
import { render, useKeyboard, useRenderer, useSelectionHandler, useTerminalDimensions } from "@opentui/solid"
import {
  displayModelName,
  FIREFLY_MODEL_ID,
  newId,
  ProviderId,
  VERSION,
  type Config,
  type Event,
  type Message,
  type Mode,
  type ModelInfo,
  type Part,
  type PermissionDecision,
  type PermissionRequest,
  type Session,
  type ToolCall,
} from "@lavocode/schema"
import { LavocodeClient } from "@lavocode/client"
import { activeFrame, defaultThemeName, getTheme, themeNames, toolFrame, type Theme } from "@lavocode/theme"
import { createFrameClock } from "./animation.js"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  createTuiClipboard,
  normalizeClipboardText,
  normalizePasteBytes,
  readClipboardText,
  writeClipboardText,
  type ClipboardService,
} from "./clipboard.js"

let currentThemeValue: Theme = getTheme(defaultThemeName)
const [themeVersion, setThemeVersion] = createSignal(0)
export const [currentThemeName, setCurrentThemeName] = createSignal(defaultThemeName)
export const setActiveTheme = (name: string) => {
  const next = getTheme(name)
  currentThemeValue = next
  setCurrentThemeName(themeNames.includes(name) ? name : defaultThemeName)
  setThemeVersion((value) => value + 1)
}
const theme: Theme = new Proxy({} as Theme, {
  get(_, prop) {
    themeVersion()
    return currentThemeValue[prop as keyof Theme]
  },
})

export type BlockStatus = "running" | "streaming" | "done" | "error"
export type AgentPhase = "thinking" | "thought" | "explore" | "action"

export type Block = {
  id: string
  kind: "user" | "assistant" | "tool" | "system" | "reasoning"
  text: string
  title?: string
  status?: BlockStatus
  modelId?: string
  agentId?: string
  startedAt?: number
  finishedAt?: number
  inputTokens?: number
  outputTokens?: number
  detail?: string
  callId?: string
  tone?: "error" | "info"
  phase?: AgentPhase
  step?: number
}

export type Option = {
  label: string
  value: string
  hint?: string
  description?: string
  section?: string
  disabled?: boolean
}

export type Overlay =
  | { kind: "commands" }
  | { kind: "models" }
  | { kind: "connect"; initial?: string }
  | { kind: "resume" }
  | { kind: "agents" }
  | { kind: "themes"; initial: string }
  | { kind: "text"; title: string; text: string }
  | { kind: "permission"; request: PermissionRequest }
  | { kind: "input"; title: string; value: string; hint: string; action: "rename" | "connect"; targetId?: string }
  | { kind: "confirm"; title: string; message: string; action: "delete" }

type AgentOption = {
  id: string
  name: string
  description: string
  mode: "primary" | "subagent"
}

export type TuiClient = {
  events(signal?: AbortSignal, after?: number): AsyncGenerator<Event>
  answerPermission(id: string, input: { decision: PermissionDecision; remember?: boolean }): Promise<{ ok: boolean }>
  interrupt(id: string): Promise<{ ok: boolean }>
  models(): Promise<ModelInfo[]>
  connect(input: Parameters<LavocodeClient["connect"]>[0]): Promise<Config>
  prompt(id: string, input: Parameters<LavocodeClient["prompt"]>[1]): Promise<Session>
  setMode(id: string, input: Parameters<LavocodeClient["setMode"]>[1]): Promise<Session>
  setModel(id: string, input: Parameters<LavocodeClient["setModel"]>[1]): Promise<Session>
  clearSession(id: string): Promise<{ ok: boolean }>
  compactSession(id: string): Promise<Awaited<ReturnType<LavocodeClient["compactSession"]>>>
  exportSession(id: string): Promise<{ markdown: string }>
  permissions(input?: Parameters<LavocodeClient["permissions"]>[0]): Promise<{ text: string }>
  files(input: Parameters<LavocodeClient["files"]>[0]): Promise<string[]>
  getSession(id: string): Promise<DetailLike>
  listSessions(options?: { projectPath?: string; all?: boolean }): Promise<Session[]>
  createSession(input: Parameters<LavocodeClient["createSession"]>[0]): Promise<Session>
  renameSession(id: string, input: { title: string }): Promise<Session>
  deleteSession(id: string): Promise<{ ok: boolean }>
  agents(): Promise<AgentOption[]>
  shell(input: { path: string; command: string; sessionId?: string }): Promise<{ ok: boolean; output: string }>
  getConfig(): Promise<Config>
  putConfig(config: Config): Promise<Config>
  context(path: string): Promise<{ text: string }>
}

export type AppInitialState = {
  blocks?: Block[]
  status?: string
  mode?: Mode
  agentId?: string
  modelId?: string
  busy?: boolean
  compacting?: boolean
  frameTick?: number
  overlay?: Overlay
  options?: Option[]
  contextText?: string
  mentions?: string[]
  mentionIndex?: number
  sessions?: Session[]
  openSessionIds?: string[]
  themeName?: string
  draft?: boolean
}

export function nextInterruptEscAction(state: {
  busy: boolean
  isDraft: boolean
  armed: boolean
}): "none" | "arm" | "interrupt" {
  if (!state.busy || state.isDraft) return "none"
  if (state.armed) return "interrupt"
  return "arm"
}

export type AppProps = {
  client: TuiClient
  session: Session
  projectPath: string
  initial?: AppInitialState
  clipboard?: ClipboardService
}

export type TuiOptions = {
  client: LavocodeClient
  projectPath: string
  sessionId?: string
}

type DetailLike = {
  session: Session
  messages: Message[]
  parts: Part[]
  toolCalls: ToolCall[]
}

// OpenTUI's Solid renderer inserts an orphan "" text node for falsy <Show>.
function one<T>(value: T | undefined): T[] {
  return value ? [value] : []
}

function textLines(text: string): string[] {
  return text.replaceAll("\r\n", "\n").split("\n")
}

function shortId(id: string): string {
  return id.length > 18 ? `${id.slice(0, 14)}…` : id
}

function truncate(text: string, max: number): string {
  const flat = text.replaceAll("\n", " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function truncateLeft(text: string, max: number): string {
  const flat = text.replaceAll("\n", " ").trim()
  return flat.length > max ? `…${flat.slice(-(max - 1))}` : flat
}

function statusMark(status: BlockStatus | undefined): string {
  if (status === "running" || status === "streaming") return "•"
  if (status === "error") return "✗"
  return "✓"
}

function runMark(status: BlockStatus | undefined, animated: string): string {
  return status === "running" || status === "streaming" ? animated : statusMark(status)
}

function safeArgs(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function toolPath(args: Record<string, unknown>): string | undefined {
  const value = args.path ?? args.filePath ?? args.file_path
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function bashCommand(args: Record<string, unknown>, raw: string): string {
  const value = args.command
  if (typeof value === "string" && value.trim()) return value.trim()
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "{" || trimmed === "{}") return "(command unavailable)"
  // Partial JSON from a stream can start with {"command":"...
  const match = trimmed.match(/"command"\s*:\s*"((?:\\.|[^"\\])*)/)
  if (match?.[1]) {
    try {
      return JSON.parse(`"${match[1]}"`) as string
    } catch {
      return match[1]
    }
  }
  return truncate(trimmed, 120)
}

function previewLines(text: string, maxLines = 16): { lines: string[]; more: number } {
  const lines = text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n")
  const shown = lines.slice(0, maxLines)
  return { lines: shown, more: Math.max(0, lines.length - shown.length) }
}

function diffPreview(detail: string, maxLines = 18): string[] {
  const lines = detail.replaceAll("\r\n", "\n").split("\n")
  const start = lines.findIndex((line) => line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++"))
  const source = start >= 0 ? lines.slice(start) : lines
  return source.filter((line) => line.length > 0).slice(0, maxLines)
}

function bashPreview(detail: string, maxLines = 8): string[] {
  const lines = detail
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/g, ""))
    .filter((line, index, all) => !(line === "" && (index === 0 || index === all.length - 1)))
  if (lines.length <= maxLines) return lines
  const head = lines.slice(0, 4)
  const tail = lines.slice(-3)
  return [...head, `… (${lines.length - head.length - tail.length} more lines) …`, ...tail]
}

function compactionReasonLabel(reason: string): string {
  if (reason === "manual /compact") return "Requested with /compact"
  if (reason === "conversation reached the context compaction threshold") return "Context window threshold reached"
  if (reason === "context usage reached the compaction threshold") return "Context usage threshold reached"
  if (reason === "prompt is large enough to overflow the context window") return "Large prompt"
  return reason
}

function labelMode(mode: Mode): string {
  return mode === "build" ? "Build" : "Plan"
}

function blockColor(block: Block): string {
  if (block.status === "error" || block.tone === "error") return theme.error
  if (block.status === "running" || block.status === "streaming") return theme.accent
  return theme.success
}

function phaseTitle(block: Block): string {
  if (block.title) return block.title
  if (block.phase === "thinking") return "Thinking"
  if (block.phase === "explore") return "Explore"
  if (block.phase === "action") return "Action"
  return "Thought"
}

function phaseColor(phase: AgentPhase | undefined): string {
  if (phase === "thinking") return theme.phaseThinking
  if (phase === "explore") return theme.phaseExplore
  if (phase === "action") return theme.phaseAction
  return theme.phaseThought
}

function phaseForTool(title: string): AgentPhase {
  const value = title.toLowerCase()
  if (/(read|grep|glob|list|search|task|explore|find)/.test(value)) return "explore"
  if (/(write|edit|patch|bash|shell|apply)/.test(value)) return "action"
  return "explore"
}

type StyledSpan = { text: string; color: string }
type RichSegment = { type: "text"; text: string } | { type: "code"; language: string; code: string }

const CODE_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
])

const CODE_TOKEN =
  /(\/\/[^\n]*|#[^\n]*|--[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_][a-zA-Z0-9_]*(?=\s*\()|\b[a-zA-Z_][a-zA-Z0-9_]*\b)/g

function highlightLine(line: string): StyledSpan[] {
  const spans: StyledSpan[] = []
  let cursor = 0
  CODE_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CODE_TOKEN.exec(line))) {
    if (match.index > cursor) spans.push({ text: line.slice(cursor, match.index), color: theme.text })
    const value = match[0]
    let color: string = theme.text
    if (value.startsWith("//") || value.startsWith("#") || value.startsWith("--")) color = theme.syntaxComment
    else if (/^["'`]/.test(value)) color = theme.syntaxString
    else if (/^\d/.test(value)) color = theme.syntaxNumber
    else if (CODE_KEYWORDS.has(value)) color = theme.syntaxKeyword
    else if (/^[A-Z]/.test(value)) color = theme.syntaxType
    else if (/^\s*\(/.test(line.slice(match.index + value.length, match.index + value.length + 4)))
      color = theme.syntaxFunction
    spans.push({ text: value, color })
    cursor = match.index + value.length
  }
  if (cursor < line.length) spans.push({ text: line.slice(cursor), color: theme.text })
  return spans.length > 0 ? spans : [{ text: "", color: theme.text }]
}

function inlineSpans(line: string, color: string): StyledSpan[] {
  const spans: StyledSpan[] = []
  let cursor = 0
  while (true) {
    const start = line.indexOf("`", cursor)
    if (start < 0) {
      if (cursor < line.length) spans.push({ text: line.slice(cursor), color })
      break
    }
    const end = line.indexOf("`", start + 1)
    if (end < 0) {
      if (cursor < line.length) spans.push({ text: line.slice(cursor), color })
      break
    }
    if (start > cursor) spans.push({ text: line.slice(cursor, start), color })
    spans.push({ text: line.slice(start + 1, end), color: theme.syntaxString })
    cursor = end + 1
  }
  return spans.length > 0 ? spans : [{ text: "", color }]
}

function parseRichText(text: string): RichSegment[] {
  const segments: RichSegment[] = []
  let cursor = 0
  while (true) {
    const start = text.indexOf("```", cursor)
    if (start < 0) break
    const headerEnd = text.indexOf("\n", start)
    if (headerEnd < 0) break
    if (start > cursor) segments.push({ type: "text", text: text.slice(cursor, start) })
    const language = text
      .slice(start + 3, headerEnd)
      .trim()
      .replace(/^\./, "")
    const end = text.indexOf("```", headerEnd + 1)
    const code = (end >= 0 ? text.slice(headerEnd + 1, end) : text.slice(headerEnd + 1)).replace(/\n$/, "")
    segments.push({ type: "code", language: language || "text", code })
    cursor = end >= 0 ? end + 3 : text.length
  }
  if (cursor < text.length) segments.push({ type: "text", text: text.slice(cursor) })
  return segments.length > 0 ? segments : [{ type: "text", text: "" }]
}

type MarkdownLine =
  | { kind: "blank" }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; marker: string; text: string }
  | { kind: "quote"; text: string }
  | { kind: "rule" }
  | { kind: "text"; text: string }

function parseMarkdownLine(line: string): MarkdownLine {
  if (!line.trim()) return { kind: "blank" }
  const heading = /^(#{1,6})\s+(.*)$/.exec(line)
  if (heading) return { kind: "heading", level: heading[1]!.length, text: heading[2] ?? "" }
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) return { kind: "rule" }
  const list = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line)
  if (list) return { kind: "list", marker: list[2] ?? "-", text: list[3] ?? "" }
  const quote = /^>\s?(.*)$/.exec(line)
  if (quote) return { kind: "quote", text: quote[1] ?? "" }
  return { kind: "text", text: line }
}

function MarkdownTextLine(props: { line: MarkdownLine; color?: string }) {
  const base = () => props.color ?? theme.text
  const line = props.line
  if (line.kind === "blank") return <box height={1} />
  if (line.kind === "rule") {
    return (
      <box height={1} flexDirection="row">
        <text fg={theme.divider}>{"─".repeat(24)}</text>
      </box>
    )
  }
  if (line.kind === "heading") {
    const fg = line.level <= 2 ? theme.greeting : theme.accent
    const prefix = `${"#".repeat(line.level)} `
    return (
      <text wrapMode="word">
        <span style={{ fg, attributes: TextAttributes.BOLD }}>{prefix}</span>
        <For each={inlineSpans(line.text, fg)}>
          {(span) => <span style={{ fg: span.color, attributes: TextAttributes.BOLD }}>{span.text}</span>}
        </For>
      </text>
    )
  }
  if (line.kind === "list") {
    return (
      <box flexDirection="row" gap={1}>
        <text fg={theme.accent}>{line.marker}</text>
        <text fg={base()} wrapMode="word">
          <For each={inlineSpans(line.text, base())}>
            {(span) => <span style={{ fg: span.color }}>{span.text}</span>}
          </For>
        </text>
      </box>
    )
  }
  if (line.kind === "quote") {
    return (
      <box flexDirection="row" gap={1}>
        <text fg={theme.borderStrong}>│</text>
        <text fg={theme.textMuted} wrapMode="word">
          <For each={inlineSpans(line.text, theme.textMuted)}>
            {(span) => <span style={{ fg: span.color }}>{span.text}</span>}
          </For>
        </text>
      </box>
    )
  }
  return (
    <text fg={base()} wrapMode="word">
      <For each={inlineSpans(line.text, base())}>{(span) => <span style={{ fg: span.color }}>{span.text}</span>}</For>
    </text>
  )
}

function CodeCard(props: { language: string; code: string }) {
  const lines = () => textLines(props.code).slice(0, 120)
  const label = () => (props.language?.trim() && props.language !== "code" ? props.language.trim() : "code")
  return (
    <box
      flexDirection="column"
      gap={0}
      backgroundColor={theme.codeBackground}
      border
      borderColor={theme.codeBorder}
      paddingLeft={1}
      paddingRight={1}
      marginTop={0}
      marginBottom={0}
    >
      <box height={1} flexDirection="row" justifyContent="space-between" alignItems="center">
        <box flexDirection="row" gap={1}>
          <text fg={theme.accent} attributes={TextAttributes.BOLD}>
            {label()}
          </text>
          <text fg={theme.codeGutter}>snippet</text>
        </box>
        <text fg={theme.codeGutter}>{`${lines().length} line${lines().length === 1 ? "" : "s"}`}</text>
      </box>
      <For each={lines()}>
        {(line, index) => (
          <box flexDirection="row" gap={1}>
            <text fg={theme.codeGutter}>{String(index() + 1).padStart(2, " ")}</text>
            <text>
              <For each={highlightLine(line)}>{(span) => <span style={{ fg: span.color }}>{span.text}</span>}</For>
            </text>
          </box>
        )}
      </For>
    </box>
  )
}

function RichText(props: { text: string; color?: string }) {
  const segments = createMemo(() => parseRichText(props.text))
  return (
    <box flexDirection="column" gap={0}>
      <For each={segments()}>
        {(segment) =>
          segment.type === "code" ? (
            <CodeCard language={segment.language} code={segment.code} />
          ) : (
            <For each={textLines(segment.text)}>
              {(line) => <MarkdownTextLine line={parseMarkdownLine(line)} color={props.color} />}
            </For>
          )
        }
      </For>
    </box>
  )
}

function compactCount(value: number): string {
  if (value < 1000) return String(value)
  return `${(value / 1000).toFixed(1)}K`
}

function estimateTokens(text: string): number {
  return Math.max(0, Math.round(text.length / 4))
}

function throughput(block: Block): string | undefined {
  if (block.outputTokens === undefined || !block.startedAt || !block.finishedAt) return undefined
  const seconds = (block.finishedAt - block.startedAt) / 1000
  if (seconds <= 0) return undefined
  return `${(block.outputTokens / seconds).toFixed(1)} tok/s`
}

const WORDMARK = ["╦  ╔═╗╦  ╦╔═╗╔═╗╔═╗╔╦╗╔═╗", "║  ╠═╣╚╗╔╝║ ║║  ║ ║ ║║║╣ ", "╩═╝╩ ╩ ╚╝ ╚═╝╚═╝╚═╝═╩╝╚═╝"]
const WORDMARK_COMPACT = ["L A V O C O D E"]

function projectName(path: string): string {
  const parts = path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function gitBranch(path: string): string | undefined {
  try {
    const head = readFileSync(join(path, ".git", "HEAD"), "utf8").trim()
    const match = /^ref: refs\/heads\/(.+)$/.exec(head)
    if (match?.[1]) return match[1]
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7)
  } catch {
    // not a git repo
  }
  return undefined
}

function formatSessionDate(session: Session): string {
  const date = new Date(session.createdAt)
  if (Number.isNaN(date.getTime())) return "new session"
  return date.toISOString().replace("T", " ").slice(0, 19)
}

function blocksToMarkdown(blocks: Block[]): string {
  return blocks
    .map((block) => {
      const title = block.title ?? block.kind
      if (block.kind === "user") return `## ${title}\n\n${block.text}`
      if (block.kind === "assistant") return `## ${title}\n\n${block.text}`
      if (block.kind === "tool") return `## ${title}\n\n\`\`\`\n${block.text}\n\`\`\``
      return `## ${title}\n\n${block.text}`
    })
    .join("\n\n")
}

function blocksFromDetail(detail: DetailLike): Block[] {
  const blocks: Block[] = []
  const messages = [...detail.messages].sort((left, right) => left.createdAt - right.createdAt)
  const byToolCall = new Map<string, Block>()

  for (const message of messages) {
    const parts = detail.parts
      .filter((part) => part.messageId === message.id)
      .sort((left, right) => left.createdAt - right.createdAt)
    if (parts.length === 0) continue

    if (message.role === "user") {
      const text = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (text) blocks.push({ id: newId("blk"), kind: "user", title: "You", text })
      continue
    }

    if (message.role === "assistant") {
      const textParts = parts.filter((part) => part.type === "text")
      const text = textParts
        .map((part) => part.text)
        .join("\n")
        .trim()
      const metadata = textParts[0]?.metadata ?? {}
      const reasoning = parts
        .filter((part) => part.type === "reasoning")
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (reasoning) {
        blocks.push({
          id: newId("blk"),
          kind: "reasoning",
          phase: "thought",
          title: "Thought",
          step: 1,
          text: reasoning,
          status: "done",
          startedAt: parts[0]?.createdAt,
          finishedAt: parts.at(-1)?.createdAt,
        })
      }
      blocks.push({
        id: newId("blk"),
        kind: "assistant",
        title: "Lavocode",
        text,
        status: "done",
        modelId: detail.session.modelId,
        agentId: detail.session.agentId,
        startedAt: textParts[0]?.createdAt,
        finishedAt: textParts.at(-1)?.createdAt,
        inputTokens: typeof metadata.inputTokens === "number" ? metadata.inputTokens : undefined,
        outputTokens: typeof metadata.outputTokens === "number" ? metadata.outputTokens : undefined,
      })
      for (const part of parts.filter((item) => item.type === "tool_call")) {
        const call = detail.toolCalls.find((item) => item.id === part.toolCallId)
        const status: BlockStatus = call?.status === "error" ? "error" : "done"
        const block: Block = {
          id: newId("blk"),
          kind: "tool",
          title: String(part.metadata.name ?? "tool"),
          text: part.text || "{}",
          status,
          callId: part.toolCallId ?? undefined,
          phase: phaseForTool(String(part.metadata.name ?? "tool")),
        }
        byToolCall.set(part.toolCallId ?? "", block)
        blocks.push(block)
      }
      continue
    }

    for (const part of parts.filter((item) => item.type === "tool_result")) {
      const block = byToolCall.get(part.toolCallId ?? "")
      if (block) block.detail = part.text
    }
  }
  return blocks
}

const COMMANDS: Option[] = [
  {
    label: "Switch session",
    value: "/resume",
    hint: "ctrl+x l",
    description: "Open and manage sessions",
    section: "Suggested",
  },
  { label: "New session", value: "/new", hint: "ctrl+x n", description: "Start a fresh session", section: "Suggested" },
  {
    label: "Rename session",
    value: "/rename",
    hint: "ctrl+x r",
    description: "Rename the current session",
    section: "Suggested",
  },
  {
    label: "Switch model",
    value: "/models",
    hint: "ctrl+x m",
    description: "Choose a model for this session",
    section: "Suggested",
  },
  { label: "Switch theme", value: "/themes", hint: "", description: "Preview and apply a theme", section: "Suggested" },
  {
    label: "Connect provider",
    value: "/connect",
    hint: "",
    description: "Add provider credentials or endpoint",
    section: "Providers",
  },
  { label: "Open settings", value: "/config", hint: "", description: "View current configuration", section: "System" },
  {
    label: "Clear prompt",
    value: "/clear-prompt",
    hint: "ctrl+u",
    description: "Clear the current prompt input",
    section: "Prompt",
  },
  {
    label: "Paste from clipboard",
    value: "/paste",
    hint: "ctrl+v",
    description: "Insert system clipboard text into the prompt",
    section: "Prompt",
  },
  {
    label: "Copy last message",
    value: "/copy",
    hint: "ctrl+x y",
    description: "Copy the latest assistant response to the clipboard",
    section: "Clipboard",
  },
  {
    label: "Copy selection",
    value: "/copy-selection",
    hint: "ctrl+x c",
    description: "Copy the current selection, prompt, or open text view",
    section: "Clipboard",
  },
  {
    label: "Shell command",
    value: "/shell",
    hint: "! in prompt",
    description: "Run a shell command",
    section: "Prompt",
  },
  {
    label: "Clear conversation",
    value: "/clear",
    hint: "",
    description: "Clear messages in this session",
    section: "Session",
  },
  {
    label: "Compact session",
    value: "/compact",
    hint: "",
    description: "Compact conversation history into a summary",
    section: "Session",
  },
  {
    label: "Export session",
    value: "/export",
    hint: "ctrl+x x",
    description: "Export session to markdown",
    section: "Session",
  },
  {
    label: "Delete session",
    value: "/delete",
    hint: "ctrl+x d",
    description: "Delete the current session",
    section: "Session",
  },
  {
    label: "Project context",
    value: "/context",
    hint: "",
    description: "Show project context and status",
    section: "Session",
  },
  {
    label: "Permissions",
    value: "/permissions",
    hint: "",
    description: "Review permission settings",
    section: "Session",
  },
  {
    label: "List agents",
    value: "/agents",
    hint: "ctrl+x a",
    description: "Switch or inspect agents",
    section: "Agents",
  },
  {
    label: "Toggle build / plan",
    value: "/mode",
    hint: "tab",
    description: "Toggle between build and plan mode",
    section: "Agents",
  },
  { label: "Help", value: "/help", hint: "", description: "Show commands and keybindings", section: "System" },
]

const HELP_TEXT = `Commands
  /help /models /connect /agents /new /resume
  /rename [title] /delete /clear /compact /export /context
  /permissions /config /themes /shell <cmd> /mode

Keybindings
  enter          Send prompt
  shift+enter    Insert newline
  ctrl+j         Insert newline
  tab            Toggle build / plan
  shift+tab      Cycle agents
  esc            Interrupt active run
  @              Mention file · @general <task>
  / or ctrl+p    Command palette
  ctrl+x m/a/n/l/r/x/b   Models · agents · new · sessions · rename · export · panel
  ctrl+x d               Permanently delete current session
  ctrl+d                 Delete selected session in /Switch session
  ctrl+x p/[ /]          Previous / next session
  ctrl+x c               Copy selection · prompt · open text view
  ctrl+x y               Copy last assistant message
  ctrl+v                 Paste from clipboard
  ctrl+u         Clear prompt
  ctrl+c         Exit`

const PROMPT_KEY_BINDINGS: Array<{ name: string; action: "submit" | "newline"; shift?: boolean }> = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "linefeed", action: "newline" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
]

export function App(props: AppProps) {
  if (props.initial?.themeName) setActiveTheme(props.initial.themeName)
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const clipboard = props.clipboard ?? createTuiClipboard(renderer)
  const [session, setSession] = createSignal(props.session)
  const sessionId = () => session().id
  const [isDraft, setIsDraft] = createSignal(props.initial?.draft ?? false)
  const [blocks, setBlocks] = createSignal<Block[]>(props.initial?.blocks ?? [])
  const [status, setStatus] = createSignal(props.initial?.status ?? "Ready")
  const [mode, setMode] = createSignal<Mode>(props.initial?.mode ?? props.session.mode)
  const [agentId, setAgentId] = createSignal(props.initial?.agentId ?? props.session.agentId)
  const [modelId, setModelId] = createSignal(props.initial?.modelId ?? props.session.modelId)
  const [busy, setBusy] = createSignal(props.initial?.busy ?? false)
  const [compacting, setCompacting] = createSignal(props.initial?.compacting ?? false)
  const [interrupting, setInterrupting] = createSignal(false)
  const [interruptArmed, setInterruptArmed] = createSignal(false)
  const [frameTick, setFrameTick] = createSignal(props.initial?.frameTick ?? 0)
  const frameClock = createFrameClock((tick) => setFrameTick(tick))
  const activeGlyph = () => activeFrame(frameTick())
  const toolGlyph = () => toolFrame(frameTick())
  createEffect(() => {
    if ((busy() && !interrupting()) || compacting()) frameClock.start()
    else frameClock.stop()
  })
  onCleanup(() => frameClock.stop())
  const [overlay, setOverlay] = createSignal<Overlay | undefined>(props.initial?.overlay)
  const [options, setOptions] = createSignal<Option[]>(props.initial?.options ?? [])
  const [overlayQuery, setOverlayQuery] = createSignal("")
  const [overlayIndex, setOverlayIndex] = createSignal(0)
  const [modelsCache, setModelsCache] = createSignal<ModelInfo[]>([])
  const [agentsCache, setAgentsCache] = createSignal<AgentOption[]>([])
  const [contextText, setContextText] = createSignal(props.initial?.contextText ?? "")
  const [mentions, setMentions] = createSignal<string[]>(props.initial?.mentions ?? [])
  const [mentionIndex, setMentionIndex] = createSignal(props.initial?.mentionIndex ?? 0)
  const [promptText, setPromptText] = createSignal("")
  const [promptHistory, setPromptHistory] = createSignal<string[]>([])
  const [historyIndex, setHistoryIndex] = createSignal(-1)
  const [leaderArmed, setLeaderArmed] = createSignal(false)
  const [sidebarVisible, setSidebarVisible] = createSignal(true)
  const [toast, setToast] = createSignal<{ message: string; tone: "success" | "error" | "info" } | undefined>()
  const [sessionScopeAll, setSessionScopeAll] = createSignal(false)
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = createSignal<string | undefined>()
  const [sessionsCache, setSessionsCache] = createSignal<Session[]>(props.initial?.sessions ?? [])
  const [openSessionIds, setOpenSessionIds] = createSignal<string[]>(
    props.initial?.openSessionIds ??
      props.initial?.sessions?.map((item) => item.id) ??
      (props.initial?.draft ? [] : [props.session.id]),
  )

  let tabsInitialized = Boolean(props.initial?.openSessionIds ?? props.initial?.sessions)
  const clearPendingDelete = () => setPendingDeleteSessionId(undefined)
  let promptRef: TextareaRenderable | undefined
  let lastPasteAt = 0
  let overlayInputRef: InputRenderable | undefined
  let permissionRef: SelectRenderable | undefined
  let scrollRef: ScrollBoxRenderable | undefined
  let currentAssistantId: string | undefined
  let currentReasoningId: string | undefined
  let currentCompactionId: string | undefined
  let currentPhaseId: string | undefined
  let stepCount = 0
  let pendingAssistantDelta = ""
  let pendingReasoningDelta = ""
  let deltaTimer: ReturnType<typeof setTimeout> | undefined
  let leaderTimer: ReturnType<typeof setTimeout> | undefined
  let interruptArmTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let eventController: AbortController | undefined
  let draftModelSelection = 0
  let pasteChain: Promise<void> = Promise.resolve()
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let promptPasteParts: Array<{ text: string; source: { start: number; end: number; text: string } }> = []
  let promptPasteExtmarkToPart = new Map<number, number>()
  let promptPasteTypeId = 0
  let promptPasteStyleId = 0
  let promptPasteOwner: TextareaRenderable | undefined
  let promptSyntaxStyle: SyntaxStyle | undefined

  const wide = createMemo(() => dimensions().width >= 110)
  const showSidebar = createMemo(() => wide() && sidebarVisible())
  const visibleSessions = createMemo(() => {
    const current = session()
    const ids = [current.id, ...openSessionIds().filter((item) => item !== current.id)]
    const cached = sessionsCache()
    const limit = dimensions().width >= 130 ? 4 : dimensions().width >= 90 ? 2 : 1
    return ids
      .map((id) => (id === current.id ? current : cached.find((item) => item.id === id)))
      .filter((item): item is Session => item !== undefined)
      .slice(0, limit)
  })
  const toolTrail = createMemo(() =>
    blocks()
      .filter((block) => block.kind === "tool")
      .slice(-6),
  )
  const lastAssistant = createMemo(() => [...blocks()].reverse().find((block) => block.kind === "assistant"))
  const contextTokens = createMemo(() => {
    const fromModel = lastAssistant()?.inputTokens
    return typeof fromModel === "number" && fromModel > 0 ? fromModel : estimateTokens(contextText())
  })
  const contextPercent = createMemo(() => Math.min(100, Math.round((contextTokens() / 200000) * 100)))
  const fallbackModelName = (id: string) => {
    if (id === FIREFLY_MODEL_ID || id === "firefly" || id === "lavocode/firefly") return "Firefly Lavocode"
    const names: Record<string, string> = {
      "free:vireonix-auto": "Vireonix Auto (Free)",
      "free:flm-auto": "FLM Auto (Free)",
      "free:apiaifree": "Apiaifree (Free)",
    }
    if (names[id]) return names[id]
    const separator = id.indexOf(":")
    let model = separator === -1 ? id : id.slice(separator + 1)
    const free = model.endsWith(":free")
    if (free) model = model.slice(0, -":free".length)
    const label = model.split("/").at(-1) ?? model
    const readable = label.replace(/[-_]/g, " ").replace(/\b\w/g, (char) => char.toUpperCase())
    return `${readable}${free ? " (Free)" : ""}`
  }
  const modelName = (id: string) => {
    const found = modelsCache().find((model) => model.id === id)
    return found ? displayModelName(found) : fallbackModelName(id)
  }
  const permissionRequest = () => {
    const current = overlay()
    return current?.kind === "permission" ? current.request : undefined
  }
  const filteredOptions = createMemo(() => {
    const query = overlayQuery().trim().toLowerCase()
    const source = options()
    const matched = !query
      ? source
      : source.filter((option) =>
          `${option.label} ${option.hint ?? ""} ${option.value} ${option.section ?? ""} ${option.description ?? ""}`
            .toLowerCase()
            .includes(query),
        )
    return matched
  })
  const visibleOptionWindow = createMemo(() => {
    const all = filteredOptions()
    const maxVisible = overlay()?.kind === "commands" ? 8 : 12
    if (all.length <= maxVisible) return { items: all, start: 0 }
    const selected = Math.max(0, Math.min(overlayIndex(), all.length - 1))
    let start = Math.max(0, selected - Math.floor(maxVisible / 2))
    start = Math.min(start, Math.max(0, all.length - maxVisible))
    return { items: all.slice(start, start + maxVisible), start }
  })
  const optionSections = createMemo(() => {
    const sections: Array<{ name: string; options: Option[] }> = []
    for (const option of visibleOptionWindow().items) {
      const name = option.section ?? "Options"
      const existing = sections.find((section) => section.name === name)
      if (existing) existing.options.push(option)
      else sections.push({ name, options: [option] })
    }
    return sections
  })

  createEffect(() => {
    const current = overlay()
    if (current?.kind !== "themes") return
    overlayQuery()
    const opts = filteredOptions()
    if (opts.length === 0) return
    const idx = Math.min(overlayIndex(), opts.length - 1)
    if (idx !== overlayIndex()) {
      setOverlayIndex(idx)
      return
    }
    const option = opts[idx]
    if (option?.value) setActiveTheme(option.value)
  })
  const isWelcome = () => blocks().length === 0 && !busy()
  const cardWidth = createMemo(() => Math.max(40, Math.min(144, dimensions().width - 10)))
  const welcomeCardWidth = createMemo(() => Math.min(84, Math.max(46, dimensions().width - 8)))
  const welcomeCardLeft = createMemo(() => Math.max(1, Math.round((dimensions().width - welcomeCardWidth()) / 2) + 1))
  const promptHeight = createMemo(() => {
    const width = Math.max(30, (isWelcome() ? welcomeCardWidth() : cardWidth()) - 8)
    const lines = textLines(promptText()).reduce(
      (total, line) => total + Math.max(1, Math.ceil(line.length / width)),
      0,
    )
    const max = isWelcome() ? 4 : 8
    return Math.max(isWelcome() ? 1 : 2, Math.min(max, lines))
  })
  const branchName = createMemo(() => gitBranch(props.projectPath))
  const welcomeTopSpacer = createMemo(() => {
    const h = dimensions().height
    const compact = h < 28
    const base = compact ? 1 : Math.max(1, Math.floor(h / 2) - 9)
    return base
  })
  const composerPromptHeight = () => (isWelcome() ? 1 : promptHeight())
  const cardLeft = () => (isWelcome() ? welcomeCardLeft() : 2)
  const cardTop = createMemo(() =>
    isWelcome() ? welcomeTopSpacer() + 7 : Math.max(1, dimensions().height - (promptHeight() + 7)),
  )
  const overlayWidth = () => (isWelcome() ? welcomeCardWidth() : cardWidth())
  const overlayLeft = cardLeft
  const overlayTop = () => Math.max(1, Math.min(cardTop(), dimensions().height - overlayHeight() - 1))

  createEffect(() => {
    blocks()
    queueMicrotask(() => {
      try {
        scrollRef?.scrollTo(Infinity)
      } catch {
        // Scroll position is cosmetic.
      }
    })
  })

  createEffect(() => {
    overlayQuery()
    options()
    setOverlayIndex(0)
  })

  const focusPrompt = () => queueMicrotask(() => promptRef?.focus())
  const focusOverlayInput = () => queueMicrotask(() => overlayInputRef?.focus())

  const appendBlock = (block: Block) => setBlocks((current) => [...current, block].slice(-320))

  const updateBlock = (id: string, patch: Partial<Block>) =>
    setBlocks((current) => current.map((block) => (block.id === id ? { ...block, ...patch } : block)))

  const systemBlock = (text: string, tone: "error" | "info" = "info") =>
    appendBlock({
      id: newId("blk"),
      kind: "system",
      title: tone === "error" ? "Error" : "System",
      text,
      tone,
      status: tone === "error" ? "error" : "done",
    })

  const showToast = (message: string, tone: "success" | "error" | "info" = "info", durationMs = 2200) => {
    if (toastTimer) clearTimeout(toastTimer)
    setToast({ message, tone })
    toastTimer = setTimeout(() => {
      setToast((current) => (current?.message === message ? undefined : current))
      toastTimer = undefined
    }, durationMs)
  }

  const reportClipboardError = (action: "Copy" | "Paste", error: unknown) => {
    systemBlock(`${action} failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    showToast("Clipboard unavailable", "error")
  }

  const writeToClipboard = async (text: string, successMessage = "Copied to clipboard") => {
    if (!text) {
      showToast("Nothing to copy", "info")
      return
    }
    try {
      await writeClipboardText(clipboard, text)
      showToast(successMessage, "success")
    } catch (error) {
      reportClipboardError("Copy", error)
    }
  }

  const copyLastAssistant = () => {
    const block = lastAssistant()
    if (!block) {
      showToast("No assistant messages found", "info")
      return
    }
    if (!block.text) {
      showToast("No text content found in last assistant message", "info")
      return
    }
    void writeToClipboard(block.text, "Message copied to clipboard!")
  }

  const copyCurrentText = () => {
    const current = overlay()
    if (current?.kind === "text") {
      void writeToClipboard(current.text)
      return
    }
    const editorSelection = promptRef?.hasSelection() ? promptRef.getSelectedText() : ""
    if (editorSelection) {
      void writeToClipboard(editorSelection)
      return
    }
    const mouseSelection = renderer.getSelection()?.getSelectedText() ?? ""
    if (mouseSelection) {
      void writeToClipboard(mouseSelection)
      return
    }
    const prompt = promptRef?.plainText ?? ""
    if (prompt) {
      void writeToClipboard(prompt)
      return
    }
    showToast("Nothing to copy", "info")
  }

  const finishPhase = () => {
    if (!currentPhaseId) return
    updateBlock(currentPhaseId, { status: "done", finishedAt: Date.now() })
    currentPhaseId = undefined
  }

  const beginPhase = (phase: AgentPhase, text = "") => {
    const current = currentPhaseId ? blocks().find((block) => block.id === currentPhaseId) : undefined
    if (current?.phase === phase) return current.id
    finishPhase()
    stepCount += 1
    const id = newId("blk")
    appendBlock({
      id,
      kind: "reasoning",
      phase,
      step: stepCount,
      title:
        phase === "thinking" ? "Thinking" : phase === "explore" ? "Explore" : phase === "action" ? "Action" : "Thought",
      text,
      status: "running",
    })
    currentPhaseId = id
    return id
  }

  const appendPhase = (phase: AgentPhase, text: string) => {
    const id = beginPhase(phase)
    setBlocks((current) => current.map((block) => (block.id === id ? { ...block, text: block.text + text } : block)))
  }

  // Streaming chunks arrive per token. Re-rendering the whole transcript for each one
  // makes long answers sluggish, so batch them into one update per frame boundary.
  const flushDeltas = () => {
    if (deltaTimer) {
      clearTimeout(deltaTimer)
      deltaTimer = undefined
    }
    const reasoningText = pendingReasoningDelta
    const assistantText = pendingAssistantDelta
    pendingReasoningDelta = ""
    pendingAssistantDelta = ""
    if (reasoningText) appendPhase("thought", reasoningText)
    if (assistantText && currentAssistantId) {
      const id = currentAssistantId
      setBlocks((current) => {
        const last = current[current.length - 1]
        if (last && last.id === id) {
          const next = current.slice()
          next[next.length - 1] = { ...last, text: last.text + assistantText }
          return next
        }
        return current.map((block) => (block.id === id ? { ...block, text: block.text + assistantText } : block))
      })
    }
  }

  const queueDelta = (kind: "assistant" | "reasoning", text: string) => {
    if (!text) return
    if (kind === "reasoning") pendingReasoningDelta += text
    else pendingAssistantDelta += text
    if (deltaTimer) return
    deltaTimer = setTimeout(flushDeltas, 32)
  }

  const resetRunState = () => {
    if (deltaTimer) {
      clearTimeout(deltaTimer)
      deltaTimer = undefined
    }
    pendingAssistantDelta = ""
    pendingReasoningDelta = ""
    currentAssistantId = undefined
    currentReasoningId = undefined
    currentPhaseId = undefined
    stepCount = 0
    disarmInterrupt(false)
  }

  const refreshSessions = async () => {
    try {
      const sessions = await props.client.listSessions({ projectPath: props.projectPath })
      setSessionsCache(sessions)
      if (!tabsInitialized) {
        setOpenSessionIds((current) => [
          ...current,
          ...sessions.map((item) => item.id).filter((id) => !current.includes(id)),
        ])
        tabsInitialized = true
      }
    } catch {
      // The strip stays usable when a transient list request fails.
    }
  }

  const cacheSession = (next: Session) =>
    setSessionsCache((current) =>
      current.some((item) => item.id === next.id)
        ? current.map((item) => (item.id === next.id ? next : item))
        : [next, ...current],
    )

  const addOpenSession = (id: string) =>
    setOpenSessionIds((current) => (current.includes(id) ? current : [...current, id]))

  const switchToSession = async (id: string) => {
    if (!id || id === sessionId()) return
    try {
      const detail = await props.client.getSession(id)
      resetSessionView(detail.session, blocksFromDetail(detail))
      addOpenSession(id)
      setStatus(`Session: ${detail.session.title}`)
      focusPrompt()
    } catch (error) {
      systemBlock(`Unable to switch session: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const cycleSession = (delta: -1 | 1) => {
    const tabs = visibleSessions()
    const index = tabs.findIndex((item) => item.id === sessionId())
    if (tabs.length < 2 || index < 0) return
    const next = tabs[(index + delta + tabs.length) % tabs.length]
    if (next) void switchToSession(next.id)
  }

  const revertThemeOverlay = () => {
    const current = overlay()
    if (current?.kind === "themes" && !themeOverlayConfirmed) {
      setActiveTheme(current.initial)
    }
  }

  const closeOverlay = () => {
    revertThemeOverlay()
    setOverlay(undefined)
    setOptions([])
    setOverlayQuery("")
    setOverlayIndex(0)
    clearPendingDelete()
    focusPrompt()
  }

  const openTextOverlay = (title: string, text: string) => {
    revertThemeOverlay()
    setOverlay({ kind: "text", title, text })
    setOptions([])
    setOverlayQuery("")
    setOverlayIndex(0)
  }

  const openOverlay = (next: Overlay, nextOptions: Option[] = [], query = "") => {
    const current = overlay()
    if (current?.kind === "themes" && next.kind !== "themes" && !themeOverlayConfirmed) {
      setActiveTheme(current.initial)
    }
    setOverlay(next)
    setOptions(nextOptions)
    setOverlayQuery(query)
    setOverlayIndex(0)
    if (next.kind !== "resume") clearPendingDelete()
    if (
      next.kind === "input" ||
      next.kind === "connect" ||
      (next.kind !== "text" && next.kind !== "permission" && next.kind !== "confirm")
    ) {
      focusOverlayInput()
    }
  }

  const clearPromptPastedParts = () => {
    promptPasteParts = []
    promptPasteExtmarkToPart.clear()
  }

  const isDestroyedRenderable = (value: unknown) => {
    const any = value as
      | { isDestroyed?: boolean; destroyed?: boolean; editBuffer?: { isDestroyed?: boolean } }
      | undefined
    return Boolean(any?.isDestroyed || any?.destroyed || any?.editBuffer?.isDestroyed)
  }

  const ensurePromptSyntaxStyle = () => {
    if (!promptRef || isDestroyedRenderable(promptRef)) return
    const styles = {
      "extmark.paste": { fg: theme.inverseText, bg: theme.warning, bold: true },
    }
    try {
      if (!promptSyntaxStyle) {
        promptSyntaxStyle = SyntaxStyle.fromStyles(styles, renderer.nativeScene)
      } else {
        promptSyntaxStyle.registerStyle("extmark.paste", styles["extmark.paste"])
      }
      const id = promptSyntaxStyle.getStyleId("extmark.paste")
      if (id !== null) promptPasteStyleId = id
      if (promptRef && !isDestroyedRenderable(promptRef)) promptRef.syntaxStyle = promptSyntaxStyle
    } catch {
      // The prompt buffer can be torn down during overlay/theme transitions.
    }
  }

  const bindPromptRef = (element: TextareaRenderable | undefined) => {
    promptRef = element ?? undefined
    if (!promptRef) return
    ensurePromptSyntaxStyle()
    if (promptPasteOwner !== promptRef) {
      promptPasteOwner = promptRef
      try {
        promptPasteTypeId = promptRef.extmarks.registerType("prompt-part")
      } catch {
        promptPasteTypeId = 0
      }
      promptPasteExtmarkToPart.clear()
    }
  }

  const handlePromptMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !promptRef) return
    promptRef.focus()
    syncPromptPastedParts()
    const extmark = promptRef.extmarks.getAtOffset(promptRef.cursorOffset).find((item) => {
      const partIndex = promptPasteExtmarkToPart.get(item.id)
      return partIndex !== undefined && promptPasteParts[partIndex] !== undefined
    })
    if (!extmark || !expandPromptExtmark(extmark.id)) return
    event.preventDefault()
    event.stopPropagation()
  }

  createEffect(() => {
    themeVersion()
    ensurePromptSyntaxStyle()
  })
  onCleanup(() => {
    promptSyntaxStyle?.destroy()
    promptSyntaxStyle = undefined
  })

  const syncPromptPastedParts = () => {
    if (!promptRef || promptPasteExtmarkToPart.size === 0) return
    const nextParts: Array<{ text: string; source: { start: number; end: number; text: string } }> = []
    const nextMap = new Map<number, number>()
    for (const [extmarkId, partIndex] of promptPasteExtmarkToPart.entries()) {
      const extmark = promptRef.extmarks.get(extmarkId)
      const part = promptPasteParts[partIndex]
      if (!extmark || !part) continue
      const nextIndex = nextParts.length
      nextParts.push({
        text: part.text,
        source: { start: extmark.start, end: extmark.end, text: part.source.text },
      })
      nextMap.set(extmarkId, nextIndex)
    }
    promptPasteParts = nextParts
    promptPasteExtmarkToPart = nextMap
  }

  const expandPromptExtmark = (extmarkId: number): boolean => {
    if (!promptRef) return false
    syncPromptPastedParts()
    const extmark = promptRef.extmarks.get(extmarkId)
    const partIndex = promptPasteExtmarkToPart.get(extmarkId)
    if (!extmark || partIndex === undefined) return false
    const part = promptPasteParts[partIndex]
    if (!part) return false
    promptRef.extmarks.delete(extmarkId)
    promptRef.setSelection(extmark.start, extmark.end)
    promptRef.insertText(part.text)
    syncPromptPastedParts()
    lastPasteAt = Date.now()
    setPromptText(promptRef.plainText)
    setMentions([])
    return true
  }

  const expandPastedPromptText = (text: string) => {
    if (promptPasteParts.length === 0) return text
    syncPromptPastedParts()
    let cursor = 0
    let result = ""
    const ordered = [...promptPasteParts].sort((a, b) => a.source.start - b.source.start)
    for (const part of ordered) {
      const index = text.indexOf(part.source.text, cursor)
      if (index === -1) continue
      result += text.slice(cursor, index) + part.text
      cursor = index + part.source.text.length
    }
    return result + text.slice(cursor)
  }

  const pasteTarget = () => {
    const current = overlay()
    if (current?.kind === "text" || current?.kind === "permission" || current?.kind === "confirm") return undefined
    if (current) return overlayInputRef ? "overlay" : undefined
    return promptRef ? "prompt" : undefined
  }

  const pastePromptText = (text: string) => {
    if (!promptRef || !text) return false
    const normalized = normalizeClipboardText(text)
    if (!normalized) return false

    ensurePromptSyntaxStyle()

    const lineCount = (normalized.match(/\n/g)?.length ?? 0) + 1
    const shouldCollapse = lineCount >= 3 || normalized.length > 150

    if (shouldCollapse) {
      syncPromptPastedParts()
      const cursor = promptRef.cursorOffset
      const existing = promptRef.extmarks.getAllForTypeId(promptPasteTypeId).find((extmark) => {
        const partIndex = promptPasteExtmarkToPart.get(extmark.id)
        if (partIndex === undefined) return false
        const part = promptPasteParts[partIndex]
        return (extmark.end === cursor || extmark.end + 1 === cursor) && part?.text === normalized
      })
      if (existing && expandPromptExtmark(existing.id)) {
        lastPasteAt = Date.now()
        return true
      }

      const placeholder = `[Pasted ~${lineCount} lines]`
      const start = promptRef.cursorOffset
      const end = start + placeholder.length
      promptRef.insertText(placeholder + " ")
      if (promptPasteTypeId !== 0 && promptPasteStyleId !== 0) {
        const extmarkId = promptRef.extmarks.create({
          start,
          end,
          virtual: true,
          styleId: promptPasteStyleId,
          typeId: promptPasteTypeId,
        })
        const partIndex = promptPasteParts.length
        promptPasteParts.push({ text: normalized, source: { start, end, text: placeholder } })
        promptPasteExtmarkToPart.set(extmarkId, partIndex)
      }
    } else {
      promptRef.insertText(normalized)
    }

    lastPasteAt = Date.now()
    const value = promptRef.plainText
    setPromptText(value)
    setMentions([])
    if (status() === "Error" && value.length > 0) setStatus("Ready")
    return true
  }

  const insertPasteText = (text: string, target = pasteTarget()) => {
    if (!text || !target) return false
    if (target === "overlay" && overlayInputRef) {
      const normalized = normalizeClipboardText(text)
      if (!normalized) return false
      overlayInputRef.insertText(normalized)
      setOverlayQuery(overlayInputRef.plainText)
      return true
    }
    if (target === "prompt") return pastePromptText(text)
    return false
  }

  const pasteFromClipboard = (target = pasteTarget()) => {
    if (!target) return
    const snapshot = {
      sessionId: sessionId(),
      overlay: overlay()?.kind,
      prompt: promptRef?.plainText,
      input: overlayInputRef?.plainText,
    }
    const queued = pasteChain
      .then(async () => {
        const text = await readClipboardText(clipboard)
        if (!text) return
        if (snapshot.sessionId !== sessionId()) return
        if (snapshot.overlay !== overlay()?.kind) return
        if (target === "prompt" && snapshot.prompt !== promptRef?.plainText) return
        if (target === "overlay" && snapshot.input !== overlayInputRef?.plainText) return
        insertPasteText(text, target)
      })
      .catch((error) => {
        reportClipboardError("Paste", error)
      })
    pasteChain = queued
    return queued
  }

  const handlePasteEvent = (event: PasteEvent, target = pasteTarget()) => {
    if (event.bytes.byteLength === 0) {
      event.preventDefault()
      void pasteFromClipboard(target)
      return
    }
    const text = normalizePasteBytes(event.bytes)
    if (!text) {
      event.preventDefault()
      return
    }
    event.preventDefault()
    insertPasteText(text, target)
  }

  const finishRun = (finalStatus: "idle" | "error" | "interrupted" = "idle") => {
    flushDeltas()
    const assistantId =
      currentAssistantId ??
      (finalStatus === "error"
        ? [...blocks()].reverse().find((block) => block.kind === "assistant" && block.status !== "error")?.id
        : undefined)
    if (assistantId) {
      updateBlock(assistantId, {
        status: finalStatus === "error" ? "error" : "done",
        finishedAt: Date.now(),
      })
      currentAssistantId = undefined
    }
    if (currentReasoningId) {
      updateBlock(currentReasoningId, { status: finalStatus === "error" ? "error" : "done", finishedAt: Date.now() })
      currentReasoningId = undefined
    }
    finishPhase()
    setInterrupting(false)
    disarmInterrupt(false)
    setBusy(false)
    setStatus(finalStatus === "error" ? "Error" : finalStatus === "interrupted" ? "Interrupted" : "Ready")
    focusPrompt()
  }

  const answerPermission = async (decision: PermissionDecision, remember = false) => {
    const request = permissionRequest()
    if (!request) return
    closeOverlay()
    try {
      await props.client.answerPermission(request.id, { decision, remember })
    } catch (error) {
      systemBlock(`Permission answer failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const resetSessionView = (next: Session, nextBlocks: Block[] = []) => {
    setSession(next)
    setIsDraft(false)
    setMode(next.mode)
    setAgentId(next.agentId)
    setModelId(next.modelId)
    setBlocks(nextBlocks)
    setStatus("Ready")
    setInterrupting(false)
    disarmInterrupt(false)
    setBusy(false)
    setPromptText("")
    clearPromptPastedParts()
    promptRef?.setText("")
    setHistoryIndex(-1)
    resetRunState()
    void refreshSessions()
    focusPrompt()
  }

  const refreshMentions = async (value = promptRef?.plainText ?? "") => {
    const at = value.lastIndexOf("@")
    if (at < 0) {
      setMentions([])
      return
    }
    const query = value.slice(at + 1)
    if (query.includes(" ") || query.toLowerCase().startsWith("general")) {
      setMentions([])
      return
    }
    try {
      const files = await props.client.files({ path: props.projectPath, query })
      setMentions(files.slice(0, 8))
      setMentionIndex(0)
    } catch {
      setMentions([])
    }
  }

  const insertMention = () => {
    const selected = mentions()[mentionIndex()] ?? mentions()[0]
    if (!selected || !promptRef) return false
    const value = promptRef.plainText
    const at = value.lastIndexOf("@")
    promptRef.setText(at < 0 ? `${value}@${selected} ` : `${value.slice(0, at)}@${selected} `)
    clearPromptPastedParts()
    setPromptText(promptRef.plainText)
    setMentions([])
    promptRef.focus()
    return true
  }

  const openCommands = (query = "") => {
    if (mentions().length > 0) setMentions([])
    openOverlay({ kind: "commands" }, COMMANDS, query)
  }

  const openModels = async () => {
    openOverlay({ kind: "models" }, [{ label: "Loading models…", value: "", section: "Models" }])
    try {
      const models = (await props.client.models()).filter((model) => model.status === "ready")
      setModelsCache(models)
      if (overlay()?.kind !== "models") return
      if (models.length === 0) {
        setOptions([
          { label: "No available models", value: "", section: "Models" },
          { label: "Connect a provider", value: "/connect", section: "Models" },
          { label: "Or start Ollama locally", value: "/connect ollama http://127.0.0.1:11434", section: "Models" },
        ])
        return
      }
      const options = models.map((model) => {
        const ready = model.status === "ready"
        const status = ready ? "ready" : (model.status ?? "unknown")
        return {
          label: displayModelName(model),
          value: model.id,
          hint: model.official ? `official cloud · ${status}` : `${model.provider} · ${status} · ${model.costTier}`,
          description: model.statusMessage,
          section: `${model.official ? "Lavocode" : model.provider} · ${status}`,
          disabled: !ready,
        }
      })
      if (!options.some((option) => option.value === FIREFLY_MODEL_ID)) {
        options.unshift({
          label: "Firefly Lavocode",
          value: FIREFLY_MODEL_ID,
          hint: "official · not configured",
          description:
            "Set LAVOCODE_FIREFLY_URL or /connect lavocode <url>; docs/firefly.md. Vireonix/FLM/Apiaifree (Free) + Plan mode work.",
          section: "Lavocode · unconfigured",
          disabled: true,
        })
      }
      setOptions(options)
    } catch (error) {
      closeOverlay()
      systemBlock(`Unable to list models: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const selectModel = async (modelIdValue: string) => {
    if (!modelIdValue) return
    closeOverlay()
    if (isDraft()) {
      const selection = ++draftModelSelection
      setModelId(modelIdValue)
      setSession({ ...session(), modelId: modelIdValue })
      setStatus(`Model: ${modelName(modelIdValue)}`)
      void props.client
        .getConfig()
        .then(async (config) => {
          if (selection === draftModelSelection) await props.client.putConfig({ ...config, defaultModel: modelIdValue })
        })
        .catch((error) => {
          if (selection !== draftModelSelection) return
          systemBlock(`Default model update failed: ${error instanceof Error ? error.message : String(error)}`, "error")
        })
      return
    }
    try {
      const updated = await props.client.setModel(sessionId(), { modelId: modelIdValue })
      setSession(updated)
      setModelId(updated.modelId)
      setStatus(`Model: ${modelName(modelIdValue)}`)
    } catch (error) {
      systemBlock(`Model switch failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  let themeOverlayConfirmed = false

  const openThemes = () => {
    const initial = currentThemeName()
    themeOverlayConfirmed = false
    const opts = themeNames.map((name) => ({
      label: name,
      value: name,
      hint: name === initial ? "current" : name === defaultThemeName ? "default" : undefined,
      section: "Themes",
    }))
    openOverlay({ kind: "themes", initial }, opts)
    const index = opts.findIndex((option) => option.value === initial)
    if (index >= 0) setOverlayIndex(index)
  }

  const confirmThemeSelection = async () => {
    const current = overlay()
    if (current?.kind !== "themes") return
    const option = filteredOptions()[overlayIndex()]
    const selected = option?.value ?? current.initial
    themeOverlayConfirmed = true
    setActiveTheme(selected)
    closeOverlay()
    try {
      const config = await props.client.getConfig()
      if (config.theme !== selected) {
        await props.client.putConfig({ ...config, theme: selected })
      }
      setStatus(`Theme: ${selected}`)
    } catch (error) {
      systemBlock(
        `Theme saved locally but config update failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      )
    }
  }

  const openAgents = async () => {
    openOverlay({ kind: "agents" }, [{ label: "Loading agents…", value: "", section: "Agents" }])
    try {
      const agents = await props.client.agents()
      setAgentsCache(agents)
      if (overlay()?.kind !== "agents") return
      setOptions(
        agents.map((agent) => ({
          label: agent.name,
          value: agent.id,
          hint: agent.description,
          section: agent.mode === "primary" ? "Primary" : "Subagent",
        })),
      )
    } catch (error) {
      closeOverlay()
      systemBlock(`Unable to list agents: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const selectAgent = async (id: string) => {
    if (!id) return
    closeOverlay()
    if (id === "build" || id === "plan") {
      if (mode() !== id) await setModeTo(id)
    }
    setAgentId(id)
    setStatus(`Agent: ${id}`)
  }

  const cycleAgent = () => {
    const cycle = agentsCache().length > 0 ? agentsCache().map((agent) => agent.id) : ["build", "plan", "general"]
    const index = cycle.indexOf(agentId())
    const next = cycle[(index + 1 + cycle.length) % cycle.length] ?? "build"
    void selectAgent(next)
  }

  const openResume = async (all = sessionScopeAll(), selectIndex?: number) => {
    setSessionScopeAll(all)
    clearPendingDelete()
    openOverlay({ kind: "resume" }, [{ label: "Loading sessions…", value: "", section: "Sessions" }])
    try {
      const sessions = await props.client.listSessions(all ? { all: true } : { projectPath: props.projectPath })
      if (!all) setSessionsCache(sessions)
      if (overlay()?.kind !== "resume") return
      if (sessions.length === 0) {
        setOptions([{ label: "No sessions found", value: "", section: "Sessions" }])
        return
      }
      const today = new Date().toDateString()
      setOptions(
        sessions.map((item) => {
          const date = new Date(item.updatedAt ?? item.createdAt ?? 0).toDateString()
          return {
            label: item.title,
            value: item.id,
            hint: `${item.mode} · ${item.status} · ${shortId(item.id)}`,
            section:
              date === today
                ? "Today"
                : new Date(item.updatedAt ?? item.createdAt ?? 0).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  }),
          }
        }),
      )
      if (selectIndex !== undefined) setOverlayIndex(Math.max(0, Math.min(selectIndex, sessions.length - 1)))
    } catch (error) {
      closeOverlay()
      systemBlock(`Unable to list sessions: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const resumeSession = async (id: string) => {
    if (!id || id === sessionId()) {
      closeOverlay()
      return
    }
    closeOverlay()
    try {
      const detail = await props.client.getSession(id)
      resetSessionView(detail.session, blocksFromDetail(detail))
      addOpenSession(id)
      void props.client
        .context(props.projectPath)
        .then((result) => setContextText(result.text))
        .catch(() => {})
    } catch (error) {
      systemBlock(`Unable to resume session: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const startDraftSession = () => {
    const current = session()
    if (!isDraft()) {
      setOpenSessionIds((ids) => [current.id, ...ids.filter((id) => id !== current.id)])
      setSessionsCache((items) => [current, ...items.filter((item) => item.id !== current.id)])
    }
    const draft = makeDraftSession(props.projectPath, modelId())
    setSession(draft)
    setIsDraft(true)
    setMode(draft.mode)
    setAgentId(draft.agentId)
    setModelId(draft.modelId)
    setBlocks([])
    setStatus("Ready")
    setBusy(false)
    setPromptText("")
    setHistoryIndex(-1)
    resetRunState()
    setContextText("")
    closeOverlay()
    void refreshSessions()
    focusPrompt()
  }

  const ensureRealSession = async (): Promise<string> => {
    if (!isDraft()) return sessionId()
    const created = await props.client.createSession({
      projectPath: props.projectPath,
      modelId: modelId(),
      mode: mode(),
    })
    setSession(created)
    setMode(created.mode)
    setModelId(created.modelId)
    setIsDraft(false)
    setOpenSessionIds((current) => [created.id, ...current.filter((id) => id !== created.id)])
    setSessionsCache((current) => [created, ...current.filter((item) => item.id !== created.id)])
    return created.id
  }

  const newSession = async () => {
    if (isDraft() && blocks().length === 0 && !busy()) {
      closeOverlay()
      focusPrompt()
      return
    }
    startDraftSession()
  }

  const renameCurrentSession = async (title: string, targetId = sessionId()) => {
    const current = overlay()
    const returnToResume =
      current?.kind === "input" && current.action === "rename" && !!current.targetId && current.targetId !== sessionId()
    closeOverlay()
    const next = title.trim()
    if (!next) {
      setStatus("Rename cancelled · title cannot be empty")
      systemBlock("Rename cancelled: enter a non-empty session title.", "error")
      return
    }
    try {
      if (isDraft() && targetId === sessionId()) {
        const updated = { ...session(), title: next, updatedAt: Date.now() }
        setSession(updated)
        setStatus(`Renamed to “${updated.title}”`)
        if (returnToResume) await openResume(sessionScopeAll(), overlayIndex())
        return
      }
      const updated = await props.client.renameSession(targetId, { title: next })
      if (updated.id === sessionId()) setSession(updated)
      cacheSession(updated)
      setStatus(`Renamed to “${updated.title}”`)
      if (returnToResume) await openResume(sessionScopeAll(), overlayIndex())
    } catch (error) {
      systemBlock(`Rename failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const openRenameOverlay = (targetId = sessionId(), currentTitle = session().title) =>
    openOverlay(
      {
        kind: "input",
        title: "Rename session",
        value: "",
        hint: `new title · current: ${currentTitle}`,
        action: "rename",
        targetId,
      },
      [],
      "",
    )

  const closeSessionTab = async (id: string) => {
    if (isDraft() && id === sessionId()) {
      startDraftSession()
      return
    }
    tabsInitialized = true
    const ids = openSessionIds()
    const index = ids.indexOf(id)
    if (index < 0) return
    const remaining = ids.filter((item) => item !== id)
    setOpenSessionIds(remaining)
    if (id !== sessionId()) {
      setStatus("Tab closed")
      return
    }
    const fallbackId = remaining[index] ?? remaining[index - 1] ?? remaining[0]
    if (fallbackId) {
      await switchToSession(fallbackId)
      setStatus(`Tab closed · ${session().title}`)
      return
    }
    startDraftSession()
  }

  const deleteSessionById = async (id: string, closeCurrentOverlay = false): Promise<boolean> => {
    if (!id) return false
    if (isDraft() && id === sessionId()) {
      if (closeCurrentOverlay) closeOverlay()
      startDraftSession()
      return true
    }
    tabsInitialized = true
    const previousOpen = openSessionIds()
    const wasCurrent = id === sessionId()
    const openIndex = previousOpen.indexOf(id)
    const remainingOpen = previousOpen.filter((item) => item !== id)
    setOpenSessionIds(remainingOpen)
    if (closeCurrentOverlay) closeOverlay()
    try {
      await props.client.deleteSession(id)
      const remaining = (await props.client.listSessions({ projectPath: props.projectPath })).filter(
        (item) => item.id !== id,
      )
      setSessionsCache(remaining)
      if (!wasCurrent) {
        setStatus("Session deleted")
        return true
      }
      const fallbackId = remainingOpen[openIndex] ?? remainingOpen[openIndex - 1] ?? remainingOpen[0]
      const fallback = fallbackId ? remaining.find((item) => item.id === fallbackId) : undefined
      if (fallback) {
        await switchToSession(fallback.id)
        setStatus(`Session deleted · ${fallback.title}`)
        return true
      }
      startDraftSession()
      setStatus("Session deleted · new session ready")
      return true
    } catch (error) {
      setOpenSessionIds(previousOpen)
      systemBlock(`Delete failed: ${error instanceof Error ? error.message : String(error)}`, "error")
      return false
    }
  }

  const deleteCurrentSession = async () => {
    await deleteSessionById(sessionId(), true)
  }

  const deleteSessionFromSwitcher = async (id: string) => {
    const wasCurrent = id === sessionId()
    const selectedIndex = overlayIndex()
    const deleted = await deleteSessionById(id)
    if (!deleted) return
    if (wasCurrent) {
      closeOverlay()
      return
    }
    await openResume(sessionScopeAll(), selectedIndex)
  }

  const connectProvider = async (input: string) => {
    const match = /^(\S+)\s+([\s\S]+)$/.exec(input.trim())
    const providerName = match?.[1]
    const value = match?.[2]?.trim()
    const parsed = ProviderId.safeParse(providerName)
    if (!parsed.success || !value) {
      systemBlock(
        "Usage: /connect <lavocode|openrouter|gemini|groq|ollama|openai|anthropic> <api-key|base-url>",
        "error",
      )
      return
    }
    const provider = parsed.data
    const payload =
      provider === "lavocode" || provider === "ollama" ? { provider, baseURL: value } : { provider, apiKey: value }
    closeOverlay()
    try {
      await props.client.connect(payload)
      const models = await props.client.models()
      setModelsCache(models)
      setStatus(`Connected ${provider}`)
      systemBlock(`Connected ${provider}. Available models: ${models.length}`)
    } catch (error) {
      systemBlock(`Connection failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const clearConversation = async () => {
    closeOverlay()
    if (isDraft()) {
      setBlocks([])
      resetRunState()
      setBusy(false)
      setStatus("Conversation cleared")
      return
    }
    try {
      const result = await props.client.clearSession(sessionId())
      if (!result.ok) throw new Error("Session not found")
      setBlocks([])
      resetRunState()
      setBusy(false)
      setStatus("Conversation cleared")
      systemBlock("Conversation cleared")
    } catch (error) {
      systemBlock(`Clear failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const compactConversation = async () => {
    closeOverlay()
    if (isDraft()) {
      systemBlock("Nothing to compact yet. Send a message first to start a session.", "info")
      return
    }
    if (busy()) {
      systemBlock("Session is still running. Interrupt it before compacting.", "error")
      return
    }
    if (blocks().filter((block) => block.kind === "user" || block.kind === "assistant").length === 0) {
      systemBlock("Nothing to compact in an empty session.", "info")
      return
    }
    try {
      const result = await props.client.compactSession(sessionId())
      if (!result.ok) {
        systemBlock(result.summary || "Session is already compact.", "info")
        return
      }
      // Keep the event-owned compaction row across the transcript reload so a
      // single compact action never produces two system blocks.
      const compactionBlock = blocks().find((block) => block.title === "Session compacted")
      await reloadSession()
      if (compactionBlock) setBlocks((current) => [...current, compactionBlock])
      else {
        systemBlock(
          `Session compacted: ${result.before} messages -> ${result.after} messages. Earlier context was summarized for future turns.`,
          "info",
        )
      }
      setStatus("Session compacted")
    } catch (error) {
      systemBlock(`Compact failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const exportConversation = async () => {
    if (isDraft()) {
      openTextOverlay("Markdown export", blocksToMarkdown(blocks()))
      return
    }
    try {
      const result = await props.client.exportSession(sessionId())
      openTextOverlay("Markdown export", result.markdown)
    } catch (error) {
      systemBlock(`Export failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const showContext = async () => {
    try {
      const result = await props.client.context(props.projectPath)
      setContextText(result.text)
      openTextOverlay("Project context", result.text || "No AGENTS.md context found.")
    } catch (error) {
      systemBlock(`Context failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const showPermissions = async () => {
    try {
      const result = await props.client.permissions(isDraft() ? undefined : { sessionId: sessionId() })
      openTextOverlay("Permissions", result.text)
    } catch (error) {
      systemBlock(`Permissions failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const showConfig = async () => {
    try {
      const config: Config = await props.client.getConfig()
      const summary = [
        `defaultModel    ${config.defaultModel}`,
        `theme           ${config.theme}`,
        `gatewayURL      ${config.gatewayURL}`,
        `permissions     ${JSON.stringify(config.permissions)}`,
        `providers       ${Object.entries(config.providers)
          .map(([id, setting]) => `${id}=${setting?.enabled === false ? "off" : "on"}`)
          .join("  ")}`,
      ].join("\n")
      openTextOverlay("Settings", summary)
    } catch (error) {
      systemBlock(`Settings failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const runShell = async (command: string) => {
    if (!command.trim()) {
      systemBlock("Usage: /shell <command> or !<command>", "error")
      return
    }
    closeOverlay()
    appendBlock({ id: newId("blk"), kind: "user", title: "Shell", text: `!${command}` })
    try {
      const targetId = await ensureRealSession()
      const result = await props.client.shell({ path: props.projectPath, command, sessionId: targetId })
      appendBlock({
        id: newId("blk"),
        kind: "system",
        title: result.ok ? "Shell output" : "Shell error",
        text: result.output || "(no output)",
        tone: result.ok ? "info" : "error",
        status: result.ok ? "done" : "error",
      })
      setStatus("Shell complete")
    } catch (error) {
      systemBlock(`Shell failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const runCommand = async (raw: string) => {
    const [command, ...args] = raw.trim().split(/\s+/)
    switch (command) {
      case "/help":
        openTextOverlay("Help", HELP_TEXT)
        return
      case "/models":
        await openModels()
        return
      case "/connect":
        if (args.length >= 2) void connectProvider(args.join(" "))
        else openOverlay({ kind: "connect", initial: args.join(" ") }, [], args.join(" "))
        return
      case "/agents":
        await openAgents()
        return
      case "/new":
        await newSession()
        return
      case "/rename": {
        const title = args.join(" ").trim()
        if (!title) {
          openRenameOverlay()
        } else {
          await renameCurrentSession(title)
        }
        return
      }
      case "/delete":
        openOverlay(
          {
            kind: "confirm",
            title: "Delete session",
            message: `Delete “${session().title}”? This cannot be undone.`,
            action: "delete",
          },
          [
            { label: "Delete session", value: "yes", section: "Confirm" },
            { label: "Cancel", value: "no", section: "Confirm" },
          ],
        )
        return
      case "/clear":
        await clearConversation()
        return
      case "/compact":
        await compactConversation()
        return
      case "/resume":
      case "/sessions":
        await openResume(args.includes("--all"))
        return
      case "/export":
        await exportConversation()
        return
      case "/context":
        await showContext()
        return
      case "/permissions":
        await showPermissions()
        return
      case "/config":
        await showConfig()
        return
      case "/themes":
        openThemes()
        return
      case "/shell":
        await runShell(args.join(" "))
        return
      case "/mode":
        await toggleMode()
        return
      case "/clear-prompt":
        promptRef?.setText("")
        clearPromptPastedParts()
        setPromptText("")
        return
      case "/paste":
        void pasteFromClipboard()
        return
      case "/copy":
        copyLastAssistant()
        return
      case "/copy-selection":
        copyCurrentText()
        return
      default:
        systemBlock(`Unknown command: ${command ?? raw}. Run /help for available commands.`, "error")
    }
  }

  const rememberPrompt = (text: string) => {
    setPromptHistory((current) => [...current.filter((item) => item !== text), text].slice(-100))
    setHistoryIndex(-1)
  }

  const submitPrompt = async () => {
    const value = expandPastedPromptText(promptRef?.plainText ?? "")
    if (mentions().length > 0 && insertMention()) return
    const text = value.trim()
    if (!text) return
    if (busy()) {
      systemBlock("The session is still working. Press esc to interrupt before sending another prompt.", "error")
      return
    }
    promptRef?.setText("")
    clearPromptPastedParts()
    setPromptText("")
    setMentions([])

    if (text.startsWith("!")) {
      rememberPrompt(text)
      await runShell(text.slice(1))
      return
    }
    if (text.startsWith("/")) {
      rememberPrompt(text)
      await runCommand(text)
      return
    }

    const general = /^@general\s+([\s\S]+)$/i.exec(text)
    if (/^@general(?:\s|$)/i.test(text) && !general) {
      systemBlock("Usage: @general <task>", "error")
      return
    }
    const promptTextValue = general?.[1]?.trim() ?? text
    if (!promptTextValue) {
      systemBlock("Usage: @general <task>", "error")
      return
    }
    rememberPrompt(promptTextValue)

    appendBlock({ id: newId("blk"), kind: "user", title: "You", text: promptTextValue })
    const assistantId = newId("blk")
    currentAssistantId = assistantId
    appendBlock({
      id: assistantId,
      kind: "assistant",
      title: "Lavocode",
      text: "",
      status: "streaming",
      modelId: modelId(),
      agentId: agentId(),
    })
    setInterrupting(false)
    setBusy(true)
    setStatus("Working")
    try {
      if (isDraft()) {
        const created = await props.client.createSession({
          projectPath: props.projectPath,
          modelId: modelId(),
          mode: mode(),
          prompt: { text: promptTextValue, agentId: general ? "general" : agentId(), modelId: modelId(), mode: mode() },
        })
        setSession(created)
        setMode(created.mode)
        setModelId(created.modelId)
        setIsDraft(false)
        setOpenSessionIds((current) => [created.id, ...current.filter((id) => id !== created.id)])
        setSessionsCache((current) => [created, ...current.filter((item) => item.id !== created.id)])
      } else {
        await props.client.prompt(sessionId(), {
          text: promptTextValue,
          agentId: general ? "general" : agentId(),
          mode: mode(),
        })
      }
    } catch (error) {
      finishRun("error")
      systemBlock(`Prompt failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const setModeTo = async (next: Mode) => {
    const previous = mode()
    if (next === previous) return
    if (busy()) {
      systemBlock("Interrupt the current run before switching modes.", "error")
      return
    }
    setMode(next)
    setAgentId(next)
    setStatus(`${next} mode`)
    if (isDraft()) {
      setSession({ ...session(), mode: next, agentId: next })
      return
    }
    try {
      const updated = await props.client.setMode(sessionId(), { mode: next })
      setSession(updated)
      setMode(updated.mode)
      setAgentId(updated.agentId)
    } catch (error) {
      setMode(previous)
      setAgentId(previous)
      setStatus("Ready")
      systemBlock(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const toggleMode = async () => {
    await setModeTo(mode() === "build" ? "plan" : "build")
  }

  const interrupt = async () => {
    if (!busy()) return
    if (isDraft()) return
    setInterrupting(true)
    setStatus("Interrupting")
    try {
      await props.client.interrupt(sessionId())
    } catch (error) {
      setInterrupting(false)
      systemBlock(`Interrupt failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const recallHistory = (direction: -1 | 1) => {
    const history = promptHistory()
    if (history.length === 0) return false
    const next = Math.max(0, Math.min(history.length - 1, historyIndex() + direction))
    setHistoryIndex(next)
    const value = history[next] ?? ""
    promptRef?.setText(value)
    clearPromptPastedParts()
    setPromptText(value)
    return true
  }

  const disarmLeader = () => {
    if (leaderTimer) clearTimeout(leaderTimer)
    leaderTimer = undefined
    setLeaderArmed(false)
  }

  const disarmInterrupt = (restoreStatus = true) => {
    if (interruptArmTimer) clearTimeout(interruptArmTimer)
    interruptArmTimer = undefined
    const was = interruptArmed()
    setInterruptArmed(false)
    if (restoreStatus && was && busy() && !interrupting()) setStatus("Working")
  }

  const armInterrupt = () => {
    if (interruptArmTimer) clearTimeout(interruptArmTimer)
    setInterruptArmed(true)
    setStatus("Press Esc again to interrupt the run")
    systemBlock("Press Esc again to interrupt the run.", "info")
    interruptArmTimer = setTimeout(() => {
      interruptArmTimer = undefined
      if (interruptArmed() && busy() && !interrupting()) {
        setInterruptArmed(false)
        setStatus("Working")
      } else {
        setInterruptArmed(false)
      }
    }, 3000)
  }

  const handleLeader = (name: string) => {
    disarmLeader()
    if (name === "m") void openModels()
    else if (name === "a") void openAgents()
    else if (name === "n") void newSession()
    else if (name === "l" || name === "s") void openResume(true)
    else if (name === "p" || name === "[") cycleSession(-1)
    else if (name === "]") cycleSession(1)
    else if (name === "r") openRenameOverlay()
    else if (name === "x") void exportConversation()
    else if (name === "d") {
      openOverlay(
        {
          kind: "confirm",
          title: "Delete session",
          message: `Delete “${session().title}”? This cannot be undone.`,
          action: "delete",
        },
        [
          { label: "Delete session", value: "yes", section: "Confirm" },
          { label: "Cancel", value: "no", section: "Confirm" },
        ],
      )
    } else if (name === "b") setSidebarVisible((current) => !current)
    else if (name === "c") copyCurrentText()
    else if (name === "y") copyLastAssistant()
    else if (name === "v") void pasteFromClipboard()
    else if (name === "q") process.exit(0)
  }

  const handleSwitcherKey = (key: { name: string; ctrl: boolean; preventDefault: () => void }) => {
    if (overlay()?.kind !== "resume") return false
    if (key.ctrl && key.name === "d") {
      key.preventDefault()
      const option = filteredOptions()[overlayIndex()]
      if (!option?.value) return true
      if (pendingDeleteSessionId() === option.value) {
        setPendingDeleteSessionId(undefined)
        void deleteSessionFromSwitcher(option.value)
      } else {
        setPendingDeleteSessionId(option.value)
        setStatus("Press ctrl+d again to confirm")
      }
      return true
    }
    if (key.ctrl && key.name === "r") {
      key.preventDefault()
      const option = filteredOptions()[overlayIndex()]
      if (!option?.value) return true
      setPendingDeleteSessionId(undefined)
      openRenameOverlay(option.value, option.label)
      return true
    }
    if (key.name === "escape" && pendingDeleteSessionId()) {
      key.preventDefault()
      clearPendingDelete()
      setStatus("Selection cleared")
      return true
    }
    if (pendingDeleteSessionId()) setPendingDeleteSessionId(undefined)
    return false
  }

  const selectCurrentOption = () => {
    const current = overlay()
    if (!current) return
    if (current.kind === "connect") {
      void connectProvider(overlayQuery())
      return
    }
    if (current.kind === "input") {
      if (current.action === "rename") void renameCurrentSession(overlayQuery(), current.targetId)
      return
    }
    if (current.kind === "confirm") {
      if (current.action === "delete" && filteredOptions()[overlayIndex()]?.value === "yes") void deleteCurrentSession()
      else closeOverlay()
      return
    }
    if (current.kind === "commands") {
      const option = filteredOptions()[overlayIndex()]
      const raw = overlayQuery().trim()
      const exact = COMMANDS.some((command) => command.value === raw)
      const command = raw.startsWith("/") && (exact || raw.includes(" ") || !option) ? raw : option?.value
      closeOverlay()
      // Defer so the palette input's final change events cannot leak into the next overlay.
      if (command) queueMicrotask(() => void runCommand(command))
      return
    }
    const option = filteredOptions()[overlayIndex()]
    if (!option?.value) return
    if (option.disabled) {
      systemBlock(
        option.description ?? `${option.label} is not configured. Run /connect ${option.value.split(":")[0]}.`,
        "error",
      )
      return
    }
    if (current.kind === "models" && option.value.startsWith("/")) {
      closeOverlay()
      queueMicrotask(() => void runCommand(option.value))
      return
    }
    if (current.kind === "models") void selectModel(option.value)
    else if (current.kind === "resume") void resumeSession(option.value)
    else if (current.kind === "agents") void selectAgent(option.value)
    else if (current.kind === "themes") void confirmThemeSelection()
  }

  const applyEvent = (event: Event) => {
    const eventSessionId = "sessionId" in event ? event.sessionId : "session" in event ? event.session.id : undefined
    if (eventSessionId !== undefined && eventSessionId !== sessionId()) return

    switch (event.type) {
      case "session.created":
        return
      case "session.updated":
        setSession(event.session)
        cacheSession(event.session)
        setMode(event.session.mode)
        setAgentId(event.session.agentId)
        setModelId(event.session.modelId)
        return
      case "session.cleared":
        setBlocks([])
        resetRunState()
        setBusy(false)
        setStatus("Conversation cleared")
        return
      case "session.compacting":
        if (event.phase === "start") {
          setCompacting(true)
          currentCompactionId = newId("blk")
          appendBlock({
            id: currentCompactionId,
            kind: "system",
            title: "Compacting context",
            text: compactionReasonLabel(event.reason),
            status: "running",
            tone: "info",
          })
          setStatus("Compacting context")
        } else {
          setCompacting(false)
          if (currentCompactionId) {
            updateBlock(currentCompactionId, { status: "done", finishedAt: Date.now() })
            currentCompactionId = undefined
          }
          if (!busy() && status() === "Compacting context") setStatus("Ready")
        }
        return
      case "session.compacted": {
        const text = `${event.before} messages -> ${event.after} messages. Earlier context was summarized for future turns.${
          event.reason ? ` ${compactionReasonLabel(event.reason)}.` : ""
        }`
        if (currentCompactionId) {
          updateBlock(currentCompactionId, {
            title: "Session compacted",
            text,
            status: "done",
            finishedAt: Date.now(),
          })
        } else {
          appendBlock({
            id: newId("blk"),
            kind: "system",
            title: "Session compacted",
            text,
            status: "done",
            tone: "info",
          })
        }
        setStatus("Session compacted")
        return
      }
      case "session.status":
        if (event.status === "running") {
          setInterrupting(false)
          setBusy(true)
          setStatus("Working")
        } else {
          finishRun(event.status === "error" ? "error" : event.status === "interrupted" ? "interrupted" : "idle")
        }
        return
      case "model.changed":
        setModelId(event.modelId)
        return
      case "model.stream.started":
        setModelId(event.modelId)
        setStatus("Thinking")
        return
      case "model.stream.delta":
        if (!currentAssistantId) {
          currentAssistantId = newId("blk")
          appendBlock({
            id: currentAssistantId,
            kind: "assistant",
            title: "Lavocode",
            text: "",
            status: "streaming",
            modelId: modelId(),
            agentId: agentId(),
          })
        }
        queueDelta("assistant", event.text)
        return
      case "reasoning.delta":
        queueDelta("reasoning", event.text)
        return
      case "model.stream.finished":
        flushDeltas()
        if (currentAssistantId) updateBlock(currentAssistantId, { status: "done", finishedAt: Date.now() })
        if (currentReasoningId) updateBlock(currentReasoningId, { status: "done", finishedAt: Date.now() })
        currentAssistantId = undefined
        currentReasoningId = undefined
        finishPhase()
        return
      case "usage.updated":
        if (currentAssistantId) {
          updateBlock(currentAssistantId, { inputTokens: event.inputTokens, outputTokens: event.outputTokens })
        }
        return
      case "tool.call.started": {
        flushDeltas()
        finishPhase()
        appendBlock({
          id: newId("blk"),
          kind: "tool",
          title: event.call.label,
          text: JSON.stringify(event.call.args ?? {}),
          status: "running",
          detail: "",
          callId: event.call.id,
          phase: phaseForTool(event.call.label),
        })
        return
      }
      case "tool.call.finished": {
        const target =
          [...blocks()].reverse().find((block) => block.callId === event.callId) ??
          [...blocks()].reverse().find((block) => block.kind === "tool" && block.status === "running")
        if (target) {
          updateBlock(target.id, {
            status: event.ok ? "done" : "error",
            finishedAt: Date.now(),
            detail: event.output,
          })
        }
        return
      }
      case "permission.requested":
        setOverlay({ kind: "permission", request: event.request })
        setOptions([])
        queueMicrotask(() => permissionRef?.focus())
        return
      case "permission.resolved":
        if (permissionRequest()?.id === event.id) closeOverlay()
        return
      case "agent.mode.changed":
        setMode(event.mode)
        setAgentId(event.mode)
        if (!isDraft()) setSession((current) => ({ ...current, mode: event.mode, agentId: event.mode }))
        return
      case "context.updated":
        setContextText(event.text)
        return
      case "models.updated":
        setModelsCache(event.models)
        return
      case "status.updated": {
        setStatus(event.text)
        // Keep live status in the footer; avoid synthetic "Thinking step" rows without real reasoning.
        return
      }
      case "error.raised":
        finishRun("error")
        systemBlock(event.message, "error")
        return
      default: {
        // New event shapes arrive through the generated client before the local
        // discriminated union is regenerated; handle reasoning defensively.
        const candidate = event as { type?: string; text?: string }
        if (candidate.type === "reasoning.delta") {
          queueDelta("reasoning", candidate.text ?? "")
        }
        return
      }
    }
  }

  const reloadSession = async () => {
    if (isDraft()) return
    try {
      const detail = await props.client.getSession(sessionId())
      setSession(detail.session)
      setMode(detail.session.mode)
      setAgentId(detail.session.agentId)
      setModelId(detail.session.modelId)
      setBlocks(blocksFromDetail(detail))
      resetRunState()
    } catch {
      // A transient reconnect failure should not disturb the visible transcript.
    }
  }

  const subscribeEvents = async (controller: AbortController) => {
    try {
      for await (const event of props.client.events(controller.signal)) applyEvent(event)
    } catch {
      if (!controller.signal.aborted) {
        await reloadSession()
        setStatus("Reconnecting")
      }
    } finally {
      if (!controller.signal.aborted && eventController === controller) {
        reconnectTimer = setTimeout(() => {
          eventController = new AbortController()
          void subscribeEvents(eventController!)
        }, 800)
      }
    }
  }

  onMount(() => {
    if (!props.initial?.themeName) {
      void props.client
        .getConfig()
        .then((config) => {
          if (config.theme) setActiveTheme(config.theme)
        })
        .catch(() => {})
    }
    eventController = new AbortController()
    void subscribeEvents(eventController)
    void refreshSessions()
    void props.client
      .context(props.projectPath)
      .then((result) => setContextText(result.text))
      .catch(() => {})
    void props.client
      .models()
      .then((models) => setModelsCache(models))
      .catch(() => {})
    void props.client
      .agents()
      .then((agents) => setAgentsCache(agents))
      .catch(() => {})
    if (overlay()?.kind === "permission") queueMicrotask(() => permissionRef?.focus())
    else if (overlay()) focusOverlayInput()
    else focusPrompt()
  })

  onCleanup(() => {
    eventController?.abort()
    if (leaderTimer) clearTimeout(leaderTimer)
    if (interruptArmTimer) clearTimeout(interruptArmTimer)
    if (reconnectTimer) clearTimeout(reconnectTimer)
    if (toastTimer) clearTimeout(toastTimer)
    if (deltaTimer) clearTimeout(deltaTimer)
    void clipboard.dispose().catch(() => {})
  })

  useKeyboard((key) => {
    if (leaderArmed()) {
      key.preventDefault()
      handleLeader(key.name.toLowerCase())
      return
    }
    if (key.ctrl && key.name === "x") {
      key.preventDefault()
      setLeaderArmed(true)
      if (leaderTimer) clearTimeout(leaderTimer)
      leaderTimer = setTimeout(disarmLeader, 1500)
      return
    }
    if (key.ctrl && key.name === "p") {
      key.preventDefault()
      openCommands()
      return
    }
    if (key.ctrl && key.shift && key.name === "c") {
      key.preventDefault()
      copyCurrentText()
      return
    }
    if ((key.ctrl || key.meta || key.super) && !key.shift && key.name === "v") {
      key.preventDefault()
      void pasteFromClipboard()
      return
    }
    if (key.option && key.name === "v") {
      key.preventDefault()
      void pasteFromClipboard()
      return
    }
    if (handleSwitcherKey(key)) return
    const current = overlay()
    if (current?.kind === "text" && (key.name === "escape" || key.name === "return")) {
      key.preventDefault()
      closeOverlay()
      return
    }
    if (current?.kind === "permission" && key.name === "escape") {
      key.preventDefault()
      void answerPermission("deny")
      return
    }
    if (current?.kind === "confirm") {
      if (key.name === "escape") {
        key.preventDefault()
        closeOverlay()
        return
      }
      if (key.name === "enter" || key.name === "return" || key.name === "kpenter") {
        key.preventDefault()
        selectCurrentOption()
        return
      }
      if (key.name === "down" || key.name === "up") {
        key.preventDefault()
        const count = Math.max(filteredOptions().length, 1)
        const delta = key.name === "down" ? 1 : -1
        setOverlayIndex((index) => (index + delta + count) % count)
        return
      }
      return
    }
    if (current) return

    if (mentions().length > 0) {
      if (key.name === "down") {
        key.preventDefault()
        setMentionIndex((index) => (index + 1) % mentions().length)
        return
      }
      if (key.name === "up") {
        key.preventDefault()
        setMentionIndex((index) => (index - 1 + mentions().length) % mentions().length)
        return
      }
      if (key.name === "escape") {
        key.preventDefault()
        setMentions([])
        return
      }
      if (key.name === "enter" || key.name === "return" || key.name === "kpenter") {
        key.preventDefault()
        insertMention()
        return
      }
    }
    if ((key.name === "enter" || key.name === "return" || key.name === "kpenter") && !key.shift) {
      key.preventDefault()
      void submitPrompt()
      return
    }
    if (key.ctrl && key.name === "u") {
      key.preventDefault()
      promptRef?.setText("")
      clearPromptPastedParts()
      setPromptText("")
      return
    }
    if (key.name === "up" && promptText().length === 0 && recallHistory(-1)) {
      key.preventDefault()
      return
    }
    if (key.name === "down" && promptText().length === 0 && recallHistory(1)) {
      key.preventDefault()
      return
    }
    if (key.ctrl && key.name === "j") {
      key.preventDefault()
      promptRef?.insertText("\n")
      setPromptText(promptRef?.plainText ?? "")
      return
    }
    if (key.shift && key.name === "tab") {
      key.preventDefault()
      cycleAgent()
      return
    }
    if (key.name === "tab" && !key.shift) {
      key.preventDefault()
      void toggleMode()
      return
    }
    const keyAny = key as { name?: string; sequence?: string; ctrl?: boolean }
    const isEsc =
      keyAny.name === "escape" ||
      keyAny.name === "esc" ||
      keyAny.name === "Escape" ||
      keyAny.sequence === "\x1b" ||
      keyAny.sequence === "\u001b" ||
      (keyAny.ctrl && keyAny.name === "[")
    if (isEsc) {
      key.preventDefault()
      const action = nextInterruptEscAction({ busy: busy(), isDraft: isDraft(), armed: interruptArmed() })
      if (action === "none") {
        disarmInterrupt(false)
        return
      }
      if (action === "interrupt") {
        disarmInterrupt(false)
        void interrupt()
        return
      }
      armInterrupt()
      return
    }
    const promptValue = promptRef?.plainText ?? ""
    if (key.name === "/" && (promptValue.trim() === "" || promptValue === "/")) {
      key.preventDefault()
      // The textarea may have already inserted the slash; the palette owns it now.
      promptRef?.setText("")
      clearPromptPastedParts()
      setPromptText("")
      openCommands("/")
    }
  })

  useSelectionHandler((selection) => {
    if (selection.isDragging) return
    if (Date.now() - lastPasteAt < 500) return
    const text = selection.getSelectedText()
    if (!text) return
    void writeToClipboard(text)
  })

  const overlayHeight = () => {
    const current = overlay()
    if (!current) return 0
    if (current.kind === "text") return Math.max(10, Math.min(38, dimensions().height - 4))
    if (current.kind === "permission") return 16
    if (current.kind === "connect" || current.kind === "input") return 12
    if (current.kind === "confirm") return 11
    const window = visibleOptionWindow()
    const visibleRows = window.items.reduce(
      (n, option) => n + (current.kind === "commands" && option.description ? 2 : 1),
      0,
    )
    const sections = optionSections().length
    if (current.kind === "commands") return Math.max(14, Math.min(30, 8 + visibleRows + sections))
    if (current.kind === "resume") return Math.max(12, Math.min(24, 10 + visibleRows + sections))
    return Math.max(10, Math.min(24, 8 + visibleRows + sections))
  }

  const overlayTitle = () => {
    const current = overlay()
    if (!current) return ""
    if (current.kind === "commands") return "Commands"
    if (current.kind === "models") return "Switch model"
    if (current.kind === "connect") return "Connect provider"
    if (current.kind === "resume") return "Sessions"
    if (current.kind === "agents") return "Switch agent"
    if (current.kind === "themes") return "Themes"
    if (current.kind === "text") return current.title
    if (current.kind === "permission") return "Permission required"
    if (current.kind === "input") return current.title
    return current.title
  }

  const overlayPlaceholder = () => {
    const current = overlay()
    if (!current) return ""
    if (current.kind === "connect") return "provider key-or-url"
    if (current.kind === "input") return current.hint
    return "Search"
  }

  const footerText = () => status()

  const SessionStrip = () => (
    <box height={1} flexDirection="row" gap={1} alignItems="center" paddingLeft={2} paddingRight={1}>
      <For each={visibleSessions()}>
        {(item) => {
          const active = () => item.id === sessionId()
          return (
            <box
              height={1}
              flexDirection="row"
              gap={1}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={active() ? theme.focusBackground : theme.surface}
              onMouseDown={(event: MouseEvent) => {
                if (event.button !== 0) return
                event.stopPropagation()
                void switchToSession(item.id)
              }}
            >
              <text fg={active() ? theme.accent : theme.textFaint}>{active() ? "●" : "○"}</text>
              <text
                fg={active() ? theme.focusText : theme.textMuted}
                attributes={active() ? TextAttributes.BOLD : undefined}
              >
                {truncate(item.title, 18)}
              </text>
              <box
                height={1}
                onMouseDown={(event: MouseEvent) => {
                  if (event.button !== 0) return
                  event.stopPropagation()
                  void closeSessionTab(item.id)
                }}
              >
                <text fg={active() ? theme.textMuted : theme.textFaint}>×</text>
              </box>
            </box>
          )
        }}
      </For>
      <box flexGrow={1} />
      <box
        height={1}
        flexDirection="row"
        gap={1}
        paddingLeft={2}
        paddingRight={2}
        backgroundColor={theme.surfaceRaised}
        onMouseDown={(event: MouseEvent) => {
          if (event.button !== 0) return
          event.stopPropagation()
          void newSession()
        }}
      >
        <text fg={theme.accent} attributes={TextAttributes.BOLD}>
          +
        </text>
        <text fg={theme.text} attributes={TextAttributes.BOLD}>
          New session
        </text>
      </box>
    </box>
  )

  const Composer = (composerProps: { welcome?: boolean }) => {
    const width = () => (composerProps.welcome ? welcomeCardWidth() : cardWidth())
    const inputHeight = () => promptHeight()
    const inner = () => Math.max(20, width() - 4)
    const modeAccent = () => (mode() === "plan" ? theme.warning : theme.accent)
    const modeLabel = () => (mode() === "plan" ? " PLAN " : " BUILD ")
    const modelLabel = () => {
      const name = modelName(modelId())
      return name.includes("(Free)") ? name.replace(" (Free)", "") : name
    }
    const modelIsOfficial = () =>
      modelId() === FIREFLY_MODEL_ID || modelsCache().find((model) => model.id === modelId())?.official === true
    const modelIsFree = () =>
      !modelIsOfficial() && (modelName(modelId()).includes("(Free)") || modelId().startsWith("free:"))
    const topRule = () => "─".repeat(Math.max(4, width() - 2))
    const bottomRule = () => "─".repeat(Math.max(4, width() - 2))

    const hintItems = () => {
      if (!composerProps.welcome) return [] as Array<{ key: string; label?: string }>
      if (dimensions().width >= 96) {
        return [
          { key: "tab", label: "switch mode" },
          { key: "ctrl+p", label: "commands" },
          { key: "@", label: "files" },
          { key: "/models" },
          { key: "/connect" },
        ]
      }
      if (dimensions().width >= 78) {
        return [
          { key: "tab", label: "mode" },
          { key: "ctrl+p", label: "commands" },
          { key: "@", label: "files" },
          { key: "/models" },
        ]
      }
      return [{ key: "tab", label: "mode" }, { key: "ctrl+p", label: "cmds" }, { key: "/models" }, { key: "/connect" }]
    }

    return (
      <box width={width()} flexShrink={0} flexDirection="column">
        <box height={1} flexDirection="row">
          <text fg={theme.borderStrong}>╭</text>
          <text fg={theme.borderStrong}>{topRule()}</text>
          <text fg={theme.borderStrong}>╮</text>
        </box>
        <box flexDirection="row">
          <text fg={theme.borderStrong}>│</text>
          <text fg={theme.background}> </text>
          <box flexDirection="row" gap={1} flexGrow={1} alignItems="center">
            <text fg={modeAccent()} attributes={TextAttributes.BOLD}>
              {modeLabel()}
            </text>
            <text fg={theme.textFaint}>│</text>
            <text fg="#ffffff" attributes={TextAttributes.BOLD}>
              {truncate(modelLabel(), Math.max(10, inner() - 24))}
            </text>
            <For each={one(modelIsFree() ? true : undefined)}>{() => <text fg={theme.success}>Free</text>}</For>
          </box>
          <text fg={theme.background}> </text>
          <text fg={theme.borderStrong}>│</text>
        </box>
        <box height={1} flexDirection="row">
          <text fg={theme.borderStrong}>│</text>
          <text fg={theme.divider}>{` ${"─".repeat(Math.max(2, width() - 4))} `}</text>
          <text fg={theme.borderStrong}>│</text>
        </box>
        <box flexDirection="row">
          <text fg={theme.borderStrong}>│</text>
          <text fg={theme.background}> </text>
          <box flexGrow={1} flexDirection="column">
            <textarea
              ref={(element) => {
                bindPromptRef(element ?? undefined)
              }}
              flexGrow={1}
              focused={!overlay()}
              height={inputHeight()}
              wrapMode="word"
              placeholder={
                composerProps.welcome ? "Ask anything, @file to reference, / for commands..." : "Ask anything..."
              }
              placeholderColor={theme.textFaint}
              textColor={theme.text}
              backgroundColor={theme.background}
              focusedBackgroundColor={theme.background}
              focusedTextColor={theme.text}
              keyBindings={PROMPT_KEY_BINDINGS}
              onKeyDown={(key) => {
                if (key.ctrl && key.name === "p") {
                  key.preventDefault()
                  openCommands()
                  return
                }
              }}
              onSubmit={() => void submitPrompt()}
              onPaste={(event: PasteEvent) => {
                handlePasteEvent(event, "prompt")
              }}
              onMouseDown={(event: MouseEvent) => {
                handlePromptMouseDown(event)
              }}
              onContentChange={(value) => {
                const text = typeof value === "string" ? value : (promptRef?.plainText ?? "")
                const fromPaste = Date.now() - lastPasteAt < 1000
                if (fromPaste) lastPasteAt = 0
                if (promptPasteParts.length > 0) {
                  syncPromptPastedParts()
                  if (
                    promptPasteParts.length === 0 ||
                    !promptPasteParts.some((part) => text.includes(part.source.text))
                  ) {
                    clearPromptPastedParts()
                  }
                }
                setPromptText(text)
                if (status() === "Error" && text.length > 0) setStatus("Ready")
                if (fromPaste) setMentions([])
                else queueMicrotask(() => void refreshMentions(text))
              }}
            />
          </box>
          <text fg={theme.background}> </text>
          <text fg={theme.borderStrong}>│</text>
        </box>
        <box height={1} flexDirection="row">
          <text fg={theme.borderStrong}>│</text>
          <text fg={theme.divider}>{` ${"─".repeat(Math.max(2, width() - 4))} `}</text>
          <text fg={theme.borderStrong}>│</text>
        </box>
        <box height={1} flexDirection="row">
          <text fg={theme.borderStrong}>│</text>
          <text fg={theme.background}> </text>
          <For each={one(composerProps.welcome ? true : undefined)}>
            {() => (
              <box flexDirection="row" gap={0}>
                <For each={hintItems()}>
                  {(item, index) => (
                    <box flexDirection="row" gap={0}>
                      <For each={one(index() > 0 ? true : undefined)}>
                        {() => <text fg={theme.textFaint}>{"  ·  "}</text>}
                      </For>
                      <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                        {item.key}
                      </text>
                      <For each={one(item.label)}>{(label) => <text fg={theme.textMuted}>{` ${label}`}</text>}</For>
                    </box>
                  )}
                </For>
              </box>
            )}
          </For>
          <For each={one(composerProps.welcome ? undefined : true)}>
            {() => (
              <box flexDirection="row" gap={1}>
                <text fg={theme.textFaint}>{`${compactCount(contextTokens())} (${contextPercent()}%)`}</text>
                <text fg={theme.textFaint}>·</text>
                <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                  ctrl+p
                </text>
                <text fg={theme.textMuted}>commands</text>
                <For each={one(promptText().startsWith("!") ? true : undefined)}>
                  {() => <text fg={theme.warning}>· shell</text>}
                </For>
              </box>
            )}
          </For>
          <box flexGrow={1} />
          <text fg={theme.background}> </text>
          <text fg={theme.borderStrong}>│</text>
        </box>
        <box height={1} flexDirection="row">
          <text fg={theme.borderStrong}>╰</text>
          <text fg={theme.borderStrong}>{bottomRule()}</text>
          <text fg={theme.borderStrong}>╯</text>
        </box>
      </box>
    )
  }

  const MessageBlock = (item: { block: Block }) => {
    const block = item.block
    const meta = () => {
      const parts = [labelMode(mode()), modelName(block.modelId ?? modelId())]
      const rate = throughput(block)
      if (rate) parts.push(rate)
      return parts.join(" · ")
    }
    if (block.kind === "user") {
      return (
        <box flexDirection="column" gap={0} paddingBottom={0}>
          <box flexDirection="row">
            <box width={1} flexShrink={0} backgroundColor={theme.userRail} />
            <box
              flexDirection="column"
              flexGrow={1}
              backgroundColor={theme.surfaceRaised}
              paddingLeft={3}
              paddingRight={3}
              paddingTop={1}
              paddingBottom={1}
              gap={0}
            >
              <text fg={theme.textFaint}>You</text>
              <RichText text={block.text} color={theme.text} />
            </box>
          </box>
        </box>
      )
    }
    if (block.kind === "tool") {
      const args = () => safeArgs(block.text || "")
      const detail = () => (block.detail || "").trim()
      const path = () => toolPath(args())
      const isWrite = () => (block.title ?? "").toLowerCase() === "write"
      const isEdit = () =>
        (block.title ?? "").toLowerCase() === "edit" || (block.title ?? "").toLowerCase() === "apply patch"
      const isBash = () => (block.title ?? "").toLowerCase() === "bash"
      const command = () => bashCommand(args(), block.text || "")
      const header = () => {
        if (isBash()) return `Bash $ ${command()}`
        if (isWrite()) return `Write ${path() ?? "file"}`
        if (isEdit()) return `Edit ${path() ?? "file"}`
        return `${block.title ?? "tool"}${path() ? ` ${path()}` : ""}`
      }
      const writePreview = () => {
        const content = args().content
        if (typeof content !== "string") return undefined
        const preview = previewLines(content, 16)
        return { ...preview, lines: preview.lines }
      }
      const editLines = () => (isEdit() ? diffPreview(detail(), 18) : [])
      const bashLines = () => (isBash() ? bashPreview(detail(), 8) : [])
      const fallback = () => {
        if (isWrite() || isEdit() || isBash()) return undefined
        const d = detail()
        if (d)
          return truncate(
            d
              .split(/\n/)
              .map((line) => line.trim())
              .find(Boolean) ?? "",
            140,
          )
        return undefined
      }
      return (
        <box flexDirection="column" gap={0} paddingLeft={4}>
          <box flexDirection="row" gap={1} alignItems="center">
            <text fg={blockColor(block)}>{runMark(block.status, toolGlyph())}</text>
            <text fg={theme.text} attributes={TextAttributes.BOLD}>
              {header()}
            </text>
            <For each={one(fallback())}>{(value) => <text fg={theme.textMuted}>{value}</text>}</For>
          </box>
          <For each={one(isWrite() ? writePreview() : undefined)}>
            {(preview) => (
              <box flexDirection="column" gap={0} paddingLeft={2}>
                <For each={preview.lines}>
                  {(line, index) => (
                    <box flexDirection="row" gap={1}>
                      <text fg={theme.textFaint}>{String(index() + 1).padStart(3, " ")}</text>
                      <text fg={theme.success}>{line.length === 0 ? " " : line}</text>
                    </box>
                  )}
                </For>
                <For each={one(preview.more > 0 ? `… +${preview.more} more lines` : undefined)}>
                  {(value) => <text fg={theme.textFaint}>{value}</text>}
                </For>
              </box>
            )}
          </For>
          <For each={one(isEdit() && editLines().length > 0 ? editLines() : undefined)}>
            {(lines) => (
              <box flexDirection="column" gap={0} paddingLeft={2}>
                <For each={lines}>
                  {(line) => (
                    <text
                      fg={
                        line.startsWith("+")
                          ? theme.success
                          : line.startsWith("-")
                            ? theme.error
                            : line.startsWith("@@")
                              ? theme.accent
                              : theme.textMuted
                      }
                    >
                      {line}
                    </text>
                  )}
                </For>
              </box>
            )}
          </For>
          <For each={one(isBash() && bashLines().length > 0 ? bashLines() : undefined)}>
            {(lines) => (
              <box flexDirection="column" gap={0} paddingLeft={2}>
                <For each={lines}>{(line) => <text fg={theme.textMuted}>{line.length === 0 ? " " : line}</text>}</For>
              </box>
            )}
          </For>
        </box>
      )
    }
    if (block.kind === "reasoning") {
      const color = phaseColor(block.phase)
      const preview = () => {
        const lines = textLines(block.text)
          .map((line) => line.trim())
          .filter(Boolean)
        const value = lines[lines.length - 1] ?? ""
        return value ? truncate(value, 140) : undefined
      }
      return (
        <box flexDirection="column" gap={0} paddingLeft={4}>
          <box flexDirection="row" gap={1}>
            <text fg={color}>{runMark(block.status, toolGlyph())}</text>
            <text fg={color}>{phaseTitle(block)}</text>
            <For each={one(block.step)}>{(step) => <text fg={theme.textFaint}>{`step ${step}`}</text>}</For>
            <For each={one(preview())}>{(value) => <text fg={theme.textFaint}>{value}</text>}</For>
          </box>
        </box>
      )
    }
    if (block.kind === "system") {
      const color = block.tone === "error" ? theme.error : theme.textMuted
      const rail = block.tone === "error" ? theme.error : theme.borderStrong
      const compactionRow = () => block.title === "Compacting context" || block.title === "Session compacted"
      return (
        <box flexDirection="column" gap={0} paddingLeft={4}>
          <box flexDirection="row">
            <box width={1} flexShrink={0} backgroundColor={rail} />
            <box flexDirection="column" flexGrow={1} gap={0} paddingLeft={2} paddingRight={2}>
              <box flexDirection="row" gap={1} alignItems="center">
                <For each={one(compactionRow() ? true : undefined)}>
                  {() => <text fg={blockColor(block)}>{runMark(block.status, activeGlyph())}</text>}
                </For>
                <text fg={color} attributes={TextAttributes.BOLD}>
                  {block.title ?? "System"}
                </text>
              </box>
              <RichText text={block.text} color={color} />
            </box>
          </box>
        </box>
      )
    }
    const assistantPulse = () => true
    return (
      <box flexDirection="column" gap={0} paddingLeft={4}>
        <box height={1} flexDirection="row" gap={1} alignItems="center">
          <text fg={assistantPulse() ? theme.assistantRail : theme.textFaint}>◆</text>
          <text fg={theme.greeting}>{block.title ?? "Lavocode"}</text>
        </box>
        <RichText text={block.text} color={theme.text} />
        <box flexDirection="row" gap={1} alignItems="center">
          <text fg={blockColor(block)}>{runMark(block.status, activeGlyph())}</text>
          <text fg={theme.textMuted}>{meta()}</text>
        </box>
      </box>
    )
  }

  return (
    <box width="100%" height="100%" backgroundColor={theme.background} flexDirection="column">
      <For each={one(isWelcome() ? undefined : true)}>
        {() => (
          <>
            <SessionStrip />
            <box height={1} flexDirection="row" paddingLeft={1} paddingRight={1}>
              <text fg={theme.divider}>{"─".repeat(Math.max(8, dimensions().width - 2))}</text>
            </box>
          </>
        )}
      </For>
      <For each={one(isWelcome())}>
        {() => (
          <box flexGrow={1} flexDirection="column">
            <box height={welcomeTopSpacer()} />
            <box flexDirection="column" alignItems="center">
              <For each={dimensions().width >= 60 ? WORDMARK : WORDMARK_COMPACT}>
                {(line) => <text fg="#ffffff">{line}</text>}
              </For>
            </box>
            <box height={1} />
            <box height={1} flexDirection="row" justifyContent="center" gap={1}>
              <text fg={theme.textMuted}>terminal coding agent</text>
              <text fg={theme.textFaint}>·</text>
              <text fg={theme.textMuted}>v{VERSION}</text>
            </box>
            <box height={2} />
            <box width="100%" flexShrink={0} flexDirection="row" justifyContent="center">
              <For each={one(overlay() ? undefined : true)}>{() => <Composer welcome />}</For>
            </box>
            <box height={1} />
            <box width="100%" flexShrink={0} flexDirection="row" justifyContent="center">
              <box width={welcomeCardWidth()} flexDirection="column">
                <box height={1} flexDirection="row" gap={1} paddingLeft={1} paddingRight={1}>
                  <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                    {truncate(projectName(props.projectPath), Math.max(8, Math.floor(welcomeCardWidth() * 0.35)))}
                  </text>
                  <For each={one(branchName())}>
                    {(branch) => (
                      <>
                        <text fg={theme.textFaint}>·</text>
                        <text fg={theme.success}>
                          {truncate(branch, Math.max(8, Math.floor(welcomeCardWidth() * 0.3)))}
                        </text>
                      </>
                    )}
                  </For>
                  <box flexGrow={1} />
                  <For each={one(dimensions().width >= 70 ? true : undefined)}>
                    {() => (
                      <text fg={theme.textFaint}>
                        {truncateLeft(props.projectPath, Math.max(10, Math.floor(welcomeCardWidth() * 0.4)))}
                      </text>
                    )}
                  </For>
                </box>
              </box>
            </box>
          </box>
        )}
      </For>

      <For each={one(!isWelcome())}>
        {() => (
          <box flexGrow={1} flexDirection="column">
            <box flexGrow={1} minHeight={0} flexDirection="row" paddingLeft={1} paddingRight={1}>
              <box flexGrow={1} minHeight={0} flexDirection="column">
                <scrollbox
                  ref={(element) => {
                    scrollRef = element ?? undefined
                  }}
                  flexGrow={1}
                  minHeight={0}
                  paddingLeft={1}
                  paddingRight={1}
                  verticalScrollbarOptions={{ visible: false }}
                  horizontalScrollbarOptions={{ visible: false }}
                >
                  <For each={blocks()}>
                    {(block) => (
                      <>
                        <MessageBlock block={block} />
                        <box height={1} />
                      </>
                    )}
                  </For>
                  <For each={one(busy() && blocks().length === 0 ? true : undefined)}>
                    {() => (
                      <box flexDirection="row" gap={1}>
                        <text fg={theme.accent}>{activeGlyph()}</text>
                        <text fg={theme.textMuted}>Working</text>
                        <text fg={theme.textMuted}>esc</text>
                        <text fg={theme.textFaint}>( interrupt)</text>
                      </box>
                    )}
                  </For>
                </scrollbox>
              </box>

              <For each={showSidebar() ? [true] : []}>
                {() => (
                  <box width={34} padding={1} flexDirection="column" gap={0}>
                    <text fg={theme.text}>{session().title}</text>
                    <text fg={theme.textFaint}>{formatSessionDate(session())}</text>
                    <text fg={theme.divider}>{"─".repeat(30)}</text>
                    <text fg={theme.section}>Context</text>
                    <text fg={theme.text}>{`${contextTokens().toLocaleString()} tokens`}</text>
                    <text fg={theme.textFaint}>{`${contextPercent()}% used`}</text>
                    <text fg={theme.divider}>{"─".repeat(30)}</text>
                    <text fg={theme.section}>Getting started</text>
                    <text fg={theme.textMuted} wrapMode="word">
                      Lavocode includes free models so you can start immediately.
                    </text>
                    <text fg={theme.textMuted} wrapMode="word">
                      Connect from free, BYOK, or local providers.
                    </text>
                    <text fg={theme.textMuted}>Connect provider /connect</text>
                    <text fg={theme.divider}>{"─".repeat(30)}</text>
                    <text fg={theme.section}>Session</text>
                    <text fg={theme.textMuted}>{`agent  ${agentId()}`}</text>
                    <text fg={theme.textMuted}>{`model  ${modelName(modelId())}`}</text>
                    <text fg={theme.textMuted}>{`mode   ${labelMode(mode())}`}</text>
                    <For each={one(toolTrail().length > 0 ? true : undefined)}>
                      {() => (
                        <>
                          <box height={1} />
                          <text fg={theme.text}>Tools</text>
                          <For each={toolTrail()}>
                            {(tool) => (
                              <text fg={tool.status === "error" ? theme.error : phaseColor(tool.phase ?? "explore")}>
                                {`${runMark(tool.status, toolGlyph())} ${tool.title ?? "tool"}`}
                              </text>
                            )}
                          </For>
                        </>
                      )}
                    </For>
                  </box>
                )}
              </For>
            </box>

            <box width="100%" flexShrink={0} flexDirection="row" paddingLeft={2} paddingRight={2}>
              <For each={one(overlay() ? undefined : true)}>{() => <Composer />}</For>
            </box>

            <box height={1} flexDirection="row" alignItems="center" gap={1} paddingLeft={2}>
              <For each={one(busy() ? true : undefined)}>
                {() => <text fg={theme.workingDot}>{activeGlyph()}</text>}
              </For>
              <text fg={status() === "Ready" ? theme.textMuted : theme.accent}>{footerText()}</text>
              <For each={one(busy() ? true : undefined)}>
                {() => (
                  <box flexDirection="row" gap={0}>
                    <text fg={theme.textFaint}> · </text>
                    <text fg={theme.textMuted}>esc</text>
                    <text fg={theme.textFaint}> interrupt</text>
                  </box>
                )}
              </For>
            </box>
          </box>
        )}
      </For>

      <For each={one(toast())}>
        {(currentToast) => {
          const color =
            currentToast.tone === "error" ? theme.error : currentToast.tone === "success" ? theme.success : theme.accent
          const width = Math.min(Math.max(currentToast.message.length + 4, 24), Math.max(24, dimensions().width - 4))
          return (
            <box
              position="absolute"
              left={Math.max(1, dimensions().width - width - 2)}
              top={Math.max(1, dimensions().height - 4)}
              width={width}
              height={3}
              backgroundColor={theme.surfaceRaised}
              border
              borderColor={color}
              paddingLeft={1}
              paddingRight={1}
              alignItems="center"
            >
              <text fg={color}>{currentToast.message}</text>
            </box>
          )
        }}
      </For>

      <box
        position="absolute"
        left={Math.max(1, dimensions().width - VERSION.length - 2)}
        top={Math.max(1, dimensions().height - 1)}
        height={1}
      >
        <text fg={theme.textFaint}>{VERSION}</text>
      </box>

      <For each={mentions().length > 0 ? [true] : []}>
        {() => (
          <box
            position="absolute"
            left={Math.max(1, cardLeft() - 1)}
            top={Math.max(1, cardTop() - mentions().length - 7)}
            width={overlayWidth()}
            height={Math.min(mentions().length + 6, 12)}
            backgroundColor={theme.surfaceRaised}
            border
            borderColor={theme.borderStrong}
            padding={1}
            flexDirection="column"
            gap={1}
          >
            <text fg={theme.textMuted} height={1}>
              Files
            </text>
            <For each={mentions()}>
              {(file, index) => (
                <box
                  height={1}
                  backgroundColor={index() === mentionIndex() ? theme.focusBackground : theme.surfaceRaised}
                >
                  <text fg={index() === mentionIndex() ? theme.focusText : theme.textMuted}>{file}</text>
                </box>
              )}
            </For>
          </box>
        )}
      </For>

      <For each={one(overlay())}>
        {(current) => (
          <box
            position="absolute"
            left={overlayLeft()}
            top={overlayTop()}
            width={overlayWidth()}
            height={Math.min(
              Math.max(overlayHeight(), composerPromptHeight() + 6),
              Math.max(8, dimensions().height - overlayTop() - 1),
            )}
            backgroundColor={theme.surfaceRaised}
            border
            borderColor={theme.border}
            padding={1}
            flexDirection="column"
            gap={1}
          >
            <box height={1} flexDirection="row" justifyContent="space-between">
              <text fg={theme.section}>{`▍ ${overlayTitle()}`}</text>
              <text fg={theme.textFaint}>{current.kind === "text" ? "esc · ctrl+x c copy" : "esc"}</text>
            </box>

            <For each={one(current.kind === "text" ? current.text : undefined)}>
              {(value) => (
                <scrollbox flexGrow={1} padding={1}>
                  <For each={textLines(value)}>
                    {(line) => (
                      <text fg={theme.textMuted} wrapMode="word">
                        {line}
                      </text>
                    )}
                  </For>
                </scrollbox>
              )}
            </For>

            <For each={one(current.kind === "permission" ? current.request : undefined)}>
              {(request) => (
                <box flexDirection="column" gap={1} flexGrow={1}>
                  <text fg={theme.textMuted}>{request.pattern}</text>
                  <text fg={theme.textFaint}>{request.reason}</text>
                  <select
                    ref={(element) => {
                      permissionRef = element ?? undefined
                    }}
                    focused
                    height={4}
                    backgroundColor={theme.surface}
                    textColor={theme.text}
                    focusedBackgroundColor={theme.focusBackground}
                    focusedTextColor={theme.focusText}
                    selectedBackgroundColor={theme.focusBackground}
                    selectedTextColor={theme.focusText}
                    options={[
                      { name: "Allow once", description: "Allow this action only", value: "once" },
                      { name: "Always allow for session", description: "Remember for this session", value: "always" },
                      { name: "Deny", description: "Block this action", value: "deny" },
                    ]}
                    onSelect={(index) => {
                      if (index === 0) void answerPermission("allow")
                      else if (index === 1) void answerPermission("allow", true)
                      else void answerPermission("deny")
                    }}
                  />
                </box>
              )}
            </For>

            <For each={one(current.kind !== "text" && current.kind !== "permission" ? true : undefined)}>
              {() => (
                <box flexDirection="column" gap={1} flexGrow={1}>
                  <For each={one(current.kind !== "confirm" ? true : undefined)}>
                    {() => (
                      <input
                        ref={(element) => {
                          overlayInputRef = element ?? undefined
                        }}
                        focused
                        value={overlayQuery()}
                        placeholder={overlayPlaceholder()}
                        placeholderColor={theme.textFaint}
                        textColor={theme.text}
                        backgroundColor={theme.surface}
                        onInput={(value) => {
                          setOverlayQuery(value)
                          if (current.kind === "resume" || current.kind === "themes") clearPendingDelete()
                          if (current.kind === "themes") setOverlayIndex(0)
                        }}
                        onChange={(value) => {
                          setOverlayQuery(value)
                          if (current.kind === "resume" || current.kind === "themes") clearPendingDelete()
                          if (current.kind === "themes") setOverlayIndex(0)
                        }}
                        onContentChange={(value) => {
                          setOverlayQuery(typeof value === "string" ? value : (overlayInputRef?.plainText ?? ""))
                          if (current.kind === "resume" || current.kind === "themes") clearPendingDelete()
                          if (current.kind === "themes") setOverlayIndex(0)
                        }}
                        onSubmit={() => queueMicrotask(() => selectCurrentOption())}
                        onPaste={(event: PasteEvent) => {
                          handlePasteEvent(event, "overlay")
                        }}
                        onKeyDown={(key) => {
                          if (handleSwitcherKey(key)) return
                          if (key.name === "escape") {
                            key.preventDefault()
                            queueMicrotask(() => closeOverlay())
                            return
                          }
                          if (key.name === "down") {
                            key.preventDefault()
                            clearPendingDelete()
                            setOverlayIndex((index) => (index + 1) % Math.max(filteredOptions().length, 1))
                            return
                          }
                          if (key.name === "up") {
                            key.preventDefault()
                            clearPendingDelete()
                            setOverlayIndex(
                              (index) =>
                                (index - 1 + Math.max(filteredOptions().length, 1)) %
                                Math.max(filteredOptions().length, 1),
                            )
                          }
                        }}
                      />
                    )}
                  </For>

                  <For each={one(current.kind === "confirm" ? current.message : undefined)}>
                    {(value) => <text fg={theme.textMuted}>{value}</text>}
                  </For>

                  <For each={optionSections()}>
                    {(section) => (
                      <box flexDirection="column" gap={0}>
                        <text fg={theme.section}>{`▸ ${section.name}`}</text>
                        <For each={section.options}>
                          {(option) => {
                            const index = () => filteredOptions().findIndex((item) => item === option)
                            const selected = () => index() === overlayIndex()
                            const pending = () => current.kind === "resume" && pendingDeleteSessionId() === option.value
                            const isCurrentTheme = () =>
                              current.kind === "themes" && option.value === currentThemeName()
                            const isCommand = () => current.kind === "commands"
                            const showDescription = () =>
                              isCommand() || (current.kind === "models" && option.disabled === true)
                            const marker = () =>
                              pending() ? " " : option.disabled ? "·" : isCurrentTheme() ? "●" : selected() ? "›" : " "
                            const label = () => (pending() ? "Press ctrl+d again to confirm" : option.label)
                            const hint = () => (pending() ? "" : option.hint ? option.hint : "")
                            const desc = () => (pending() || !showDescription() ? "" : (option.description ?? ""))
                            return (
                              <box
                                height={showDescription() && desc() ? 2 : 1}
                                backgroundColor={
                                  pending() ? theme.error : selected() ? theme.focusBackground : theme.surfaceRaised
                                }
                                flexDirection="column"
                                justifyContent={showDescription() && desc() ? "center" : "flex-start"}
                              >
                                <box flexDirection="row" justifyContent="space-between" paddingRight={1}>
                                  <text
                                    fg={pending() ? theme.inverseText : selected() ? theme.focusText : theme.text}
                                    attributes={selected() && !pending() ? TextAttributes.BOLD : undefined}
                                  >
                                    {`  ${marker()} ${label()}`}
                                  </text>
                                  <For each={one(hint() ? hint() : undefined)}>
                                    {(value) => (
                                      <text fg={pending() ? theme.inverseText : theme.textFaint}>{value}</text>
                                    )}
                                  </For>
                                </box>
                                <For each={one(showDescription() && desc() ? desc() : undefined)}>
                                  {(value) => (
                                    <text fg={selected() ? theme.textMuted : theme.textFaint}>{`    ${value}`}</text>
                                  )}
                                </For>
                              </box>
                            )
                          }}
                        </For>
                      </box>
                    )}
                  </For>

                  <For
                    each={one(
                      filteredOptions().length > visibleOptionWindow().items.length
                        ? `${visibleOptionWindow().start + 1}-${visibleOptionWindow().start + visibleOptionWindow().items.length} of ${filteredOptions().length}`
                        : undefined,
                    )}
                  >
                    {(value) => <text fg={theme.textFaint}>{value}</text>}
                  </For>

                  <For each={one(current.kind === "resume" ? true : undefined)}>
                    {() => (
                      <box flexDirection="row" gap={0}>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          open
                        </text>
                        <text fg={theme.textFaint}> </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          enter
                        </text>
                        <text fg={theme.textFaint}> · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          delete
                        </text>
                        <text fg={theme.textFaint}> ctrl+d · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          rename
                        </text>
                        <text fg={theme.textFaint}> ctrl+r · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          esc
                        </text>
                        <text fg={theme.textFaint}>{pendingDeleteSessionId() ? " cancel" : " close"}</text>
                      </box>
                    )}
                  </For>

                  <For each={one(current.kind === "input" ? true : undefined)}>
                    {() => (
                      <box flexDirection="row" gap={0}>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          enter
                        </text>
                        <text fg={theme.textFaint}> </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          rename
                        </text>
                        <text fg={theme.textFaint}> · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          esc
                        </text>
                        <text fg={theme.textFaint}> cancel</text>
                      </box>
                    )}
                  </For>

                  <For each={one(current.kind === "themes" ? true : undefined)}>
                    {() => (
                      <box flexDirection="row" gap={0}>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          enter
                        </text>
                        <text fg={theme.textFaint}> select · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          esc
                        </text>
                        <text fg={theme.textFaint}> cancel</text>
                      </box>
                    )}
                  </For>

                  <For each={one(current.kind === "commands" ? true : undefined)}>
                    {() => (
                      <box flexDirection="row" gap={0}>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          enter
                        </text>
                        <text fg={theme.textFaint}> run · </text>
                        <text fg="#ffffff" attributes={TextAttributes.BOLD}>
                          esc
                        </text>
                        <text fg={theme.textFaint}> close</text>
                      </box>
                    )}
                  </For>
                </box>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  )
}

function makeDraftSession(projectPath: string, modelId = "free:vireonix-auto"): Session {
  const now = Date.now()
  return {
    id: newId("draft"),
    projectId: projectPath,
    title: "New session",
    agentId: "build",
    mode: "build",
    status: "idle",
    modelId,
    createdAt: now,
    updatedAt: now,
  }
}

export async function launchTui(options: TuiOptions): Promise<void> {
  const detail = options.sessionId ? await options.client.getSession(options.sessionId) : undefined
  const config = await options.client.getConfig().catch(() => undefined)
  if (config?.theme) setActiveTheme(config.theme)
  const session = detail?.session ?? makeDraftSession(options.projectPath, config?.defaultModel)

  const renderer = await createCliRenderer({ exitOnCtrlC: true })
  const destroyed = new Promise<void>((resolveDestroyed) => {
    renderer.on(CliRenderEvents.DESTROY, () => resolveDestroyed())
  })

  await render(
    () => (
      <App
        client={options.client}
        session={session}
        projectPath={options.projectPath}
        initial={{
          blocks: detail ? blocksFromDetail(detail) : [],
          themeName: config?.theme,
          draft: !detail,
        }}
      />
    ),
    renderer,
  )
  await destroyed
}
