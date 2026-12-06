# W5A compatibility controls

The Inventory 1 selection is the last-column W5 match in families CLI, ENV, CONFIG and FILE. The family counts are 43, 15, 12 and 4, for 74 distinct rows. The manifest names all 74. The 12 cases in `casesW5A` cover 65 distinct rows, including partial controls. The three cases in `pendingCasesW5A` name the other nine and are recorded as not measured. Both runtime cells are Linux. Native macOS and Windows behavior remains unmeasured. No selected test cell names a candidate-only, removal, or cross-cutting case.

## Cases

### CT-W5A-001

`I1-CLI-8`, `I1-CLI-9`, `I1-CLI-176`, `I1-CLI-177`, `I1-CLI-178`, `I1-FILE-24`.

Local profile mint binds generation to the private token and verifier, prints one JSON line, refuses overwrite and generation zero, and reports an absent policy.

### CT-W5A-002

`I1-CLI-9`, `I1-CLI-179`, `I1-ENV-50`, `I1-CONFIG-4`, `I1-CONFIG-6`, `I1-FILE-24`.

Explicit profile file, nonempty environment override and unset or empty environment fallback. Scoped meta, entry validation and revocation.

### CT-W5A-003

`I1-ENV-113`, `I1-CONFIG-3`, `I1-CONFIG-7`, `I1-FILE-24`.

Unset or empty environment falls back to config. Nonempty override selects a different supervision audience. Both sources preserve host authentication and allow signed owner registration.

### CT-W5A-004

`I1-ENV-79`, `I1-ENV-81`, `I1-CONFIG-7`, `I1-FILE-24`.

Strict rejects the host token, authenticates an operator, denies replay, missing grants and default-authority registration, and pins absent legacy challenge routes.

- [fixture] I1-ENV-79, I1-ENV-81 — An invalid mode or missing strict trust file aborts startup before listening. These arms need a negative-boot observation interface.

### CT-W5A-005

`I1-ENV-53`, `I1-ENV-58`, `I1-ENV-78`, `I1-CONFIG-8`, `I1-CONFIG-22`, `I1-FILE-24`.

Local allow-check pins strict selection, the exact cooperative opt-in, one-at-a-time handoff document validation, and absence of registration.

- [fixture] I1-ENV-53, I1-ENV-58, I1-ENV-78, I1-CONFIG-22 — Live strict cooperative handoff adoption requires CLI admission on a strictly verified fixture. The fixture currently prohibits strict CLI launches.

### CT-W5A-006

`I1-CLI-74`, `I1-CLI-75`, `I1-CLI-76`, `I1-CLI-77`, `I1-CLI-78`, `I1-CLI-79`, `I1-CLI-229`, `I1-CLI-230`, `I1-CLI-231`, `I1-CLI-232`, `I1-CLI-233`, `I1-CLI-234`, `I1-CLI-235`, `I1-CLI-236`, `I1-CONFIG-8`, `I1-FILE-24`.

Exact CLI usage, valid private configuration through the legacy challenge refusal, and client schema refusal.

- [fixture] Signed effects, receipts, readiness, and observer success need strict fixture CLI admission with validation of the configured daemon URL and session target.

### CT-W5A-007

`I1-CLI-10`, `I1-CLI-165`, `I1-CLI-166`, `I1-CLI-254`.

Protected-target approval challenge emits the ten-key document, including the digest of literal flag-like payload tokens, and exact CLI refusals.

### CT-W5A-008

`I1-CLI-80`, `I1-CLI-81`, `I1-CLI-82`, `I1-CLI-83`, `I1-CLI-84`, `I1-CLI-85`, `I1-CLI-86`, `I1-CLI-237`, `I1-CLI-238`, `I1-CLI-239`, `I1-CLI-240`.

Broker source verbs print exact usage and return fixed command-specific diagnostics for an existing config missing required key configuration.

### CT-W5A-009

