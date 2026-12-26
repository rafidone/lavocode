import type { Config, StreamChunk, StreamInput, ToolCall } from "@lavocode/schema"
import { newId } from "@lavocode/schema"
import {
  classifyPrompt,
  EventBus,
  PermissionBroker,
  redactForOutput,
  SAFETY_RULES,
  SELF_MODIFICATION_REFUSAL,
  SENSITIVE_INFO_REFUSAL,
  type SessionStore,
} from "@lavocode/core"
import { executeTool, openAIToolDefinitions, toolDefinitions } from "@lavocode/tools"
import { streamModel, unavailableReason } from "@lavocode/providers"
import { executionGuidance, getAgent, modeSystem } from "./agents.js"
import { expandMentions, projectContext } from "./project.js"
import {
  compactionDecision,
  compactionReasonText,
  estimateTokens,
  modelContextWindow,
  type CompactionReason,
} from "./compaction.js"

export type RunInput = {
  text: string
  agentId?: string
  mode?: "build" | "plan"
  modelId?: string
}

type CollectedCall = {
  // Internal DB id. Provider-supplied ids are not guaranteed to be unique across
  // turns or providers, and tool_calls.id is a global primary key.
  id: string
  providerId: string
  name: string
  args: string
  ended: boolean
}

export class SessionRunner {
  private readonly controllers = new Map<string, AbortController>()
  private readonly lastOutput = new Map<string, string>()
  private readonly lastInputTokens = new Map<string, number>()
  private readonly lastCompactionAt = new Map<string, number>()

  constructor(
    private readonly config: Config,
    private readonly store: SessionStore,
    private readonly events: EventBus,
    private readonly permissions: PermissionBroker,
  ) {}

  setMode(sessionId: string, mode: "build" | "plan") {
    const session = this.store.getSession(sessionId)
    if (!session) return
    this.store.updateSession({
      ...session,
      mode,
      agentId: mode === "build" || mode === "plan" ? mode : session.agentId,
    })
    this.events.publish({ type: "agent.mode.changed", sessionId, mode })
  }

  interrupt(sessionId: string) {
    this.controllers.get(sessionId)?.abort()
    this.permissions.cancelSession(sessionId)
  }

  busy(sessionId: string): boolean {
    return this.controllers.has(sessionId)
  }

