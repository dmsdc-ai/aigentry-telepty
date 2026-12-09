# Telepty 0.11.4 compatibility

This package measures the fixed cases and waves W0 through W5 of Part A, including the W3 data controls. The subject is tag `v0.11.4` at `60c5a8be669127977acd74bd1dea618d37882fce`. The compatibility runner uses the CLI, HTTP, WebSocket, MCP and files in a private fixture. It loads the packaged `ws` client and the existing TypeScript dev dependency for the bound consumer replays.

## Isolation

CI is the only sanctioned place to run this suite. The CI job runs in a disposable Linux Docker container with a private PID namespace, a loopback-only network, and a private `/tmp` tmpfs. The runner requires PID 1 and checks the container marker, network interfaces, ephemeral port range, and mount layout before extracting the subject and again before creating a fixture. It checks the archive SHA-256 before extraction and uses absolute, resolved paths for the subject bins.

Each class-H fixture receives a separate home, `.telepty` directory, working directory, temporary directory, and fresh credentials. Children receive an explicit environment with tailnet auto-discovery, client restart, and daemon repair disabled. The daemon binds to IPv4 loopback on an OS-assigned ephemeral port. The class-H runner rejects port 3848, checks the fresh state claim and the process start time, and matches the listening socket inode to the child PID before its first HTTP request. It then reads `/api/meta` and pins the PID, bound port, host, version, and instance ID. Before each daemon-backed CLI command or WebSocket connection it verifies the identity again. HTTP calls verify socket ownership and reject redirects. Registered fixture peers undergo the same identity checks before CLI use. Cleanup signals only child handles that the runner owns. It reports a failure if inherited stdio stays open after termination.

The boot probes use a separate daemon-free fixture and a non-default port. Before either versioned verb can contact that port, the runner checks that no TCP listener uses it. Implemented class-D cases require the lifecycle image and one fresh offline container per case. Class-D case selection from the class-H entrypoint fails with “disposable OS instance only.” [Lifecycle isolation and admissions](WAVE-INS.md)

W2C's `kill`, `clean` and native `delete` controls target case-owned child handles or PTYs spawned through the same fixture daemon. The tag can escalate by numeric PID after a delay. PID reuse within the container remains possible during that interval. The cases close their fixture daemons before returning, including on failure.

### W3 through W5 fixture admissions

| Admission | Rule |
| --- | --- |
| connect-http | Bare usage or an exact numeric address of another verified loopback fixture. Explicit enrollment requires the fixed peer name and that fixture's token. |
| peers and disconnect | Fixed display, removal and disconnect arguments on the exact registered HTTP snapshot and forwarding grant. Bare disconnect checks usage with an empty enrollment. |
| Saved SSH peer record | Only the exact sshfixture record with the synthetic -invalid target and fixed timestamp. The permitted display, named or all disconnect, and removal commands start with an empty process-local SSH connection map. |
| usePeer forwarding and second peer | The forwarding option requires the exact W4 disconnect grant. Append adds only fixtureother as the second record after fixturepeer. Every HTTP endpoint is another verified loopback fixture. |
| Peer aliases and read-screen refusal | Only the three W4 alias spellings in verified peer records, or the exact file-token unregistered-host read-screen command with an absent peers file. |
| discover | A CLI-only PATH contains one fixture-generated tailscale executable. The runner checks the canonical path, executable mode and exact script bytes. The daemon keeps its fixed system PATH. |
| Legacy broker directory | The fixture creates and closes the loopback listener. It serves only the frozen W4 row with remote set to true. The canonical broker config and optional peer file match the fixture snapshots for that name and endpoint. |
| client-profile | Exact mint and check forms with canonical fixture state paths. Mint checks the output parent and leaf. |
| Approval commands | Plain session IDs, tag-compatible option parsing and a checked fixture state proof file for inject. |
| Principal commands | Exact bus, input, receipt, readiness and observer forms with a fixture daemon origin and checked state files. |
| Broker source commands | Exact discovery, inject, receipt, broadcast and reply forms. Valid configs point to a verified broker child owned by the fixture. The fixed empty-config controls exercise a local refusal. |
| broker-v1 and relay-node-v1 | Checked local configs and keys. A hub listens only on 127.0.0.1 with an ephemeral port and no listener TLS. The wrong-schema control keeps the same confinement checks. A relay uses its fixture's verified daemon and broker origins. |
| assertBrokerListener | The exported helper checks the tracked broker child, its original PID start tick and ownership of the IPv4 loopback socket inode. It excludes 3848 and the fixture daemon's port. |
| allow-check and W5 wrappers | Exact reviewed W5 command forms and executable arguments, checked client and handoff files, and a fixture-local client origin. |
| Strict replay capacity and temp precedence | The replay override accepts only strict fixtures and integers from 2 through 65536. Temp precedence clears only the higher-priority names for the selected arm and keeps the remaining variables in fixture storage. |
| Empty-argv PTY | TELEPTY_TEST_TRIGGER_PROMPT_EIO_ONCE is set to 1 only for the bounded, output-only CLI PTY. The case receives no input handle and teardown closes its PTY. |
| Daemon stderr | A bounded, read-only view passes through the evidence scrubber. |

