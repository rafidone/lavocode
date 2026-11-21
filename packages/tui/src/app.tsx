import { createSignal, For, onCleanup, onMount } from "solid-js"
import { createCliRenderer, CliRenderEvents, type InputRenderable, type SelectRenderable } from "@opentui/core"
import { render, onAnimationTick } from "@opentui/solid"
import {
  ProviderId,
  type Event,
  type PermissionRequest,
  type PermissionDecision,
  type Mode,
  type Session,
} from "@lavocode/schema"
import { LavocodeClient } from "@lavocode/client"
import { formatElapsed, nucleusFrame, theme } from "@lavocode/theme"

export type TrailItem = {
  id: string
  label: string
  status: string
}

// OpenTUI's Solid renderer inserts an orphan "" text node for falsy <Show>.
function one<T>(value: T | undefined): T[] {
  return value ? [value] : []
}

export type TuiClient = Pick<
  LavocodeClient,
  "events" | "answerPermission" | "interrupt" | "models" | "connect" | "prompt" | "setMode" | "files"
>

export type AppInitialState = {
  lines?: string[]
  streamText?: string
  status?: string
  mode?: Mode
  modelId?: string
  elapsed?: number
  busy?: boolean
  trail?: TrailItem[]
  permission?: PermissionRequest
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

export function App(props: AppProps) {
  const [lines, setLines] = createSignal(props.initial?.lines ?? [])
  const [streamText, setStreamText] = createSignal(props.initial?.streamText ?? "")
  const [status, setStatus] = createSignal(props.initial?.status ?? "Ready")
  const [mode, setMode] = createSignal<Mode>(props.initial?.mode ?? props.session.mode)
  const [modelId, setModelId] = createSignal(props.initial?.modelId ?? props.session.modelId)
  const [tick, setTick] = createSignal(0)
  const [elapsed, setElapsed] = createSignal(props.initial?.elapsed ?? 0)
  const [busy, setBusy] = createSignal(props.initial?.busy ?? false)
  const [trail, setTrail] = createSignal<TrailItem[]>(props.initial?.trail ?? [])
  const [permission, setPermission] = createSignal<PermissionRequest | undefined>(props.initial?.permission)
  const [mentions, setMentions] = createSignal<string[]>(props.initial?.mentions ?? [])
  const [mentionIndex, setMentionIndex] = createSignal(props.initial?.mentionIndex ?? 0)
  let inputRef: InputRenderable | undefined
  let permissionRef: SelectRenderable | undefined
  let startedAt = 0

  const appendLine = (line: string) => setLines((current) => [...current, line].slice(-300))

  const answer = async (decision: PermissionDecision, remember = false) => {
    const request = permission()
    if (!request) return
    setPermission(undefined)
    try {
      await props.client.answerPermission(request.id, { decision, remember })
    } catch (error) {
      appendLine(`Permission answer failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    inputRef?.focus()
  }

  const finishRun = () => {
    const text = streamText()
    if (text) appendLine(text)
    setStreamText("")
    setBusy(false)
    setStatus("Ready")
    if (startedAt > 0) setElapsed(Date.now() - startedAt)
    inputRef?.focus()
  }

  const refreshMentions = async () => {
    const value = inputRef?.value ?? ""
    const at = value.lastIndexOf("@")
    if (at < 0) {
      setMentions([])
      return
    }
    const query = value.slice(at + 1)
    if (query.includes(" ") || query.toLowerCase() === "general") {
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
    if (!selected || !inputRef) return false
    const value = inputRef.value
    const at = value.lastIndexOf("@")
    inputRef.value = at < 0 ? `${value}@${selected} ` : `${value.slice(0, at)}@${selected} `
    setMentions([])
    inputRef.focus()
    return true
  }

  const applyEvent = (event: Event) => {
    if ("sessionId" in event && event.sessionId !== props.session.id) return
    switch (event.type) {
      case "session.status": {
        if (event.status === "running") {
          startedAt ||= Date.now()
          setBusy(true)
          setStatus("Working")
        } else {
          finishRun()
        }
        break
      }
      case "model.stream.started": {
        startedAt ||= event.at
        setModelId(event.modelId)
        setStatus(`Streaming ${event.modelId}`)
        break
      }
      case "model.stream.delta":
        setStreamText((current) => current + event.text)
        break
      case "model.stream.finished":
        break
      case "tool.call.started":
        setTrail((current) => [...current, { id: event.call.id, label: event.call.label, status: "running" }].slice(-8))
        break
      case "tool.call.finished":
        setTrail((current) =>
          current.map((item) => (item.id === event.callId ? { ...item, status: event.ok ? "done" : "failed" } : item)),
        )
        break
      case "permission.requested":
        setPermission(event.request)
        permissionRef?.focus()
        break
      case "permission.resolved":
        if (event.sessionId === props.session.id && permission()?.id === event.id) setPermission(undefined)
        break
      case "agent.mode.changed":
        setMode(event.mode)
        break
      case "status.updated":
        setStatus(event.text)
        break
      case "error.raised":
        appendLine(`error: ${event.message}`)
        setBusy(false)
        break
      case "context.updated":
        if (event.text) setStatus("Project context loaded")
        break
      default:
        break
    }
  }

  const submit = async (value: string) => {
    if (mentions().length > 0 && insertMention()) return
    const text = value.trim()
    if (!text) return
    if (inputRef) inputRef.value = ""
    const general = /^@general\s+([\s\S]+)$/i.exec(text)
    if (/^@general(?:\s|$)/i.test(text) && !general) {
      appendLine("Usage: @general <task>")
      return
    }
    const promptText = general?.[1]?.trim() ?? text
    const agentId = general ? "general" : undefined
    if (!promptText) {
      appendLine("Usage: @general <task>")
      return
    }
    if (text.startsWith("/")) {
      const [command, ...args] = text.split(/\s+/)
      if (command === "/models") {
        const models = await props.client.models()
        appendLine(`Models (${models.length}):`)
        for (const item of models) appendLine(`  ${item.id} — ${item.name} [${item.costTier}]`)
        return
      }
      if (command === "/connect") {
        const parsed = ProviderId.safeParse(args[0])
        if (!parsed.success || !args[1]) {
          appendLine("Usage: /connect <provider> <api-key|->")
          return
        }
        await props.client.connect({ provider: parsed.data, apiKey: args[1] === "-" ? undefined : args[1] })
        appendLine(`Connected ${parsed.data}`)
        return
      }
      if (command === "/help") {
        appendLine(
          "Commands: /models, /connect <provider> <key>, /help. @general <task> runs the research subagent. Tab toggles mode. Esc interrupts.",
        )
        return
      }
      appendLine(`Unknown command: ${command}`)
      return
    }
    appendLine(`> ${promptText}`)
    startedAt = Date.now()
    setElapsed(0)
    setTrail([])
    setBusy(true)
    setStatus("Working")
    try {
      await props.client.prompt(props.session.id, { text: promptText, agentId })
    } catch (error) {
      appendLine(`Prompt failed: ${error instanceof Error ? error.message : String(error)}`)
      setBusy(false)
    }
  }

  const toggleMode = async () => {
    const next: Mode = mode() === "build" ? "plan" : "build"
    setMode(next)
    appendLine(`Mode: ${next}`)
    try {
      await props.client.setMode(props.session.id, { mode: next })
    } catch (error) {
      appendLine(`Mode switch failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  onMount(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of props.client.events(controller.signal)) applyEvent(event)
      } catch (error) {
        if (!controller.signal.aborted)
          appendLine(`Event stream closed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })()
    inputRef?.focus()
    onCleanup(() => controller.abort())
  })

  onAnimationTick(12, () => {
    setTick((value) => value + 1)
    if (busy() && startedAt > 0) setElapsed(Date.now() - startedAt)
  })

  return (
    <box width="100%" height="100%" backgroundColor={theme.background} flexDirection="column" padding={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between" height={3}>
        <box flexDirection="row" gap={1}>
          <text fg={theme.text}>lavocode</text>
          <text fg={theme.textFaint}>/</text>
          <text fg={theme.text}>{mode()}</text>
        </box>
        <text fg={theme.textMuted}>{modelId()}</text>
        <text fg={theme.accent}>{nucleusFrame(tick())}</text>
        <text fg={theme.textMuted}>{formatElapsed(elapsed())}</text>
      </box>

      <scrollbox flexGrow={1} backgroundColor={theme.surface} border borderColor={theme.border} padding={1}>
        <For each={lines()}>{(line) => <text fg={theme.text}>{line}</text>}</For>
        <For each={one(streamText() || undefined)}>{(text) => <text fg={theme.text}>{text}</text>}</For>
      </scrollbox>

      <box flexDirection="row" height={1} gap={2}>
        <text fg={theme.textMuted}>{status()}</text>
        <For each={trail()}>
          {(item) => (
            <text fg={item.status === "failed" ? theme.error : theme.textMuted}>
              {item.label} {item.status === "running" ? "…" : item.status === "done" ? "✓" : "✗"}
            </text>
          )}
        </For>
      </box>

      <box height={1} flexDirection="row" justifyContent="space-between">
        <text fg={theme.textFaint}>
          Tab: {mode() === "build" ? "switch to plan" : "switch to build"} @: mention /: commands
        </text>
        <text fg={theme.textFaint}>esc to interrupt</text>
      </box>

      <input
        ref={(element) => {
          inputRef = element ?? undefined
        }}
        focused={!permission()}
        placeholder="Ask Lavocode, or type /help"
        textColor={theme.text}
        backgroundColor={theme.surfaceRaised}
        placeholderColor={theme.textFaint}
        onSubmit={(value) => void submit(value)}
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
          if (key.sequence === "@" || key.name === "@") {
            queueMicrotask(() => void refreshMentions())
            return
          }
          if (key.name === "tab") {
            void toggleMode()
          } else if (key.name === "escape") {
            void props.client.interrupt(props.session.id)
          } else if (mentions().length > 0) {
            queueMicrotask(() => void refreshMentions())
          }
        }}
      />

      {mentions().length > 0 ? (
        <box
          position="absolute"
          left="10%"
          top="55%"
          width="80%"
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
      ) : null}

      <For each={one(permission())}>
        {(request) => (
          <box
            position="absolute"
            left="25%"
            top="30%"
            width="50%"
            height={14}
            backgroundColor={theme.surfaceRaised}
            border
            borderColor={theme.borderStrong}
            padding={1}
            flexDirection="column"
            gap={1}
          >
            <text fg={theme.text}>Permission required</text>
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
                if (index === 0) void answer("allow")
                else if (index === 1) void answer("allow", true)
                else void answer("deny")
              }}
            />
          </box>
        )}
      </For>
    </box>
  )
}

export async function launchTui(options: TuiOptions): Promise<void> {
  const detail = options.sessionId ? await options.client.getSession(options.sessionId) : undefined
  const session = detail?.session ?? (await options.client.createSession({ projectPath: options.projectPath }))
  const initialLines = (detail?.parts ?? [])
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)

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
        initial={{ lines: initialLines }}
      />
    ),
    renderer,
  )
  await destroyed
}