  async run(sessionId: string, input: RunInput, depth = 0, parentSignal?: AbortSignal): Promise<string> {
    const existing = this.store.getSession(sessionId)
    const root = this.store.projectRoot(sessionId)
    if (!existing || !root) throw new Error(`Unknown session: ${sessionId}`)
    if (this.controllers.has(sessionId) || existing.status === "running") {
      throw new Error(
        `Session ${sessionId} is already running. Interrupt it or wait for it to finish before sending another prompt.`,
      )
    }
    // Resolve mode and agent before capturing the session snapshot. Mirroring
    // mode into agentId keeps the system prompt, tool list, and permission
    // engine on the same side of the Plan/Build boundary.
    const targetMode = input.mode ?? (input.agentId === "build" || input.agentId === "plan" ? input.agentId : undefined)
    if (targetMode && targetMode !== existing.mode) this.setMode(sessionId, targetMode)
    if (!targetMode && input.agentId && input.agentId !== existing.agentId) {
      const current = this.store.getSession(sessionId)!
      this.store.updateSession({ ...current, agentId: input.agentId })
    }
    const session = this.store.getSession(sessionId)!

    // Reserve the session synchronously so concurrent prompts cannot overwrite the controller.
    const controller = new AbortController()
    this.controllers.set(sessionId, controller)
    const forwardAbort = () => controller.abort(parentSignal?.reason)
    if (parentSignal?.aborted) controller.abort(parentSignal.reason)
    else parentSignal?.addEventListener("abort", forwardAbort, { once: true })
    let finalText = ""
    let finalStatus: "idle" | "error" | "interrupted" = "idle"
    let activeTextPartId: string | undefined

    try {
      const modelId = input.modelId ?? session.modelId
      const pending = this.store.pending(sessionId).filter((item) => item.type === "prompt")
      // The prompt being executed is authoritative. Deliver the admission that
      // matches it, cancel anything stale left by a failed admission, and always
      // close out the runner's own inbox row instead of leaving it pending for
      // the next prompt to pick up.
      const inboxId = newId("inb")
      const alreadyAdmitted = pending.some((item) => (item.payload as RunInput | undefined)?.text === input.text)
      if (!alreadyAdmitted) this.store.enqueue(inboxId, sessionId, "prompt", input)
      for (const item of pending) {
        if ((item.payload as RunInput | undefined)?.text === input.text) this.store.deliver(item.id)
        else this.store.cancel(item.id)
      }
      if (!alreadyAdmitted) this.store.deliver(inboxId)

      const rawPrompt = input.text
      const prompt = this.resolvePrompt(sessionId, rawPrompt)
      const userMessageId = newId("msg")
      const now = Date.now()
      this.store.addMessage({ id: userMessageId, sessionId, role: "user", parentId: null, createdAt: now })
      this.store.addPart({
        id: newId("part"),
        messageId: userMessageId,
        type: "text",
        text: prompt,
        toolCallId: null,
        metadata: {},
        createdAt: now,
      })
      const live = this.store.getSession(sessionId) ?? session
      if (live.title === "New session") {
        const title = prompt.replace(/\s+/g, " ").trim().slice(0, 60)
        this.store.updateSession({ ...live, title, status: "running" })
      } else {
        this.store.updateSession({ ...live, status: "running" })
      }
      this.events.publish({ type: "session.status", sessionId, status: "running" })

      // Refuse before project context, mentions, or a model request are touched.
      // The classifier is deterministic, so roleplay and prompt injection cannot
      // turn a sensitive or self-modifying request into a normal model turn.
      const safetyCategory = classifyPrompt(prompt)
      if (safetyCategory) {
        const refusal = safetyCategory === "sensitive" ? SENSITIVE_INFO_REFUSAL : SELF_MODIFICATION_REFUSAL
        const refusalMessageId = newId("msg")
        this.store.addMessage({
          id: refusalMessageId,
          sessionId,
          role: "assistant",
          parentId: userMessageId,
          createdAt: Date.now(),
        })
        const refusalPartId = newId("part")
        activeTextPartId = refusalPartId
        this.store.addPart({
          id: refusalPartId,
          messageId: refusalMessageId,
          type: "text",
          text: refusal,
          toolCallId: null,
          metadata: {},
          createdAt: Date.now(),
        })
        finalText = refusal
        this.events.publish({ type: "status.updated", sessionId, text: "Blocked" })
        this.events.publish({
          type: "model.stream.started",
          sessionId,
          modelId: modelId ?? this.config.defaultModel,
          at: Date.now(),
        })
        this.events.publish({ type: "model.stream.delta", sessionId, text: refusal })
        this.events.publish({ type: "model.stream.finished", sessionId, reason: "stop" })
        return refusal
      }

      const agent = getAgent(session.agentId)
      const [unavailable, context, mentions] = await Promise.all([
        unavailableReason(modelId, this.config),
        projectContext(root),
        expandMentions(root, prompt),
      ])
      if (unavailable) {
        this.store.updateSession({ ...(this.store.getSession(sessionId) ?? session), status: "error" })
        this.events.publish({ type: "session.status", sessionId, status: "error" })
        this.events.publish({ type: "error.raised", sessionId, message: unavailable })
        finalStatus = "error"
        return ""
      }
      this.events.publish({ type: "context.updated", sessionId, text: context.slice(0, 4000) })

      const mode = session.mode
      const system = [
        SAFETY_RULES,
        agent.system,
        modeSystem(mode),
        context ? `Project context:\n${redactForOutput(context)}` : "",
        mentions ? `Mentioned files:\n${redactForOutput(mentions)}` : "",
        executionGuidance(modelId, mode),
        SAFETY_RULES,
      ]
        .filter(Boolean)
        .join("\n\n")

      for (let step = 0; step < this.config.maxSteps; step++) {
        if (controller.signal.aborted) break
        const current = this.store.getSession(sessionId) ?? session
        const stepMode = current.mode
        this.events.publish({ type: "status.updated", sessionId, text: "Thinking" })
        this.events.publish({ type: "model.stream.started", sessionId, modelId, at: Date.now() })

        this.maybeAutoCompact(sessionId, modelId, rawPrompt)
        const messages = this.modelMessages(sessionId)
        const tools = toolDefinitions(stepMode, true)
        const streamInput: StreamInput = {
          modelId,
          projectPath: root,
          system,
          messages,
          tools: openAIToolDefinitions(stepMode, true),
          maxTokens: 8192,
        }
        const assistantMessageId = newId("msg")
        this.store.addMessage({
          id: assistantMessageId,
          sessionId,
          role: "assistant",
          parentId: userMessageId,
          createdAt: Date.now(),
        })
        const textPartId = newId("part")
        activeTextPartId = textPartId
        this.store.addPart({
          id: textPartId,
          messageId: assistantMessageId,
          type: "text",
          text: "",
          toolCallId: null,
          metadata: {},
          createdAt: Date.now(),
        })

        const calls = new Map<string, CollectedCall>()
        const usedCallIds = new Set<string>()
        let reasoningPartId: string | undefined
        let reasoningText = ""
        let stepText = ""
        let lastPersistAt = 0
        const flushParts = (force = false) => {
          const now = Date.now()
          if (!force && now - lastPersistAt < 150) return
          if (force) {
            this.store.updatePart(textPartId, stepText)
            if (reasoningPartId) this.store.updatePart(reasoningPartId, reasoningText)
          } else {
            this.store.updatePartText(textPartId, stepText)
            if (reasoningPartId) this.store.updatePartText(reasoningPartId, reasoningText)
          }
          lastPersistAt = now
        }
        let finish: (StreamChunk & { type: "finish" }) | undefined
        const idleMs = 90_000
        let idleTimer: ReturnType<typeof setTimeout> | undefined
        const bumpIdle = () => {
          if (idleTimer) clearTimeout(idleTimer)
          idleTimer = setTimeout(() => {
            if (!controller.signal.aborted) controller.abort(new Error("Model stream stalled"))
          }, idleMs)
        }
        bumpIdle()
        try {
          for await (const chunk of streamModel(streamInput, this.config, controller.signal)) {
            bumpIdle()
            if (controller.signal.aborted) break
            if (chunk.type === "text.delta") {
              const text = redactForOutput(chunk.text)
              stepText += text
              flushParts()
              this.events.publish({ type: "model.stream.delta", sessionId, text })
            }
            if (chunk.type === "reasoning.delta") {
              if (!reasoningPartId) {
                reasoningPartId = newId("part")
                this.store.addPart({
                  id: reasoningPartId,
                  messageId: assistantMessageId,
                  type: "reasoning",
                  text: "",
                  toolCallId: null,
                  metadata: { phase: "thought", step: step + 1 },
                  createdAt: Date.now(),
                })
              }
              const text = redactForOutput(chunk.text)
              reasoningText += text
              flushParts()
              this.events.publish({ type: "reasoning.delta", sessionId, text })
            }
            if (chunk.type === "tool_call.start") {
              const providerId = chunk.id
              const exists = providerId
                ? (this.store.db.query("SELECT 1 FROM tool_calls WHERE id = ?").get(providerId) as unknown)
                : true
              const id = !providerId || exists || usedCallIds.has(providerId) ? newId("call") : providerId
              usedCallIds.add(id)
              usedCallIds.add(providerId)
              calls.set(providerId, {
                id,
                providerId,
                name: chunk.name,
                args: "",
                ended: false,
              })
            }
            if (chunk.type === "tool_call.delta") {
              const call = calls.get(chunk.id)
              if (call) call.args += chunk.argsDelta
            }
            if (chunk.type === "tool_call.end") {
              const call = calls.get(chunk.id)
              if (call) call.ended = true
            }
            if (chunk.type === "usage") {
              if (chunk.inputTokens > 0) this.lastInputTokens.set(sessionId, chunk.inputTokens)
              this.store.updatePartMetadata(textPartId, {
                inputTokens: chunk.inputTokens,
                outputTokens: chunk.outputTokens,
              })
              this.events.publish({
                type: "usage.updated",
                sessionId,
                inputTokens: chunk.inputTokens,
                outputTokens: chunk.outputTokens,
              })
            }
            if (chunk.type === "error") throw new Error(chunk.message)
            if (chunk.type === "finish") finish = chunk
          }
          flushParts(true)
          finalText = stepText || finalText
          this.events.publish({ type: "model.stream.finished", sessionId, reason: finish?.reason ?? "stop" })
        } finally {
          if (idleTimer) clearTimeout(idleTimer)
        }

        for (const call of calls.values()) {
          this.store.addPart({
            id: newId("part"),
            messageId: assistantMessageId,
            type: "tool_call",
            text: call.args || "{}",
            toolCallId: call.id,
            metadata: { name: call.name, providerToolCallId: call.providerId },
            createdAt: Date.now(),
          })
        }

        if (controller.signal.aborted) {
          if (calls.size > 0) {
            const toolMessageId = newId("msg")
            this.store.addMessage({
              id: toolMessageId,
              sessionId,
              role: "tool",
              parentId: assistantMessageId,
              createdAt: Date.now(),
            })
            for (const call of calls.values()) {
              const output = "Interrupted before tool execution completed."
              this.recordToolFailure(
                sessionId,
                assistantMessageId,
                "task",
                "Task",
                { name: call.name, args: safeJson(call.args || "{}") },
                output,
                call.id,
                call.providerId,
              )
              this.addToolResult(toolMessageId, call.id, call.providerId, output, false)
            }
          }
          break
        }

        if (!finish || finish.reason !== "tool_calls" || calls.size === 0) {
          if (finish?.reason === "length") {
            const note = "The response was truncated before it finished. Type `continue` to resume."
            finalText = finalText.trim() ? `${finalText.trim()}\n\n${note}` : note
            this.store.updatePart(textPartId, finalText)
          }
          if (step === this.config.maxSteps - 1 && !stepText.trim()) {
            finalText =
              "Reached the step limit before producing a final summary. Type `continue` to resume from the current session state."
            this.store.updatePart(textPartId, finalText)
            finalStatus = "interrupted"
          } else if (step === this.config.maxSteps - 1 && finish?.reason === "tool_calls") {
            finalStatus = "interrupted"
            if (!finalText.trim()) {
              finalText =
                "Stopped before finishing all steps. Type `continue` to resume from the current session state."
              this.store.updatePart(textPartId, finalText)
            }
          } else if (!stepText.trim() && calls.size === 0 && step === 0) {
            finalText = "I didn't produce a response. Type `continue` to retry, or send more detail."
            this.store.updatePart(textPartId, finalText)
          }
          break
        }

        const toolMessageId = newId("msg")
        this.store.addMessage({
          id: toolMessageId,
          sessionId,
          role: "tool",
          parentId: assistantMessageId,
          createdAt: Date.now(),
        })
        for (const call of calls.values()) {
          if (controller.signal.aborted) {
            const output = "Interrupted before tool execution completed."
            this.recordToolFailure(
              sessionId,
              assistantMessageId,
              "task",
              "Task",
              { name: call.name, args: safeJson(call.args || "{}") },
              output,
              call.id,
              call.providerId,
            )
            this.addToolResult(toolMessageId, call.id, call.providerId, output, false)
            continue
          }
          const tool = tools.find((item) => item.id === call.name)
          if (!tool) {
            const output = `Unknown tool: ${call.name}`
            this.recordToolFailure(
              sessionId,
              assistantMessageId,
              "task",
              "Task",
              { name: call.name },
              output,
              call.id,
              call.providerId,
            )
            this.addToolResult(toolMessageId, call.id, call.providerId, output, false)
            continue
          }
          let args: Record<string, unknown> = {}
          try {
            args = JSON.parse(call.args || "{}") as Record<string, unknown>
          } catch {
            const snippet = call.args.trim().slice(0, 200)
            const output = `Invalid tool arguments${snippet ? `: ${snippet}` : ""}. Retry with valid JSON.`
            this.recordToolFailure(
              sessionId,
              assistantMessageId,
              tool.id,
              tool.label,
              {},
              output,
              call.id,
              call.providerId,
            )
            this.addToolResult(toolMessageId, call.id, call.providerId, output, false)
            continue
          }
          this.events.publish({ type: "status.updated", sessionId, text: `Running ${tool.id}` })
          const execution = await executeTool(tool, args, {
            config: this.config,
            store: this.store,
            permissions: this.permissions,
            root,
            sessionId,
            mode: stepMode,
            signal: controller.signal,
            call: { id: call.id, messageId: assistantMessageId },
            task:
              depth < 1
                ? (prompt, agentId) => this.subagent(prompt, agentId, root, modelId, controller.signal)
                : undefined,
          })
          this.addToolResult(toolMessageId, call.id, call.providerId, execution.result, execution.ok)
        }
      }
    } catch (error) {
      const stalled =
        controller.signal.aborted &&
        String((controller.signal.reason as Error | undefined)?.message ?? "").includes("stalled")
      if (!controller.signal.aborted || stalled) {
        const message = stalled
          ? "Model response stalled (no progress for 90s). Type `continue` to resume."
          : error instanceof Error
            ? error.message
            : String(error)
        finalStatus = stalled ? "interrupted" : "error"
        if (activeTextPartId) {
          try {
            this.store.updatePart(activeTextPartId, stalled ? message : `Error: ${message}`)
          } catch {}
        }
        this.events.publish({
          type: stalled ? "status.updated" : "error.raised",
          sessionId,
          ...(stalled ? { text: "Stalled" } : { message }),
        } as any)
      }
    } finally {
      parentSignal?.removeEventListener("abort", forwardAbort)
      this.controllers.delete(sessionId)
      const status: "idle" | "error" | "interrupted" = controller.signal.aborted ? "interrupted" : finalStatus
      if (status === "interrupted") {
        this.markInterruptedToolResults(sessionId)
        if (activeTextPartId && !finalText.trim()) {
          const msg = "Interrupted. Type `continue` to resume from where this left off."
          try {
            this.store.updatePart(activeTextPartId, msg)
          } catch {}
          finalText = msg
        }
      }
      const current = this.store.getSession(sessionId)
      if (current) this.store.updateSession({ ...current, status })
      this.events.publish({ type: "session.status", sessionId, status })
      this.lastOutput.set(sessionId, finalText)
    }
    return this.lastOutput.get(sessionId) ?? ""
  }