Prepare hooks may set only the environment names exercised by these fixtures. Path overrides stay below fixture HOME, and proxy and loader overrides are refused.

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

Use the workflow’s **Fetch pinned public consumer files** step to prepare the snapshot and mount that directory read-only at `/consumer`. Each repository has its own directory inside the snapshot. Pass `--env TELEPTY_COMPAT_REQUIRE_CONSUMER=1` to require the mount. `consumer.mjs` checks every file against its recorded SHA-256 before loading any consumer code.

## Run in CI

The **Telepty 0.11.4 compatibility** workflow runs on pushes to `compat/**` and supports manual dispatch when the workflow is on the default branch. Baseline, cross and lifecycle use Node 20 and 26.13.0. The baseline job runs twice in fresh offline Linux containers. The cross job runs twice in fresh private scratch directories on hosted macOS and Windows, after checking runner markers, production exclusions and the ephemeral port range. The Linux-only lifecycle job runs each implemented case twice, each time in its own offline container, and also compares its production-exclusion evidence. Hosted runners have network access. See [WAVE-CROSS.md](WAVE-CROSS.md) for the native checks and their scope.

Baseline, cross and lifecycle compare case IDs, runtime cells and results across their two runs. All class-H jobs use the shared fetch script to verify 34 public consumer files by full commit SHA and file hash. The class-D containers run offline with their lock-pinned local npm registry.

The temporary soak job runs six fresh Windows class-H repetitions for each Node version on pushes to the G2 compatibility branch and on manual dispatch. It uploads the six result files, the case diagnostics for failed cases in each repetition, and any Windows clock allowances used. It reports every case and runtime cell with a missing, duplicate or differing result, and fails on any difference or unsuccessful repetition. It allows 102 minutes (6 × 14.5 plus 15 for setup and variance). Linux baseline and macOS cross still run and compare two repetitions on each push.

The CI artifact includes the subject tarball, tag commit and digest, and JSONL with case IDs, inventory rows, runtime, and dispositions. The wire directory keeps CLI streams and exit status in separate files, HTTP bodies with status, WebSocket frames, and labelled constructed inputs. Before writing evidence or printing failure details, the runner replaces registered credentials with `<redacted>` and scratch root prefixes with `<scratch>`. Other bytes, including ANSI and OSC, are preserved. Assertions and consumer replays use the original in-memory values.

The former scrubber rebuilt a regex from every registered literal as the registry grew. On macOS with Node 20 this stalled the harness between requests long enough for later requests to hit closed connections. The CI self-check compares the byte trie's output with the former matcher and checks for leaked fixture literals.

The fixture registers host credentials, recognized credential fields from HTTP and WebSocket messages, and the supervision challenge. Case authors must call `suite.registerSecret(value)` or `daemon.registerSecret(value)` as soon as they create or obtain a secret through any other path, before passing it to `capture` or an assertion. The `prepare` and `prepareClient` callbacks also receive `registerSecret`. It returns the original value for use in the fixture. This applies to secret fields in a constructed input if the fixture uses them as credentials.

Long-running CLI observations record that the process was still running when captured.

Class-H cases have 300 seconds each on all operating systems. On expiry the runner records `case exceeded 300 seconds` with `failure_kind: case-timeout`, cancels pending case requests, and waits for bounded teardown of the registered resources before continuing. The job log prints the duration of each scheduled case in milliseconds, including teardown. Class D has a separate container deadline.

