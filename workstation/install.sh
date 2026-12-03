#!/bin/sh
# Dice Workstation installer, for Macs (and Linux).
#
#   curl -fsSL https://djp7.pythonanywhere.com/workstation/install.sh | sh
#
# Dice Workstation is the DiceOS desktop as an app: the same desktop, apps and look, in a window on a
# computer that runs something else (a school Mac, say). It isn't an operating system: the computer
# keeps its own, with all its settings and rules.
#
# What this does - no sudo, no admin password, nothing outside your home folder:
#   1. downloads Dice into ~/.dice-workstation/app
#   2. uses this computer's Python (3.9 or newer) if it has one that works; otherwise downloads a
#      private copy into ~/.dice-workstation/python (the computer's own is left alone)
#   3. makes the `dice` command (in ~/.local/bin) and, on a Mac, Dice in your own Applications folder
#
# It never changes the computer's settings, and doesn't get around anything that whoever looks after
# it has set up: if they don't allow something, Dice says so and stops.
#
# Uninstall:  dice uninstall

set -eu

REPO="${DICE_REPO:-dpatel7-dev/DiceOS}"
BRANCH="${DICE_BRANCH:-main}"
ROOT="${DICE_WS_ROOT:-$HOME/.dice-workstation}"
BIN_DIR="${DICE_BIN_DIR:-$HOME/.local/bin}"
SITE="${DICE_SITE:-https://djp7.pythonanywhere.com}"
# from the website first (some schools block GitHub), then from GitHub
ARCHIVES="${DICE_ARCHIVE_URL:-$SITE/dice/dice.tar.gz https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz}"
PBS_API="${DICE_PBS_API:-https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest}"
PBS_PINNED="https://github.com/astral-sh/python-build-standalone/releases/download/20241016/cpython-3.12.7%2B20241016"
UPDATE="${DICE_WS_UPDATE:-}"

if [ -t 1 ]; then
  B=$(printf '\033[1m'); D=$(printf '\033[2m'); G=$(printf '\033[32m'); R=$(printf '\033[31m'); C=$(printf '\033[36m'); N=$(printf '\033[0m')
else
  B=''; D=''; G=''; R=''; C=''; N=''
fi

