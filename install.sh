#!/bin/sh
# Installs Nod, or brings it up to date. It all goes into ~/.nod, plus one small command in ~/.local/bin.
set -eu

BUN=1.5.0
SOURCE="${NOD_SOURCE:-https://github.com/kafle1/nod/archive/refs/heads/main.tar.gz}"

main() {
  home="${NOD_HOME:-$HOME/.nod}"
  bun="$home/bun/bin/bun"
  command="$HOME/.local/bin/nod"

  if [ -e "$command" ] && ! grep -q src/nod.ts "$command"; then
    echo "You already have another program at $command. Move it away first." >&2
    exit 1
  fi

  rm -rf "$home/app.new"
  mkdir -p "$home/app.new" "$HOME/.local/bin"
  chmod 700 "$home"
  curl -fsSL "$SOURCE" | tar -xz --strip-components 1 -C "$home/app.new"
  rm -rf "$home/app"
  mv "$home/app.new" "$home/app"

  # its own Bun, so nothing you already have is touched
  if [ "$("$bun" --version 2>/dev/null)" != "$BUN" ]; then
    curl -fsSL https://bun.sh/install | SHELL=none BUN_INSTALL="$home/bun" bash -s "bun-v$BUN" >/dev/null
  fi

  printf '#!/bin/sh\nNOD_HOME="%s" exec "%s" "%s/app/src/nod.ts" "$@"\n' "$home" "$bun" "$home" >"$command"
  chmod +x "$command"
  # a new Terminal must find the nod command, and Claude Code, which lives in the same folder
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *)
      case "${SHELL:-}" in */zsh) profile="$HOME/.zshrc" ;; *) profile="$HOME/.bashrc" ;; esac
      echo 'export PATH="$HOME/.local/bin:$PATH"' >>"$profile"
      export PATH="$HOME/.local/bin:$PATH"
      ;;
  esac
  if ! command -v claude >/dev/null; then
    echo "Nod runs on Claude Code, which is not here yet. Getting it from claude.ai..."
    curl -fsSL https://claude.ai/install.sh | bash
  fi

  if [ -f "$home/config.json" ]; then
    "$command" start
  # its real name, because on a Mac Claude's sign-in cannot read from /dev/tty
  elif terminal="$(tty <&2)"; then
    "$command" setup <"$terminal"
  else
    echo "Now run: nod setup"
  fi
}

main
