import type { SessionStore } from "@lavocode/core"
import { MODEL_CATALOG } from "@lavocode/providers"

export const DEFAULT_CONTEXT_WINDOW = 200_000
export const COMPACTION_BUFFER_RATIO = 0.15
export const MIN_COMPACTION_BUFFER = 16_000
export const MIN_BUFFER_CONTEXT = 32_000

export type CompactionReason = "manual" | "threshold" | "usage" | "prompt"

type Detail = NonNullable<ReturnType<SessionStore["detail"]>>

/** OpenCode-style headroom: 15% of context, with a 16k floor on 32k+ models. */
export function compactionBuffer(contextWindow: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return MIN_COMPACTION_BUFFER
  const ratioBuffer = Math.floor(contextWindow * COMPACTION_BUFFER_RATIO)
  return Math.max(ratioBuffer, contextWindow >= MIN_BUFFER_CONTEXT ? MIN_COMPACTION_BUFFER : 0)
}

export function compactionThreshold(contextWindow: number): number {
  return Math.max(1, contextWindow - compactionBuffer(contextWindow))
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function modelContextWindow(modelId: string): number {
  return MODEL_CATALOG.find((model) => model.id === modelId)?.contextWindow ?? DEFAULT_CONTEXT_WINDOW
}

export function estimateDetailTokens(detail: Detail): number {
  return estimateTokens(detail.parts.map((part) => part.text).join("\n"))
}

export function isRecentCompaction(detail: Detail): boolean {
  const tail = detail.parts.slice(-8)
  return tail.some((part) => part.metadata.compacted === true)
}

export type CompactionDecision = { compact: boolean; reason?: CompactionReason; threshold: number }

export type CompactionInput = {
  contextWindow: number
  detail: Detail
  inputTokens?: number
  promptTokens?: number
  recentCompaction?: boolean
}

/**
 * Small prompts and ordinary turns never compact. Compaction is reserved for
 * an exhausted context estimate, provider-reported usage, or a single prompt
 * large enough to overflow the usable window.
 */
export function compactionDecision(input: CompactionInput): CompactionDecision {
  const threshold = compactionThreshold(input.contextWindow)
  if (input.recentCompaction || isRecentCompaction(input.detail)) return { compact: false, threshold }
  const estimated = estimateDetailTokens(input.detail)
  const inputTokens = input.inputTokens ?? 0
  const promptTokens = input.promptTokens ?? 0
  if (inputTokens > 0 && inputTokens >= threshold) return { compact: true, reason: "usage", threshold }
  if (promptTokens >= threshold) return { compact: true, reason: "prompt", threshold }
  if (estimated >= threshold) return { compact: true, reason: "threshold", threshold }
  return { compact: false, threshold }
}

export function compactionReasonText(reason: CompactionReason): string {
  if (reason === "manual") return "manual /compact"
  if (reason === "usage") return "context usage reached the compaction threshold"
  if (reason === "prompt") return "prompt is large enough to overflow the context window"
  return "conversation reached the context compaction threshold"
}
