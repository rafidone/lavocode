import { LavocodeClient } from "@lavocode/client"
import { launchTui } from "./app.js"

const url = process.env.LAVOCODE_URL
const token = process.env.LAVOCODE_TOKEN
const projectPath = process.env.LAVOCODE_PROJECT ?? process.cwd()
const sessionId = process.env.LAVOCODE_SESSION || undefined

if (!url || !token) {
  console.error("Lavocode TUI requires LAVOCODE_URL and LAVOCODE_TOKEN")
  process.exit(1)
}

await launchTui({
  client: new LavocodeClient(url, token),
  projectPath,
  ...(sessionId ? { sessionId } : {}),
})