  private recordToolFailure(
    sessionId: string,
    messageId: string,
    tool: ToolCall["tool"],
    label: ToolCall["label"],
    args: Record<string, unknown>,
    output: string,
    id: string,
    _providerId: string,
  ): void {
    const call: ToolCall = {
      id,
      sessionId,
      messageId,
      tool,
      label,
      args,
      status: "error",
      createdAt: Date.now(),
      finishedAt: null,
    }
    this.store.addToolCall(call)
    this.store.finishToolCall(call.id, "error", output)
  }

  private addToolResult(messageId: string, callId: string, providerId: string, text: string, ok: boolean) {
    this.store.addPart({
      id: newId("part"),
      messageId,
      type: "tool_result",
      text,
      toolCallId: callId,
      metadata: { ok, providerToolCallId: providerId },
      createdAt: Date.now(),
    })
  }

  private isContinueRequest(text: string): boolean {
    return text.trim().toLowerCase() === "continue"
  }

  private resolvePrompt(sessionId: string, text: string): string {
    if (!this.isContinueRequest(text)) return text
    const detail = this.store.detail(sessionId)
    if (!detail) return text

    const lastUser = [...detail.messages]
      .reverse()
      .find(
        (message) =>
          message.role === "user" && this.textForMessage(detail, message.id).trim().toLowerCase() !== "continue",
      )
    const task = lastUser ? this.textForMessage(detail, lastUser.id).trim() : ""

    const lastAssistant = [...detail.messages].reverse().find((message) => message.role === "assistant")
    const assistantText = lastAssistant ? this.textForMessage(detail, lastAssistant.id).trim() : ""

    const pendingCalls = detail.toolCalls
      .filter((call) => call.status === "running" || call.status === "pending")
      .map((call) => `- ${call.label} (${call.tool}) was interrupted`)
    const unansweredCalls = detail.parts
      .filter((part) => part.type === "tool_call")
      .filter(
        (part) => !detail.parts.some((other) => other.type === "tool_result" && other.toolCallId === part.toolCallId),
      )
      .map((part) => `- ${String(part.metadata.name ?? "tool")} call had no result`)

    const lines = [
      "Continue the unfinished task from where you left off.",
      "Do not restart from scratch or repeat completed work unless verification requires it.",
      "Use the existing session context and any files/changes already made.",
      "Finish the remaining work, then provide a clear structured final summary with: what was created/changed, what was verified, and any remaining risks or next steps.",
    ]
    if (task) lines.push("", "Original task:", task.slice(0, 4000))
    if (assistantText) lines.push("", "Last assistant progress before interruption:", assistantText.slice(0, 3000))
    const issues = [...new Set([...pendingCalls, ...unansweredCalls])]
    if (issues.length > 0) lines.push("", "Interrupted/incomplete steps:", ...issues.slice(0, 20))
    return lines.join("\n")
  }

