# W3 data controls for Telepty 0.11.4

The final test cell in `A-inventory-1.md` selected 34 ENV, 21 FILE and 5 CONFIG rows using `grep -E '^\| *I1-(ENV|FILE|CONFIG)-.*\|[^|]*W3[^|]*\| *$'`. All three counts match the brief. The 27 cases assert at least one hosted behavior for 49 distinct rows. The 11 rows without a case are below. The manifest carries the six runtime cells used by the existing packages. The first execution is the coordinator's offline Linux CI run.

## Cases

| Case | Rows | Tag assertion | Open arms |
| --- | --- | --- | --- |
| CT-W3H-001 | I1-CONFIG-1, I1-FILE-1 | CT-INS-10 data control. File-token CLI listing and daemon environment override, first-run UUID publication and 401, corrupt-file refusal and preserved bytes. | — |
| CT-W3H-002 | I1-CONFIG-5, I1-FILE-2 | JSON, YAML, YML, missing and invalid-first precedence through effective idle TTL, with a registered-session control. | — |
| CT-W3H-003 | I1-ENV-31 | Exact Origin admission and suffix refusal on a verified loopback socket with explicit HTTP headers. | — |
| CT-W3H-004 | I1-ENV-68 | Generated HS256 bearer admitted only when configured, and expired bearer refused with 401. | — |
| CT-W3H-005 | I1-ENV-59, I1-ENV-89, I1-ENV-96 | Startup announces the default poll and cleanup values and both configured floors. | — |
| CT-W3H-006 | I1-ENV-62 | Reaper startup mode normalization, fallback and off. Warn retains an expired PID-less record in HTTP and on disk; enforce removes it. | — |
| CT-W3H-007 | I1-ENV-15, I1-ENV-25, I1-ENV-43, I1-ENV-70, I1-FILE-3, I1-FILE-36 | CT-INS-10 data control. Explicit bind and port win over legacy settings, custom and OS-default identity appear in meta, and startup publishes a complete state claim. | [fixture] I1-ENV-15 — The launcher forces TELEPTY_BIND to 127.0.0.1, precluding an independent HOST fallback probe. [fixture] I1-ENV-25 — The launcher forces TELEPTY_PORT=0, precluding a PORT-only ephemeral fixture. [second-machine] I1-ENV-43 — Automatic tailnet binding requires a tailnet address outside the loopback-only fixture. [class-d] I1-FILE-3 — State reuse by restart and upgrade belongs to the lifecycle matrix. |
| CT-W3H-008 | I1-ENV-1, I1-FILE-20 | CT-INS-10 data control. Default and override mailbox roots hold the same inbox/ack journal semantics and receiver data. | [fixture] I1-FILE-20 — Dedicated probes for lock ticket transitions and a durable handoff settlement still need an authored contention and strict handoff fixture. |
| CT-W3H-009 | I1-ENV-36, I1-FILE-6 | CT-INS-10 data control. Hash-only and four-character preview modes, private permissions, exact rotated row, active-only query and viewer-input audit. | — |
| CT-W3H-010 | I1-CONFIG-15, I1-FILE-9 | CT-INS-10 data control. Absent and malformed peer state, exact public projection, credential omission and byte preservation. | [fixture] I1-CONFIG-15, I1-FILE-9 — Durable broker peer creation still needs a broker fixture. [second-machine] I1-CONFIG-15, I1-FILE-9 — SSH peer creation needs an SSH server. |
| CT-W3H-011 | I1-ENV-99, I1-FILE-13, I1-FILE-25 | CT-INS-10 data control. User-file staging, delivery and pruning, deliberate context refusal and publication, and handoff stdin preservation. | [second-machine] I1-FILE-13 — SSH reference transfer needs an SSH server. |
| CT-W3H-012 | I1-ENV-56 | Multicast refuses above default, floor and configured caps with exact count, code and error. | — |
| CT-W3H-013 | I1-ENV-123, I1-FILE-16, I1-FILE-17, I1-FILE-18, I1-FILE-19 | CT-INS-10 data control. Lock relocation, populated migration and indexes, interrupted publication recovery and conflict refusal, confined export and clean fact checkpoint. | — |
| CT-W3H-014 | I1-FILE-15 | CT-INS-10 data control. Restored TTL and metadata survive another registration, which commits a private new snapshot without storing the bearer. | — |
| CT-W3H-015 | I1-CONFIG-16, I1-FILE-22 | CT-INS-10 and CT-AC-1 tag data controls. Missing, corrupt and old licences refuse, while pro in grace and team reach safe SSH validation. Licence bytes are preserved. | [second-machine] I1-CONFIG-16, I1-FILE-22 — A successful entitled SSH operation needs an SSH server. |
| CT-W3H-016 | I1-FILE-27 | Bundled snippets match all three tag blob hashes and the complete JSON lines. | — |
| CT-W3H-017 | I1-ENV-42, I1-ENV-95 | A wrapped fixture child observes availability, session ID and a credential origin matching its local daemon. | [fixture] I1-ENV-95 — Explicit mismatched origin and absence need a separate verified two-endpoint carrier probe. |
| CT-W3H-018 | I1-ENV-110 | Default and off gate responses and CR frames for a legacy owner. Extends WX-5 in CT-I2-30 with the forced mailbox 500 content type and HTML title. | — |
| CT-W3H-019 | I1-ENV-2 | Default sender refusal, admission after configuring the sender, and whitespace-only fail-open, all checked at the receiver. | — |
| CT-W3H-020 | I1-FILE-21 | Startup quarantines a seeded previous-bridge row under the bridge subtree while the daemon mailbox stays empty. | — |
| CT-W3H-021 | I1-ENV-59, I1-ENV-89, I1-ENV-96 | Seeded ownerless record reports stale or disconnected according to thresholds and is removed from HTTP and disk when eligible. | — |
| CT-W3H-022 | I1-FILE-12 | CT-INS-10 data control. Forwarding between verified fixtures writes the exact outbound receipt to a private file; lookup reads it back. | [fixture] I1-FILE-12 — Strict-effect and broker receipts share the directory but require their own wire controls. |
| CT-W3H-023 | I1-FILE-5 | A fixture child's natural nonzero exit produces an exact bridge death log and retires the session. | [class-d] I1-FILE-5 — The daemon restart log requires an actual lifecycle restart or repair branch. |
| CT-W3H-024 | I1-ENV-28 | CT-RM-1 tag control. Unset, empty and nonempty values preserve normalized startup stdout, verified identity and successful CLI readiness. | [fixture] I1-ENV-28 — The fixture needs a bounded daemon stderr getter for the exact nonempty-only warning. [candidate-only] I1-ENV-28 — CT-RM-1 compares the changed build after removing only the approved warning line. |
| CT-W3H-025 | I1-ENV-10, I1-ENV-11, I1-ENV-12 | CT-RM-2 tag control. Pending report summaries use default limits, honor configured limits, floor zero and disappear when query summaries are switched off. | [candidate-only] I1-ENV-10, I1-ENV-11, I1-ENV-12 — CT-RM-2 checks that removed overrides no longer affect the default summary. |
| CT-W3H-026 | I1-ENV-40, I1-ENV-52 | CT-RM-2 tag control. Mailbox silence emits a durable nonterminal observation at the default and shortened thresholds. Source push is suppressed by default and enabled only by the override. | [candidate-only] I1-ENV-40, I1-ENV-52 — CT-RM-2 checks the default observation threshold and push disposition on the changed build. |
| CT-W3H-027 | I1-ENV-41 | CT-RM-2 tag control. With submit expected, an owner ready frame defers the nonterminal observation to the default or configured dwell floor. | [candidate-only] I1-ENV-41 — CT-RM-2 checks the default ready dwell after the override is removed. |

