# W2C compatibility cases

Selected **115 rows** by matching the inventory's final test cell against `W2`, with separate grep counts of **111 CLI** and **4 ENV**. Both match the brief. The **29 cases** cover all selected rows. **85 rows** have complete source-derived assertions and **30 rows** have explicit gaps in **13 entries**. No whole row is excluded. The manifest retains six OS and Node cells. The current runtime is offline Linux CI.

## Cases

| Case | Inventory rows | Assertion | Gaps |
| --- | --- | --- | --- |
| CT-W2C-001 | I1-CLI-2, I1-CLI-94, I1-CLI-244, I1-CLI-283, I1-CLI-284 | Full global help, representative ordinary and self-help routes, unknown exit 0, and early help dispatch. | See the row-specific manifest gaps. |
| CT-W2C-002 | I1-CLI-7, I1-CLI-171, I1-CLI-172, I1-CLI-173, I1-CLI-174, I1-CLI-175, I1-CLI-253 | Clear-strand validates each option and separator locally and emits the exact JSON 404 refusal for an absent session. | See the row-specific manifest gaps. |
| CT-W2C-003 | I1-CLI-12, I1-CLI-13, I1-CLI-180, I1-CLI-181, I1-CLI-182, I1-CLI-251 | Readiness and wait-ready emit exact text and closed JSON for a mailbox and distinguish zero, positive and invalid wait arguments. | See the row-specific manifest gaps. |
| CT-W2C-004 | I1-CLI-14, I1-CLI-183, I1-CLI-184, I1-CLI-185 | Init prints all three frozen snippet blobs, checks JSON digests and Markdown markers, accepts both flag forms, and refuses invalid values. | — |
| CT-W2C-005 | I1-CLI-31, I1-CLI-32, I1-CLI-111, I1-CLI-112 | Read admitted sender messages as TSV and JSON, slice at an exact cursor, and acknowledge once with exact refusal output. | — |
| CT-W2C-006 | I1-CLI-121, I1-ENV-132, I1-ENV-133, I1-ENV-134, I1-ENV-135 | Wait for the complete PTY child environment line, then verify all four scrub rules and the pass-through control. | — |
| CT-W2C-007 | I1-CLI-148, I1-CLI-149, I1-CLI-150, I1-CLI-151 | Explicit HTTP peer screen read preserves ANSI, enforces byte limits, and proves unchanged, stale, delta, mode change and ring rollover behavior. | — |
| CT-W2C-008 | I1-CLI-114, I1-CLI-117, I1-CLI-274 | Assert exact populated and empty audit output, filter the admitted claimed sender versus the authenticated sender, and tail two distinct audit rows. | — |
| CT-W2C-009 | I1-CLI-41, I1-CLI-141, I1-CLI-142, I1-CLI-143, I1-CLI-144, I1-CLI-145, I1-CLI-146 | Assert diagnostic validation, confirmed exact identity, successful and missing inject correlation, TCP, Linux no-PID and live scheduler samples. | See the row-specific manifest gaps. |
| CT-W2C-010 | I1-CLI-45, I1-CLI-46, I1-CLI-47 | Interaction observe and receipt emit exact unavailable/absent JSON. Act rejects malformed and wrong-owner requests with exact local JSON. | See the row-specific manifest gaps. |
| CT-W2C-011 | I1-CLI-48, I1-CLI-186 | Read literal client and owner schemas and store states, including the unresolved transaction result. | See the row-specific manifest gaps. |
| CT-W2C-012 | I1-CLI-65, I1-CLI-66, I1-CLI-67, I1-CLI-68, I1-CLI-69, I1-CLI-214, I1-CLI-215, I1-CLI-216, I1-CLI-217, I1-CLI-218, I1-CLI-219, I1-CLI-220, I1-CLI-221, I1-CLI-250 | Assert handoff creation from flags and stdin, exact PTY usage, explicit and default agents, filtering, transition refusals, progress and synthesis. | — |
| CT-W2C-013 | I1-CLI-153, I1-CLI-201, I1-CLI-202 | Inject --no-enter and broadcast approval options emit exact refusals before discovery. | — |
| CT-W2C-014 | I1-CLI-124, I1-CLI-127 | Create-only allow parses --idle-ttl, publishes raw/effective TTL and preserves --help and a spaced child argument after the separator. | — |
| CT-W2C-015 | I1-CLI-159, I1-CLI-160, I1-CLI-161 | Peer route pins exact 403 for a non-admitted sender, then admits the orchestrator, delivers literal --help after -- and publishes reply fields. | — |
| CT-W2C-016 | I1-CLI-265 | Forced immediate submit on an explicit HTTP fixture peer reports exact bridge handoff and unknown consumption; the bound classifier returns unknown when mounted (I2-30). | See the row-specific manifest gaps. |
| CT-W2C-017 | I1-CLI-36, I1-CLI-37, I1-CLI-124, I1-CLI-127 | Ordinary allow, enable and wrap create ready wrapped sessions, publish idle TTL off and preserve a literal help argument and a value containing spaces. | — |
| CT-W2C-018 | I1-CLI-40 | CT-INT-2 tag control for explicit local/HTTP attach and PTY-driven picker. Pin title, complete banner, and picker selection. | See the row-specific manifest gaps. |
| CT-W2C-019 | I1-CLI-44 | Pin local Enter in a mailbox and a PTY, missing target, and synthetic licence absent, malformed, expired and ignored signature decisions before SSH. | See the row-specific manifest gaps. |
| CT-W2C-020 | I1-CLI-52 | Pin reply sender and return validation, admitted local delivery, and ambiguous and unknown cross-host return refusals. | — |
| CT-W2C-021 | I1-CLI-53, I1-CLI-54, I1-CLI-189, I1-CLI-190, I1-CLI-191, I1-CLI-192, I1-CLI-193, I1-CLI-194, I1-CLI-195, I1-CLI-196, I1-CLI-197 | Persist all report fields and defaults, compare status and exact validation errors, and assert the SSH-target report refusal. | See the row-specific manifest gaps. |
| CT-W2C-022 | I1-CLI-55, I1-CLI-198, I1-CLI-199, I1-CLI-252 | Refuse both approval flags and verify tailored usage, literal help data, recipient selection, HTTP-peer grouping and partial failure. | — |
| CT-W2C-023 | I1-CLI-56, I1-CLI-200, I1-CLI-203, I1-CLI-285 | CT-FIX-05 tag receiver and count controls, empty and partial warnings, and inline/file and HTTP-peer reference bytes and delivery. | See the row-specific manifest gaps. |
| CT-W2C-024 | I1-CLI-57 | Assert wrapped DELETE and owner exit, absent repeat, and a daemon-owned native PTY SIGHUP marker and registry removal. | See the row-specific manifest gaps. |
| CT-W2C-025 | I1-CLI-58, I1-CLI-204, I1-CLI-205, I1-CLI-206 | Pin missing kill target, invalid timeout, owned credential success/refusal, SIGTERM, forced SIGKILL and controlled escalation with fixture-owned handles. | — |
| CT-W2C-026 | I1-CLI-59, I1-CLI-207, I1-CLI-208, I1-CLI-209 | Pin exact dry-run and mutation output, age selectors, missing-age result and protected refusal; observe both aged paths signal case-owned children. | — |
| CT-W2C-027 | I1-CLI-60 | Rename collision prints the exact error with exit 0. The successful rename changes only the registry name while retaining the epoch. | — |
| CT-W2C-028 | I1-CLI-62, I1-CLI-63, I1-CLI-64, I1-CLI-211, I1-CLI-212, I1-CLI-213 | Assert explicit and default participant discovery, file read failure, open/read/end forms, delivery and exact errors. | See the row-specific manifest gaps. |
| CT-W2C-029 | I1-CLI-92, I1-CLI-243 | Fresh fixtures pin the first line for default listen and listen --json, plus exact JSON event projection. | — |