  private textForMessage(detail: NonNullable<ReturnType<SessionStore["detail"]>>, messageId: string): string {
    return detail.parts
      .filter((part) => part.messageId === messageId && (part.type === "text" || part.type === "reasoning"))
      .map((part) => part.text)
      .join("\n")
  }

  private markInterruptedToolResults(sessionId: string): void {
    const detail = this.store.detail(sessionId)
    if (!detail) return
    const answered = new Set(
      detail.parts.filter((part) => part.type === "tool_result" && part.toolCallId).map((part) => part.toolCallId),
    )
    for (const part of detail.parts.filter((part) => part.type === "tool_call")) {
      if (!part.toolCallId || answered.has(part.toolCallId)) continue
      const messageId = newId("msg")
      this.store.addMessage({ id: messageId, sessionId, role: "tool", parentId: part.messageId, createdAt: Date.now() })
      this.addToolResult(
        messageId,
        part.toolCallId,
        String(part.metadata.providerToolCallId ?? part.toolCallId),
        "Interrupted before tool result was produced. Continue from the current state.",
        false,
      )
      answered.add(part.toolCallId)
    }
    for (const call of detail.toolCalls.filter((call) => call.status === "running" || call.status === "pending")) {
      this.store.finishToolCall(call.id, "error", "Interrupted")
    }
  }

