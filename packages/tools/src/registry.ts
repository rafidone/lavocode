import {
  isBlockedToolCall,
  PLAN_MODE_DENIAL,
  planModeDenies,
  redactForOutput,
  SAFETY_TOOL_REFUSAL,
} from "@lavocode/core"
import type { ToolCall, ToolId } from "@lavocode/schema"
import { newId } from "@lavocode/schema"
import { z } from "zod"
import { bashTool } from "./bash.js"
import { applyPatchTool, editTool, readTool, writeTool } from "./files.js"
import { globTool, grepTool } from "./search.js"
import { taskTool } from "./task.js"
import type { ToolContext, ToolDefinition, ToolExecution } from "./types.js"

const ALL: ToolDefinition[] = [readTool, writeTool, editTool, applyPatchTool, grepTool, globTool, bashTool, taskTool]

export function toolDefinitions(mode: "build" | "plan", modelSupportsTools = true): ToolDefinition[] {
  if (!modelSupportsTools) return []
  if (mode === "plan") {
    return ALL.filter((tool) => ["read", "grep", "glob", "bash", "task"].includes(tool.id)).map((tool) =>
      tool.id === "bash"
        ? {
            ...tool,
            description:
              "Run read-only shell commands for inspection (for example ls, pwd, git status, git diff). State-changing commands are blocked in Plan mode.",
          }
        : tool,
    )
  }
  return ALL
}

const ParameterSchema = z.object({
  // Zod emits "integer" for z.number().int(); advertise it as the JSON number primitive.
  type: z.enum(["string", "number", "integer", "boolean", "array", "object"]),
  description: z.string().optional(),
})

export function openAIToolDefinitions(mode: "build" | "plan", modelSupportsTools = true) {
  return toolDefinitions(mode, modelSupportsTools).map((tool) => {
    // Zod owns field types and optionality; io:"input" treats defaulted fields as optional.
    const schema = z.toJSONSchema(tool.schema, { io: "input" })
    const properties: Record<string, { type: string; description: string }> = {}
    for (const [key, value] of Object.entries(schema.properties ?? {})) {
      const parameter = ParameterSchema.safeParse(value)
      if (parameter.success) {
        properties[key] = {
          type: parameter.data.type === "integer" ? "number" : parameter.data.type,
          description: parameter.data.description ?? key,
        }
      }
    }
    return {
      name: tool.id,
      description: tool.description,
      parameters: {
        type: "object",
        properties,
        required: schema.required ?? [],
      },
    }
  })
}

export async function executeTool(
  tool: ToolDefinition,
  rawArgs: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolExecution> {
  const call: ToolCall = {
    id: ctx.call?.id ?? newId("call"),
    sessionId: ctx.sessionId,
    messageId: ctx.call?.messageId ?? newId("msg"),
    tool: tool.id as ToolId,
    label: tool.label,
    args: rawArgs,
    status: "running",
    createdAt: Date.now(),
    finishedAt: null,
  }
  if (isBlockedToolCall(tool.id, rawArgs, ctx.root)) {
    ctx.store.addToolCall({ ...call, status: "denied" })
    ctx.store.finishToolCall(call.id, "denied", SAFETY_TOOL_REFUSAL)
    return { call: { ...call, status: "denied" }, result: SAFETY_TOOL_REFUSAL, ok: false }
  }
  let input: unknown
  let pattern: string
  try {
    input = tool.schema.parse(rawArgs)
    pattern = tool.pattern(input, ctx)
  } catch (error) {
    const message = redactForOutput(error instanceof Error ? error.message : String(error))
    ctx.store.addToolCall(call)
    ctx.store.finishToolCall(call.id, "error", message)
    return { call: { ...call, status: "error" }, result: message, ok: false }
  }
  const mode = ctx.mode ?? ctx.store.getSession(ctx.sessionId)?.mode ?? "build"
  if (mode === "plan" && planModeDenies(tool.id, pattern)) {
    ctx.store.addToolCall({ ...call, status: "denied" })
    ctx.store.finishToolCall(call.id, "denied", PLAN_MODE_DENIAL)
    return { call: { ...call, status: "denied" }, result: PLAN_MODE_DENIAL, ok: false }
  }
  const answer = await ctx.permissions.request(
    {
      sessionId: ctx.sessionId,
      tool: tool.id,
      pattern,
      reason: "",
    },
    mode,
  )
  if (answer.decision === "deny") {
    ctx.store.addToolCall({ ...call, status: "denied" })
    ctx.store.finishToolCall(call.id, "denied", "Permission denied")
    return { call: { ...call, status: "denied" }, result: "Permission denied", ok: false }
  }
  ctx.store.addToolCall(call)
  try {
    const result = redactForOutput(await tool.execute(input, ctx))
    ctx.store.finishToolCall(call.id, "completed", result)
    return { call: { ...call, status: "completed" }, result, ok: true }
  } catch (error) {
    const message = redactForOutput(error instanceof Error ? error.message : String(error))
    ctx.store.finishToolCall(call.id, "error", message)
    return { call: { ...call, status: "error" }, result: message, ok: false }
  }
}