## Rows without a hosted case

| Row | Reason |
| --- | --- |
| I1-ENV-3 | [class-d] The ordinary CLI daemon entry sets this flag before requiring the daemon. The fixture's direct daemon entry takes the `require.main` branch regardless (`cli.js:2809–2810`, `daemon.js:2144,2357`). |
| I1-ENV-51, I1-CONFIG-2 | [policy] Environment `off` and config fallback `off` can refuse without restarting, but require probing an absent/older daemon. The present live fixture requires same-version identity, and the offline fixture's command allow-list excludes ordinary discovery commands (`compat/isolation.mjs:356–376,565–570,579`). [class-d] The auto arm starts or replaces a daemon (`cli.js:1572–1580,1599–1606,1726–1746`). |
| I1-ENV-75 | [second-machine] The disabling flag varies behavior only with a detected tailnet address and both bind overrides absent (`daemon.js:612,625–628`). The fixture also enforces the flag and explicit loopback. |
| I1-ENV-76 | [policy] The fixture requires a loopback-only network and loopback listener. Loopback always passes peer reachability regardless of the list. Testing the setting's effect requires a non-loopback caller and listener (`src/protocol/http-auth.js:109–125,205–208`). |
| I1-ENV-100 | [class-d] The flag changes the automatic daemon repair branch (`cli.js:1159–1175`). |
| I1-ENV-101, I1-ENV-124 | [class-d] Both affect package updating (`src/cli/security-actions.js:137–149`). |
| I1-ENV-122 | [fixture] The simulated EIO is in the no-command interactive prompt. The launcher requires an admitted command word and the PTY helper omits the test variable. Integration needs admission of the exact empty argument vector and forwarding of the flag to that PTY (`cli.js:1080–1096`, `compat/isolation.mjs:222–237,557–561`). |
| I1-FILE-4 | [class-d] Restart suppression, supervisor deferral and restart leases need a restart/repair scenario (`cli.js:709,1554–1566`, `daemon-control.js:352`, `src/supervisor.js:44`). |
| I1-FILE-34 | [class-d] Uninstall retention and purge run on a disposable OS instance (`src/uninstall.js:25`). |