`I1-CLI-87`, `I1-CLI-88`, `I1-CLI-241`, `I1-CONFIG-9`, `I1-CONFIG-10`, `I1-CONFIG-11`, `I1-CONFIG-12`, `I1-CONFIG-13`, `I1-FILE-24`.

Accept a loopback broker and connect a relay through its signed stream, verify disconnection, and require each safe one-field invalid config to exit before announcing startup.

- [fixture] I1-CONFIG-11, I1-CONFIG-12, I1-CONFIG-13 — Signed local delivery, live reconnect after a dropped stream, and observed discovery advertisements remain unmeasured.
- [policy] I1-CONFIG-10 — Foreground test brokers must bind exactly 127.0.0.1:0 without TLS. Non-loopback and other listen forms are outside fixture admission.

### CT-W5A-010

`I1-ENV-90`, `I1-ENV-91`, `I1-ENV-92`, `I1-ENV-137`, `I1-FILE-23`, `I1-FILE-38`.

Exact 1 opt-in and its allow-check refusal. Measure initial child credential publication, TMPDIR layout, binding, and owned exit cleanup.

- [class-d] I1-FILE-23 — Re-registration after a daemon loss without its prior session state requires a daemon replacement to exercise running-child credential rotation.
- [other-os] I1-ENV-90, I1-ENV-91, I1-ENV-92, I1-FILE-23 — The publication backend is Linux-only. This case needs native runners to record the platform refusal.

### CT-W5A-011

`I1-ENV-67`.

An inert PTY frame maps each recognized profile to its provider and version and reports permission/trust without an available action. Unset and unknown values leave the provider absent.

- [person] I1-ENV-67 — Native interaction on real supported Claude and Codex screens and user selection from those screens require the corresponding real CLI and terminal.

### CT-W5A-012

`I1-CLI-80`, `I1-CLI-81`, `I1-CLI-82`, `I1-CLI-83`, `I1-CLI-84`, `I1-CLI-85`, `I1-CLI-86`, `I1-CLI-87`, `I1-CLI-237`, `I1-CLI-238`, `I1-CLI-239`, `I1-CLI-240`, `I1-CLI-241`, `I1-CONFIG-9`, `I1-CONFIG-10`, `I1-FILE-7`, `I1-FILE-24`.

Verified loopback broker and signed source results, including durable offline receipt. Private audit output and graceful flush rotate at the default size and leave an unsafe rotation and its target untouched.

- [policy] I1-CONFIG-10, I1-FILE-24 — The fixture admits no TLS block. TLS key and certificate reads are outside fixture admission.
- [fixture] I1-CLI-80, I1-CLI-81, I1-CLI-82, I1-CLI-83, I1-CLI-84, I1-CLI-85, I1-CLI-86 — Connected-node delivery, results and live routing success are still owed.

### CT-W5A-013 (pending)

`I1-CLI-11`, `I1-CLI-162`, `I1-CLI-163`, `I1-CLI-164`, `I1-CLI-255`, `I1-CONFIG-21`.

Approval file parser, literal payload and no-enter binding, expiry, outer file and signature shape refusals, and accepted parsing through the daemon's disconnected-owner refusal.

- [fixture] Pending dedicated approval-file inject admission, including a bare target and a checked proof file under the fixture state directory.
- [fixture] Successful owner delivery and cryptographic signature rejection on a live enrolled owner need a protected wrapped-owner fixture.

### CT-W5A-014 (pending)

`I1-ENV-80`.

With replay capacity 2, the boot proof and one new proof fill the map. Repeat returns replay and a distinct valid proof returns capacity exhausted. Public health still answers.

- [fixture] Pending the checked strict-fixture replayCapacity option.

### CT-W5A-015 (pending)

`I1-ENV-138`, `I1-ENV-139`.

The credential wrapper publishes and removes its private channel under TMP or TEMP when higher-priority roots are unset.

- [fixture] Pending the checked fixture tempVariable option for TMP and TEMP.

## Review dispositions

