# G2 wave 2b on telepty 0.11.4

This package supplies 22 case implementations. The Linux assertions target Node 20 and 26.13.0 and are expected to pass by source inspection. Both Linux cells, native macOS and Windows cells, and candidate comparison remain required and unrun for this package wherever the matrix lists them. Assertions use raw captures in memory. Evidence redacts generated credentials and scratch prefixes. Comparisons use fixture-generated fields only within a run.

## CT-I2-5

- Rows — I2-5, I1-CLI-5, I1-CLI-247, I1-CLI-258.
- Asserts the daemon-free capability line byte for byte and the usage streams and exit 2 for help, extra argv, and the separator.
- Bound replay — Init, dispatch and boot replay live capability and usage output plus constructed malformed and missing-verb replies.
- Design and tag — The tag prints the same command-specific usage for `--help` as for other extra argv (`cli.js:2383–2397,2491–2524`).

## CT-I2-11

- Rows — I2-11, I1-CLI-43, I1-CLI-154, I1-CLI-156, I1-CLI-157, I1-CLI-158, I1-CLI-245, I1-CLI-246, I1-HTTP-33, I1-HTTP-32.
- The retry-2 argv yields one stdout ID joined to its audit row, an exact immediate bridge-submit line, and exit 0. Bound `submitOutcome` returns `unknown` when supplied. The missing target uses exit 1 and exact stderr.
- Bound replay — Report and controller notice ports replay live ID and submit classification, including legacy retry and bootstrap timeout controls.
- Design and tag — The immediate bridge handles submit in one attempt even with retry 2. The CLI reports bridge handoff and unknown consumption (`cli.js:4351–4369,4387–4392`, `src/routes/session-actions.js:1027–1033,1107–1136,1276`).

## CT-I2-12

- Rows — I2-12, I1-CLI-43, I1-CLI-155, I1-CLI-158, I1-CLI-246.
- Pins successful self-target and missing-target streams and exit statuses for `--submit-force --from` without `--submit`.
- Gaps — The named HITL and reconciler declarations are replayed. Downstream behavior on a native recipient UI remains unmeasured.
- Design and tag — The force flag alone does not select the separate `/submit` request. That depends on `--submit` (`cli.js:4192–4211,4321–4326,4357–4369`).

## CT-I2-15

- Rows — I2-15, I1-CLI-33, I1-CLI-113, I1-CLI-115, I1-CLI-116, I1-CLI-118, I1-CLI-119, I1-CLI-272, I1-CLI-273, I1-HTTP-25, I1-HTTP-63.
- Exercises the report and controller argv on two queued deliveries. Checks the ID, target, claimed and verified sender, hash, cross-host claim, delivery result, and empty object envelope.
- Bound replay — Both audit readers replay live pages and reject constructed arrays, nonzero status and truncated output.
- Design and tag — `claimed_cross_host` is emitted with claimed return metadata. The fixture gives both rows a reply locator (`src/routes/session-actions.js:1572–1575`, `src/audit/inject-log.js:64–68`).

## CT-I2-17

- Rows — I2-17, I1-HTTP-8, I1-HTTP-72, I1-HTTP-73.
- Pins both required capabilities in authenticated meta and the exact 401 body in an unauthenticated loopback probe.
- Gaps — The local boot preflight and report-target answered/silent decisions are replayed. Reachability of a non-loopback host requires a separate fixture.
- Design and tag — The reachable 401 is a response the report-target caller considers answered.

## CT-I2-18

- Rows — I2-18, I1-HTTP-26, I1-CLI-248.
- Pins the empty array bytes, distinct exact-ID `cwd` rows for two prefix-sharing IDs, and the bad-header refusal envelope.
- Bound replay — Listing trust and exact-ID session extraction replay live HTTP and CLI replies, including a constructed pairing of differing views.
- Design and tag — HTTP rows come from the local session map (`src/routes/session-inspection.js:208–213`).

## CT-I2-21

- Rows — I2-21, I1-HTTP-11.
- Joins a CLI inject ID to its parked v2 observation. Pins the unknown ID's v2 envelope and named reason, plus a separate authentication refusal.
- Gaps — The tracker records a valid observation and issues HOLD for unavailable or unauthorized responses. Consumption on a qualified native UI and independent store-fault controls remain unmeasured.
- Design and tag — The unknown ID still gets HTTP 200 with `not_observed_by_daemon_epoch`. An unauthenticated probe gets a distinct 401 envelope (`daemon.js:1951–1987`).

