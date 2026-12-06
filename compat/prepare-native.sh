#!/bin/sh
set -eu
if [ "$RUNNER_OS" = Windows ]; then RUNNER_TEMP=$(cygpath -m "$RUNNER_TEMP"); fi
test "$(git rev-parse 'v0.11.4^{commit}')" = 60c5a8be669127977acd74bd1dea618d37882fce
git diff --exit-code v0.11.4 -- . ':!compat' ':!.github/workflows/compat.yml'
umask 077
input="$RUNNER_TEMP/telepty-input"
evidence="$RUNNER_TEMP/telepty-evidence"
mkdir -p "$input/tag" "$input/dependencies" "$input/home" "$input/tmp" "$evidence"
git archive v0.11.4 > "$input/tag.tar"
tar -xf - -C "$input/tag" < "$input/tag.tar"
export HOME="$input/home" USERPROFILE="$input/home" TMPDIR="$input/tmp" TMP="$input/tmp" TEMP="$input/tmp"
cp "$input/tag/package.json" "$input/tag/package-lock.json" "$input/dependencies/"
(
  cd "$input/dependencies"
  npm ci --ignore-scripts --no-audit --no-fund
  node -e "require('node-pty')"
)
(
  cd "$input/tag"
  npm pack --ignore-scripts --offline --pack-destination "$input" --json
) > "$input/pack.json"
archive=$(jq -er '.[0].filename | select(test("^[A-Za-z0-9._-]+[.]tgz$"))' "$input/pack.json")
cp "$input/$archive" "$evidence/subject.tgz"
node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex")' \
  "$evidence/subject.tgz" > "$input/subject.sha256"