| Finding | Change and tag source |
| --- | --- |
| M1 | The signed relay now connects to an owned broker with a valid token-backed local config, reconnect policy and discovery policy. The case waits for the stream to disappear at the hub, then changes one field for each negative probe. It requires exit 1 with no startup output. Invalid hub configs use the same bounded refusal checks after a positive hub launch. The invalid listen arm was removed because the fixture must require loopback and port zero even for negative tests. See `cli.js:5788–5799`, `src/broker/main.js:35–64`, `src/broker/node.js:63–92,173–205` and `src/broker/discovery.js:12–17,52–65`. |
| M2 | The admission table below gives the conditions the fixture must enforce. CT-W5A-008 now supplies an existing fixture-local JSON file with no key or origin, so it can test the local config refusal under the same realpath rule as the other cases. CT-W5A-009 keeps the safe listener shape in every arm. |
| m1 | A wrapped stand-in prints one inert VT frame. The daemon receives the bridge's provider announcement, then feeds positioned output into that provider. The test asserts the distinct provider names and versions and the permission/trust observation for each. See `cli.js:3361–3373,3843–3845`, `src/transport/websocket.js:621–653`, `src/vt/session-screen.js:633–650,1249–1284` and `src/vt/captured-selector.js:45–67`. |
| m2 | The broker writes and rotates a private audit file at the default size on the positive arm. A second owned hub encounters a symlink at the rotation leaf. After a signed source call and graceful shutdown, the case checks the active file digest, link, link target, and absence of a second rotation. See `src/broker/audit-storage.js:30–56`, `src/audit/inject-log.js:25–27,198–209` and `src/broker/hub.js:156–163`. |
| m3 | One-at-a-time handoff-file deviations cover schema, session ID, origin, epoch, token, nonce, generation and extra fields. An accepted local document shape is the control. See `src/cli/allow-admission.js:46–55`. |
| m4 | The enabled credential fixture separately checks the exact exit and JSON refusal from `allow-check`. See `cli.js:2360–2375`. |
| m5 | The cases distinguish `'true'` from `'1'` for cooperative handoff, run the empty profile and supervision overrides, and register with an exact granted target under a key whose authority is omitted. The latter receives the operator-required denial. Invalid principal mode is marked as a negative-boot gap. See `src/cli/allow-admission.js:36`, `src/protocol/client-profiles.js:179–185`, `src/principal/supervision-config.js:76–83`, `src/principal/proof.js:22–49` and `src/principal/http.js:163–166,186–192`. |
| m6 | Constructed argv and configs substitute fixture paths and origins. Live captures project validated volatile meta, session and terminal fields, the broker port and approval and mint timestamps. Generated keys, tokens, verifiers, nonces, and trust documents are registered with the suite's evidence scrubber. See `compat/run.mjs:119–137` for the capture boundary. |
| m7 | Explicit legacy and empty principal modes verify legacy token auth, check the 404 HTML challenge route marker with a valid token, and finish by rechecking daemon identity. See `src/principal/http.js:186–192` and `src/protocol/http-app.js:19–27`. |

## Tag differences

- Trust `audience` falls back to the daemon machine ID, and missing key `authority` defaults to `principal`. CT-W5A-004 checks both defaults. See `src/principal/proof.js:19–49`.
- Approval challenge output is pretty JSON regardless of `--json`. After the separator, the same spelling becomes payload and affects the digest. See `src/cli/external-approval.js:23–46,116–120`.
- A missing approval target returns HTTP 404 `SESSION_NOT_FOUND` and CLI exit 1 with `APPROVAL_REQUEST_FAILED`. The catch discards the intermediate `APPROVAL_REQUEST_REFUSED` code. CT-W5A-007 pins this tag defect. See `src/routes/external-approval.js:4–9` and `src/cli/external-approval.js:101–129`.
- The broker startup CLI collapses config, listener and channel refusals into one diagnostic. CT-W5A-009 distinguishes these paths with a live baseline and requires invalid runs to exit without announcing startup. See `cli.js:5788–5799` and `src/broker/main.js:13–64`.