## CT-I2-24

- Rows — I2-24, I1-CLI-35, I1-CLI-38, I1-CLI-123, I1-INSTALL-18.
- Launches both bridge verbs through the packaged `telepty` bin symlink. Reads each owned bridge's NUL-delimited Linux argv and checks the executable basename, verb, `--id` position, ID, and child argv after the bridge owns the ready session.
- Bound replay — Platform, cleanup and bridge matchers use live process argv. A stub records the cleanup signal request.
- Design and tag — The packaged bin uses the Node shebang, and the bridge owns its registered PID (`package.json:7`, `cli.js:1,3109,3344–3347`, `src/transport/websocket.js:429–434`).

## CT-I2-25

- Rows — I2-25, I1-CLI-249.
- Pins the complete local OSC 0 frame. When bound, the real layout parser receives the title extracted from that frame and two constructed titles that exercise pattern priority and fallback.
- Gaps — The bound parser is exercised on live local titles and constructed priority and fallback inputs. Native window enumeration remains unmeasured.
- Design and tag — The unanchored matcher maps `foo-claude-extra` to `foo-claude` and gives no mapping for `foo-codex`. The named peer renders as its resolved endpoint in wave 1 (`cli.js:4078–4080`).

## CT-I2-27

- Rows — I2-27, I1-CLI-43, I1-CLI-154, I1-CLI-246.
- Pins the exact ready bridge handoff and missing-target refusal for `inject --submit` without a sender.
- Gaps — The bridge auditor inject is in its top-level sweep and the comms auditor inject is inside main after the audit cursor update. Neither has an isolated caller declaration. Inherited sender identity remains unmeasured.
- Design and tag — The tag reports the immediate submit handoff with unknown consumption.

## CT-I2-28

- Rows — I2-28, I1-CLI-43, I1-CLI-154, I1-CLI-158, I1-CLI-246.
- Pins success and missing-target refusal for the ask flag order and for context-compact's submit-first self-send.
- Gaps — The ask inject helper and context restore waiter are replayed. The initial compact action is top-level and cannot be bound as a declaration without running the context-compact entry point.
- Design and tag — Both flag positions select the same immediate submit path on the ready bridge.

## CT-I2-29

- Rows — I2-29, I1-CLI-43, I1-CLI-158, I1-CLI-246.
- Pins the tracker-style named-sender success line, inject ID, and missing-target refusal without an explicit submit flag.
- Bound replay — Tracker forwarding replays live exit status. A raw fixture receiver records the prompt before Enter.
- Design and tag — The ordinary send prints the handoff and ID without a separate submit line.

## CT-I2-33

- Rows — I2-33, I1-CLI-30, I1-CLI-248.
- The live wrapper's CLI row names the fixture child as `ownerPid` and reports `owner_alive: true`. A non-owner row exposes both as null.
- Bound replay — The cleanup veto uses live owner rows and constructed parent tables.
- Design and tag — The listing supplies identity inputs. The parent relation is a separate consumer decision.

## CT-I2-37

- Rows — I2-37, I1-CLI-2, I1-CLI-34, I1-CLI-35, I1-CLI-52, I1-CLI-55, I1-CLI-62, I1-CLI-284.
- Pins exact `inject --help`, top-level feature markers and Handoff block, and `deliberate --help` matching global help. Exercises live allow, spawn, thread creation, multicast targets, and reply to the recorded locator.
- Bound replay — Devkit feature detection, kickoff argv and shell spawn and allow fallback replay hosted evidence with external calls stubbed.
- Design and tag — Top-level help comes from the fallthrough at `cli.js:5920`. Subcommand help is intercepted at `cli.js:2524` and uses either the tailored text or the global printer (`cli.js:2135–2141`, `src/cli/security-actions.js:157–197`).

## CT-I2-38

- Rows — I2-38, I1-CLI-3, I1-CLI-15, I1-CLI-25, I1-INSTALL-10.
- Pins the daemon-free tag version line with empty stderr and exit 0.
- Gaps — The hook's version parser and comparison are replayed. Its advice branch is inline in the hook entry point, and the PowerShell installer and class-D lifecycle paths cannot run in this Linux fixture.
- Design and tag — The fixture starts the daemon entry file for hosted controls. The devkit launch path goes through the CLI daemon verb.