Baseline's 35 minutes cover twice the 10.24-minute Linux job observed in run 47677436213, plus 10.5 minutes for two case timeouts and teardown. Both macOS cross cells allow 35 minutes per job and 30 minutes for the execution step, based on a measured 14 minutes for the full job. Windows allows 35 minutes for the execution step and 45 minutes for the job. The first repetition took about 10 minutes. The execution step allows 15 additional minutes across the two repetitions, and the job allows another 10 minutes for setup and artifacts.

The result file is written synchronously. Ten seconds after recording results, a runner that still has active resources prints the remaining handle, request and resource kinds and their counts, then exits nonzero.

Failed rows include error names, codes and syscall names in `error_codes`, including nested causes. The ordinary note keeps the scrubbed error message. Each case's `wire/case-diagnostics/<case ID>/body` records registered fixture child and PTY counts at teardown and any request failures with the daemon's exit status or signal and scrubbed stderr tail. The hosted counts cover harness-registered resources. Class D also observes its detached processes, whose discarded output can leave exit status and stderr unavailable.

## Result rows

`required.json` lists the package manifests and totals for the full matrix. A case row reports `pass` or `fail` for the implemented assertions on the measured tag cell. Pending cases and cells outside the run are `not measured`. The design's `baseline pass` disposition also requires candidate verification.

Each open arm has its own `<case ID>#gap<n>` row with the manifest note and named inventory rows. If the note names none, the row inherits the case's inventory rows. The kinds are `class-d`, `other-os`, `second-machine`, `person`, `non-public`, `policy`, `fixture` and `candidate-only`. Candidate assertions and candidate-only arms use the `candidate-only` result and are excluded from the tag verdict. Other gaps are `not measured`. A failed case still fails the job. CI compares the sorted test IDs, inventory rows, runtime cells and results across both runs, including gap and candidate-only rows.

A manifest string beginning with `[fixture] [windows]` emits its gap row only for the case's declared Windows runtime cells.

An implemented lifecycle case may declare `executionOS` when its native cells
have a dedicated job or its implementation covers only part of `runtimeCells`.
The Linux container selector treats omission as Linux execution. Native class D
requires explicit membership for the selected case and OS. For a native-only
case, baseline and cross retain the pending rows on the remaining declared
cells. The Linux lifecycle job stops emitting placeholders for cells assigned
to another lifecycle job. A gap can add `[linux]`, `[macos]`, or `[windows]`
after its kind to apply only to that OS.

Record an unrun operating system in `runtimeCells` alone. Use an `[other-os]` gap only for a distinct arm that exists on another operating system.

Each `(test, runtime_cell)` key has one owner per CI repetition.

| Job | Rows emitted |
| --- | --- |
| Baseline | Class-H cases, their gaps and candidate-only controls, and pending cases declared for the job's Linux Node cell. |
| Cross | The same categories for the job's macOS or Windows Node cell. |
| Lifecycle | Implemented class-D cases and their gap and candidate-only rows for the job's Linux Node cell. Each case belongs to one shard. The Node 20 shards also emit placeholders for declared native cells without a dedicated lifecycle job. Native cells assigned to a dedicated job belong to that job. |
| Native lifecycle | One macOS class-D case per hosted VM, with a separate VM for each repetition. Each job emits its selected case, gaps and candidate-only rows for its own runtime cell. [Native isolation and cases](WAVE-NATIVE-D.md) |

After the comparison jobs complete, assemble each repetition separately. Concatenate its JSONL from baseline, cross and every Linux lifecycle shard with `run/results.jsonl` from each matching `compat-native-d-<os>-node-<version>-<case>-run-<repetition>` artifact. The native comparison pairs artifacts by OS, Node version and case. Sort the combined results by `(test, runtime_cell)` and reject duplicate or missing required keys. Pending class-D cases are included in the baseline or cross cell that declares them. Candidate-only rows follow their tag control's class and are excluded from the tag verdict. Native prepare and run currently refuse without provider-authenticated job proof, so the native artifacts are required for a complete result and are not available while that admission is closed.

## Implemented assertions

The 22 additional W0 cases and their remaining gaps are listed in [WAVE2B.md](WAVE2B.md).

