# W5B wire compatibility for Telepty 0.11.4

Selected the inventory rows whose IDs are in `I1-BROKER`, `I1-HTTP` or `I1-WS` and whose last table cell contains `W5`. The grep count was **23 rows**: 11 broker, 6 HTTP and 6 WebSocket. All 23 have tag controls across nine cases. The counts match the brief.

| Case | Rows | Tag controls |
| --- | --- | --- |
| CT-W5B-001 | I1-HTTP-55, 39, 53, 56, 57 | Exact challenge and supervision route refusals. On the supervision challenge, each of the three CT-INT-3 parser errors precedes public routing and leaves the socket usable for health. |
| CT-W5B-002 | I1-HTTP-61 | Full inbox registration and host-authenticated read-back pin the difference between the response and stored type. Profile listing includes the granted session and fresh inbox. Mixed credentials give the exact 400 response. |
| CT-W5B-003 | I1-HTTP-53, 56, 57 | Missing session and host-token refusals, signed absent handoff status, and route-specific unsupported transport responses. |
| CT-W5B-004 | I1-HTTP-53 | Mailbox lease expiry, epoch and credential rotation, empty preserved custody, authority audit and rejection of the superseded epoch. |
| CT-W5B-005 | I1-WS-3 through 8 | Exact upgrade refusals and greetings. The bus returns an accepted state-report receipt and the event subscriber receives the trusted state event. The input stream returns and reads back the exact failed approval receipt. The observer receives live owner output. Read-only streams terminate on client data. |
| CT-W5B-006 | I1-HTTP-39, I1-WS-6 | Invalid publication topic, one matched subscriber, exact application event and its lack of delivery acknowledgment. |
| CT-W5B-007 | I1-BROKER-1, 2, 6, 7 | Broker challenge and SSE headers/comment, duplicate stream refusal, announcement validation, discovery projection and withdrawal on disconnect. |
| CT-W5B-008 | I1-BROKER-3, 4, 5, 8, 9, 10, 11 | Signed inject, result, broadcast and reply with constructed nodes, SSE envelopes, receipt reads, replays and refusals. Losing the reply destination stream records an unknown outcome. |
| CT-W5B-009 | I1-HTTP-56, 57, I1-WS-3 | Cooperative handoff with a constructed incumbent acknowledgment, empty custody, rotated credentials, committed status and the exact owner close. |

## Outstanding measurements

Every selected row has a case. The manifest records three kinds of open measurements.

- `[candidate-only]` on CT-W5B-001 covers the CT-INT-3 observer timing and pre-parser authentication change. CT-W1-009 exercises the wider tag parser matrix.
- `[fixture]` on CT-W5B-009 covers the startup recovery refusal as a repeatable arm. The daemon counts a recovering ledger as unsettled and the handoff route returns `HANDOFF_PENDING_OR_UNKNOWN` before writing an intent. The case retries that exact response within the setup deadline and captures only the admitted exchange. The fixture has no control to pause recovery at a predictable point. See `daemon.js:1798–1803`, `src/mailbox/delivery-runtime.js:430–469` and `src/principal/cooperative-handoff.js:71–78,120–135`.
- The manifest records native macOS and Windows measurements through `runtimeCells`. The Linux runner cannot measure native behavior. The tag uses a separate macOS authority-file backend and fails closed on Windows. The broker audit storage backend is Linux-only. See `src/principal/authority-file.js:16–26` and `src/broker/audit-storage.js:7–10`.

Broker node requests, strict-owner output and the incumbent acknowledgment are constructed inside the Linux fixture. The input exchange pins the signed inject refusal and durable receipt. CT-W5B-006 pins application publication and its subscriber's payload. CT-W2H-025 already checks first and replacement legacy owner generation values. The strict owner greeting in CT-W5B-005 and CT-W5B-009 uses the same input invalidation step. See `src/transport/websocket.js:496–506` and `src/interaction.js:282–287`.

## Design versus tag

- I1-HTTP-61 describes the granted targets only. The tag also returns sessions in the profile's own fresh namespace. It omits a granted ID until a session exists and projects each included row to `{id}`. I1-HTTP-61 is pinned through `src/routes/session-inspection.js:202–205` and `src/protocol/client-profiles.js:227–250`.
- I1-BROKER-10 and I1-BROKER-11 call the first path segment `:source`. The tag binds it to the responder, which is the original receipt's target node. The reply's new destination must be the original source node. See `src/broker/routing.js:26–29,77–97`.
- On the tag, the parser handles malformed, oversized and unsupported JSON even on the public supervision challenge before the challenge handler runs. It supplies an HTML error page and preserves the connection. The proposed CT-INT-3 order and observer are a separate candidate measurement. See `src/protocol/http-app.js:6–25`.

