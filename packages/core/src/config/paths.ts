import { homedir } from "node:os"
import { join } from "node:path"

export const HOME = homedir()

function home(): string {
  return process.env.LAVOCODE_HOME || join(HOME, ".lavocode")
}

export const paths = {
  get home() {
    return home()
  },
  get config() {
    return join(home(), "config.json")
  },
  get database() {
    return join(home(), "lavocode.db")
  },
  get logs() {
    return join(home(), "logs")
  },
  get checkpoints() {
    return join(home(), "checkpoints")
  },
  get service() {
    return join(home(), "service.json")
  },
  projectConfig: (projectRoot: string) => join(projectRoot, ".lavocode", "config.json"),
  agents: (projectRoot: string) => join(projectRoot, ".lavocode", "agents"),
}

export async function ensureHome(): Promise<void> {
  await Bun.$`mkdir -p ${paths.home} ${paths.logs} ${paths.checkpoints}`.quiet()
}