## Fixture admission table

Load `casesW5A` and `required-w5a.json` together. The runner totals increase by 12 implemented and three pending. Add 9 `[fixture]`, 2 `[policy]`, 1 `[class-d]`, 1 `[other-os]`, 1 `[person]` gap entries. Leave the pending functions out of the runner's implementation map until the corresponding rule below exists. At that point move the function into the active map, set its manifest implementation to `tag-wire`, and remove only the resolved admission gap.

### Shared rules

- Keep the existing fixture identity and container checks before every CLI launch. The fixture must use the fixture's HOME, account, working directory and verified port. No SSH or external hostname is needed by this package.
- A **checked file** is an absolute normalized path below `state + '/'` whose realpath is identical. Use `lstat` to require an existing regular non-symlink file. The exercised cases create profiles, approval files, configs, request files, and keys within state. Files supplied to readers may contain malformed input for a specific refusal case. For a file to be created, realpath the parent, require it to be at or below state inside the throwaway home, and reject a symlink leaf. Let the tag exercise its exclusive-create refusal if an existing regular leaf is supplied.
- A **bare ID** passes the fixture's existing bare-target check and contains no `@`. Session IDs in JSON files are subject to the same rule whenever they can be passed to an endpoint. Use only fixture-owned role IDs for broker node names and constrain receipt IDs, idempotency keys and epochs as literals, never as addresses.
- Read each checked config before launch. Validate every consumed path and endpoint even in negative tests. Undefined fields in a deliberately invalid fixture config may remain absent where the tag refuses that shape before using them. The fixture owner should keep such admissions scoped to the exact parser/refusal arms documented below.
- **Local daemon origin** means exactly `http://127.0.0.1:<fixture port>` after live fixture verification. **Owned broker origin** means exactly `http://127.0.0.1:<case-owned broker port>` after matching its listener inode to the live child handle. Neither can use port 3848 with this fixture. Reject aliases, redirects as an admission strategy, userinfo, query, fragment and path components in these origins. The tag's origin validator is less restrictive. It admits arbitrary HTTPS origins for a hub and arbitrary loopback ports for a local daemon. See `src/broker/http.js:7–14`.

### Commands

Every form begins with the named command. The usage probes are the bare broker source words, `broker-v1 --config`, `relay-node-v1 --config`, and the listed principal forms with their final value removed. Admit only those exact incomplete forms, checking any complete file or endpoint fields before launch.

