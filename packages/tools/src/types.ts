import type { PermissionBroker, SessionStore } from "@lavocode/core"
import type { Config, ToolCall, ToolId, ToolLabel } from "@lavocode/schema"
import { z } from "zod"

export type ToolContext = {
  config: Config
  store: SessionStore
  permissions: PermissionBroker
  root: string
  sessionId: string
  mode?: "build" | "plan"
  signal?: AbortSignal
  call?: { id: string; messageId: string }
  task?: (prompt: string, agentId: string) => Promise<string>
}

export type ToolDefinition<Schema extends z.ZodType = z.ZodType> = {
  id: ToolId
  label: ToolLabel
  description: string
  schema: Schema
  pattern: (input: z.infer<Schema>, ctx?: ToolContext) => string
  execute: (input: z.infer<Schema>, ctx: ToolContext) => Promise<string>
}

export type ToolExecution = {
  call: ToolCall
  result: string
  ok: boolean
}
