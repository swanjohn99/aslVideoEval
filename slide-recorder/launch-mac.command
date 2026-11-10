#!/bin/bash
cd "$(dirname "$0")" || exit 1

# Finder does not inherit the PATH configured by an interactive shell.
export PATH="$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install Node.js 24 LTS, then run this launcher again."
  read -r -p "Press Return to close..."
  exit 1
fi

node "./scripts/launch.mjs" "$@"
status=$?
if [ "$status" -ne 0 ]; then
  read -r -p "Press Return to close..."
fi
exit "$status"