## Named comparisons and candidate-only outcomes

CT-INS-10's installer and upgrade comparisons stay in class D. The cases labelled CT-INS-10 exercise current tag data paths under fresh fixture homes. CT-AC-1's paid-gate removal first runs on the candidate. CT-W3H-015 captures the tag's entitlement outcomes and unchanged licence bytes. CT-W3H-024 pins observable tag readiness and startup stdout for CT-RM-1. CT-W3H-025 through 027 pin the CT-RM-2 tag settings for summary limits and enablement, idle timing, submit dwell and source push. Their changed-build comparisons are candidate-only. HTTP peer creation is covered by CT-W4-001.

## Design versus tag

- A daemon claim records requested port 0, while authenticated meta reports the assigned port (`daemon-control.js:112–120`, `daemon.js:1763–1772`). The bind precedence arm uses conflicting legacy settings while preserving the fixture's required loopback and ephemeral configuration.
- The effective idle TTL uses the file default when a session has no override property. HTTP registration writes a null override for an omitted TTL, which masks the default. The WebSocket-created record omits the property and shows the selected file's default (`src/routes/session-records.js:376–377`, `src/transport/websocket.js:272–292`, `src/lifecycle.js:199–206`). With the fixture's auth override, invalid settings in the first file mean TTL off even if the next YAML file is valid (`daemon.js:1170–1191`).
- `GET /api/peers` projects `has_token` and omits the stored credential, broker URL and broker node (`cross-machine.js:450–458`). The HTTP audit query reads the active file while the old record survives on disk in the rotation (`src/audit/inject-query-worker.js:9–15`, `src/audit/inject-log.js:231–243`).
- The ledger exports schema 3 with the imported generation plus one (`src/session-store/ledger-owner.js:1094–1106`, `src/session-store/persistence.js:312–320`).
- An invalid SSH target after successful entitlement emits “Invalid SSH target.” on stderr and exits 0 (`cli.js:4466–4497`, `cross-machine.js:375–392`). The controlled error leaves licence bytes intact.

- Whitespace-only `AIGENTRY_ORCHESTRATOR_SIDS` becomes an empty list and deliberately disables the peer-lane guard. CT-W3H-019 asserts delivery to the mailbox (`daemon.js:496–501`, `src/mailbox/delivery-runtime.js:935–943`).

## Existing tag defect control

- WX-5 in CT-I2-30 (`compat/cases.mjs:1068–1081`) already pins HTTP 500 and continued daemon readiness after a forced poll-only submit reaches the null PTY. CT-W3H-018 adds the HTML content type, non-JSON body and fixed title (`src/routes/session-actions.js:1141–1215`, `src/mailbox/delivery-runtime.js:2340–2361`). Its diagnostic check waits for stdout pipe delivery, and the bridge quarantine control waits for a complete newline-terminated record before decoding.

## Helpers that belong in isolation.mjs

CT-W3H-003 uses a case-local HTTP client with explicit Origin and the same verified loopback endpoint as the fixture. The standard request helper uses Fetch. The EIO gap needs harness-owner changes. For fallback bind coverage a fixture variant would need to validate a legacy loopback bind and port 0 before launch, then keep the same listener ownership and identity checks.

For CT-RM-1, expose the daemon's captured stderr through a read-only getter backed by the same bounded pipe collector as stdout (`compat/isolation.mjs:82–98,759–761`). Pass stderr evidence through the existing scrubber. In CT-W3H-024, after the ready CLI probe and verified meta assertion in each arm, split complete stderr lines while retaining their newlines. Assert the exact matching lines are `[]` for unset and empty, and `["[CONFIG] reportTimeoutSecs is deprecated (removed in 0.2.0) — ignored\n"]` for the nonempty value (`daemon.js:444–445`). Use a bounded poll for the nonempty line before comparing the complete matching lines, and keep the stderr comparison after a confirmed close or drain if the harness supplies one. The other stderr bytes should compare equal across all three runs after removing exactly that line and normalizing any runtime paths or IDs.

## Fixture command words

`list`, `mailbox`, `allow`, `broadcast`, `deliberate`, `handoff`, `enter` and `init` are already admitted. The handoff case feeds stdin through `cliStart`, as CT-W2C-012 does, and checks the local coordination record. The licence control uses the fixture's exact existing `unused@licensepeer` early SSH refusal (`compat/isolation.mjs:389–398`). The receipt control posts to the local fixture's forwarding route after pinning the receiver fixture identity and writing only its verified loopback port. Integrate the cases and manifest in the harness runner and top-level matrix.

Only static checks ran on the authoring host. Wire behavior and evidence parity await CI.
