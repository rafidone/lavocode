import type { PromptInput } from "@lavocode/schema"
import { newId } from "@lavocode/schema"
import type { SessionStore } from "./store.js"

export function admitPrompt(store: SessionStore, input: PromptInput & { sessionId: string }): string {
  const id = input.idempotencyKey ?? newId("inb")
  store.enqueue(id, input.sessionId, "prompt", input)
  return id
}
