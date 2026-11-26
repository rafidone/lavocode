import { z } from "zod"

export const PermissionDecision = z.enum(["allow", "ask", "deny"])
export type PermissionDecision = z.infer<typeof PermissionDecision>

export const ProviderId = z.enum([
  "lavocode",
  "opencode",
  "openrouter",
  "gemini",
  "groq",
  "ollama",
  "openai",
  "anthropic",
])
export type ProviderId = z.infer<typeof ProviderId>

export const ProviderConfig = z.object({
  enabled: z.boolean().optional(),
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
  models: z.array(z.string()).optional(),
})
export type ProviderConfig = z.infer<typeof ProviderConfig>

export const PermissionConfig = z
  .object({
    default: PermissionDecision.optional(),
    rules: z.record(z.string(), PermissionDecision).optional(),
  })
  .catchall(z.union([PermissionDecision, z.record(z.string(), PermissionDecision)]))
export type PermissionConfig = z.infer<typeof PermissionConfig>

export const Config = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  defaultModel: z.string().default("lavocode/free-default"),
  theme: z.string().default("lavocode-mono"),
  telemetry: z.boolean().default(false),
  installId: z.string().optional(),
  gatewayURL: z.string().default("https://gateway.lavocode.dev"),
  providers: z.partialRecord(ProviderId, ProviderConfig).default({
    lavocode: { enabled: true },
  }),
  permissions: PermissionConfig.default({}),
  maxSteps: z.number().int().min(1).max(200).default(40),
  permissionTimeoutMs: z.number().int().min(1000).default(120_000),
})
export type Config = z.infer<typeof Config>

export function defaultConfig(): Config {
  return Config.parse({})
}
