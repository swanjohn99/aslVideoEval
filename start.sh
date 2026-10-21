#!/bin/sh
cd "$(dirname "$0")" || exit 1
if [ -n "$ASL_PYTHON" ]; then
  exec "$ASL_PYTHON" scripts/launch.py "$@"
fi
# Finder may have only Apple's Python 3.9 on PATH. Check the portable
# runtime and common macOS installation paths as well as versioned commands.
for asl_python in .venv/bin/python3 .tools/python/bin/python3 python3 python \
  python3.15 python3.14 python3.13 python3.12 python3.11 python3.10 \
  /opt/homebrew/bin/python3 /usr/local/bin/python3 \
  /opt/homebrew/bin/python3.* /usr/local/bin/python3.* \
  /Library/Frameworks/Python.framework/Versions/3.*/bin/python3; do
  if "$asl_python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
    exec "$asl_python" scripts/launch.py "$@"
  fi
done
printf '%s\n' 'No working Python 3.10 or newer was found (.venv may use an older Python).' \
  'Install a supported Python, place a portable runtime in .tools/python, or set ASL_PYTHON to its executable.' >&2
exit 1
