import { z } from "zod"
import type { ToolDefinition } from "./types.js"

export const TaskInput = z.object({
  prompt: z.string().min(1),
  agent: z.string().default("general"),
})

export const taskTool: ToolDefinition<typeof TaskInput> = {
  id: "task",
  label: "Task",
  description: "Launch a subagent for multistep research.",
  schema: TaskInput,
  pattern: (input) => `task(${input.agent})`,
  async execute(input, ctx) {
    if (!ctx.task) return "Subagent execution is unavailable in this context"
    return ctx.task(input.prompt, input.agent)
  },
}