| Design ID | Inventory rows | Assertion |
| --- | --- | --- |
| CT-FIX-01 | I1-CLI-43, I1-CLI-245, I1-CLI-246, I1-CLI-266, I1-CLI-268, I1-CLI-269, I1-HTTP-33, I1-HTTP-11, I2-21, I2-29, I1-CLI-270 | Ready and parked sends, missing local ID, file-token and environment-token refusal paths, and blocked peer lane |
| CT-FIX-02 | I1-CLI-5, I1-CLI-247, I1-CLI-258, I2-5 | Exact boot capability line, key order, verbs, and usage failures with no daemon |
| CT-FIX-03 | I1-CLI-30, I1-CLI-110, I1-CLI-248, I1-CLI-275, I1-CLI-276, I1-HTTP-26, I1-HTTP-60, I2-18 | Separate CLI and HTTP lists, idle filter, valid and refused peer, profile list via CT-FIX-07, and literal Windows-style cwd on Linux |
| CT-FIX-04 | I1-CLI-249, I2-25 | Local and HTTP peer OSC 0 title bytes and first-match consumer lookup |
| CT-FIX-05 | I1-CLI-56, I1-CLI-285, I1-HTTP-43, I1-HTTP-74 | Exact broadcast receiver, mailbox and bus observations on the tag |
| CT-FIX-06 | I1-CLI-33, I1-CLI-272, I1-CLI-273, I1-HTTP-25, I1-HTTP-63, I2-15 | Audit envelope, records, filters, and pagination |
| CT-FIX-07 | I1-HTTP-8, I1-HTTP-26, I1-HTTP-61, I1-HTTP-72, I1-HTTP-73, I2-17 | Default and profile meta, auth refusal, capabilities, identity, and profile listing |
| CT-I2-1 | I2-1, I1-CLI-30, I1-CLI-110, I1-CLI-248, I1-CLI-275, I1-CLI-276, I1-HTTP-26 | Exact-ID command lookup from the JSON list |
| CT-I2-2 | I2-2, I1-CLI-29 | Actual human-list scraper for ANSI, plain text, and nonzero status |
| CT-I2-3 | I2-3, I1-CLI-61, I1-CLI-210, I1-CLI-277, I1-HTTP-62 | Exact and prefix lookup, CLI kind from the bound probe, and rejection of unusable replies |
| CT-I2-4 | I2-4, I1-CLI-42, I1-CLI-147, I1-CLI-281, I1-HTTP-14, I1-HTTP-70 | Published wrapped screen text respects the requested line limit |
| CT-I2-6 | I2-6, I1-CLI-4, I1-CLI-128, I1-CLI-278 | Exact offline supervision admission with generated key, missing configuration refusal, and usage |
| CT-I2-7 | I2-7, I1-CLI-38, I1-CLI-123, I1-CLI-125, I1-CLI-126, I1-INSTALL-17 | Create-only no-daemon refusal, duplicate protection, --auto-restart invocation, and verified supervision |
| CT-I2-8 | I2-8, I1-CLI-35, I1-CLI-123, I1-CLI-126, I1-INSTALL-17 | Ordinary allow publishes a wrapped row and --auto-restart restarts a failed fixture child |
| CT-I2-9 | I2-9, I1-CLI-34, I1-CLI-120, I1-CLI-122, I1-HTTP-15 | Daemon spawn preserves argument boundaries |
| CT-I2-10 | I2-10, I1-CLI-43, I1-CLI-152, I1-CLI-154, I1-CLI-156, I1-CLI-157, I1-CLI-158, I1-CLI-245, I1-CLI-246, I1-CLI-266, I1-HTTP-33, I1-HTTP-32, I1-HTTP-41 | Live submit flags and retry forwarding, receiver output, modal park/refusal, immediate 503, and bound inject-ID parsing |
| CT-I2-13 | I2-13, I1-CLI-6, I1-CLI-167, I1-CLI-168, I1-CLI-169, I1-CLI-170, I1-CLI-279, I1-HTTP-34 | Bound send usage, live missing/stale refusals, acceptance at matching identity, and no-response classification |
| CT-I2-14 | I2-14, I1-CLI-51 | Exact Enter acknowledgment and CR byte at a raw PTY receiver |
| CT-I2-16 | I2-16, I1-CLI-91, I1-CLI-280, I1-WS-2, I1-WS-11 | Live listen output and disconnect, with the bound projection on constructed surface events |
| CT-I2-19 | I2-19, I1-HTTP-27, I1-HTTP-62 | Direct HTTP exact, alias, and unknown session responses |
| CT-I2-20 | I2-20, I1-HTTP-37, I1-HTTP-71 | Plain and owned DELETE, cleanup disposition, refusals, mixed owner carriers, and preserved state |
| CT-I2-22 | I2-22, I1-ENV-77, I1-ENV-60, I1-ENV-93, I1-ENV-94, I1-ENV-97, I1-ENV-109, I1-ENV-112, I1-ENV-136 | Environment scrubbers, tracker identity, boot target and supervision decisions, and anonymous host-send audit |
| CT-I2-23 | I2-23, I1-FILE-1, I1-CONFIG-1, I1-FILE-13, I1-CLI-152 | Private token file and file-based CLI authentication |
| CT-I2-26 | I2-26, I1-INSTALL-18, I1-CLI-5 | Version and boot capability probe |
| CT-I2-30 | I2-30, I1-CLI-259, I1-CLI-260, I1-CLI-261, I1-CLI-262, I1-CLI-263, I1-CLI-264, I1-CLI-265 | Bound classifier sees live immediate, bootstrap timeout, failed submit, and lost connection plus labelled constructed branches |
| CT-I2-31 | I2-31, I1-CLI-245, I1-CLI-266, I1-CLI-267, I1-CLI-268, I1-CLI-269, I1-CLI-270 | Bound send classifier with named live captures, documented SSH construction, and parser edge cases |
| CT-I2-32 | I2-32, I1-CLI-30, I1-CLI-275, I1-CLI-276, I1-HTTP-26 | Bound shell, cleanup and reconciler listing decisions on live and constructed replies |
| CT-I2-34 | I2-34, I1-CLI-277, I1-HTTP-62, I1-CLI-281 | Bound screen identity on live PTY rows and rejection by the current-screen consumer's unsupported adapter |
| CT-I2-35 | I2-35, I1-FILE-13 | Bound worker staging and prompt/hash reader, including altered-file rejection |
| CT-I2-36 | I2-36, I1-FILE-13, I1-CLI-152 | Live bare and suffixed reference prompts, staged file bytes, and bound consumer rejection of both tilde paths |
| CT-I2-42 | I2-42, I1-HTTP-38, I1-HTTP-43 | Three constructed credential-free POSTs receive the tag's 401 reply |

