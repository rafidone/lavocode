import { z } from "zod"
import { ProviderId } from "./config.js"

export const FIREFLY_MODEL_ID = "lavocode:firefly"

export const ModelInfo = z.object({
  id: z.string(),
  provider: ProviderId,
  name: z.string(),
  contextWindow: z.number().int().positive(),
  tools: z.boolean().default(true),
  reasoning: z.boolean().default(false),
  costTier: z.enum(["free", "paid", "local"]).default("free"),
  official: z.boolean().optional(),
  capabilities: z.array(z.string()).optional(),
  status: z.enum(["ready", "unconfigured", "unavailable"]).optional(),
  statusMessage: z.string().optional(),
})
export type ModelInfo = z.infer<typeof ModelInfo>

const OFFICIAL_PROVIDER_LABELS: Partial<Record<ProviderId, string>> = {
  lavocode: "Lavocode",
}

/** Official models render as `<Model> <Provider>`, e.g. `Firefly Lavocode`. */
export function displayModelName(model: Pick<ModelInfo, "name" | "provider" | "official">): string {
  const providerLabel = model.official ? OFFICIAL_PROVIDER_LABELS[model.provider] : undefined
  return providerLabel ? `${model.name} ${providerLabel}` : model.name
}

export const MessageContent = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), args: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("tool_result"), id: z.string(), content: z.string(), ok: z.boolean() }),
])
export type MessageContent = z.infer<typeof MessageContent>

export const StreamInput = z.object({
  modelId: z.string(),
  // Directory the request is working in. Used by remote providers that create
  // their own session and need the workspace root instead of the daemon cwd.
  projectPath: z.string().optional(),
  system: z.string(),
  messages: z.array(
    z.object({
      role: z.enum(["user", "assistant", "tool"]),
      content: z.array(MessageContent),
    }),
  ),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      parameters: z.record(z.string(), z.unknown()),
    }),
  ),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
})
export type StreamInput = z.infer<typeof StreamInput>

export const StreamChunk = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text.delta"), text: z.string() }),
  z.object({ type: z.literal("reasoning.delta"), text: z.string() }),
  z.object({ type: z.literal("tool_call.start"), id: z.string(), name: z.string() }),
  z.object({ type: z.literal("tool_call.delta"), id: z.string(), argsDelta: z.string() }),
  z.object({ type: z.literal("tool_call.end"), id: z.string() }),
  z.object({ type: z.literal("usage"), inputTokens: z.number(), outputTokens: z.number() }),
  z.object({ type: z.literal("finish"), reason: z.enum(["stop", "tool_calls", "length", "error"]) }),
  z.object({ type: z.literal("error"), message: z.string() }),
])
export type StreamChunk = z.infer<typeof StreamChunk>
