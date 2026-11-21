import { z } from "zod"

export const SessionStatus = z.enum(["idle", "running", "interrupted", "error"])
export type SessionStatus = z.infer<typeof SessionStatus>

export const Mode = z.enum(["build", "plan"])
export type Mode = z.infer<typeof Mode>

export const Role = z.enum(["user", "assistant", "system", "tool"])
export type Role = z.infer<typeof Role>

export const PartType = z.enum(["text", "reasoning", "tool_call", "tool_result", "context", "error"])
export type PartType = z.infer<typeof PartType>

export const Session = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  agentId: z.string(),
  mode: Mode,
  status: SessionStatus,
  modelId: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Session = z.infer<typeof Session>

export const Message = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: Role,
  parentId: z.string().nullable(),
  createdAt: z.number(),
})
export type Message = z.infer<typeof Message>

export const Part = z.object({
  id: z.string(),
  messageId: z.string(),
  type: PartType,
  text: z.string(),
  toolCallId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.number(),
})
export type Part = z.infer<typeof Part>

export const PromptInput = z.object({
  sessionId: z.string().optional(),
  projectPath: z.string(),
  text: z.string().min(1),
  agentId: z.string().default("build"),
  mode: Mode.optional(),
  modelId: z.string().optional(),
  idempotencyKey: z.string().optional(),
})
export type PromptInput = z.infer<typeof PromptInput>