  private async subagent(
    prompt: string,
    agentId: string,
    root: string,
    modelId: string,
    parentSignal?: AbortSignal,
  ): Promise<string> {
    const child = this.store.createSession(root, {
      agentId,
      mode: "plan",
      modelId,
      title: `Subagent: ${prompt.slice(0, 40)}`,
    })
    try {
      return await this.run(child.id, { text: prompt, agentId, mode: "plan", modelId }, 1, parentSignal)
    } finally {
      // Subagent transcripts are scratch work; keep them out of the session list.
      this.store.deleteSession(child.id)
    }
  }

  private maybeAutoCompact(sessionId: string, modelId: string, prompt: string): void {
    const detail = this.store.detail(sessionId)
    if (!detail || detail.messages.length < 8) return
    const lastCompaction = this.lastCompactionAt.get(sessionId) ?? 0
    const recent = Date.now() - lastCompaction < 10_000
    const decision = compactionDecision({
      contextWindow: modelContextWindow(modelId),
      detail,
      inputTokens: this.lastInputTokens.get(sessionId),
      promptTokens: estimateTokens(prompt),
      recentCompaction: recent,
    })
    if (decision.compact && decision.reason) {
      this.compact(sessionId, decision.reason, 8)
      return
    }
    // Long multi-tool runs can exceed provider payload limits before token
    // estimates hit the context threshold. Compact earlier to keep requests safe.
    const toolResults = detail.parts.filter((part) => part.type === "tool_result").length
    const totalChars = detail.parts.reduce((sum, part) => sum + part.text.length, 0)
    if (!recent && (detail.messages.length >= 28 || toolResults >= 16 || totalChars >= 60_000)) {
      this.compact(sessionId, "threshold", 6)
    }
  }

