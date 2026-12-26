import type { Config, PermissionAnswer, PermissionDecision, PermissionRequest } from "@lavocode/schema"
import { newId } from "@lavocode/schema"
import type { EventBus } from "../session/events.js"
import type { SessionStore } from "../session/store.js"
import { evaluatePermission, permissionReason } from "./engine.js"

type Pending = {
  request: PermissionRequest
  resolve: (answer: PermissionAnswer) => void
  timer: Timer
}

export class PermissionBroker {
  private readonly pending = new Map<string, Pending>()

  constructor(
    private readonly config: Config,
    private readonly store: SessionStore,
    private readonly bus: EventBus,
  ) {}

  async request(
    input: Omit<PermissionRequest, "id" | "createdAt">,
    requestedMode?: "build" | "plan",
  ): Promise<PermissionAnswer> {
    const mode = requestedMode ?? this.store.getSession(input.sessionId)?.mode ?? "build"
    const decision = evaluatePermission(this.config, this.store, input, mode)
    const answer: PermissionAnswer = { id: newId("per"), decision, remember: false }
    if (decision !== "ask") {
      this.store.appendEvent({
        type: "permission.resolved",
        id: answer.id,
        sessionId: input.sessionId,
        decision,
      })
      return answer
    }
    const request: PermissionRequest = {
      ...input,
      id: answer.id,
      createdAt: Date.now(),
      reason: permissionReason(decision, input.pattern),
    }
    this.store.appendEvent({ type: "permission.requested", sessionId: request.sessionId, request })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.id)
        this.store.appendEvent({
          type: "permission.resolved",
          sessionId: request.sessionId,
          id: request.id,
          decision: "deny",
        })
        resolve({ id: request.id, decision: "deny", remember: false })
      }, this.config.permissionTimeoutMs)
      this.pending.set(request.id, { request, resolve, timer })
    })
  }

  answer(id: string, decision: PermissionDecision, remember: boolean): boolean {
    const pending = this.pending.get(id)
    if (!pending) return false
    clearTimeout(pending.timer)
    this.pending.delete(id)
    if (remember && decision === "allow") this.store.grantPermission(pending.request.sessionId, pending.request.pattern)
    this.store.appendEvent({
      type: "permission.resolved",
      sessionId: pending.request.sessionId,
      id,
      decision,
    })
    pending.resolve({ id, decision, remember })
    return true
  }

  cancelSession(sessionId: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.request.sessionId !== sessionId) continue
      clearTimeout(pending.timer)
      this.pending.delete(id)
      this.store.appendEvent({
        type: "permission.resolved",
        sessionId,
        id,
        decision: "deny",
      })
      pending.resolve({ id, decision: "deny", remember: false })
    }
  }

  cancelAll(): void {
    for (const sessionId of new Set([...this.pending.values()].map((item) => item.request.sessionId))) {
      this.cancelSession(sessionId)
    }
  }
}
