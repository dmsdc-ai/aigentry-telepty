#!/bin/sh
set -eu

test "$#" -eq 1
snapshot="$1"
base=https://raw.githubusercontent.com/dmsdc-ai
fetch_files() {
  repository="$1"
  revision="$2"
  shift 2
  for file in "$@"; do
    url="$base/$repository/$revision/$file"
    printf 'Fetching %s\n' "$url"
    mkdir -p "$snapshot/$repository/$(dirname "$file")"
    curl --fail --silent --show-error --location --retry 3 --max-time 60 \
      "$url" --output "$snapshot/$repository/$file"
    test -s "$snapshot/$repository/$file"
  done
}
fetch_files aigentry-orchestrator da54fed55fea1cbf454637e08133522a838a813a \
  bin/lib/telepty-auth.sh \
  bin/lib/telepty-listing.sh \
  bin/current_screen.py \
  bin/session-layout.py \
  src/dispatch/inject-id.ts \
  src/report/turn-hook.ts \
  bin/session-probe.py \
  src/bus-bridge/cli.ts \
  src/cleanup/cli.ts \
  src/tracker/cli.ts \
  src/orchestrator-boot/plan.ts \
  src/session/worker-sandbox.ts \
  src/reconciler/cli.ts \
  bin/init/cli.mjs \
  src/hitl/cli.ts \
  src/report-target/cli.ts \
  bin/context-compact.sh \
  bin/lib/platform-unix.sh \
  src/bridge-auditor/cli.ts \
  src/comms-auditor/cli.ts \
  bin/ask.sh
fetch_files aigentry-orchestrator 2c3e8c0e078f8db8827a23f20487c0903eb17d2b \
  src/report/pump.ts \
  src/controller-link/send.ts \
  src/orchestrator-boot/cli.ts \
  src/controller-link/pump.ts \
  src/controller-link/cli.ts \
  src/dispatch/cli.ts
fetch_files aigentry-devkit 1952ae548c03d5d2e3116d7014187054f2fadfed \
  skills/telepty-deliberate/scripts/telepty_deliberation_helper.py \
  bin/open-session.sh \
  install.ps1 \
  templates/scaffold/hooks/claude/context-ref.sh
fetch_files aigentry-deliberation 943a28fe7e8a1d9a5214c31609aa6a6452f84bb7 \
  lib/telepty.js
fetch_files aterm 9dfbb8ec4129a809124aff1bd31291e22975c6a4 \
  macos/Sources/AppDelegate.swift \
  bin/aterm