## Out-of-scope arms and remaining gaps

- The PTY now drives the attach picker and the handoff usage path. The attach carrier observation matrix and real SSH receiver outcomes remain open. The current CI image has no served SSH peer, so successful remote Enter, legacy SSH broadcast and remote staging still require that fixture.
- Native spawned DELETE observes SIGHUP in the child created by the fixture daemon itself. The public registry unpublishes the record before a forced delayed exit could be observed. PID reuse is outside the authorized signal tests.
- A live process-state sample and a no-PID sample are both covered on Linux. The structured unsupported-platform arm requires a non-Linux runner.
- Live qualified readiness, stranded composer clear, valid interactive act and a durable receipt need the corresponding provider or owner protocol fixtures. The known-transaction control still needs a fixture that observes a committed transaction ID. The v3 export serializes injection records, actions and pending records. `--txn` resolves against the separate receipt map, which the export omits (`src/session-store/ledger-owner.js:1094–1117`). The tracked injection record and its transaction envelope have separate IDs (`src/mailbox/delivery-runtime.js:563–593`, `src/session-store/ledger-client.js:398–403`).
- The bound legacy submit classifier needs its consumer checkout and the live legacy response needs a non-immediate owner. The devkit probe likewise needs its pinned checkout. The ordinary CLI checks remain independent of those mounts.
- Exhaustive help across lifecycle words, additional activity classifier projections, and CT-INT-2's carrier probes remain open in the manifest. Older or absent daemon tests and daemon, service or installer lifecycle verbs are class D.