| Command | Tag reads, writes and contacts | Fixture rule |
| --- | --- | --- |
| `client-profile mint` | Reads parent metadata and exclusively writes a token at any suitable absolute path. No network. See `cli.js:2527` and `src/cli/client-profile.js:48–76`. | Admit `mint --profile NAME --generation N --token-file FILE` in that order. Check the output parent and leaf as above, even for invalid generation or existing-file probes. |
| `client-profile check` | Reads one profile policy, directly or through env/config discovery. No writes or network. See `src/cli/client-profile.js:78–94` and `src/protocol/client-profiles.js:179–185`. | Accept `check` or `check --file FILE`. Require checked files for explicit path, nonempty `TELEPTY_CLIENT_PROFILES_FILE` and a configured `clientProfilesFile`. Absent or empty env uses the checked config fallback. |
| `approval-challenge` | Sends one authenticated POST for the target, with ordinary read-only credential lookup. A qualified ID can send the fixture host token to the named endpoint. It issues a daemon challenge without starting a daemon or writing a proof file. See `cli.js:2529–2534`, `src/cli/external-approval.js:23–46,106–120` and `src/cli/security-actions.js:69–73,200–211`. | Check the existing target guard on the parsed target, limited here to bare IDs. Admit `[--no-enter] [--json] ID -- PAYLOAD...` and the exact local refusal `ID --unknown fixture`, which the tag rejects before network. Words after the separator are literal. |
| `inject` with approval file | Reads the approval proof and sends one host-token POST. It can write to an approved target's PTY through that daemon. See `src/cli/external-approval.js:12–46,62–120` and `src/mailbox/session-delivery.js:392–451`. | Use the dedicated pending rule below. No ordinary inject target rule is loosened. |
| `principal-bus-v1`, `principal-input-v1` | Read principal config, signing key and private request JSON. Can fetch a challenge and open a signed WebSocket to apply the requested effect. No local writes. See `src/principal/client.js:8–35` and `src/principal/effect-client.js:12–61`. | Admit `--config FILE --session ID --epoch EPOCH --request FILE`. Require checked config, key and request files, a bare ID and the local daemon origin. CT-W5A-006 uses only its legacy daemon, where challenge admission fails. |
| `principal-bus-receipt-v1`, `principal-input-receipt-v1` | Same config/key/challenge and WebSocket, but query effects by idempotency key. No request-file read or local writes. See `src/principal/effect-client.js:12–31,53–64`. | Require the same checked files, bare ID and origin. Bus suffix is `--effect routed_turn --key KEY`. Input suffix is `--key KEY`. Both follow `--config FILE --session ID --epoch EPOCH`. |
| `principal-readiness-v1`, `principal-observe-v1` | Read config and key and fetch a challenge. Readiness issues one signed HTTP GET. Observer dials a read-only signed WebSocket. No local writes. See `src/principal/readiness-cli.js:10–26` and `src/principal/observe-cli.js:6–20`. | Admit `--config FILE --session ID --epoch EPOCH` with checked config and key, bare ID and the local daemon origin. |
| `broker-broadcast-v1`, `broker-reply-v1` | Read config, signing key and private request JSON. Send signed HTTP effects to the configured hub, which can write receipts and route the payload. No source-local write. See `src/broker/main.js:9–18`, `src/broker/routing-cli.js:6–24` and `src/broker/routing-client.js:5–16`. | Admit `--config FILE --request FILE` or, for reply, `--config FILE RECEIPT --request FILE`. Require checked config, key and request files, owned broker origin, and fixture-owned node and bare session references in the request. |
| `broker-broadcast-receipt-v1`, `broker-reply-context-v1` | Read config and signing key; make signed queries to the configured hub. No request file or source-local writes. See `src/broker/routing-cli.js:6–23` and `src/broker/routing-client.js:7–12`. | Admit `--config FILE KEY` or `--config FILE RECEIPT`, respectively. Check config and key, and require the owned broker origin. |
| `broker-discover-v1`, `broker-inject-v1`, `broker-receipt-v1` | Read the source config and signing key and contact the configured hub. Inject can persist a receipt and forward to a relay. Discovery and receipt only query. See `cli.js:5767–5786`, `src/broker/main.js:20–33` and `src/broker/node.js:17–59`. | Require `--config FILE` followed by, respectively, `NODE`, `NODE ID EPOCH KEY PROMPT` or `KEY`. Check config and key, require the owned broker origin, and restrict the destination to fixture IDs. CT-W5A-008 uses a checked empty config and exits before any key or origin is used. |
| `broker-v1` | Reads a hub config and private key. A `tls` block can read key and certificate files and permit a non-loopback bind. The hub listens, accepts requests, and writes audit and receipts under HOME. See `src/broker/main.js:13–45,55–64`, `src/broker/hub.js:38–48,148–163` and `src/peer-forwarding.js:25–36`. | Admit `--config FILE` with checked config and key. Require `listen` exactly `{host:'127.0.0.1', port:0}`; reject `tls` and any other listener. Only a live owned child with verified socket ownership may supply a port to a later probe. |
| `relay-node-v1` | Reads config and private key, then local principal key or fallback host token. Contacts the configured hub for a challenge and stream. May inspect or inject on the configured local daemon with the selected authority, and send results to the hub. See `src/broker/main.js:48–64`, `src/broker/node.js:63–92,106–144,173–205` and `src/broker/local-principal.js:18–63`. | Admit `--config FILE` with checked config and every named key. Require the owned broker origin for `hub_url`, the local daemon origin for `local_daemon_url`, no `listen` or `tls`, and only bare fixture IDs in configured discovery sessions. The invalid `local_principal: {}` arm has no external path. |
| `allow-check` | Reads the env-selected principal or supervision client, key and optional handoff proof. No writes or network. See `cli.js:2352–2376` and `src/cli/allow-admission.js:36–76`. | Admit exactly `--input-policy user-supervised`. Any env-selected files and nested key paths must be checked, and configured `daemon_url` must match the fixture. The mismatched origin inside the handoff proof is data compared as a string and cannot select a network endpoint. |
| `allow-create-v1`, `allow` | The wrapper reads local authority configuration and starts a PTY for the supplied executable. May register its session and use the local daemon HTTP and owner WS. The credential channel writes below its selected temp root. See `cli.js:2974–3074,3141–3161,3495–3527,3774–3777`. | Require bare `--id ID`, exact optional `--input-policy user-supervised` for the create-only probe, then `--` and the case's `/bin/cat` or the runner's exact Node executable with the fixed credential or VT witness script. Keep supervision config and nested key paths checked, and its daemon URL local. Regular `allow` still requires the verified same-version daemon before execution. |