## Pending coverage and source findings

W0 names 113 Inventory 1 rows. The matrix records those rows and all 47 consumer case IDs, including entries with partial coverage or no executable assertion. Pending entries remain unmeasured. `holds.json` transcribes the explicit `none (T/X/P/H)` cells. It records 121 whole-row holds and four partial holds for individual arms.

- **WX-5 and CT-FIX-01.** The design deliberately leaves the provokable refusal set for tag execution. The tag controls exercise a ready send, parked delivery, the file-backed pre-discovery refusal, the environment-token HTTP 404 on the verified loopback endpoint, peer-lane refusal, and isolated ledger lock and persistence failures. Other WX-5 refusals and a live SSH capture remain open. The SSH classifier input stays labelled constructed as the catalogue specifies. `cli.js:374–382,4259,4294–4301,4334–4344,4387–4447`.
- **CT-FIX-03 and WX-4.** The HTTP peer is a separate fixture daemon reached over loopback. The list case uses a file-backed local credential, shows the peer with its valid stored token, then changes that token to provoke a 401 from the same peer. The CLI's peer address includes the peer's distinct port, and the CLI treats that string as remote for PID probes. The design's “non-loopback host” is represented by this distinct endpoint string. The HTTP alias lookup returns the alias. `session info` resolves the prefix before fetching the exact row, so its response has `alias: null`. `cross-machine.js:590–607`, `src/cli/session-view.js:46–71`, `cli.js:5145–5172`, `src/routes/session-inspection.js:217–234`.
- **CT-FIX-04.** A named HTTP peer renders as its resolved `host:port` in the attach title. The parser replay checks both captured forms, the unanchored `foo-claude-extra` match, and the lack of a `foo-codex` match. `session-routing.js:33–44`, `cli.js:4078–4080`, `orchestrator/bin/session-layout.py:69–78`.
- **CT-FIX-05.** The catalog asks for a receiver comparison after upgrade. The recipient comparison after upgrade is a separate candidate-only entry in `required.json`. The bus event's `session_ids` contains successful result objects, including the queued poll result. `src/routes/fanout.js:185–208`.
- **CT-FIX-06.** The HTTP route accepts `until` and `cursor`. The one-shot CLI does not send either flag, despite printing a cursor in its response. The suite tests those two filters through HTTP. `cli.js:2858–2884,2929–2938`, `src/audit/query-reader.js:10–20,88–99`.
- **CT-FIX-07.** The tag's instance ID is 24 base64url characters. The state claim records the requested port, so daemon port 0 appears there even after binding. The actual port and instance ID come from authenticated meta, after checking the socket owner. `src/daemon-shutdown.js:32–34`, `daemon-control.js:112–121`, `daemon.js:1763–1782,2170–2176`.
- **Submit replay.** The Linux fixtures cover immediate handoff and missing-pair 503, legacy modal park and refusal, bootstrap timeout, and lost transport. A forced mailbox submit reaches the tag's null PTY write and returns a non-JSON 500. The evidence summary records the CLI failure prefix, exit and classifier decision, HTTP status, and unchanged daemon instance. The legacy strategy-failed 503 and rendered queued, consumed, and unobservable phrases still need live fixtures. CT-I2-30 requires the forced send capture from CT-I2-10. CT-I2-31 requires its listed captures from both send cases. Later CT-I2-10 control assertions do not invalidate completed captures. `src/routes/session-actions.js:1023–1066,1136–1234`, `src/mailbox/delivery-runtime.js:2082–2098,2340–2361`, `cli.js:4374–4393`.
- **CT-I2-42.** The three constructed JSON requests omit credentials and receive 401. The authenticated controls verify publication to the fixture subscriber and the broadcast route's 400 `prompt is required` reply. `src/protocol/http-auth.js:224–242`, `src/routes/session-actions.js:2499–2532`, `src/routes/fanout.js:147–149`.
- **Reference replay.** The bound stager writes under the fixture worker's declared home. The tag delivers the inline prompt and leaves the bytes intact. The bound stager and hash reader both reject an altered file. The tag's own bare and suffixed tilde prompts fail the consumer's absolute-directory check. `cli.js:465–477`, `orchestrator/src/session/worker-sandbox.ts:548–592`, `orchestrator/src/report/turn-hook.ts:127–133,243–247`.
- **Remaining W0.** The matrix marks the outstanding consumer replays and partial controls. These include native cmux events and viewport reads, alternative responder failures, additional pinned consumers, and the class-D install matrix. The ordinary-allow process scan is tracked separately under `CT-I2-24`. The macOS and Windows cells still require native runners. Candidate-only upgrade and one-way assertions are listed separately and do not contribute a tag-cell verdict.