## Candidate-only arms

- **CT-AC-5**, on **I1-CLI-56** and **I1-CLI-285**, adds opt-in device and name delivery and different summary/warning output. CT-W2C-023 and CT-FIX-05 retain the tag controls. See A-baseline §3.5 and A-appendix CT-INT-12.
- **CT-INT-2**, on **I1-CLI-40**, adds carrier observations and header-only mode. CT-W2C-018 pins the explicit tag attach controls and the PTY picker.

## Design-versus-tag differences

- `init --help` uses init-specific usage. `version --help` returns the version with exit 0. Multicast prints tailored usage. Cases 001, 004, 022 and 028 exercise help dispatch (`cli.js:2094–2141,2492–2554`, `src/cli/security-actions.js:154–199`).
- I1-CLI-265 immediate submit says `Enter sent to the session bridge` and correlates the receipt using the inject ID. The bound classifier reports unknown consumption. The legacy fallback adds the transport handoff explanation after `Submitted via …` (`cli.js:4387–4421`, `src/cli/security-actions.js:1333–1344`).
- Mailbox refuses with HTTP status and code on stderr (`src/cli/mailbox.js:34–39`). Broadcast adds error prose after each failed `<id>@<host> [<code>]` entry (`cli.js:4945–4946`).
- `clean --idle` selects last activity when `--older-than` is present. The ghost selector uses health status (`cli.js:5026–5078`, `src/lifecycle.js:229–257`).

## Tag defects pinned as controls

These findings were derived by reading v0.11.4. The controls have yet to run.

- **CT-W2C-009.** An unobserved inject ID on an existing session yields HTTP 404 JSON `{"code":"INJECT_NOT_OBSERVED"}`. The CLI reports `not_registered`, outputs a null identity and exits 1. The same daemon still answers meta (`src/diagnostics/session.js:74–96`, `src/diagnostics/correlation.js:8–10`, `src/diagnostics/client.js:41–46`).
- **CT-W2C-024.** After wrapped DELETE, the owner exits 0. Its teardown DELETE repeats the request after the row is gone and logs an HTTP 404 warning. The operator CLI reports success and the row's GET returns 404 JSON. The owner can also report its separately bounded teardown timeout (`cli.js:3674–3678,3806–3818,4952–4964`, `src/cli/security-actions.js:1262–1269`, `src/routes/session-actions.js:2446–2495`).
- **CT-W2C-025 and CT-W2C-026.** Kill uses a registered owner PID when no PTY PID exists. This is a supported wrapped-session control. The tag checks numeric shape and applies the session credential check where required. It performs no OS ownership or PID start-identity check before signalling. The cases supply only their own child handle's live PID and check that child's exit. Other-process and PID-reuse inputs are excluded (`src/routes/session-records.js:378–379`, `src/routes/session-actions.js:735–744,2356–2388`, `src/lifecycle.js:73–156`).
- **Spawned DELETE escalation.** The tag calls `pty.kill()` and can escalate after five seconds against a captured numeric PID if the PTY exit callback has not fired. It does not check for PID reuse before escalation. The fixture now observes both wrapped transport exit and daemon-owned native SIGHUP through a marker under fixture HOME. It does not attempt to induce PID reuse (`src/routes/session-actions.js:793–825,2449–2457`).
- **CT-W2C-027.** Rename collision returns HTTP 409 JSON while the CLI emits the exact collision error on stderr with exit 0. The original name and epoch stay intact and meta still answers (`src/routes/session-records.js:470–474`, `cli.js:5128–5138`).

