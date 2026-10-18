#!/bin/sh
cd "$(dirname "$0")" || exit 1
if [ -n "$ASL_PYTHON" ]; then
  exec "$ASL_PYTHON" scripts/launch.py "$@"
fi
for asl_python in .venv/bin/python3 python3 python; do
  if "$asl_python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
    exec "$asl_python" scripts/launch.py "$@"
  fi
done
printf '%s\n' 'Install Python 3.10 or newer, or set ASL_PYTHON to its executable, then run this launcher again.' >&2
exit 1
