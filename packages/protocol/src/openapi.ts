import { z } from "zod"
import { routes, type RouteDefinition } from "./routes.js"

function simpleSchema(schema: z.ZodType): Record<string, unknown> {
  if (schema instanceof z.ZodString) return { type: "string" }
  if (schema instanceof z.ZodNumber) return { type: "number" }
  if (schema instanceof z.ZodBoolean) return { type: "boolean" }
  if (schema instanceof z.ZodLiteral) return { type: typeof schema.value, enum: [schema.value] }
  if (schema instanceof z.ZodEnum) return { type: "string", enum: schema.options }
  if (schema instanceof z.ZodArray) return { type: "array", items: simpleSchema(schema.element as z.ZodType) }
  if (schema instanceof z.ZodObject) {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const [key, value] of Object.entries(schema.shape)) {
      const child = value as z.ZodType
      properties[key] = simpleSchema(child)
      if (!(child instanceof z.ZodOptional)) required.push(key)
    }
    return { type: "object", properties, required }
  }
  return { type: "object" }
}

export function openapi(version: string) {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [name, routeValue] of Object.entries(routes)) {
    const route = routeValue as RouteDefinition
    const path = route.path.replace(/:([^/]+)/g, "{$1}")
    const operation: Record<string, unknown> = {
      operationId: name,
      summary: route.summary,
      responses: {
        "200": {
          description: "Success",
          content: {
            "application/json": { schema: simpleSchema(route.response) },
          },
        },
      },
    }
    if (route.body) {
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: simpleSchema(route.body) } },
      }
    }
    if (route.query) {
      operation.parameters = Object.keys((route.query as z.ZodObject<z.ZodRawShape>).shape).map((key) => ({
        name: key,
        in: "query",
        required: true,
        schema: { type: "string" },
      }))
    }
    paths[path] ??= {}
    paths[path]![route.method.toLowerCase()] = operation
  }
  return {
    openapi: "3.1.0",
    info: { title: "Lavocode API", version },
    paths,
  }
}