## Fixture command words for integration

The harness owner can admit these words and wire the package into the runner. The launcher verifies PID, listener and daemon instance before each call. For ordinary commands whose lifecycle path goes through `ensureDaemonRunning`, meta from the same-version daemon confirms its required capabilities and the daemon action is a no-op (`cli.js:1220–1224,1619–1726`, `compat/isolation.mjs:187–218`).

| Additional word | Tag path and effects |
| --- | --- |
| `version` | Prints the package version (`cli.js:2492–2495`). |
| `w2c-unknown-command` | Reaches global help (`cli.js:5921–5922`). |
| `clear-strand-v1` | One exact local POST that can clear a matching composer record (`cli.js:2515–2519`, `src/cli/clear-strand-v1.js:119–153`). |
| `readiness`, `wait-ready` | Bounded direct handshake GET (`cli.js:2541–2545`, `src/cli/readiness.js:5–26`). |
| `init` | Reads packaged snippet bytes and prints them (`cli.js:2548–2555`, `src/init/print-snippet.js:71–99`). |
| `mailbox` | Reads or acknowledges a fixture mailbox (`cli.js:2847–2850`, `src/cli/mailbox.js:4–41`). |
| `diagnose` | Read-only HTTP and TCP. Optional scheduler observation reads Linux proc state (`cli.js:4151–4161`, `src/diagnostics/client.js:16–62`). |
| `ledger` | Status reads. Other subcommands can export under HOME or conditionally remove the stale lock (`cli.js:4530–4582`, `daemon.js:827–837`, `src/session-store/ledger-lock.js:156–171`). |
| `handoff` | Reads stdin and uses coordination HTTP. The auto-execute flag stores a boolean and emits an event (`cli.js:5432–5625`, `src/routes/coordination.js:27–162`). |
| `enable`, `wrap` | Ordinary aliases. Lifecycle only through ensure. Launch a selected PTY child and write fixture session state. Tag detection reads `/tmp` and may use terminal helpers in other setups. The fixture has a private `/tmp` and no configured terminal helper (`cli.js:2974–2985,3068–3118`). |
| `enter`, `reply` | Ordinary resolver. Lifecycle only through ensure. Writes to a selected session. Enter can use entitled SSH in other configurations. The cases address fixture PTYs and mailboxes, plus an invalid SSH address that is rejected before spawning SSH (`cli.js:4457–4497,4619–4651`). |
| `status`, `status-report` | Ordinary resolver. Lifecycle only through ensure. Reads state or posts a local report (`cli.js:4654–4815`). |
| `multicast` | Ordinary discovery. Lifecycle only through ensure. Writes to selected session endpoints (`cli.js:2535–2539,4816–4865`). |
| `delete` | Ordinary resolver. Lifecycle only through ensure. Closes wrapped clients or signals a spawned PTY, removes the record, purges the mailbox and removes bounded socket artifacts. Standalone opt-in may close a cmux surface. One arm verifies the wrapped owner against the case's launcher handle. The native arm creates its target through the fixture's spawn route, supplies no PID, waits for the handler's ready marker, then checks SIGHUP and registry removal. cmux actuation stays off (`cli.js:4952–4964`, `src/routes/session-actions.js:2399–2495`, `src/lifecycle.js:160–195`, `terminal-backend.js:516–533`). |
| `kill` | Ordinary resolver. Lifecycle only through ensure. Sends SIGTERM or SIGKILL to one selected record's PID, clears its session and mailbox and may remove bounded socket artifacts. Same cmux opt-in as delete. The cases register only the PID from their own child handle, prove liveness immediately before the call and observe exit on the same handle (`cli.js:4966–5006`, `src/routes/session-actions.js:735–767,2356–2397`, `src/lifecycle.js:73–195`). |
| `clean` | Ordinary discovery. Lifecycle only through ensure. Dry runs read. Ghost cleanup invokes DELETE and aged cleanup invokes kill. The ghost has no PID. Aged cleanup can select only one case-owned PID in the fixture. Public registration accepts the supplied timestamps (`cli.js:5008–5114`, `src/session-store/route-metadata.js:37–49`). |
| `rename` | Ordinary resolver. Lifecycle only through ensure. Moves the record and credential mapping without signalling (`cli.js:5117–5139`, `src/routes/session-records.js:450–505`). |
| `deliberate` | Ordinary command. Lifecycle only through ensure. Reads a supplied context path, manages threads and writes to participants. The context lives in fixture HOME and only fixture mailboxes participate (`cli.js:5193–5430`). |

