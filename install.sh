#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="${1:-$HOME/.local/bin}"

chmod +x "$root/bin/justcode.js"
mkdir -p "$target"

if command -v cargo >/dev/null 2>&1; then
  echo "Building the justcode TUI (release)…"
  cargo build --release --manifest-path "$root/tui/Cargo.toml"
else
  echo "Note: cargo was not found. The TUI will not be available until it is built." >&2
  echo "      You can still run the terminal CLI with: justcode --cli" >&2
fi

ln -sf "$root/bin/justcode.js" "$target/justcode"

if [ -x "$root/target/release/justcode-tui" ]; then
  ln -sf "$root/target/release/justcode-tui" "$target/justcode-tui"
fi

echo "Linked $target/justcode"
case ":$PATH:" in
  *":$target:"*) ;;
  *) echo "Note: add $target to your PATH to run justcode from anywhere." ;;
esac
