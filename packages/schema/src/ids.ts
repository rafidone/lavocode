import { z } from "zod"

export const Id = z.string().min(1)
export type Id = z.infer<typeof Id>

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`
}