The existing launcher already admits `allow`, `allow-create-v1`, `attach`, `broadcast`, `inject`, `injects`, `listen`, `read-screen`, `session` and `spawn`. Broadcast references are staged in fixture HOME. The picker submits one selection to its case-owned PTY. The only registered HTTP peers are other isolated fixtures.

## Helpers that belong in isolation.mjs

The case-local PTY launcher accepts only the reviewed picker and handoff usage argv, re-verifies the isolated daemon and packaged absolute CLI, and supplies a fixed fixture environment. Cleanup signals only its own PTY handle, awaits exit for up to five seconds, disposes subscriptions, and preserves an earlier case error. The fixture does not track this handle. Moving the launcher into isolation would let the harness own its cleanup as well as its command admission. Native DELETE uses the public spawn and delete paths and targets the daemon-owned PTY child with no registration-supplied PID.

The case-local signal-child helper spawns after the existing container guard passes (`compat/isolation.mjs:25–37,125–126`). It obtains the PID and exit from its own child handle. Fixture close terminates its sockets and stops tracked children in reverse launch order, then awaits daemon close. The harness escalates its own child if needed and fails if close cannot be confirmed (`compat/isolation.mjs:77–91,145–153`). The case-local helper cleans up its separately owned child after daemon close. A successful case return leaves no daemon timer active.

## Review disposition

| Finding | Resolution and tag source |
| --- | --- |
| B1 | Fixed 005, 008, 015, 016 and 020 by using the shipped orchestrator lane, following CT-FIX-01. Case 015 independently pins exact HTTP 403 and an empty receiver queue for a disallowed sender. The spoof arm remains a mismatch between the claimed orchestrator and the verified sender (`daemon.js:500–501`, `src/mailbox/delivery-runtime.js:935–966`, `src/routes/session-actions.js:1587–1617`, `src/audit/inject-log.js:54`). |
| B2 | Fixed clean's two mutation suffixes (`cli.js:5059,5102`). |
| B3 | Removed the local rename success period (`cli.js:5132–5133`). |
| B4 | Pinned both newlines emitted on attach (`cli.js:4078–4081`). |
| B5 | Moved the successful diagnostic completion assertion into `messaging` and asserted the top-level key is absent (`src/diagnostics/client.js:52–58`, `src/diagnostics/session.js:63–69`). |
| B6 | Pinned `Failed: Invalid transition: claimed -> completed` with exit 1 (`cli.js:5591–5592`, `src/routes/coordination.js:130–134`). |
| M1 | Implemented unconfigured sender, cross-host reply refusal, SSH-target report refusal, loopback HTTP multicast and reference staging, both mutating ages and protected refusal, default and missing deliberation participants, context read failure, screen delta/mode/rollover and successful correlation. An HTTP peer is deliberately treated as HTTP rather than SSH by `isRemoteSession`, so the report refusal uses a synthetic SSH record and returns before invoking SSH (`cli.js:1308–1310,4780–4794`). Sources for the other arms include `cli.js:494–508,4619–4651,4816–4865,5026–5078,5272–5306`, `src/screen-observation.js:22–71` and `src/diagnostics/correlation.js:8–57`. |
| M2 | Added PTY picker and TTY usage, live scheduler observation, and native DELETE signal marker. Licence fixtures cover absence, malformed JSON, expired Pro and a supposedly signed Pro file with an invalid synthetic signature. The tag checks tier and expiry only. The accepted fixture reaches the deliberately invalid SSH target and exits 0 with the SSH validation error, without opening a socket (`entitlement.js:7–45`, `cli.js:4468–4485`, `cross-machine.js:27–44,155–169,375–394`, `src/diagnostics/process-state.js:5–23`, `src/routes/session-actions.js:2449–2457`). |
| m1 | Wait for the full environment screen and bounded close. The graceful kill uses the tag's five-second reaping budget. Wrapped owner stderr permits the exact HTTP 404 and timeout forms documented by `cli.js:3806–3818` and `src/cli/security-actions.js:1283–1290`. The separate GET proves removal independently. |
| m2 | Local assertion errors contain stable labels and source locations rather than raw operand differences. JSON parse failures have fixed text. The runner still receives wire evidence in the existing format for central handling (`compat/run.mjs:93–97`). |
| m3 | Global and deliberate help compare full tag bytes, listen starts from a fresh fixture for each mode and asserts the first line, ledger checks literal client/owner fields and stable state, and wrapper stderr is asserted (`cli.js:5848–5869,5925–6026`, `src/session-store/ledger-client.js:500–506`, `src/session-store/ledger-owner.js:1088–1094`). |
| m4 | Documented the clear-strand POST's dependency on bundled fetch omitting `Origin`. The CLI and auth helper set content type and auth without `Origin`; the tag rejects a present Origin. Node 20 and 26 fetch behavior still needs CI confirmation (`src/cli/clear-strand-v1.js:129–135`, `src/cli/security-actions.js:200–214`, `src/protocol/clear-strand.js:157–165`). The read-screen control uses a verified HTTP fixture peer and a shared fixture token. |
| m5 | Updated case descriptions, counts, scope and the native DELETE ownership trace from this round's manifest. |
| m6 | Replaced the constructed act timestamp with a fixed epoch millisecond value. The CLI permits an expired-window validation result through the parser before its independent wrong-owner check (`cli.js:4507–4514`, `src/interaction.js:89–92`). |

