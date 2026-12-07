import { relative, resolve } from "node:path"
import { redactText, resolveWithin, toPosix } from "@lavocode/util"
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
  pattern: (input, ctx) => {
    const command = input.command.trim()
    if (!input.cwd) return `bash(${command})`
    const root = resolve(ctx?.root ?? process.cwd())
    const cwd = resolveWithin(root, input.cwd)
    return `bash(${command} in ${toPosix(relative(root, cwd)) || "."})`
  },
  async execute(input, ctx) {
    const cwd = resolveWithin(ctx.root, input.cwd ?? ".")
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, input.timeoutMs)
    const onAbort = () => controller.abort()
    ctx.signal?.addEventListener("abort", onAbort, { once: true })
    let output = ""
    let truncated = false
    try {
      const proc = Bun.spawn(["bash", "-lc", input.command], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        signal: controller.signal,
        env: { ...process.env, LAVOCODE_ACTIVE: "1" },
      })
      // Bound captured output while the command is still running. Buffering the
      // full stdout/stderr first lets a runaway command exhaust process memory
      // long before the MAX_OUTPUT trim below has a chance to run.
      let remaining = MAX_OUTPUT
      const capture = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
        const reader = stream.getReader()
        const decoder = new TextDecoder()
        let text = ""
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = decoder.decode(value, { stream: true })
            if (remaining <= 0) {
              truncated = true
              proc.kill()
              break
            }
            const slice = chunk.length > remaining ? chunk.slice(0, remaining) : chunk
            text += slice
            remaining -= slice.length
            if (slice.length < chunk.length) {
              truncated = true
              proc.kill()
              break
            }
          }
        } finally {
          try {
            await reader.cancel()
          } catch {
            // The stream may already be closed after the process is killed.
          }
        }
        return text
      }
      const [stdout, stderr] = await Promise.all([capture(proc.stdout), capture(proc.stderr)])
      const exit = await proc.exited
      if (timedOut) {
        // Aborting the spawn kills the child, so `proc.exited` resolves with a
        // signal exit code instead of rejecting. Report the timeout explicitly.
        output = `Command timed out after ${input.timeoutMs}ms`
      } else if (controller.signal.aborted) {
        output = "Command interrupted"
      } else {
        output = `${stdout}${stderr ? `\n${stderr}` : ""}`.trim()
        if (exit !== 0 && !truncated) output += `\n\nexit code: ${exit}`
      }
    } catch (error) {
      if (timedOut) output = `Command timed out after ${input.timeoutMs}ms`
      else if (controller.signal.aborted) output = "Command interrupted"
      else output = `Command failed: ${String(error)}`
    } finally {
      clearTimeout(timeout)
      ctx.signal?.removeEventListener("abort", onAbort)
    }
    const trimmed = truncated || output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n...[truncated]` : output
    return redactText(trimmed)
  },
}