### Pending admissions

1. **CT-W5A-013.** Add an `inject` branch taken exactly when the tag's `approvalOptionRequested` sees `--approval-file` before the separator and second positional, accounting for the skipped option values. Mirror `parseApprovalArgs` for the admitted branch. It recognizes `--no-enter`, `--json`, precisely one `--approval-file FILE` and `--` before the first payload token. After the separator or payload start, preserve the remaining bytes as arguments to the tag. Require a checked proof file within state and a parsed bare ID. Keep the existing ordinary-inject approval-file exclusion for every argv that misses the approval dispatcher. The case's mode-0644 negative proof is still a checked regular file, so leave mode and proof-content enforcement to the tag. The client's 65 s request limit exceeds the fixture's 25 s CLI deadline. See `cli.js:2529–2534`, `src/cli/external-approval.js:12–46,62–120` and `compat/isolation.mjs:427–432,636–645`.
2. **CT-W5A-014.** Support `using(suite, {preparePrincipal, replayCapacity: 2}, ...)`. Accept this option only in a strict fixture, with a whole safe number from 2 to 65536. Write its decimal string as `TELEPTY_PRINCIPAL_REPLAY_CAPACITY` for the daemon and add exactly that key to the strict env allowlist only when configured. The boot meta probe consumes the first nonce. One explicit signed meta consumes the second, then duplicate and fresh proofs distinguish replay from capacity. The case uses public health after saturation because another signed identity probe would consume capacity. See `src/principal/http.js:186–192`, `src/principal/proof.js:89–93,118–121` and `compat/isolation.mjs:356–371,690–703`.
3. **CT-W5A-015.** Support `using(suite, {prepare, tempVariable: 'TMP'}, ...)` and the same with `'TEMP'`. Delete only `TMPDIR` for TMP, or `TMPDIR` and `TMP` for TEMP. The chosen name must exist and equal fixture `tmp`; every defined lower-priority name must also equal `tmp`. Without the option preserve the existing three-variable check. Never clear all three. Validate these invariants after `prepare` and before launching a daemon or CLI. The PTY fixture script uses `os.tmpdir()` and reports whether the higher-priority variables are absent. The parent also checks the file under fixture `tmp`. See `src/session-credential-channel.js:101–120,142–158,178–191`, `cli.js:3156` and `compat/isolation.mjs:304–315`.

### Helpers and runtime verification

The suite can centralize `assertBrokerListener` and `startBroker` so use of broker origins is checked at the CLI boundary as well as in the cases. The strict meta proof, trust document and challenge helpers can share the W1 wire construction. The negative-boot interface and strict CLI admission remain separate work. Runtime uncertainties include PTY frame qualification and exact subprocess exit behavior. Local verification was limited to syntax, JSON and read-only source checks. Case outcomes and capture parity still need isolated CI.
