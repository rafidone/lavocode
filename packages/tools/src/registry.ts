import type { ToolCall, ToolId } from "@lavocode/schema"
import { newId } from "@lavocode/schema"
import { bashTool } from "./bash.js"
import { applyPatchTool, editTool, readTool, writeTool } from "./files.js"
import { globTool, grepTool } from "./search.js"
import { taskTool } from "./task.js"
import type { ToolContext, ToolDefinition, ToolExecution } from "./types.js"

const ALL: ToolDefinition[] = [readTool, writeTool, editTool, applyPatchTool, grepTool, globTool, bashTool, taskTool]

export function toolDefinitions(mode: "build" | "plan", modelSupportsTools = true): ToolDefinition[] {
  if (!modelSupportsTools) return []
  if (mode === "plan") return ALL.filter((tool) => ["read", "grep", "glob", "task"].includes(tool.id))
  return ALL
}

export function openAIToolDefinitions(mode: "build" | "plan", modelSupportsTools = true) {
  return toolDefinitions(mode, modelSupportsTools).map((tool) => ({
    name: tool.id,
    description: tool.description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        Object.entries((tool.schema as unknown as { shape: Record<string, { description?: string }> }).shape).map(
          ([key, value]) => [key, { type: inferType(value), description: value.description ?? key }],
        ),
      ),
      required: [],
    },
  }))
}

function inferType(schema: unknown): string {
  const name = (schema as { constructor?: { name?: string } }).constructor?.name ?? ""
  if (name.includes("Number")) return "number"
  if (name.includes("Boolean")) return "boolean"
  if (name.includes("Array")) return "array"
  return "string"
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
  let input: unknown
  let pattern: string
  try {
    input = tool.schema.parse(rawArgs)
    pattern = tool.pattern(input)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.store.addToolCall(call)
    ctx.store.finishToolCall(call.id, "error", message)
    return { call: { ...call, status: "error" }, result: message, ok: false }
  }
  const answer = await ctx.permissions.request({
    sessionId: ctx.sessionId,
    tool: tool.id,
    pattern,
    reason: "",
  })
  if (answer.decision === "deny") {
    ctx.store.addToolCall({ ...call, status: "denied" })
    ctx.store.finishToolCall(call.id, "denied", "Permission denied")
    return { call: { ...call, status: "denied" }, result: "Permission denied", ok: false }
  }
  ctx.store.addToolCall(call)
  try {
    const result = await tool.execute(input, ctx)
    ctx.store.finishToolCall(call.id, "completed", result)
    return { call: { ...call, status: "completed" }, result, ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.store.finishToolCall(call.id, "error", message)
    return { call: { ...call, status: "error" }, result: message, ok: false }
  }
}
