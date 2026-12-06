#!/bin/sh
set -eu

# The entrypoint becomes the runner, with PID 1 in a fresh Docker PID namespace.
test "$$" -eq 1
test -f /.dockerenv
test "$(ls /sys/class/net)" = lo
umask 077
scratch=$(mktemp -d /tmp/compat-build.XXXXXXXX)
mkdir "$scratch/tag" "$scratch/home"
cp -R /worktree/compat "$scratch/compat"
tar -xf /input/tag.tar -C "$scratch/tag"
export HOME="$scratch/home"
export USERPROFILE="$HOME"
cd "$scratch/tag"
archive=$(npm pack --ignore-scripts --offline --pack-destination "$scratch" --json |
    node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0].filename')
digest=$(sha256sum "$scratch/$archive" | cut -d ' ' -f 1)
cp "$scratch/$archive" /evidence/subject.tgz
consumer=-
if test -d /consumer/src; then consumer=/consumer; fi
exec node "$scratch/compat/run.mjs" "$scratch/$archive" "$digest" \
    /opt/compat-dependencies/node_modules /evidence/run "$consumer" "$@"
