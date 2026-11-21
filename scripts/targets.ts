export type ReleaseTarget =
  | {
      key: string
      os: "linux" | "darwin" | "windows"
      arch: "x64" | "arm64"
      bunTarget: Bun.Build.CompileTarget
      extension: ""
      archive: "tar.gz"
    }
  | {
      key: string
      os: "linux" | "darwin" | "windows"
      arch: "x64" | "arm64"
      bunTarget: Bun.Build.CompileTarget
      extension: ".exe"
      archive: "zip"
    }

export const RELEASE_TARGETS: ReleaseTarget[] = [
  { key: "linux-x64", os: "linux", arch: "x64", bunTarget: "bun-linux-x64", extension: "", archive: "tar.gz" },
  { key: "linux-arm64", os: "linux", arch: "arm64", bunTarget: "bun-linux-arm64", extension: "", archive: "tar.gz" },
  { key: "darwin-x64", os: "darwin", arch: "x64", bunTarget: "bun-darwin-x64", extension: "", archive: "tar.gz" },
  { key: "darwin-arm64", os: "darwin", arch: "arm64", bunTarget: "bun-darwin-arm64", extension: "", archive: "tar.gz" },
  { key: "windows-x64", os: "windows", arch: "x64", bunTarget: "bun-windows-x64", extension: ".exe", archive: "zip" },
]

export function currentTargetKey(): string {
  const os = process.platform === "win32" ? "windows" : process.platform
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return `${os}-${arch}`
}

export function binaryName(name: "lavocode" | "lavocode-tui", target: ReleaseTarget): string {
  return `${name}${target.extension}`
}

export function archiveName(version: string, target: ReleaseTarget): string {
  return `lavocode-${version}-${target.key}.${target.archive}`
}