No repository scripts, installers, daemon, tests, or compatibility cases were executed while writing this package. Actual output, daemon startup and cleanup, native dependencies, the container recipe, CI jobs, baseline capture parity, and G2 stay unverified until execution in an isolated environment.

## Static scan dispositions

Snyk Code on `compat/` reports 24 findings. The table records the protocol or fixture responsible for each one.

| Rule | Count | Why it stays |
|---|---:|---|
| `HttpToHttps` | 10 | The tag's daemon speaks plain HTTP on `127.0.0.1`. The clients and the stand-in servers of the suite are loopback-only fixtures, including the held HTTP receiver in `cases-w4.mjs` and the constructed endpoint in `cases-ins-native.mjs`. |
| `NonPqcEncryption` | 8 | The tag's principal protocol requires Ed25519 keys. Every key is generated inside the throwaway home. |
| `NonPqcEncryption/test` | 1 | The offline hosted-runner proof test signs synthetic claims with an ephemeral RSA key to exercise the RS256 format used by GitHub. |
| `InsecureHash` | 2 | SHA-1 is how Git names a blob. The cases compare against Git blob IDs. |
| `PT` | 3 | `strict-fixture.mjs` reads a receipt whose ID was matched against `^[a-f0-9]{64}$` and joined under the fixture state directory. `registry.mjs` reads the lock file the lifecycle runner passes to it inside its container. The constructed endpoint in `cases-ins-native.mjs` receives a fixture path through its argv. |

Regular expressions are never built from values a fixture returns: compare the fixed part as a string and test the rest with a constant pattern.
