#!/usr/bin/env bash
set -euo pipefail

REPO="rafidone/lavocode"
HOME_DIR="${LAVOCODE_HOME:-$HOME/.lavocode}"
BIN_DIR="${LAVOCODE_BIN_DIR:-/usr/local/bin}"
VERSION="${LAVOCODE_VERSION:-}"
OS="${LAVOCODE_OS:-}"
ARCH="${LAVOCODE_ARCH:-}"
BASE_URL="${LAVOCODE_DOWNLOAD_BASE_URL:-}"

fail() {
  printf 'lavocode installer: %s\n' "$1" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

detect_os() {
  case "$(uname -s)" in
    Linux) printf 'linux' ;;
    Darwin) printf 'darwin' ;;
    *) fail "unsupported operating system: $(uname -s)" ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64 | amd64) printf 'x64' ;;
    arm64 | aarch64) printf 'arm64' ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
  esac
}

latest_version() {
  need curl
  curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" |
    sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
    head -n 1 |
    sed 's/^v//'
}

verify_checksum() {
  local file="$1"
  local sums="$2"
  local expected actual
  expected="$(awk -v name="$(basename "$file")" '$2 == name { print $1 }' "$sums")"
  [ -n "$expected" ] || fail "checksum missing for $(basename "$file")"

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{ print $1 }')"
  else
    fail "no SHA-256 utility found (install sha256sum or shasum)"
  fi

  [ "$expected" = "$actual" ] || fail "checksum mismatch for $(basename "$file")"
}

need curl
need tar
OS="${OS:-$(detect_os)}"
ARCH="${ARCH:-$(detect_arch)}"
VERSION="${VERSION:-$(latest_version)}"
[ -n "$VERSION" ] || fail "unable to determine the latest version; set LAVOCODE_VERSION"
BASE_URL="${BASE_URL:-https://github.com/${REPO}/releases/download/v${VERSION}}"

ARCHIVE="lavocode-${VERSION}-${OS}-${ARCH}.tar.gz"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lavocode-install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

printf 'Downloading Lavocode %s for %s-%s...\n' "$VERSION" "$OS" "$ARCH"
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS" -o "${TMP_DIR}/SHA256SUMS"
verify_checksum "${TMP_DIR}/${ARCHIVE}" "${TMP_DIR}/SHA256SUMS"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR"
[ -f "${TMP_DIR}/lavocode" ] && [ -f "${TMP_DIR}/lavocode-tui" ] || fail "archive is missing Lavocode binaries"

INSTALL_DIR="${HOME_DIR}/bin"
mkdir -p "$INSTALL_DIR"
install -m 0755 "${TMP_DIR}/lavocode" "${INSTALL_DIR}/lavocode"
install -m 0755 "${TMP_DIR}/lavocode-tui" "${INSTALL_DIR}/lavocode-tui"

if [ "${LAVOCODE_NO_LINK:-0}" != "1" ]; then
  mkdir -p "$BIN_DIR"
  if [ -w "$BIN_DIR" ]; then
    ln -sfn "${INSTALL_DIR}/lavocode" "${BIN_DIR}/lavocode"
  elif command -v sudo >/dev/null 2>&1; then
    sudo mkdir -p "$BIN_DIR"
    sudo ln -sfn "${INSTALL_DIR}/lavocode" "${BIN_DIR}/lavocode"
  else
    fail "cannot write to ${BIN_DIR}; set LAVOCODE_BIN_DIR or install sudo"
  fi
fi

printf 'Installed lavocode %s to %s\n' "$VERSION" "${INSTALL_DIR}/lavocode"
printf 'Run "lavocode --help" to get started.\n'
