#!/bin/sh
# Run the site's tools from the command line (see cli/README.md).
#
#   ./nyx.sh --help                 the tools and their flags
#   ./nyx.sh sdf logo.png --chan 3
#   ./nyx.sh normals height.png --out-dir out/
#
# Paths you pass are resolved against the directory you are in; the repo root
# is passed to the CLI separately, so this works through a symlink on PATH:
#   ln -s "$PWD/nyx.sh" /usr/local/bin/nyx
#
# jsc is the tested runtime (it ships with macOS and runs the golden tests).
# Node runs the same code, but nothing here is checked against it.

# Follow symlinks to find the repo: `ln -s .../nyx.sh /usr/local/bin/nyx` is the
# intended install, and $0 is then the link, not this file.
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
root=$(cd "$(dirname "$self")" && pwd)
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc

# jsc's quit() cannot set an exit code (it always exits 0) and an uncaught
# throw exits 3, so the CLI leaves the code it wants in this file.
status=$(mktemp "${TMPDIR:-/tmp}/nyx-status.XXXXXX") || exit 2
trap 'rm -f "$status"' EXIT INT TERM

if [ -x "$JSC" ]; then
  "$JSC" -m "$root/cli/main.js" -- "--nyx-root=$root" "--nyx-status=$status" "$@"
  code=$?
elif command -v node >/dev/null 2>&1; then
  # Node needs to be told that these .js files are modules: there is no
  # package.json in this repo, and there is not going to be one.
  node --experimental-detect-module "$root/cli/main.js" "--nyx-root=$root" "--nyx-status=$status" "$@" 2>"$status.err"
  code=$?
  if [ "$code" != 0 ] && grep -q 'bad option' "$status.err" 2>/dev/null; then
    node "$root/cli/main.js" "--nyx-root=$root" "--nyx-status=$status" "$@"
    code=$?
  else
    cat "$status.err" >&2
  fi
  rm -f "$status.err"
else
  echo "nyx: needs jsc (macOS) or node; found neither." >&2
  exit 2
fi

# The status file wins when the CLI got far enough to write one; otherwise an
# uncaught throw (jsc's exit 3) is reported as a runtime failure.
if [ -s "$status" ]; then
  code=$(cat "$status")
elif [ "$code" = 3 ]; then
  code=2
fi
exit "$code"
