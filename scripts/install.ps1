$ErrorActionPreference = "Stop"

$repo = "rafidone/lavocode"
$version = $env:LAVOCODE_VERSION
if (-not $version) {
  $headers = @{ "User-Agent" = "lavocode-installer" }
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers
  $version = $release.tag_name.TrimStart("v")
}
if (-not $version) { throw "Unable to determine the latest Lavocode version. Set LAVOCODE_VERSION." }

$arch = "x64"
if ($env:LAVOCODE_ARCH) { $arch = $env:LAVOCODE_ARCH }
if ($arch -ne "x64") { throw "Unsupported architecture: $arch" }

$base = $env:LAVOCODE_DOWNLOAD_BASE_URL
if (-not $base) { $base = "https://github.com/$repo/releases/download/v$version" }
$archive = "lavocode-$version-windows-$arch.zip"

$tempDir = Join-Path $env:TEMP "lavocode-install-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $tempDir | Out-Null
try {
  Write-Host "Downloading Lavocode $version for windows-$arch..."
  $archivePath = Join-Path $tempDir $archive
  Invoke-WebRequest -Uri "$base/$archive" -OutFile $archivePath -UseBasicParsing
  $sumsPath = Join-Path $tempDir "SHA256SUMS"
  Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing

  $expected = $null
  foreach ($line in (Get-Content $sumsPath)) {
    $parts = $line -split '\s+', 2
    if ($parts.Length -eq 2 -and $parts[1] -eq $archive) { $expected = $parts[0].ToLowerInvariant() }
  }
  if (-not $expected) { throw "Checksum missing for $archive" }
  $actual = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) { throw "Checksum mismatch for $archive" }

  $extractDir = Join-Path $tempDir "extract"
  Expand-Archive -Path $archivePath -DestinationPath $extractDir -Force
  foreach ($name in @("lavocode.exe", "lavocode-tui.exe")) {
    if (-not (Test-Path (Join-Path $extractDir $name))) { throw "Archive is missing $name" }
  }

  $homeDir = $env:LAVOCODE_HOME
  if (-not $homeDir) { $homeDir = Join-Path $env:USERPROFILE ".lavocode" }
  $installDir = Join-Path $homeDir "bin"
  New-Item -ItemType Directory -Path $installDir -Force | Out-Null
  Copy-Item (Join-Path $extractDir "lavocode.exe") (Join-Path $installDir "lavocode.exe") -Force
  Copy-Item (Join-Path $extractDir "lavocode-tui.exe") (Join-Path $installDir "lavocode-tui.exe") -Force

  if ($env:LAVOCODE_NO_LINK -ne "1") {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $userPath) { $userPath = "" }
    if (($userPath -split ';') -notcontains $installDir) {
      [Environment]::SetEnvironmentVariable("Path", "$userPath;$installDir", "User")
      $env:Path += ";$installDir"
    }
  }

  Write-Host "Installed lavocode $version to $(Join-Path $installDir 'lavocode.exe')"
  Write-Host 'Run "lavocode --help" in a new terminal to get started.'
}
finally {
  Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}
