import type { Config, ModelInfo, StreamChunk, StreamInput } from "@lavocode/schema"

export interface Provider {
  id: ModelInfo["provider"]
  listModels(config: Config): Promise<ModelInfo[]>
  stream(model: string, input: StreamInput, config: Config, signal?: AbortSignal): AsyncIterable<StreamChunk>
}

export type ProviderContext = {
  baseURL: string
  apiKey?: string
  model: string
  input: StreamInput
  config: Config
  signal?: AbortSignal
}
