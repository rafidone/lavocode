import { z } from "zod"
import { Mode, Part, Session, SessionStatus } from "./session.js"
import { PermissionRequest } from "./permission.js"
import { ToolCall } from "./tool.js"
import { ModelInfo } from "./provider.js"

export const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.created"), session: Session }),
  z.object({ type: z.literal("session.updated"), session: Session }),
  z.object({ type: z.literal("session.cleared"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.compacting"),
    sessionId: z.string(),
    phase: z.enum(["start", "end"]),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("session.compacted"),
    sessionId: z.string(),
    before: z.number(),
    after: z.number(),
    summary: z.string(),
    reason: z.string().optional(),
  }),
  z.object({ type: z.literal("session.status"), sessionId: z.string(), status: SessionStatus }),
  z.object({ type: z.literal("message.updated"), messageId: z.string(), sessionId: z.string(), role: z.string() }),
  z.object({ type: z.literal("part.updated"), part: Part }),
  z.object({ type: z.literal("model.changed"), sessionId: z.string(), modelId: z.string() }),
  z.object({ type: z.literal("model.stream.started"), sessionId: z.string(), modelId: z.string(), at: z.number() }),
  z.object({ type: z.literal("model.stream.delta"), sessionId: z.string(), text: z.string() }),
  z.object({ type: z.literal("reasoning.delta"), sessionId: z.string(), text: z.string() }),
  z.object({ type: z.literal("model.stream.finished"), sessionId: z.string(), reason: z.string() }),
  z.object({
    type: z.literal("usage.updated"),
    sessionId: z.string(),
    inputTokens: z.number(),
    outputTokens: z.number(),
  }),
  z.object({ type: z.literal("tool.call.started"), sessionId: z.string(), call: ToolCall }),
  z.object({
    type: z.literal("tool.call.finished"),
    sessionId: z.string(),
    callId: z.string(),
    ok: z.boolean(),
    output: z.string(),
  }),
  z.object({ type: z.literal("permission.requested"), sessionId: z.string(), request: PermissionRequest }),
  z.object({
    type: z.literal("permission.resolved"),
    sessionId: z.string(),
    id: z.string(),
    decision: z.enum(["allow", "ask", "deny"]),
  }),
  z.object({ type: z.literal("agent.mode.changed"), sessionId: z.string(), mode: Mode }),
  z.object({ type: z.literal("context.updated"), sessionId: z.string(), text: z.string() }),
  z.object({ type: z.literal("models.updated"), models: z.array(ModelInfo) }),
  z.object({ type: z.literal("status.updated"), sessionId: z.string(), text: z.string() }),
  z.object({ type: z.literal("error.raised"), sessionId: z.string().optional(), message: z.string() }),
])
export type Event = z.infer<typeof Event>
export type EventType = Event["type"]