say() { printf '%s\n' "  $*"; }
step() { printf '%s\n' "  ${C}>${N} $*"; }
fail() { printf '\n%s\n\n' "  ${R}Couldn't install Dice Workstation:${N} $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "this installer needs \`$1\`, which isn't on this computer."; }

# Does this Python work, and is it new enough? (Everything Dice's helper uses is built into Python.)
py_ok() {
  [ -n "$1" ] && [ -x "$1" ] || return 1
  "$1" -c 'import sys, pty, ssl, json, http.server, secrets; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1
}

sha256() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d ' ' -f 1
  elif command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  fi
}

find_python() {
  PY=''
  for p in "$ROOT/python/bin/python3" /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if py_ok "$p"; then PY=$p; return 0; fi
  done
  if [ "$OS" = darwin ]; then
    # (the Mac's own python3 only works once Apple's Command Line Tools are in; before that, running it
    # pops up a box asking to install them, so it's only tried when they're already there)
    if xcode-select -p >/dev/null 2>&1 && py_ok /usr/bin/python3; then PY=/usr/bin/python3; return 0; fi
    p=$(command -v python3 2>/dev/null || true)
    if [ -n "$p" ] && [ "$p" != /usr/bin/python3 ] && py_ok "$p"; then PY=$p; return 0; fi
  else
    p=$(command -v python3 2>/dev/null || true)
    if py_ok "$p"; then PY=$p; return 0; fi
  fi
  return 1
}

# A private Python (python-build-standalone: the same one uv and others use), inside ~/.dice-workstation.
install_python() {
  case "$OS-$ARCH" in
    darwin-arm64) t=aarch64-apple-darwin ;;
    darwin-x86_64) t=x86_64-apple-darwin ;;
    linux-x86_64 | linux-amd64) t=x86_64-unknown-linux-gnu ;;
    linux-aarch64 | linux-arm64) t=aarch64-unknown-linux-gnu ;;
    *) fail "there's no ready-made Python for this computer ($OS, $ARCH). Install Python 3.9 or newer, then run this again." ;;
  esac
  step "This computer has no Python 3.9+ that works, so Dice gets its own ${D}(stays inside $ROOT/python)${N}"
  url=''; want=''
  rel=$(curl -fsSL "$PBS_API" 2>/dev/null || true)
  if [ -n "$rel" ]; then
    url=$(printf '%s\n' "$rel" | grep -oE "https://[^\"]*/cpython-3\.12\.[0-9]+(\+|%2B)[0-9]+-$t-install_only\.tar\.gz" | head -n 1 || true)
    sums=$(printf '%s\n' "$rel" | grep -oE 'https://[^"]*/SHA256SUMS' | head -n 1 || true)
    if [ -n "$url" ] && [ -n "$sums" ]; then
      file=$(basename "$url" | sed 's/%2B/+/g')
      want=$(curl -fsSL "$sums" 2>/dev/null | grep -F "  $file" | head -n 1 | cut -d ' ' -f 1 || true)
    fi
  fi
  # (GitHub only answers so many questions an hour from one place - a school's, say: then a known one)
  [ -n "$url" ] || url="$PBS_PINNED-$t-install_only.tar.gz"
  curl -fL --progress-bar "$url" -o "$TMP/python.tar.gz" || fail "the Python download didn't finish. Please try again."
  if [ -n "$want" ]; then
    got=$(sha256 "$TMP/python.tar.gz")
    [ -z "$got" ] || [ "$got" = "$want" ] || fail "the Python download was damaged (its checksum is wrong). Please try again."
  fi
  mkdir -p "$TMP/py"
  tar -xzf "$TMP/python.tar.gz" -C "$TMP/py" || fail "couldn't unpack Python."
  py_ok "$TMP/py/python/bin/python3" || fail "this computer didn't let the downloaded Python run. Whoever looks after it may
  not allow programs you download yourself, and Dice won't get around that. You can ask them, or
  use DiceWeb in the browser instead: $SITE/dice"
  rm -rf "$ROOT/python"
  mv "$TMP/py/python" "$ROOT/python"
  PY="$ROOT/python/bin/python3"
}

# Dice in your own Applications folder (~/Applications), for Launchpad, Spotlight and the Dock.
make_mac_app() {
  app="$HOME/Applications/Dice.app"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  cat >"$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Dice</string>
  <key>CFBundleDisplayName</key><string>Dice</string>
  <key>CFBundleIdentifier</key><string>dev.dpatel7.dice-workstation</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>Dice</string>
  <key>CFBundleIconFile</key><string>Dice</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
EOF
  cat >"$app/Contents/MacOS/Dice" <<EOF
#!/bin/sh
exec "$BIN_DIR/dice" open
EOF
  chmod +x "$app/Contents/MacOS/Dice"
  "$PY" "$ROOT/app/workstation/make_icon.py" "$app/Contents/Resources/Dice.icns" >/dev/null 2>&1 || true
  touch "$app"
}

main() {
  OS=$(uname -s)
  ARCH=$(uname -m)
  case "$OS" in
    Darwin) OS=darwin ;;
    Linux) OS=linux ;;
    MINGW* | MSYS* | CYGWIN*) fail "Dice Workstation is for Macs and Linux for now. On Windows, use DiceWeb in the browser: $SITE/dice" ;;
    *) fail "sorry, $OS isn't supported yet." ;;
  esac
  [ "$(id -u)" != 0 ] || fail "please run this as yourself, not with sudo: Dice Workstation lives in your own home folder."
  need curl
  need tar

  if [ -n "$UPDATE" ]; then doing=Updating; else doing=Installing; fi
  printf '\n%s\n\n' "  ${B}$doing Dice Workstation${N} ${D}from github.com/$REPO${N}"

  TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dice)
  trap 'rm -rf "$TMP"' EXIT
  trap 'exit 130' INT TERM

  step "Downloading Dice"
  got=''
  for url in $ARCHIVES; do
    rm -rf "$TMP/app"; mkdir -p "$TMP/app"
    if curl -fsSL "$url" -o "$TMP/app.tar.gz" 2>/dev/null && tar -xzf "$TMP/app.tar.gz" -C "$TMP/app" --strip-components=1 2>/dev/null &&
      [ -f "$TMP/app/daemon/prism.py" ] && [ -f "$TMP/app/diceweb/index.html" ] && [ -f "$TMP/app/workstation/dice" ]; then
      got=$url; break
    fi
  done
  [ -n "$got" ] || fail "couldn't download Dice from the website or from GitHub. Is your internet working?
  (If both are blocked on this network, Dice Workstation can't be installed here: that's the network's rule.)"
  VERSION=$(cat "$TMP/app/VERSION")
  have=$(cat "$ROOT/app/VERSION" 2>/dev/null || true)
  if [ -n "$UPDATE" ] && [ "$have" = "$VERSION" ] && [ -x "$BIN_DIR/dice" ]; then
    say "You have the newest Dice Workstation ($VERSION)."
    exit 0
  fi

  mkdir -p "$ROOT"
  chmod 700 "$ROOT"
  if find_python; then
    step "Using Python ${D}($("$PY" -c 'import sys; print("%d.%d.%d" % sys.version_info[:3])'), $PY)${N}"
  else
    install_python
  fi
  printf '%s\n' "$PY" >"$ROOT/python-path"
  printf '%s\n' "$SITE" >"$ROOT/site"

  # what pca reads to tell which version is installed
  printf '{\n  "name": "dice-workstation",\n  "version": "%s"\n}\n' "$VERSION" >"$TMP/app/package.json"
  rm -rf "$ROOT/app.old"
  if [ -d "$ROOT/app" ]; then mv "$ROOT/app" "$ROOT/app.old"; fi
  mv "$TMP/app" "$ROOT/app"
  rm -rf "$ROOT/app.old"
  chmod +x "$ROOT/app/workstation/dice"

  # Prefer a folder this terminal already looks in, so `dice` works straight away.
  if [ -z "${DICE_BIN_DIR:-}" ]; then
    for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
      case ":$PATH:" in
        *":$d:"*) if [ -d "$d" ] && [ -w "$d" ]; then BIN_DIR="$d"; break; fi ;;
      esac
    done
  fi
  mkdir -p "$BIN_DIR"
  printf '%s\n' "$BIN_DIR/dice" >"$ROOT/launcher"
  cat >"$BIN_DIR/dice" <<EOF
#!/bin/sh
# Dice Workstation - written by its installer. Safe to delete; install it again to get it back.
DICE_WS_ROOT="$ROOT" exec sh "$ROOT/app/workstation/dice" "\$@"
EOF
  chmod +x "$BIN_DIR/dice"

  [ "$OS" = darwin ] && make_mac_app

  "$BIN_DIR/dice" --version >/dev/null 2>&1 || fail "Dice was installed but won't start. Try: $BIN_DIR/dice --version"
  DICE_WORKSTATION=1 "$PY" -c 'import sys; sys.path.insert(0, sys.argv[1]); import prism' "$ROOT/app/daemon" >/dev/null 2>&1 ||
    fail "Dice's helper doesn't work with this Python ($PY)."

  if [ -n "$UPDATE" ]; then
    # (a running Dice moves onto the new one; its window reloads by itself)
    if [ -s "$ROOT/pid" ] && kill -0 "$(cat "$ROOT/pid")" 2>/dev/null; then "$BIN_DIR/dice" restart --quiet >/dev/null 2>&1 || true; fi
    printf '\n%s\n\n' "  ${G}Done.${N} Dice Workstation $VERSION is in."
    exit 0
  fi

  PATH_NOTE=''
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      case "$(basename "${SHELL:-sh}")" in
        zsh) rc="${ZDOTDIR:-$HOME}/.zshrc" ;;
        bash) if [ "$OS" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
        *) rc="$HOME/.profile" ;;
      esac
      line="export PATH=\"$BIN_DIR:\$PATH\""
      grep -Fq "$line" "$rc" 2>/dev/null || printf '\n# Added by the Dice Workstation installer\n%s\n' "$line" >>"$rc"
      PATH_NOTE=$rc
      ;;
  esac

  printf '\n%s\n' "  ${G}Done.${N} ${B}Dice Workstation $VERSION${N} is installed."
  [ "$OS" = darwin ] && say "It's in your Applications folder as ${B}Dice${N} too (Launchpad and Spotlight find it)."
  if [ -z "$PATH_NOTE" ]; then
    printf '\n%s\n\n' "  Open it:  ${B}dice${N}"
  else
    printf '\n%s\n' "  Open it:  ${B}$BIN_DIR/dice${N}"
    printf '%s\n\n' "  ${D}(new Terminal windows know it as just ${N}${B}dice${N}${D}: $BIN_DIR was added to your PATH in $PATH_NOTE)${N}"
  fi
}

main "$@"
