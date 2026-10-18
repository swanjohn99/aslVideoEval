#!/bin/sh
# macOS Finder/Terminal entry point; arguments match start.cmd.
exec sh "$(dirname "$0")/start.sh" "$@"
