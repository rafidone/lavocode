import { z } from "zod"
import { PermissionDecision } from "./config.js"
import { ToolId } from "./tool.js"

export const PermissionRequest = z.object({
  id: z.string(),
  sessionId: z.string(),
  tool: ToolId,
  pattern: z.string(),
  reason: z.string(),
  createdAt: z.number(),
})
export type PermissionRequest = z.infer<typeof PermissionRequest>

export const PermissionAnswer = z.object({
  id: z.string(),
  decision: PermissionDecision,
  remember: z.boolean().default(false),
})
export type PermissionAnswer = z.infer<typeof PermissionAnswer>
