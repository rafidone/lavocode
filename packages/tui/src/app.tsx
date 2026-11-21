import { createEffect, createMemo, createSignal, For, onCleanup, onMount } from "solid-js"
import {
  createCliRenderer,
  CliRenderEvents,
  type InputRenderable,
  type ScrollBoxRenderable,
  type SelectRenderable,
  type TextareaRenderable,
} from "@opentui/core"
import { onAnimationTick, render, useKeyboard, useTerminalDimensions } from "@opentui/solid"
import {
  ProviderId,
  newId,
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
import { formatElapsed, nucleusFrame, theme } from "@lavocode/theme"

export type BlockStatus = "running" | "streaming" | "done" | "error"

export type Block = {
  id: string
  kind: "user" | "assistant" | "tool" | "system"
  text: string
  title?: string
  status?: BlockStatus
  modelId?: string
  startedAt?: number
  finishedAt?: number
  inputTokens?: number
  outputTokens?: number
  detail?: string
  callId?: string
  tone?: "error" | "info"
}

export type Option = {
  label: string
  value: string
  hint?: string
}

export type Overlay =
  | { kind: "commands" }
  | { kind: "models" }
  | { kind: "connect"; initial?: string }
  | { kind: "resume" }
  | { kind: "text"; title: string; text: string }
  | { kind: "permission"; request: PermissionRequest }

export type TuiClient = Pick<
  LavocodeClient,
  | "events"
  | "answerPermission"
  | "interrupt"
  | "models"
  | "connect"
  | "prompt"
  | "setMode"
  | "setModel"
  | "clearSession"
  | "exportSession"
  | "permissions"
  | "files"
  | "getSession"
  | "listSessions"
  | "context"
>

export type AppInitialState = {
  blocks?: Block[]
  status?: string
  mode?: Mode
  modelId?: string
  elapsed?: number
  busy?: boolean
  overlay?: Overlay
  options?: Option[]
  contextText?: string
  mentions?: string[]
  mentionIndex?: number
}

export type AppProps = {
  client: TuiClient
  session: Session
  projectPath: string
  initial?: AppInitialState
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
  return id.length > 16 ? `${id.slice(0, 12)}…${id.slice(-3)}` : id
}

function statusMark(status: BlockStatus | undefined): string {
  if (status === "running" || status === "streaming") return "◌"
  if (status === "error") return "✗"
  return "✓"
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
      blocks.push({
        id: newId("blk"),
        kind: "assistant",
        title: "Lavocode",
        text,
        status: "done",
        modelId: detail.session.modelId,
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
  { label: "/help", value: "/help", hint: "commands and keybindings" },
  { label: "/models", value: "/models", hint: "choose a model" },
  { label: "/connect", value: "/connect", hint: "connect a provider" },
  { label: "/clear", value: "/clear", hint: "clear this conversation" },
  { label: "/resume", value: "/resume", hint: "switch sessions" },
  { label: "/export", value: "/export", hint: "export as Markdown" },
  { label: "/context", value: "/context", hint: "show project context" },
  { label: "/permissions", value: "/permissions", hint: "show permission rules" },
]

const HELP_TEXT = `Commands
  /help          Show this help
  /models        Choose a model from free, BYOK, or Ollama providers
  /connect       Connect a provider: /connect openai <api-key> or /connect lavocode <url>
  /clear         Clear the current conversation
  /resume        Switch to another local session
  /export        Export the current session as Markdown
  /context       Show the project context loaded from AGENTS.md
  /permissions   Show permission rules and session grants

Keybindings
  enter          Send prompt
  shift+enter    Insert newline
  tab            Toggle build / plan mode
  esc            Interrupt the active run
  @              Mention a file, or use @general <task> for the research agent
  / or ctrl+p    Open the command palette
  ctrl+c         Exit Lavocode`

const PROMPT_KEY_BINDINGS: Array<{ name: string; action: "submit" | "newline"; shift?: boolean }> = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "linefeed", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
]

export function App(props: AppProps) {
  const dimensions = useTerminalDimensions()
  const [session, setSession] = createSignal(props.session)
  const sessionId = () => session().id
  const [blocks, setBlocks] = createSignal<Block[]>(props.initial?.blocks ?? [])
  const [status, setStatus] = createSignal(props.initial?.status ?? "Ready")
  const [mode, setMode] = createSignal<Mode>(props.initial?.mode ?? props.session.mode)
  const [modelId, setModelId] = createSignal(props.initial?.modelId ?? props.session.modelId)
  const [tick, setTick] = createSignal(0)
  const [elapsed, setElapsed] = createSignal(props.initial?.elapsed ?? 0)
  const [busy, setBusy] = createSignal(props.initial?.busy ?? false)
  const [overlay, setOverlay] = createSignal<Overlay | undefined>(props.initial?.overlay)
  const [options, setOptions] = createSignal<Option[]>(props.initial?.options ?? [])
  const [overlayQuery, setOverlayQuery] = createSignal("")
  const [overlayIndex, setOverlayIndex] = createSignal(0)
  const [modelsCache, setModelsCache] = createSignal<ModelInfo[]>([])
  const [contextText, setContextText] = createSignal(props.initial?.contextText ?? "")
  const [mentions, setMentions] = createSignal<string[]>(props.initial?.mentions ?? [])
  const [mentionIndex, setMentionIndex] = createSignal(props.initial?.mentionIndex ?? 0)

  let promptRef: TextareaRenderable | undefined
  let overlayInputRef: InputRenderable | undefined
  let permissionRef: SelectRenderable | undefined
  let scrollRef: ScrollBoxRenderable | undefined
  let startedAt = 0
  let currentAssistantId: string | undefined

  const toolTrail = createMemo(() =>
    blocks()
      .filter((block) => block.kind === "tool")
      .slice(-5),
  )
  const lastAssistant = createMemo(() => [...blocks()].reverse().find((block) => block.kind === "assistant"))
  const permissionRequest = () => {
    const current = overlay()
    return current?.kind === "permission" ? current.request : undefined
  }
  const filteredOptions = createMemo(() => {
    const query = overlayQuery().trim().toLowerCase()
    if (!query) return options().slice(0, 8)
    return options()
      .filter((option) => `${option.label} ${option.hint ?? ""} ${option.value}`.toLowerCase().includes(query))
      .slice(0, 8)
  })
  const wide = createMemo(() => dimensions().width >= 110)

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

  const appendBlock = (block: Block) => setBlocks((current) => [...current, block].slice(-240))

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

  const closeOverlay = () => {
    setOverlay(undefined)
    setOptions([])
    setOverlayQuery("")
    setOverlayIndex(0)
    focusPrompt()
  }

  const openTextOverlay = (title: string, text: string) => {
    setOverlay({ kind: "text", title, text })
    setOptions([])
    setOverlayQuery("")
    setOverlayIndex(0)
  }

  const openOverlay = (next: Overlay, nextOptions: Option[] = [], query = "") => {
    setOverlay(next)
    setOptions(nextOptions)
    setOverlayQuery(query)
    setOverlayIndex(0)
    focusOverlayInput()
  }

  const finishRun = (finalStatus: "idle" | "error" | "interrupted" = "idle") => {
    if (currentAssistantId) {
      updateBlock(currentAssistantId, {
        status: finalStatus === "error" ? "error" : "done",
        finishedAt: Date.now(),
      })
      currentAssistantId = undefined
    }
    if (startedAt > 0) setElapsed(Date.now() - startedAt)
    startedAt = 0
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
    setMentions([])
    promptRef.focus()
    return true
  }

  const openCommands = () => {
    if (mentions().length > 0) setMentions([])
    openOverlay({ kind: "commands" }, COMMANDS)
  }

  const openModels = async () => {
    openOverlay({ kind: "models" }, [{ label: "Loading models…", value: "" }])
    try {
      const models = await props.client.models()
      setModelsCache(models)
      if (overlay()?.kind !== "models") return
      if (models.length === 0) {
        setOptions([{ label: "No models available — use /connect", value: "" }])
        return
      }
      setOptions(
        models.map((model) => ({
          label: model.name,
          value: model.id,
          hint: `${model.provider} · ${model.costTier}`,
        })),
      )
    } catch (error) {
      closeOverlay()
      systemBlock(`Unable to list models: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const selectModel = async (modelIdValue: string) => {
    if (!modelIdValue) return
    closeOverlay()
    try {
      const updated = await props.client.setModel(sessionId(), { modelId: modelIdValue })
      setSession(updated)
      setModelId(updated.modelId)
      setStatus(`Model: ${modelIdValue}`)
    } catch (error) {
      systemBlock(`Model switch failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const openResume = async () => {
    openOverlay({ kind: "resume" }, [{ label: "Loading sessions…", value: "" }])
    try {
      const sessions = await props.client.listSessions()
      if (overlay()?.kind !== "resume") return
      if (sessions.length === 0) {
        setOptions([{ label: "No sessions found", value: "" }])
        return
      }
      setOptions(
        sessions.map((item) => ({
          label: item.title,
          value: item.id,
          hint: `${item.mode} · ${item.status} · ${shortId(item.id)}`,
        })),
      )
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
      setSession(detail.session)
      setMode(detail.session.mode)
      setModelId(detail.session.modelId)
      setBlocks(blocksFromDetail(detail))
      setContextText("")
      setElapsed(0)
      setBusy(false)
      setStatus("Ready")
      currentAssistantId = undefined
      void props.client
        .context(props.projectPath)
        .then((result) => setContextText(result.text))
        .catch(() => {})
    } catch (error) {
      systemBlock(`Unable to resume session: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const connectProvider = async (input: string) => {
    const [providerName, value] = input.trim().split(/\s+/)
    const parsed = ProviderId.safeParse(providerName)
    if (!parsed.success || !value || value === "-") {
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
      setStatus(`Connected ${provider}`)
      if (provider === "lavocode") {
        const current = session()
        setSession({ ...current, modelId: current.modelId })
      }
    } catch (error) {
      systemBlock(`Connection failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const clearConversation = async () => {
    closeOverlay()
    try {
      const result = await props.client.clearSession(sessionId())
      if (!result.ok) throw new Error("Session not found")
      setBlocks([])
      currentAssistantId = undefined
      setBusy(false)
      setElapsed(0)
      setContextText("")
      setStatus("Conversation cleared")
    } catch (error) {
      systemBlock(`Clear failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const exportConversation = async () => {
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
      const result = await props.client.permissions({ sessionId: sessionId() })
      openTextOverlay("Permissions", result.text)
    } catch (error) {
      systemBlock(`Permissions failed: ${error instanceof Error ? error.message : String(error)}`, "error")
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
        openOverlay({ kind: "connect", initial: args.join(" ") })
        return
      case "/clear":
        await clearConversation()
        return
      case "/resume":
        await openResume()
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
      default:
        systemBlock(`Unknown command: ${command ?? raw}. Run /help for available commands.`, "error")
    }
  }

  const submitPrompt = async () => {
    const value = promptRef?.plainText ?? ""
    if (mentions().length > 0 && insertMention()) return
    const text = value.trim()
    if (!text) return
    promptRef?.setText("")

    if (text.startsWith("/")) {
      await runCommand(text)
      return
    }

    const general = /^@general\s+([\s\S]+)$/i.exec(text)
    if (/^@general(?:\s|$)/i.test(text) && !general) {
      systemBlock("Usage: @general <task>", "error")
      return
    }
    const promptText = general?.[1]?.trim() ?? text
    if (!promptText) {
      systemBlock("Usage: @general <task>", "error")
      return
    }

    appendBlock({ id: newId("blk"), kind: "user", title: "You", text: promptText })
    const assistantId = newId("blk")
    currentAssistantId = assistantId
    appendBlock({
      id: assistantId,
      kind: "assistant",
      title: "Lavocode",
      text: "",
      status: "streaming",
      modelId: modelId(),
      startedAt: Date.now(),
    })
    startedAt = Date.now()
    setElapsed(0)
    setBusy(true)
    setStatus("Working")
    try {
      await props.client.prompt(sessionId(), { text: promptText, agentId: general ? "general" : undefined })
    } catch (error) {
      finishRun("error")
      systemBlock(`Prompt failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const toggleMode = async () => {
    const next: Mode = mode() === "build" ? "plan" : "build"
    const previous = mode()
    setMode(next)
    setStatus(`${next} mode`)
    try {
      const updated = await props.client.setMode(sessionId(), { mode: next })
      setSession(updated)
    } catch (error) {
      setMode(previous)
      systemBlock(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const interrupt = async () => {
    if (!busy()) return
    setStatus("Interrupting")
    try {
      await props.client.interrupt(sessionId())
    } catch (error) {
      systemBlock(`Interrupt failed: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
  }

  const selectCurrentOption = () => {
    const current = overlay()
    if (current?.kind === "connect") {
      void connectProvider(overlayQuery())
      return
    }
    const option = filteredOptions()[overlayIndex()]
    if (!option?.value) return
    if (current?.kind === "commands") void runCommand(option.value)
    else if (current?.kind === "models") void selectModel(option.value)
    else if (current?.kind === "resume") void resumeSession(option.value)
  }

  const applyEvent = (event: Event) => {
    const eventSessionId = "sessionId" in event ? event.sessionId : "session" in event ? event.session.id : undefined
    if (eventSessionId !== undefined && eventSessionId !== sessionId()) return

    switch (event.type) {
      case "session.created":
        return
      case "session.updated":
        setSession(event.session)
        setMode(event.session.mode)
        setModelId(event.session.modelId)
        return
      case "session.cleared":
        setBlocks([])
        currentAssistantId = undefined
        setBusy(false)
        setElapsed(0)
        setStatus("Conversation cleared")
        return
      case "session.status": {
        if (event.status === "running") {
          startedAt ||= Date.now()
          setBusy(true)
          setStatus("Working")
        } else {
          finishRun(event.status === "error" ? "error" : event.status === "interrupted" ? "interrupted" : "idle")
        }
        return
      }
      case "model.changed":
        setModelId(event.modelId)
        return
      case "model.stream.started":
        startedAt ||= event.at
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
            startedAt: Date.now(),
          })
        }
        setBlocks((current) =>
          current.map((block) =>
            block.id === currentAssistantId ? { ...block, text: block.text + event.text } : block,
          ),
        )
        return
      case "model.stream.finished":
        if (currentAssistantId) {
          updateBlock(currentAssistantId, { status: "done", finishedAt: Date.now() })
        }
        return
      case "usage.updated":
        if (currentAssistantId) {
          updateBlock(currentAssistantId, {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
          })
        }
        return
      case "tool.call.started":
        appendBlock({
          id: newId("blk"),
          kind: "tool",
          title: event.call.label,
          text: JSON.stringify(event.call.args ?? {}),
          status: "running",
          detail: "",
          callId: event.call.id,
        })
        return
      case "tool.call.finished": {
        const target =
          [...blocks()].reverse().find((block) => block.callId === event.callId) ??
          [...blocks()].reverse().find((block) => block.kind === "tool" && !block.finishedAt)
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
        return
      case "context.updated":
        setContextText(event.text)
        return
      case "models.updated":
        setModelsCache(event.models)
        if (overlay()?.kind === "models" && options().every((option) => !option.value)) {
          setOptions(event.models.map((model) => ({ label: model.name, value: model.id, hint: model.provider })))
        }
        return
      case "status.updated":
        setStatus(event.text)
        return
      case "error.raised":
        finishRun("error")
        systemBlock(event.message, "error")
        return
      default:
        return
    }
  }

  onMount(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of props.client.events(controller.signal)) applyEvent(event)
      } catch (error) {
        if (!controller.signal.aborted) {
          systemBlock(`Event stream closed: ${error instanceof Error ? error.message : String(error)}`, "error")
        }
      }
    })()
    void props.client
      .context(props.projectPath)
      .then((result) => setContextText(result.text))
      .catch(() => {})
    if (overlay()?.kind === "permission") queueMicrotask(() => permissionRef?.focus())
    else if (overlay()?.kind === "text" || overlay()?.kind === "permission") queueMicrotask(() => {})
    else if (overlay()) focusOverlayInput()
    else focusPrompt()
    onCleanup(() => controller.abort())
  })

  useKeyboard((key) => {
    const current = overlay()
    if (current?.kind === "text" && (key.name === "escape" || key.name === "return")) {
      key.preventDefault()
      closeOverlay()
      return
    }
    if (current?.kind === "permission" && key.name === "escape") {
      key.preventDefault()
      void answerPermission("deny")
    }
  })

  onAnimationTick(12, () => {
    setTick((value) => value + 1)
    if (busy() && startedAt > 0) setElapsed(Date.now() - startedAt)
  })

  const overlayHeight = () => {
    const current = overlay()
    if (!current) return 0
    if (current.kind === "text") return Math.max(12, Math.floor(dimensions().height * 0.65))
    if (current.kind === "connect") return 12
    if (current.kind === "permission") return 14
    return Math.max(12, Math.min(17, 7 + filteredOptions().length))
  }

  const overlayTitle = () => {
    const current = overlay()
    if (!current) return ""
    if (current.kind === "commands") return "Commands"
    if (current.kind === "models") return `Models (${modelsCache().length})`
    if (current.kind === "connect") return "Connect provider"
    if (current.kind === "resume") return "Resume session"
    if (current.kind === "text") return current.title
    return "Permission required"
  }

  const overlayPlaceholder = () => {
    const current = overlay()
    if (!current) return ""
    if (current.kind === "connect") return "provider key-or-url"
    if (current.kind === "models") return "Filter models…"
    if (current.kind === "resume") return "Filter sessions…"
    return "Filter commands…"
  }

  return (
    <box width="100%" height="100%" backgroundColor={theme.background} flexDirection="column" padding={1} gap={1}>
      <box height={1} flexDirection="row" gap={2} alignItems="center">
        <text fg={theme.text}>lavocode</text>
        <text fg={theme.textFaint}>/</text>
        <text fg={theme.text}>{mode()}</text>
        <text fg={theme.textMuted}>{modelId()}</text>
        <For each={one(busy() ? nucleusFrame(tick()) : undefined)}>
          {(frame) => <text fg={theme.accent}>{frame}</text>}
        </For>
        <text fg={theme.textFaint}>{formatElapsed(elapsed())}</text>
      </box>

      <box flexGrow={1} flexDirection="row" gap={1}>
        <box flexGrow={1} flexDirection="column" gap={1}>
          <scrollbox
            ref={(element) => {
              scrollRef = element ?? undefined
            }}
            flexGrow={1}
            border
            borderColor={theme.border}
            padding={1}
          >
            <For each={one(blocks().length === 0 ? true : undefined)}>
              {() => (
                <box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center" gap={1}>
                  <text fg={theme.accent}>LAVOCODE</text>
                  <text fg={theme.textMuted}>monochrome terminal coding agent</text>
                  <text fg={theme.textFaint}>● • · · ·</text>
                  <text fg={theme.textFaint}>Ask a question, or type /help to see commands</text>
                  <text fg={theme.textFaint}>@general &lt;task&gt; for the research agent</text>
                </box>
              )}
            </For>
            <For each={blocks()}>
              {(block) => (
                <box
                  border
                  borderColor={block.tone === "error" ? theme.borderStrong : theme.border}
                  padding={1}
                  flexDirection="column"
                  gap={1}
                >
                  <box flexDirection="row" gap={1}>
                    <text fg={block.kind === "tool" ? theme.textMuted : theme.text}>
                      {`${block.title ?? block.kind} ${block.status ? statusMark(block.status) : ""}`.trim()}
                    </text>
                    <For each={one(block.modelId)}>{(value) => <text fg={theme.textFaint}>{value}</text>}</For>
                    <For
                      each={one(
                        block.startedAt && block.finishedAt
                          ? formatElapsed(block.finishedAt - block.startedAt)
                          : undefined,
                      )}
                    >
                      {(value) => <text fg={theme.textFaint}>{value}</text>}
                    </For>
                    <For
                      each={one(
                        block.inputTokens !== undefined || block.outputTokens !== undefined
                          ? `↑${block.inputTokens ?? 0} ↓${block.outputTokens ?? 0}`
                          : undefined,
                      )}
                    >
                      {(value) => <text fg={theme.textFaint}>{value}</text>}
                    </For>
                  </box>
                  <For each={one(block.text || undefined)}>
                    {(value) => (
                      <text fg={block.tone === "error" ? theme.error : theme.text} wrapMode="word">
                        {value}
                      </text>
                    )}
                  </For>
                  <For each={one(block.detail ? block.detail.slice(0, 600) : undefined)}>
                    {(value) => (
                      <text fg={theme.textFaint} wrapMode="word">
                        {value}
                      </text>
                    )}
                  </For>
                </box>
              )}
            </For>
          </scrollbox>

          <box height={1} flexDirection="row" gap={2} alignItems="center">
            <text fg={busy() ? theme.accent : theme.textMuted}>{status()}</text>
            <For each={toolTrail()}>
              {(tool) => (
                <text fg={tool.status === "error" ? theme.error : theme.textMuted}>
                  {`${tool.title ?? "tool"} ${statusMark(tool.status)}`}
                </text>
              )}
            </For>
            <For each={one(busy() ? true : undefined)}>{() => <text fg={theme.textFaint}>esc to interrupt</text>}</For>
          </box>

          <box border borderColor={theme.border} padding={1} flexDirection="column" gap={0}>
            <box height={1} flexDirection="row" justifyContent="space-between">
              <text fg={theme.textMuted}>{`${mode()} · ${modelId()}`}</text>
              <text fg={theme.textFaint}>enter send · shift+enter newline</text>
            </box>
            <textarea
              ref={(element) => {
                promptRef = element ?? undefined
              }}
              focused={!overlay()}
              height={2}
              wrapMode="word"
              placeholder="Ask Lavocode, or type / for commands"
              placeholderColor={theme.textFaint}
              textColor={theme.text}
              backgroundColor={theme.surfaceRaised}
              focusedBackgroundColor={theme.surfaceRaised}
              focusedTextColor={theme.text}
              keyBindings={PROMPT_KEY_BINDINGS}
              onSubmit={() => void submitPrompt()}
              onContentChange={(value) =>
                queueMicrotask(
                  () => void refreshMentions(typeof value === "string" ? value : (promptRef?.plainText ?? "")),
                )
              }
              onKeyDown={(key) => {
                if (mentions().length > 0) {
                  if (key.name === "down") {
                    key.preventDefault()
                    setMentionIndex((current) => (current + 1) % mentions().length)
                    return
                  }
                  if (key.name === "up") {
                    key.preventDefault()
                    setMentionIndex((current) => (current - 1 + mentions().length) % mentions().length)
                    return
                  }
                  if (key.name === "escape") {
                    key.preventDefault()
                    setMentions([])
                    return
                  }
                }
                if (key.ctrl && key.name === "p") {
                  key.preventDefault()
                  openCommands()
                  return
                }
                if (key.name === "tab") {
                  key.preventDefault()
                  void toggleMode()
                  return
                }
                if (key.name === "escape") {
                  key.preventDefault()
                  void interrupt()
                  return
                }
                if (key.name === "/" && (promptRef?.plainText ?? "").trim() === "") {
                  key.preventDefault()
                  openCommands()
                }
              }}
            />
          </box>
        </box>

        <For each={wide() ? [true] : []}>
          {() => (
            <box width={34} border borderColor={theme.border} padding={1} flexDirection="column" gap={1}>
              <text fg={theme.text}>Session</text>
              <text fg={theme.textMuted}>{shortId(sessionId())}</text>
              <text fg={theme.textFaint}>{session().title}</text>
              <text fg={theme.text}>Context</text>
              <text fg={theme.textMuted}>{`${contextText().length} chars`}</text>
              <For each={one(lastAssistant())}>
                {(assistant) => (
                  <text fg={theme.textMuted}>
                    {`tokens ↑${assistant.inputTokens ?? 0} ↓${assistant.outputTokens ?? 0}`}
                  </text>
                )}
              </For>
              <text fg={theme.text}>Workspace</text>
              <text fg={theme.textFaint}>{props.projectPath.split("/").at(-1) ?? props.projectPath}</text>
              <text fg={theme.text}>Tools</text>
              <For
                each={toolTrail().length > 0 ? toolTrail() : [{ id: "none", title: "none", status: "done" as const }]}
              >
                {(tool) => <text fg={theme.textMuted}>{`${tool.title ?? "tool"} ${statusMark(tool.status)}`}</text>}
              </For>
            </box>
          )}
        </For>
      </box>

      <box height={1} flexDirection="row" justifyContent="space-between">
        <text fg={theme.textFaint}>tab mode · ctrl+p commands · @ files · / commands</text>
        <text fg={theme.textFaint}>lavocode</text>
      </box>

      <For each={mentions().length > 0 ? [true] : []}>
        {() => (
          <box
            position="absolute"
            left="12%"
            top="50%"
            width="76%"
            height={Math.min(mentions().length + 5, 12)}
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
                  backgroundColor={index() === mentionIndex() ? theme.inverseBackground : theme.surfaceRaised}
                >
                  <text fg={index() === mentionIndex() ? theme.inverseText : theme.textMuted}>{file}</text>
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
            left="18%"
            top="16%"
            width="64%"
            height={overlayHeight()}
            backgroundColor={theme.surfaceRaised}
            border
            borderColor={theme.borderStrong}
            padding={1}
            flexDirection="column"
            gap={1}
          >
            <For each={one(overlay() ? true : undefined)}>{() => <text fg={theme.text}>{overlayTitle()}</text>}</For>

            <For each={one(current.kind === "text" ? current.text : undefined)}>
              {(value) => (
                <scrollbox flexGrow={1} border borderColor={theme.border} padding={1}>
                  <For each={textLines(value)}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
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
                    focusedBackgroundColor={theme.inverseBackground}
                    focusedTextColor={theme.inverseText}
                    selectedBackgroundColor={theme.inverseBackground}
                    selectedTextColor={theme.inverseText}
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
                    onInput={(value) => setOverlayQuery(value)}
                    onChange={(value) => setOverlayQuery(value)}
                    onContentChange={(value) =>
                      setOverlayQuery(typeof value === "string" ? value : (overlayInputRef?.plainText ?? ""))
                    }
                    onSubmit={() => selectCurrentOption()}
                    onKeyDown={(key) => {
                      if (key.name === "escape") {
                        key.preventDefault()
                        closeOverlay()
                        return
                      }
                      if (key.name === "down") {
                        key.preventDefault()
                        setOverlayIndex((index) => (index + 1) % Math.max(filteredOptions().length, 1))
                        return
                      }
                      if (key.name === "up") {
                        key.preventDefault()
                        setOverlayIndex(
                          (index) =>
                            (index - 1 + Math.max(filteredOptions().length, 1)) % Math.max(filteredOptions().length, 1),
                        )
                      }
                    }}
                  />
                  <For each={filteredOptions()}>
                    {(option, index) => (
                      <box
                        height={1}
                        backgroundColor={index() === overlayIndex() ? theme.inverseBackground : theme.surface}
                      >
                        <text fg={index() === overlayIndex() ? theme.inverseText : theme.textMuted}>
                          {`  ${option.label}${option.hint ? `  ${option.hint}` : ""}`}
                        </text>
                      </box>
                    )}
                  </For>
                  <text fg={theme.textFaint}>↑↓ select · enter choose · esc close</text>
                </box>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  )
}

export async function launchTui(options: TuiOptions): Promise<void> {
  const detail = options.sessionId ? await options.client.getSession(options.sessionId) : undefined
  const session = detail?.session ?? (await options.client.createSession({ projectPath: options.projectPath }))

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
        initial={{ blocks: detail ? blocksFromDetail(detail) : [] }}
      />
    ),
    renderer,
  )
  await destroyed
}
