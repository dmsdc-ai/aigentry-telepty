# Telepty 0.11.4 compatibility

This package adds baseline assertions for the fixed cases and W0 of Part A. The subject is tag `v0.11.4` at `60c5a8be669127977acd74bd1dea618d37882fce`. The compatibility runner uses the CLI, HTTP, WebSocket, and files in a private fixture. It loads the packaged `ws` client and the existing TypeScript dev dependency for the bound consumer replays.

## Isolation

CI is the only sanctioned place to run this suite. The CI job runs in a disposable Linux Docker container with a private PID namespace, a loopback-only network, and a private `/tmp` tmpfs. The runner requires PID 1 and checks the container marker, network interfaces, ephemeral port range, and mount layout before extracting the subject and again before creating a fixture. It checks the archive SHA-256 before extraction and uses absolute, resolved paths for the subject bins.

Each fixture receives a separate home, `.telepty` directory, working directory, temporary directory, and fresh credentials. Children receive an explicit environment with tailnet auto-discovery, client restart, and daemon repair disabled. The daemon binds to IPv4 loopback on an OS-assigned ephemeral port. The runner rejects port 3848, checks the fresh state claim and the process start time, and matches the listening socket inode to the child PID before its first HTTP request. It then reads `/api/meta` and pins the PID, bound port, host, version, and instance ID. Before each daemon-backed CLI command or WebSocket connection it verifies the identity again. HTTP calls verify socket ownership and reject redirects. Registered fixture peers undergo the same identity checks before CLI use. Cleanup signals only child handles that the runner owns. It reports a failure if inherited stdio stays open after termination.

The boot probes use a separate daemon-free fixture and a non-default port. The class-D IDs in `required.json` are placeholders. Selecting one fails with “disposable OS instance only” before it can execute. They remain disabled in this runner even inside Docker.

## Run a disposable container in CI

**Never run this recipe on a machine with a telepty daemon. The owner's machine is excluded, including Docker on that machine.**

From the CI checkout root, prepare the exact tag source and the dependency image. The image preparation may fetch existing locked dependencies with all npm scripts disabled. The image build checks that the installed `node-pty` addon loads. The execution container has no outbound network, no published ports, and no host telepty state mounts.

```sh
test "$(git rev-parse 'v0.11.4^{commit}')" = 60c5a8be669127977acd74bd1dea618d37882fce
git diff --exit-code v0.11.4 -- . ':!compat' ':!.github/workflows/compat.yml'
compat_artifacts=$(mktemp -d)
mkdir "$compat_artifacts/input" "$compat_artifacts/evidence"
git archive v0.11.4 > "$compat_artifacts/input/tag.tar"
docker build --build-arg NODE_VERSION=20 -f compat/Dockerfile -t telepty-compat .
docker run --rm --network none --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,exec,mode=1777 \
  --mount "type=bind,src=$PWD,dst=/worktree,readonly" \
  --mount "type=bind,src=$compat_artifacts/input,dst=/input,readonly" \
  --mount "type=bind,src=$compat_artifacts/evidence,dst=/evidence" \
  telepty-compat /bin/sh /worktree/compat/container.sh
```

The entrypoint copies the compatibility directory and the pristine tag source into the container's scratch filesystem. It packs the tag with scripts disabled and reads the packaged subject only from that copy. Append case IDs after `container.sh` to select cases. Use a fresh evidence directory for each run.

To enable the consumer replays, export the exact orchestrator commit from a local checkout and add a read-only mount for that export to the Docker options. The runner verifies the parser files by content hash before running them. It calls the original title and text lookup with recorded command results, and evaluates the original TypeScript classifier declarations without loading orchestrator services.

```sh
mkdir "$compat_artifacts/consumer"
git -C /path/to/aigentry-orchestrator archive acd4c84c5ea2db0f3e68261fb0204ff708a2ac51 |
  tar -x -C "$compat_artifacts/consumer"
# Add before the image name in docker run:
# --mount "type=bind,src=$compat_artifacts/consumer,dst=/consumer,readonly"
```

## Run in CI

