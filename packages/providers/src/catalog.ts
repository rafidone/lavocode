import type { ModelInfo } from "@lavocode/schema"

export const MODEL_CATALOG: ModelInfo[] = [
  {
    id: "lavocode/free-default",
    provider: "lavocode",
    name: "Lavocode Free",
    contextWindow: 128000,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "lavocode/free-coder",
    provider: "lavocode",
    name: "Lavocode Free Coder",
    contextWindow: 128000,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "opencode:big-pickle",
    provider: "opencode",
    name: "Big Pickle",
    contextWindow: 200000,
    tools: true,
    reasoning: true,
    costTier: "free",
  },
  {
    id: "openrouter:qwen/qwen3-coder:free",
    provider: "openrouter",
    name: "Qwen3 Coder (OpenRouter)",
    contextWindow: 262144,
    tools: true,
    reasoning: true,
    costTier: "free",
  },
  {
    id: "openrouter:google/gemini-2.0-flash-001",
    provider: "openrouter",
    name: "Gemini 2.0 Flash (OpenRouter)",
    contextWindow: 1048576,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "gemini:gemini-2.0-flash",
    provider: "gemini",
    name: "Gemini 2.0 Flash",
    contextWindow: 1048576,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "groq:llama-3.3-70b-versatile",
    provider: "groq",
    name: "Llama 3.3 70B (Groq)",
    contextWindow: 131072,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "openai:gpt-4.1",
    provider: "openai",
    name: "GPT-4.1",
    contextWindow: 1047576,
    tools: true,
    reasoning: false,
    costTier: "paid",
  },
  {
    id: "anthropic:claude-sonnet-4",
    provider: "anthropic",
    name: "Claude Sonnet 4",
    contextWindow: 200000,
    tools: true,
    reasoning: true,
    costTier: "paid",
  },
]

export function catalogFor(provider: string): ModelInfo[] {
  return MODEL_CATALOG.filter((model) => model.provider === provider)
}
