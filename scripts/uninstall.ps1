$ErrorActionPreference = "Stop"

$homeDir = $env:LAVOCODE_HOME
if (-not $homeDir) { $homeDir = Join-Path $env:USERPROFILE ".lavocode" }
$installDir = Join-Path $homeDir "bin"

Remove-Item (Join-Path $installDir "lavocode.exe") -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $installDir "lavocode-tui.exe") -Force -ErrorAction SilentlyContinue

if ($env:LAVOCODE_NO_LINK -ne "1") {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($userPath) {
    $remaining = ($userPath -split ';' | Where-Object { $_ -and $_ -ne $installDir }) -join ';'
    [Environment]::SetEnvironmentVariable("Path", $remaining, "User")
  }
}

if (-not (Get-ChildItem $installDir -Force -ErrorAction SilentlyContinue)) {
  Remove-Item $installDir -Force -ErrorAction SilentlyContinue
}

Write-Host "Removed Lavocode binaries from $installDir (config and sessions were kept)."