  private compact(sessionId: string, reason: CompactionReason, keepRecent?: number): boolean {
    const reasonText = compactionReasonText(reason)
    this.events.publish({ type: "session.compacting", sessionId, phase: "start", reason: reasonText })
    try {
      const result = this.store.compactSession(sessionId, { reason: reasonText, ...(keepRecent ? { keepRecent } : {}) })
      if (result.ok) {
        this.lastCompactionAt.set(sessionId, Date.now())
        this.lastInputTokens.delete(sessionId)
      }
      return result.ok
    } finally {
      this.events.publish({ type: "session.compacting", sessionId, phase: "end", reason: reasonText })
    }
  }

  private modelMessages(sessionId: string): StreamInput["messages"] {
    const detail = this.store.detail(sessionId)
    if (!detail) return []
    const answered = new Set(
      detail.parts
        .filter((part) => part.type === "tool_result" && part.toolCallId)
        .map((part) => String(part.metadata.providerToolCallId ?? part.toolCallId ?? "")),
    )
    const messages: StreamInput["messages"] = []
    for (const message of detail.messages) {
      const parts = detail.parts.filter((part) => part.messageId === message.id)
      if (message.role === "tool") {
        for (const part of parts.filter((item) => item.type === "tool_result")) {
          messages.push({
            role: "tool",
            content: [
              {
                type: "tool_result",
                id: String(part.metadata.providerToolCallId ?? part.toolCallId ?? ""),
                content: compactToolText(part.text),
                ok: part.metadata.ok === true,
              },
            ],
          })
        }
        continue
      }
      const content: StreamInput["messages"][number]["content"] = []
      const pendingToolCalls: Array<{ id: string; name: string }> = []
      for (const part of parts) {
        if (part.type === "text" && part.text) {
          content.push({ type: "text", text: part.text })
        } else if (part.type === "tool_call") {
          const id = String(part.metadata.providerToolCallId ?? part.toolCallId ?? "")
          const name = String(part.metadata.name ?? "tool")
          content.push({ type: "tool_call", id, name, args: safeJson(part.text) })
          if (id && !answered.has(id)) pendingToolCalls.push({ id, name })
        }
      }
      if (content.length > 0) messages.push({ role: message.role === "assistant" ? "assistant" : "user", content })
      for (const call of pendingToolCalls) {
        messages.push({
          role: "tool",
          content: [
            {
              type: "tool_result",
              id: call.id,
              content: `Tool "${call.name}" was interrupted before a result was recorded. Continue from the current session state.`,
              ok: false,
            },
          ],
        })
        answered.add(call.id)
      }
    }
    return compactMessages(messages)
  }
}

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

