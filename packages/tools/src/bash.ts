import { redactText } from "@lavocode/util"
import { z } from "zod"
import type { ToolDefinition } from "./types.js"

export const BashInput = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().min(100).max(600000).default(120000),
})

const MAX_OUTPUT = 60_000

export const bashTool: ToolDefinition<typeof BashInput> = {
  id: "bash",
  label: "Bash",
  description: "Run a shell command with timeout and cancellation.",
  schema: BashInput,
  pattern: (input) => `bash(${input.command.trim()})`,
  async execute(input, ctx) {
    const cwd = input.cwd ? (await import("node:path")).resolve(ctx.root, input.cwd) : ctx.root
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), input.timeoutMs)
    const onAbort = () => controller.abort()
    ctx.signal?.addEventListener("abort", onAbort, { once: true })
    let output = ""
    try {
      const proc = Bun.spawn(["bash", "-lc", input.command], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        signal: controller.signal,
        env: { ...process.env, LAVOCODE_ACTIVE: "1" },
      })
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      const exit = await proc.exited
      output = `${stdout}${stderr ? `\n${stderr}` : ""}`.trim()
      if (exit !== 0) output += `\n\nexit code: ${exit}`
    } catch (error) {
      output = controller.signal.aborted ? "Command interrupted" : `Command failed: ${String(error)}`
    } finally {
      clearTimeout(timeout)
      ctx.signal?.removeEventListener("abort", onAbort)
    }
    const trimmed = output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n...[truncated]` : output
    return redactText(trimmed)
  },
}
