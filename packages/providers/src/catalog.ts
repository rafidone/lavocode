import type { ModelInfo } from "@lavocode/schema"

/**
 * A deliberately small catalog of coding models that support tool calling.
 * Dynamic provider model dumps are never advertised in /models: a model must
 * be known here (or be a verified, tool-capable Ollama install) to be usable.
 */
export const MODEL_CATALOG: ModelInfo[] = [
  {
    id: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    provider: "openrouter",
    name: "Nemotron 3 Ultra 550B (OpenRouter Free)",
    contextWindow: 1000000,
    tools: true,
    reasoning: true,
    costTier: "free",
  },
  {
    id: "openrouter:nvidia/nemotron-3.5-lightning:free",
    provider: "openrouter",
    name: "Nemotron 3.5 Lightning (OpenRouter Free)",
    contextWindow: 1000000,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    provider: "openrouter",
    name: "Nemotron 3 Nano Omni 30B Reasoning (OpenRouter Free)",
    contextWindow: 256000,
    tools: true,
    reasoning: true,
    costTier: "free",
  },
  {
    id: "openrouter:google/gemma-4-31b-it:free",
    provider: "openrouter",
    name: "Gemma 4 31B (OpenRouter Free)",
    contextWindow: 262144,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
  {
    id: "openrouter:google/gemma-4-26b-a4b-it:free",
    provider: "openrouter",
    name: "Gemma 4 26B A4B (OpenRouter Free)",
    contextWindow: 262144,
    tools: true,
    reasoning: false,
    costTier: "free",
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
  {
    id: "anthropic:claude-3-7-sonnet-latest",
    provider: "anthropic",
    name: "Claude 3.7 Sonnet",
    contextWindow: 200000,
    tools: true,
    reasoning: true,
    costTier: "paid",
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
    id: "openai:gpt-4o",
    provider: "openai",
    name: "GPT-4o",
    contextWindow: 128000,
    tools: true,
    reasoning: false,
    costTier: "paid",
  },
  {
    id: "openai:o3-mini",
    provider: "openai",
    name: "o3-mini",
    contextWindow: 200000,
    tools: true,
    reasoning: true,
    costTier: "paid",
  },
  {
    id: "gemini:gemini-2.5-pro",
    provider: "gemini",
    name: "Gemini 2.5 Pro",
    contextWindow: 1048576,
    tools: true,
    reasoning: true,
    costTier: "paid",
  },
  {
    id: "gemini:gemini-2.5-flash",
    provider: "gemini",
    name: "Gemini 2.5 Flash",
    contextWindow: 1048576,
    tools: true,
    reasoning: true,
    costTier: "paid",
  },
  {
    id: "openrouter:deepseek/deepseek-chat",
    provider: "openrouter",
    name: "DeepSeek V3 (OpenRouter)",
    contextWindow: 65536,
    tools: true,
    reasoning: false,
    costTier: "paid",
  },
  {
    id: "openrouter:deepseek/deepseek-r1",
    provider: "openrouter",
    name: "DeepSeek R1 (OpenRouter)",
    contextWindow: 65536,
    tools: true,
    reasoning: true,
    costTier: "paid",
  },
  {
    id: "openrouter:qwen/qwen-2.5-coder-32b-instruct",
    provider: "openrouter",
    name: "Qwen 2.5 Coder 32B (OpenRouter)",
    contextWindow: 32768,
    tools: true,
    reasoning: false,
    costTier: "paid",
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
    id: "ollama:qwen2.5-coder:32b",
    provider: "ollama",
    name: "Qwen 2.5 Coder 32B (Ollama)",
    contextWindow: 32768,
    tools: true,
    reasoning: false,
    costTier: "local",
  },
  {
    id: "lavocode/free-default",
    provider: "lavocode",
    name: "Lavocode Free",
    contextWindow: 128000,
    tools: true,
    reasoning: false,
    costTier: "free",
  },
]

export function catalogFor(provider: string): ModelInfo[] {
  return MODEL_CATALOG.filter((model) => model.provider === provider)
}

export function isCuratedModel(modelId: string): boolean {
  return MODEL_CATALOG.some((model) => model.id === modelId)
}