## CT-I2-39

- Rows — I2-39, I1-WS-2, I1-HTTP-38, I1-ENV-60.
- A query-only loopback subscriber receives the exact text frame from an authenticated `/api/bus/publish` request. A request without a credential gets the exact 401 body.
- Bound replay — Bus URL, publication and event handling use live replies and frames. An alternate configured address is exercised through a stub.
- Design and tag — The tag accepts the legacy WS query carrier and the consumer's publication route uses the token header (`src/transport/websocket.js:974–981`, `aigentry-deliberation/lib/telepty.js:621`).

## CT-I2-40

- Rows — I2-40, I1-HTTP-25, I1-HTTP-33, I1-HTTP-37, I1-HTTP-63, I1-ENV-1.
- Exercises addressed mailbox send and matching message ID, a reply into the inbox and its inbound audit correlation, refusal for a foreign session bearer, and owned deletion with the current bearer and host token.
- Gaps — The consumer source is non-public and bound replay is unavailable.
- Design and tag — The tag queues a host-authenticated inject carrying the sender session bearer. Owned DELETE closes the target with its current bearer and returns 403 for a foreign bearer.

## CT-I2-41

- Rows — I2-41, I1-CLI-40, I1-CLI-43, I1-CLI-53, I1-WS-2.
- Pins the selected session in the attach title and banner, exercises the constructed inject and status fallback shapes, and verifies header-authenticated bus delivery.
- Gaps — The embedded Python inject fallback is replayed. Status fallback is inline in the shell command dispatcher, and the native Swift attach selector requires macOS.
- Design and tag — Attach builds a token-query session URL. The aterm bus client separately uses the token header (`cli.js:4072–4082`, `src/transport/websocket.js:974–981`).

## CT-I2-43

- Rows — I2-43, I1-HTTP-26, I1-HTTP-60.
- Pins the 401 body for an unauthenticated session-list request, the local authenticated row, and exclusion by a high idle threshold.
- Gaps — Bound replay is unavailable because the consumer source is non-public. Inclusion of an older idle row remains unmeasured.
- Design and tag — The tag returns 401 to a credential-free GET of `/api/sessions`. With fixture authentication, the tag returns local session rows and applies the requested idle threshold (`src/protocol/http-auth.js:158,221–242`, `src/routes/session-inspection.js:202–213`).

## CT-I2-44

- Rows — I2-44, I1-CLI-43.
- Pins send/refusal for constructed inject arguments and checks audit correlation by sender, target, and payload hash.
- Gaps — Bound replay is unavailable because the consumer source is non-public. The fixture confirms queued delivery from a claimed sender with null verified SID. Delivery with a verified sender to a live target remains unmeasured.

## CT-I2-45

- Rows — I2-45, I1-CLI-25, I1-CLI-29.
- Pins empty human-list stdout and exit 0 and the populated list's ANSI header and ID line.
- Gaps — Bound replay is unavailable because the consumer sources are non-public. Daemon launch remains pending in class D.
- Design and tag — A reachable empty daemon still yields a successful `list` command (`cli.js:2823`).

## CT-I2-46

- Rows — I2-46, I1-INSTALL-18.
- Uses real package resolution and `command -v` in a temporary prefix. Independently checks the package-only, bin-only, and combined shapes, pins manifest identity and bin mapping, and captures the separate CLI version.
- Gaps — The consumer source is non-public and bound replay is unavailable.
- Design and tag — The fixture resolves the packed tag's manifest and executable independently in a temporary prefix and checks the version the CLI emits.

## CT-I2-47

- Rows — I2-47, I1-INSTALL-2, I1-INSTALL-3, I1-INSTALL-9, I1-INSTALL-19.
- Gaps — Native service lookup and restart need disposable OS instances with systemd, LaunchAgents, or Task Scheduler. Bound replay is unavailable because the consumer source is non-public.
- Design and tag — The current hosted fixture owns one ephemeral daemon process and creates no service descriptor.

## IDs without executable assertions

- **CT-I2-47** awaits the class-D native service matrix. Constructed coverage is planned.