## Second review disposition

| Finding | Resolution |
| --- | --- |
| N1 | CT-W2C-021 now expects exit 1 from the explicit remote-target branch (`cli.js:4787–4788`). |
| M1 | All 15 gaps carry a single classification. The harness owner retains the manifest split (`compat/run.mjs:84–91`). Help for `daemon`, `service`, `update`, `uninstall` and `cleanup-daemons` returns before lifecycle dispatch when the help flag precedes `--`. The launcher admission rule keeps those words out (`cli.js:2119–2141,2524,2557,2594,2664,2772,2786`, `compat/isolation.mjs:121–123`). Ledger export does not supply the committed transaction ID, as traced above. |
| n1 | Wait for PTY exit and the complete second usage line (`cli.js:5472–5483`). |
| n2 | Bound PTY teardown and preserve the original failure. The PTY helper remains limited to the two reviewed argv forms. The stock fixture reaps only its own launches (`compat/isolation.mjs:77–91,145–153,201–218`). |
| n3 | Wait for both tracked-ledger health and client store availability. The tag additionally refuses a closing client, and the fixture stays open throughout the send (`src/mailbox/delivery-runtime.js:319–331,538–548`, `src/session-store/ledger-client.js:69`). |
| n4 | Use the invalid SSH target `-invalid`. The registered SSH path still reaches the remote-target refusal and SSH validation prevents a spawn even if discovery is later added (`cli.js:1368–1379,4786–4789`, `session-routing.js:38–48`, `cross-machine.js:27–47,175–184`). |
| n5 | Errors give the assertion label, helper check line and case call site when present. They omit operand diffs from the runner's published error message (`compat/run.mjs:93–97`). |
| n6 | The second review's predicted failure on 3e20d10 was valid. The exit assertion is corrected in this revision. No runtime pass has been established, and the clear-strand `Origin` dependency remains open for Node 20 and 26 (`src/cli/clear-strand-v1.js:129–135`, `src/protocol/clear-strand.js:157–165`). |

Gap counts by string are `[policy]` 2, `[fixture]` 7, `[non-public]` 2, `[other-os]` 1 and `[second-machine]` 3. `[class-d]`, `[person]` and `[candidate-only]` each have zero manifest gaps in this package.

## Expected tag Linux results

The groups below describe the projected runner disposition after the N1 correction, contingent on the assertions succeeding in integrated CI. The current runner classifies an entry with gaps as `not measured` even if its assertions succeed (`compat/run.mjs:84–91`).

- **Pass:** 004, 005, 006, 007, 008, 012, 013, 014, 015, 017, 020, 022, 025, 026, 027, 029.
- **Not measured after successful assertions:** 001, 002, 003, 009, 010, 011, 016, 018, 019, 021, 023, 024, 028.

These are source-derived predictions. CI still needs to establish PTY output and exit behavior, Node fetch Origin omission, and repeatability. No product commands or tests ran in the editing environment.