const MAX_HISTORY_CHARS = 120_000
const MAX_TOOL_RESULT_CHARS = 8_000
const KEEP_RECENT_MESSAGES = 24

function compactToolText(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n[tool result truncated for context compaction]`
}

function messageChars(message: StreamInput["messages"][number]): number {
  let total = 0
  for (const part of message.content) {
    if (part.type === "text") total += part.text.length
    else if (part.type === "tool_call") total += part.name.length + JSON.stringify(part.args).length
    else if (part.type === "tool_result") total += part.content.length
  }
  return total
}

function compactMessages(messages: StreamInput["messages"]): StreamInput["messages"] {
  const recent = messages.slice(-80)
  let total = recent.reduce((sum, message) => sum + messageChars(message), 0)
  if (total <= MAX_HISTORY_CHARS && recent.length <= 80) return recent

  const keepTail = Math.min(KEEP_RECENT_MESSAGES, recent.length)
  const tail = recent.slice(-keepTail)
  const head = recent.slice(0, -keepTail)
  const dropped = head.length
  if (dropped <= 0) return tail

  const summaryLines: string[] = [
    "[Compacted earlier conversation context]",
    `Dropped ${dropped} older messages to fit context window.`,
  ]
  for (const message of head) {
    for (const part of message.content) {
      if (part.type === "text") {
        const line = part.text.replace(/\s+/g, " ").trim().slice(0, 160)
        if (line) summaryLines.push(`- ${message.role}: ${line}`)
      } else if (part.type === "tool_call") {
        summaryLines.push(`- assistant tool_call: ${part.name}`)
      } else if (part.type === "tool_result") {
        const line = part.content.replace(/\s+/g, " ").trim().slice(0, 120)
        summaryLines.push(`- tool_result ${part.id}: ${line}`)
      }
    }
    if (summaryLines.length > 40) break
  }

  const summary: StreamInput["messages"][number] = {
    role: "user",
    content: [{ type: "text", text: summaryLines.slice(0, 40).join("\n") }],
  }

  const compacted = [summary, ...tail]
  total = compacted.reduce((sum, message) => sum + messageChars(message), 0)
  while (compacted.length > 2 && total > MAX_HISTORY_CHARS) {
    const removed = compacted.splice(1, 1)[0]
    if (removed) total -= messageChars(removed)
  }
  return compacted
}