## Tag defects pinned as controls

- Setup for I1-HTTP-61 registers a profile inbox. The tag returns `type: "wrapped"` on registration. Host-authenticated read-back returns the stored `type: "aterm"` at the same epoch and endpoint. See `src/routes/session-records.js:354–365,446` and `src/routes/session-inspection.js:35,52,217–234`.

## Helpers that belong in isolation.mjs

- `socketProbe` records an upgrade refusal's HTTP body and headers as well as successful frames and close details. The helper first checks the fixture identity. `challengeParser` sends raw bodies through a single bounded agent so it can test reuse of the same HTTP socket. The JSON fixture client serializes parsed bodies and cannot produce these inputs.
- The broker cases call `daemon.cliStart` and use the shared fixture listener check before each HTTP and SSE call.

### Broker launcher admission

1. Require exactly `['broker-v1', '--config', file]`. The W5A relay has a separate admission that requires its own verified fixture daemon and broker. It uses the same CLI dispatch branch, reads a local authority or host credential and connects to its configured hub. See `cli.js:5788–5798` and `src/broker/main.js:46–51`.
2. Require an absolute, normalized config path equal to its realpath and strictly below the fixture's state directory. Require a regular file. The tag reads at most 100 KiB through the authority-file reader. See `src/broker/main.js:9–17`.
3. Require `telepty.broker-hub/v1` for a usable hub. The W5A refusal admission accepts the fixed `compat.fixture-unknown-hub-schema` literal with the same file, key and bind checks. The CLI selects hub mode and the hub rejects the schema before server creation. See `cli.js:5788–5798` and `src/broker/hub.js:18–26,150–156`.
4. Require `listen` to be exactly `{ host: '127.0.0.1', port: 0 }` with no `tls` block or extra fields. The TLS path reads two additional authority files and permits non-loopback binds. See `src/broker/main.js:38–44` and `src/broker/hub.js:154–156`.
5. Require the private key path to be absolute, normalized, equal to its realpath and strictly below the same state directory. Require a private regular file. The tag accepts Ed25519, limits the read to 16 KiB, rejects links and unsafe ownership or mode, and requires a single link on the regular file. See `src/broker/main.js:9–19` and `src/principal/authority-file.js:25–44`.
6. Keep the child environment's `HOME` equal to the fixture home. On the admitted hub branch the product serves local HTTP and SSE without initiating an outbound connection or taking a Telepty daemon or service lifecycle action. See `compat/isolation.mjs:270–285`, `src/broker/main.js:35–51` and `src/broker/hub.js:61–166`.
7. Before the first wire request, capture the child's PID start tick, accept only its announced IPv4 loopback port and reject 3848 and the fixture daemon's port. Verify that the IPv4 listening socket inode belongs to that child with the same start tick. Recheck ownership before every wire call. The container guard already excludes 3848 from ephemeral allocation. See `compat/isolation.mjs:32–34,42–61`.
8. Add the child to the fixture's tracked children immediately at launch, so teardown stops it on every exit path. Hub shutdown ends the streams, clears timers, closes the server and flushes the audit writer. The fixture uses the owned child handle for bounded TERM/KILL cleanup. See `compat/isolation.mjs:108–118,290–303,595–601`, `src/broker/main.js:54–64` and `src/broker/hub.js:158–166`.

The hub creates and writes `$HOME/.telepty/forward-receipts/<sha256>.json`, including temporary files for receipt replacement. It sets the ledger directory to mode 0700 and synchronizes the receipt, ledger directory, state directory and home. Its audit writer creates private directories as needed and writes `$HOME/.telepty/logs/broker.jsonl`. See `src/broker/hub.js:42–45`, `src/peer-forwarding.js:25–35,78–99` and `src/broker/audit-storage.js:7–29,43–70`.

The fixture daemon's peer-forwarding routes use the same `forward-receipts/` directory. The broker cases require a fresh throwaway home for an initially empty receipt namespace. They exercise only broker-created records and use the fixture daemon for CLI launch and cleanup. No case depends on daemon-created records or cross-process visibility through that directory. See `src/peer-forwarding.js:169–175`.

Local validation is restricted to syntax, manifest and Git checks. Wire expectations require the coordinator's offline Linux CI run after launcher and runner integration.