The **Telepty 0.11.4 compatibility** workflow runs on pushes to `compat/**` and supports manual dispatch when the workflow is on the default branch. Its Linux jobs use Node 20 and 26.13.0. Each job runs two fresh offline containers and compares the case IDs, runtime cells, and results. Each run emits every required cell. Cells outside that run, including macOS and Windows, are recorded as `not measured`. The native runners remain a later package. The checkout alone leaves the consumer replays unmeasured. A CI setup with a local copy of the bound consumer commit can use the same read-only mount.

The CI artifact includes the subject tarball, tag commit and digest, and JSONL with case IDs, inventory rows, runtime, and dispositions. The wire directory keeps CLI streams and exit status in separate files, with ANSI and OSC bytes intact. HTTP captures store the body bytes and status. Long-running CLI observations record that the process was still running when captured. Constructed parser inputs carry their own label. A tag-only pass applies to the implemented assertion. The design's `baseline pass` disposition also requires candidate verification.

## Implemented assertions

| Design ID | Inventory rows | Assertion |
| --- | --- | --- |
| CT-FIX-01 | I1-CLI-43, I1-CLI-245, I1-CLI-246, I1-CLI-266, I1-CLI-268, I1-CLI-269, I1-HTTP-33, I1-HTTP-11, I2-21, I2-29, I1-CLI-270 | Ready and parked sends, unknown local ID, file-token unregistered-peer refusal, one coded refusal, and unsupported legacy flag |
| CT-FIX-02 | I1-CLI-5, I1-CLI-247, I1-CLI-258, I2-5 | Exact boot capability line, key order, verbs, and usage failures with no daemon |
| CT-FIX-03 | I1-CLI-30, I1-CLI-110, I1-CLI-248, I1-CLI-275, I1-CLI-276, I1-HTTP-26, I1-HTTP-60, I2-18 | Local CLI and HTTP list shapes, idle filter, remote row with a valid stored credential, and HTTP 401 banner with an invalid stored credential |
| CT-FIX-04 | I1-CLI-249, I2-25 | Local and HTTP peer OSC 0 title bytes and first-match consumer lookup |
| CT-FIX-05 | I1-CLI-56, I1-CLI-285, I1-HTTP-43, I1-HTTP-74 | HTTP bus and mailbox evidence plus receiver-side CLI broadcast checks |
| CT-FIX-06 | I1-CLI-33, I1-CLI-272, I1-CLI-273, I1-HTTP-25, I1-HTTP-63, I2-15 | Audit envelope, records, filters, and pagination |
| CT-FIX-07 | I1-HTTP-8, I1-HTTP-26, I1-HTTP-61, I1-HTTP-72, I1-HTTP-73, I2-17 | Default and profile meta, auth refusal, capabilities, identity, and profile listing |
| CT-I2-1 | I2-1, I1-CLI-30, I1-CLI-110, I1-CLI-248, I1-CLI-275, I1-CLI-276, I1-HTTP-26 | Exact-ID command lookup from the JSON list |
| CT-I2-2 | I2-2, I1-CLI-29 | Actual human-list scraper for ANSI, plain text, and nonzero status |
| CT-I2-3 | I2-3, I1-CLI-61, I1-CLI-210, I1-CLI-277, I1-HTTP-62 | Session info JSON through exact ID and CLI prefix resolution, plus unknown ID |
| CT-I2-4 | I2-4, I1-CLI-42, I1-CLI-147, I1-CLI-281, I1-HTTP-14, I1-HTTP-70 | Published wrapped screen text respects the requested line limit |
| CT-I2-6 | I2-6, I1-CLI-4, I1-CLI-128, I1-CLI-278 | Local allow-check usage and absent-supervision refusal |
| CT-I2-7 | I2-7, I1-CLI-38, I1-CLI-123, I1-CLI-125, I1-CLI-126, I1-INSTALL-17 | Create-only allow creates once and preserves the original instance on duplicate |
| CT-I2-8 | I2-8, I1-CLI-35, I1-CLI-123, I1-CLI-126, I1-INSTALL-17 | Ordinary allow publishes a wrapped row |
| CT-I2-9 | I2-9, I1-CLI-34, I1-CLI-120, I1-CLI-122, I1-HTTP-15 | Daemon spawn preserves argument boundaries |
| CT-I2-10 | I2-10, I1-CLI-43, I1-CLI-152, I1-CLI-154, I1-CLI-156, I1-CLI-157, I1-CLI-158, I1-CLI-245, I1-CLI-246, I1-CLI-266, I1-HTTP-33, I1-HTTP-32, I1-HTTP-41 | Live submit call forms and forced immediate handoff on an unblocked wrapped child |
| CT-I2-13 | I2-13, I1-CLI-6, I1-CLI-167, I1-CLI-168, I1-CLI-169, I1-CLI-170, I1-CLI-279, I1-HTTP-34 | Bound-inject usage and exact missing-target refusal |
| CT-I2-14 | I2-14, I1-CLI-51 | Manual Enter acknowledgment with the tag punctuation |
| CT-I2-16 | I2-16, I1-CLI-91, I1-CLI-280, I1-WS-2, I1-WS-11 | Live listen JSON host and event projection |
| CT-I2-19 | I2-19, I1-HTTP-27, I1-HTTP-62 | Direct HTTP exact, alias, and unknown session responses |
| CT-I2-20 | I2-20, I1-HTTP-37, I1-HTTP-71 | Plain DELETE success and unknown ID |
| CT-I2-22 | I2-22, I1-ENV-77, I1-ENV-60, I1-ENV-93, I1-ENV-94, I1-ENV-97, I1-ENV-109, I1-ENV-112, I1-ENV-136 | Bound report and controller environment scrubbers and wrapped child identity |
| CT-I2-23 | I2-23, I1-FILE-1, I1-CONFIG-1, I1-FILE-13, I1-CLI-152 | Private token file and file-based CLI authentication |
| CT-I2-26 | I2-26, I1-INSTALL-18, I1-CLI-5 | Version and boot capability probe |
| CT-I2-30 | I2-30, I1-CLI-259, I1-CLI-260, I1-CLI-261, I1-CLI-262, I1-CLI-263, I1-CLI-264, I1-CLI-265 | Bound submit classifier with labelled constructed inputs |
| CT-I2-31 | I2-31, I1-CLI-245, I1-CLI-266, I1-CLI-267, I1-CLI-268, I1-CLI-269, I1-CLI-270 | Bound send classifier with live captures and labelled constructed inputs |
| CT-I2-32 | I2-32, I1-CLI-30, I1-CLI-275, I1-CLI-276, I1-HTTP-26 | Bound list-trust reader with live stdout/status and constructed corrupt or unreachable inputs |
| CT-I2-34 | I2-34, I1-CLI-277, I1-HTTP-62, I1-CLI-281 | Bound Python binding parser checks live session identity and constructed refusals |
| CT-I2-35 | I2-35, I1-FILE-13 | Bound reference parser for a staged file and three rejected prompt forms |
| CT-I2-36 | I2-36, I1-FILE-13, I1-CLI-152 | Generated local reference prompt and stored bytes, plus bound consumer rejection of tilde form |
| CT-I2-42 | I2-42, I1-HTTP-38, I1-HTTP-43 | Tag returns HTTP 400 because the legacy message-only broadcast body lacks prompt |