## Tag defects pinned as controls

These controls were derived by reading the tag and consumer source. They have no runtime result yet.

- **CT-I2-12** — Several callers supply `--submit-force` without `--submit`. The tag strips the force flag and performs the ordinary inject. It exits 0 with a success line and inject ID, with no separate submit line. The fixture checks that the same daemon still answers. See `cli.js:4192–4211,4321–4326,4334–4369`.
- **CT-I2-37** — When one multicast recipient cannot be resolved, the catch prints the fixed resolver error and returns with exit 0. The case pins both streams, checks that the preceding valid recipient got no second message, and reads both mailboxes afterwards (`cli.js:4833–4838,4861–4866`).

## Helpers that belong in isolation.mjs

- `withBus` supports query-only and header-only modes, frame bytes, and bounded cleanup. It verifies the fixture identity and connects only to its loopback port.
- `linkPackedBin` creates and verifies a fixture-local symlink to the packed bin. `captureBridgeCommand` launches only the two bridge verbs, tracks the child in the verified fixture, reads its Linux argv, and bounds cleanup.
- Both packages use the same `using`, `register`, and `wrap` helpers.
- Capture metadata identifies WebSocket frames, constructed JSON, and process argv by transport.

## CLI guard handoff

Add these four command words to the hosted allowlist. All run against the same-version checked fixture. Equal version with required capabilities returns `noop` (`cli.js:1466–1480,1715–1722`). The fixture disables client restart and local repair (`compat/isolation.mjs:133–139`, `cli.js:1158–1162,1728–1735`).

- `deliberate` — Help returns from `cli.js:2524`. The live topic arm checks the daemon, creates a thread, and injects to selected sessions (`cli.js:5193–5194,5256–5340,5378–5422`).
- `multicast` — Discovers same-version sessions and sends only grouped inject POSTs (`cli.js:1220–1225,4816–4866`).
- `reply` — Uses a fixture-scoped `TELEPTY_SESSION_ID`. Reads that session's return locator, resolves it, then posts one inject (`cli.js:4619–4651,1387–1393`).
- `status` — Resolves the target and reads its state. The missing-target branch enters the same verified discovery path (`cli.js:4654–4674,1387–1393,1220–1225`).
- `daemon`, `update`, installers and service restarts belong in class D (`cli.js:2557–2558,2786–2810`, `src/cli/security-actions.js:135`, `install.sh:51–113`, `install.js:296–302`).

## Manifest and runner integration

Load `casesB` in `run.mjs`. Set `consumer: true` on CT-I2-11 and CT-I2-25 so the runner explicitly reports an absent bound snapshot. Their existing `submitOutcome` and `layout` bindings are optional at invocation.

Extend CT-I2-31's `sendCapturesFrom` with the labels below. Every stem emits `/sent` as `handed_over` with an ID and `/missing` as `refused_definite`. These are live stdout, stderr, and exit status from `observeSend`, with unique labels even when the same stem prefixes a wire artifact. Keep the existing wave 1 entries (`compat/run.mjs:17–19,55–65`, `compat/consumer.mjs:137–144`).

| Case | Label stem or stems |
| --- | --- |
| CT-I2-11 | `I2-11` |
| CT-I2-12 | `I2-12` |
| CT-I2-21 | `I2-21` |
| CT-I2-27 | `I2-27` |
| CT-I2-28 | `I2-28/ask`, `I2-28/self` |
| CT-I2-29 | `I2-29` |
| CT-I2-41 | `I2-41/inject` |
| CT-I2-44 | `I2-44` |

## Proposed dispositions before the freeze

This table records the original wave 2b proposals. The current cases and remaining gaps are in `required.json` and the case notes above.

