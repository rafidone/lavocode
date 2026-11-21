import { z } from "zod"

export const ToolId = z.enum(["read", "write", "edit", "apply_patch", "grep", "glob", "bash", "task"])
export type ToolId = z.infer<typeof ToolId>

export const ToolLabel = z.enum(["Read", "Write", "Edit", "Grep", "Glob", "Bash", "Task"])
export type ToolLabel = z.infer<typeof ToolLabel>

export const ToolCall = z.object({
  id: z.string(),
  sessionId: z.string(),
  messageId: z.string(),
  tool: ToolId,
  label: ToolLabel,
  args: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "running", "completed", "denied", "error"]).default("pending"),
  createdAt: z.number(),
  finishedAt: z.number().nullable().default(null),
})
export type ToolCall = z.infer<typeof ToolCall>

export const ToolResult = z.object({
  callId: z.string(),
  ok: z.boolean(),
  output: z.string(),
  error: z.string().optional(),
})
export type ToolResult = z.infer<typeof ToolResult>
