import { z } from "zod"
import { routes, type RouteDefinition } from "./routes.js"

function unwrap(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault || schema instanceof z.ZodNullable) {
    return unwrap(schema.unwrap() as z.ZodType)
  }
  return schema
}

function isOptional(schema: z.ZodType): boolean {
  return schema instanceof z.ZodOptional || schema instanceof z.ZodDefault
}

function simpleSchema(input: z.ZodType): Record<string, unknown> {
  const schema = unwrap(input)
  if (schema instanceof z.ZodString) return { type: "string" }
  if (schema instanceof z.ZodNumber) return { type: "number" }
  if (schema instanceof z.ZodBoolean) return { type: "boolean" }
  if (schema.constructor?.name === "ZodStringbool") return { type: "boolean" }
  if (schema instanceof z.ZodLiteral) return { type: typeof schema.value, enum: [schema.value] }
  if (schema instanceof z.ZodEnum) return { type: "string", enum: schema.options }
  if (schema instanceof z.ZodArray) return { type: "array", items: simpleSchema(schema.element as z.ZodType) }
  if (schema instanceof z.ZodUnion) return { anyOf: schema.options.map((option) => simpleSchema(option as z.ZodType)) }
  if (schema instanceof z.ZodObject) {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const [key, value] of Object.entries(schema.shape)) {
      const child = value as z.ZodType
      properties[key] = simpleSchema(child)
      if (!isOptional(child)) required.push(key)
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
      const shape = (route.query as z.ZodObject<z.ZodRawShape>).shape
      operation.parameters = Object.entries(shape).map(([key, value]) => ({
        name: key,
        in: "query",
        required: !isOptional(value as z.ZodType),
        schema: simpleSchema(value as z.ZodType),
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
