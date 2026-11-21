#!/usr/bin/env bash
set -euo pipefail

HOME_DIR="${LAVOCODE_HOME:-$HOME/.lavocode}"
BIN_DIR="${LAVOCODE_BIN_DIR:-/usr/local/bin}"
REMOVE_ALL=0

for arg in "$@"; do
  case "$arg" in
    --all) REMOVE_ALL=1 ;;
    --help | -h)
      printf 'Usage: uninstall.sh [--all]\n'
      exit 0
      ;;
    *) printf 'lavocode uninstaller: unknown option %s\n' "$arg" >&2; exit 1 ;;
  esac
done

remove_link() {
  local link="$1"
  [ -L "$link" ] || return 0
  local target
  target="$(readlink "$link")"
  if [ "$target" != "${HOME_DIR}/bin/lavocode" ]; then
    printf 'Skipping %s: it does not point to this installation.\n' "$link"
    return 0
  fi
  if [ -w "$(dirname "$link")" ]; then
    rm -f "$link"
  elif command -v sudo >/dev/null 2>&1; then
    sudo rm -f "$link"
  else
    printf 'lavocode uninstaller: cannot remove %s; remove it manually.\n' "$link" >&2
  fi
}

if [ "${LAVOCODE_NO_LINK:-0}" != "1" ]; then
  remove_link "${BIN_DIR}/lavocode"
fi

rm -f "${HOME_DIR}/bin/lavocode" "${HOME_DIR}/bin/lavocode-tui"
rmdir "${HOME_DIR}/bin" 2>/dev/null || true

if [ "$REMOVE_ALL" = "1" ]; then
  rm -rf "$HOME_DIR"
  printf 'Removed Lavocode binaries and data in %s\n' "$HOME_DIR"
else
  printf 'Removed Lavocode binaries from %s (config and sessions were kept).\n' "${HOME_DIR}/bin"
fi