## Pending coverage and source findings

W0 names 113 Inventory 1 rows. The matrix records those rows and all 47 consumer case IDs, including entries with partial coverage or no executable assertion. Pending entries remain unmeasured. `holds.json` transcribes the explicit `none (T/X/P/H)` cells. It records 121 whole-row holds and four partial holds for individual arms.

- **WX-5 and CT-FIX-01.** The design deliberately leaves the provokable refusal set for tag execution. The fixture wires up `PEER_INJECT_BLOCKED`, parked delivery, a ready send, and the resolver failures. The unregistered-peer case uses the file-backed local credential so it reaches the pre-discovery refusal. Environment-token routing, the full refusal set, no-code refusals and whether payload text can appear in their output remain unmeasured. Actual SSH and the other submit branches still need fixtures. `cli.js:374–382,4259,4294–4301,4334–4344,4387–4447`.
- **CT-FIX-03 and WX-4.** The HTTP peer is a separate fixture daemon reached over loopback. The list case uses a file-backed local credential, shows the peer with its valid stored token, then changes that token to provoke a 401 from the same peer. The CLI's peer address includes the peer's distinct port, and the CLI treats that string as remote for PID probes. The design's “non-loopback host” is represented by this distinct endpoint string. The HTTP alias lookup returns the alias. `session info` resolves the prefix before fetching the exact row, so its response has `alias: null`. `cross-machine.js:590–607`, `src/cli/session-view.js:46–71`, `cli.js:5145–5172`, `src/routes/session-inspection.js:217–234`.
- **CT-FIX-04.** A named HTTP peer renders as its resolved `host:port` in the attach title. The parser replay checks both captured forms, the unanchored `foo-claude-extra` match, and the lack of a `foo-codex` match. `session-routing.js:33–44`, `cli.js:4078–4080`, `orchestrator/bin/session-layout.py:69–78`.
- **CT-FIX-05.** The catalog asks for a receiver comparison after upgrade. This package implements the tag side. The bus event's `session_ids` contains successful result objects, including the queued poll result. `src/routes/fanout.js:185–208`.
- **CT-FIX-06.** The HTTP route accepts `until` and `cursor`. The one-shot CLI does not send either flag, despite printing a cursor in its response. The suite tests those two filters through HTTP. `cli.js:2858–2884,2929–2938`, `src/audit/query-reader.js:10–20,88–99`.
- **CT-FIX-07.** The tag's instance ID is 24 base64url characters. The state claim records the requested port, so daemon port 0 appears there even after binding. The actual port and instance ID come from authenticated meta, after checking the socket owner. `src/daemon-shutdown.js:32–34`, `daemon-control.js:112–121`, `daemon.js:1763–1782,2170–2176`.
- **Submit replay.** The catalog requires the real consumer decisions from varied outcomes. Constructed inputs cover the classifier branches and precedence. Captured 0.11.4 wire evidence for the full marker set still needs a fixture per branch. The forced fixture uses an unblocked wrapped child with immediate-submit support. Its stdout shows the bridge handoff, `[forced]`, and `consumption=unknown`. Force retains the modal and immediate bootstrap or backlog fences. Modal park, modal refusal, and immediate or legacy 503 responses are pending. `CT-I2-31` requires the named live captures from both send cases before classifying them. `src/routes/session-actions.js:1023–1056,1107–1183,1194–1234`, `src/mailbox/delivery-runtime.js:279–286`. `cli.js:4387–4447`, `src/cli/security-actions.js:1333–1354`, `orchestrator/src/report/pump.ts:273–281`.
- **CT-I2-42.** The tag requires `prompt`. The dustcraw request with only `message` receives HTTP 400 `INVALID_REQUEST` with `prompt is required`. The bound publisher and bus publication are pending. `src/routes/fanout.js:147–149`, `src/mailbox/delivery-runtime.js:848,916–932`.
- **Reference replay.** The tag command emits a tilde path. The consumer accepts a supplied absolute shared directory and a lower-case hex name. The staged producer and final hash-verification step remain pending. `cli.js:465–477`, `orchestrator/src/report/turn-hook.ts:127–133,243–247`.
- **Remaining W0.** The matrix marks the outstanding consumer replays and partial controls. These include a successful supervised fixture, full bound-inject outcomes, exact retry and readiness scenarios, process and cleanup decisions, surface bus events, other projects' readers, and the class-D install matrix. The broader native macOS and Windows jobs, candidate comparisons and approvals, W1 credentials, later waves, MCP, and integration cases are outside the added runner.

No repository scripts, installers, daemon, tests, or compatibility cases were executed while writing this package. Actual output, daemon startup and cleanup, native dependencies, the container recipe, CI jobs, baseline capture parity, and G2 stay unverified until execution in an isolated environment.