| Case | Required arm pending | Later wave or proposed hold |
| --- | --- | --- |
| CT-I2-5 | Bound boot, init and dispatch capability parsing | |
| CT-I2-11 | Bound ID parsing and report/controller decisions | W2 legacy retries and timeout paths |
| CT-I2-12 | Bound HITL/reconciler calls | W2 native recipient behavior |
| CT-I2-15 | Bound audit rejection inputs | Pagination and spoof controls already belong to wave 1 CT-FIX-06 |
| CT-I2-17 | Bound boot meta and silent curl decisions | W4 remote reachability |
| CT-I2-18 | Bound cwd selection and CLI/HTTP disagreement | |
| CT-I2-21 | Bound tracker decision | W2 qualified UI consumption and store-fault arms |
| CT-I2-24 | Bound positive and negative process matchers | W0 class D CT-INS-08/09 pending for absent or older daemon cases |
| CT-I2-25 | Constructed title replay with bound consumer | Peer-title arm already belongs to wave 1 CT-FIX-04. Hold native window enumeration, `aigentry-orchestrator/bin/session-layout.py:47–78`. |
| CT-I2-27 | Bound auditor calls | W2 sender inherited from wrapped environment |
| CT-I2-28 | Bound shell calls and error decisions | |
| CT-I2-29 | Bound tracker call | W2 receiver-side Enter timing |
| CT-I2-33 | Bound veto and process-parent, duplicate, and invalid-owner controls | |
| CT-I2-37 | Bound devkit detection and argv | |
| CT-I2-38 | Bound hook advice and install argv | W0 class D install/postinstall and daemon launch in CT-INS-01–11. W3 update. |
| CT-I2-39 | Bound URL, port and frame handling | W4 configured non-loopback host |
| CT-I2-40 | Bound replay unavailable | |
| CT-I2-41 | Bound aterm shell fallbacks | Required unrun on native macOS for the Swift attach selection |
| CT-I2-43 | Bound replay unavailable | W2 positive older-idle inclusion |
| CT-I2-44 | Bound replay unavailable | W1 verified sender to a live target |
| CT-I2-45 | Bound replay unavailable | W0 class D daemon launch pending |
| CT-I2-46 | Bound replay unavailable | |
| CT-I2-47 | Constructed coverage pending | Hold native managed-service arms until a suitable class-D matrix exists. |

## Bound public consumers

The runner verifies 34 pinned files in repository-specific directories. Replays select named declarations and replace process, network, and storage calls with fixture inputs.

| Case | Declarations exercised |
| --- | --- |
| CT-I2-5 | `teleptyCapabilityVerdict`, `boundVerbVerdict`, and `bootCapabilitiesRefusal` |
| CT-I2-11, 15 | `defaultTeleptyPort`, `runnerNoticePort`, `parseInjectId`, `submitOutcome`, and `defaultAuditReader` |
| CT-I2-12 | `notifyGate`, `cmdDecide`, `resumeWorker`, and `deliverSleepDigest` |
| CT-I2-17, 18 | `bootPreflight`, `probeHost`, `telepty_listing_verdict`, `telepty_sid_live`, and `session_probe` |
| CT-I2-21 | `pollObservationsAndHold` |
| CT-I2-24, 33 | `platform::session_pid`, `initialProcessView`, `killParentTeleptyAllow`, `isOrchestratorBridge`, and `metaClearVeto` |
| CT-I2-28, 29 | `inject_peer`, `wait_and_restore`, and `forwardToOrch` |
| CT-I2-37, 38 | `detect_features`, `kickoff_deliberate`, `kickoff_fallback`, `fallback_spawn`, `parse_semver`, and `semver_ge` |
| CT-I2-39 | `resolveTeleptyBusUrl`, `notifyTeleptyBus`, and `handleTeleptyBusMessage` |
| CT-I2-41 | aterm's embedded Python `telepty_fallback` |

The CT-I2-27 auditor paths, initial CT-I2-28 compact injection, CT-I2-38 hook advice, and CT-I2-41 status shim are inline in their respective entry points. The PowerShell installer and Swift attach selector remain pinned for their native cells.

## Non-public consumer sources

- CT-I2-40 — consumer `aigentry-telesession`: source not public; represented by constructed requests; bound replay not available.
- CT-I2-43 — consumer `aigentry-registry`: source not public; represented by constructed requests; bound replay not available.
- CT-I2-44 — consumer `aigentry-hooks`: source not public; represented by constructed requests; bound replay not available.
- CT-I2-45 — consumer `aigentry-starter` and `aigentry-sandbox`: source not public; represented by constructed requests; bound replay not available.
- CT-I2-46 — consumer `aigentry`: source not public; represented by constructed requests; bound replay not available.
- CT-I2-47 — consumer `aigentry-orchestrator`: source not public; represented by constructed requests; bound replay not available.
