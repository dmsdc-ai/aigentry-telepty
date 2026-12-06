# Wave W1 — credential carriers (package `w1`)

Subject: tag `v0.11.4` (`60c5a8b`). Every expectation was derived by reading the tag's source and, for wire framing,
the locked dependency sources. finalhandler 2.1.1, cors 2.8.6 and router 2.2.0 were read at their locked versions;
body-parser was read at 2.2.2, against a lock of 2.4.0. **Nothing was run.**

Fourth round: this revision answers the third review of `90061e8` (`build/reviews/G2-w1-review-3.md`). All review
dispositions are at the end.

## Row selection

`grep "W1" design/A-inventory-1.md`, then the first cell of each matching row. Every hit is in the row's last (test)
column. **52 rows: 49 `I1-HTTP`, 3 `I1-WS`**, the same as the brief's count. All 52 are in `required-w1.json`.

- 45 protected HTTP rows: I1-HTTP-1–7, 9, 10, 12–25, 28–32, 34–36, 38, 40–52.
- Public and method rows: I1-HTTP-54 (health), 58 (CORS preflight), 59 and 75 (HEAD).
- WebSocket rows: I1-WS-1, I1-WS-9, I1-WS-12.
- Not selected but exercised: I1-HTTP-55 (`/api/auth/challenge`, a W5 row) is probed as public in CT-W1-007 and 010,
  because §3.4.3 names it in W1. It is not counted in the 52.

## Approach

`protectedRoutes()` gives each protected row one request with no side effects, and the exact answer the route
handler returns once admitted on an empty daemon. Each mode sweeps every carrier across all 45 routes.

- **Permitted** is that exact answer: status, `application/json; charset=utf-8`, full body. Generated or variable
  values are asserted by type, shape and within-run binding: registrations, read-backs, lease times, ledger status
  and the challenge.
- **Refused** is the exact status and body of the layer that refuses.

Three guard implementations add a header-only check behind the general middleware. One covers five interaction and
ledger routes (`daemon.js:796-845`); stop and clear-strand have their own. A query token, a JWT, or a JWT beside a
wrong header or wrong query passes the middleware and is then refused by those guards with their own body. An
allowlisted Origin is refused by stop (`STOP_ORIGIN_REFUSED`) and clear-strand (`clear_origin_refused`); the
interaction guard admits it.

### Evidence and failure messages (M4, R2)

- **Validate first, then capture.** A validated answer whose bytes are fixed text is captured raw. Every other
  validated answer is captured as an explicit allow-list projection (capture kind `projected`) built from constants
  and shape labels, never by spreading the response.
- **Failures.** An answer that fails validation is captured only as a fixed envelope: status, "is JSON", "has the
  JSON content type". This holds for HTTP, WebSocket refusals, owner sockets, HEAD, preflight and error pages.
- **What never reaches a capture.** Generated bearers, nonces, epochs, owner tokens, challenges, keys, lease times,
  lock contents, paths, pids and stacks.
- **Sealed cases.** Every case runs inside `sealed`. A failure leaves as a new Error with no stack frames, and its
  message is scrubbed: every value the case generated or received as a credential becomes `<secret>`, the suite
  scratch root becomes `<scratch>`, and absolute paths become `<path>`. The fixture's startup error is cut before the
  daemon stderr it quotes. HTTP and launcher errors are translated to path-free messages carrying only a fixed error
  code.

## Cases

| Case | Rows | Required cells | Gaps | Expected on tag, Linux |
|---|---|---|---|---|
| CT-W1-001 public health, HEAD, default challenge | HTTP-54, 59, 75 | all six | — | pass |
| CT-W1-002 CORS preflight | HTTP-58 | all six | — | pass |
| CT-W1-003 default mode, 45 routes × 17 carriers | 45 protected | all six | peer allowlist (W4); accepted stop (CT-INS-06) | assertions pass; records `not measured` because of its gaps |
| CT-W1-004 JWT mode + origin allowlist, plus WS | 45 protected, WS-1, WS-9 | all six | — | pass |
| CT-W1-005 session bearer | 45 protected | all six | — | pass |
| CT-W1-006 client-profile mode, plus WS | 45 protected, WS-1, WS-9 | Linux, macOS | — | pass |
| CT-W1-007 strict mode, signed arms, plus WS | 45 protected, HTTP-54, WS-1, WS-9, WS-12 | Linux, macOS | — | pass |
| CT-W1-008 default WS: viewer, owner claim, refusals | WS-1, WS-9, WS-12 | all six | WS peer allowlist (W4); CT-INT-1/2 controls outside W1 rows | assertions pass; `not measured` |
| CT-W1-009 parser before auth, socket lifetime; tag defect | HTTP-29, 44 | all six | CT-INT-3 observer (candidate-only) | assertions expected to pass (dependency text is the unmeasured part); `not measured` |
| CT-W1-010 supervision challenge | HTTP-54 | Linux, macOS | — | pass |
| CT-W1-011 unhealthy ledger (deterministic) | HTTP-2, 4 | all six | — | pass |

The exact assertion of each case is in `required-w1.json` (`asserts`).

### Cells left out, with the tag lines

The cases are required on every cell where the tag daemon starts in the case's mode. No cell is dropped because no
runner exists yet.

- **CT-W1-006 on Windows (Node 20 and 26.13.0).** A configured client-profile file throws on win32
  (`src/protocol/client-profiles.js:194-204`, `CLIENT_PROFILES_UNAVAILABLE` / `platform_unsupported`), and
  `daemon.js:381-389` rethrows it. The daemon does not start in this mode.
- **CT-W1-007 on Windows.** The principal trust reader fails closed off Linux and Darwin
  (`src/principal/authority-file.js:14-24` → `src/principal/http.js:6-9`), thrown at `daemon.js:349`.
- **CT-W1-010 on Windows.** The supervision trust goes through the same reader (`src/principal/http.js:200-207`),
  thrown at `daemon.js:371`.

What 0.11.4 does on Windows in these three modes is W5's first-run record. macOS keeps all three cells: the tag has a
Darwin authority reader (`authority-file.js:18-21`). CT-W1-007's private launcher reads Linux `/proc`; that is a
runner limitation, not a tag limitation, so the macOS cells stay required.

## Gaps, and arms not covered

These are the `gaps` entries. A case that carries one records `not measured` until its owner measures it. Each gap
string starts with one tag:

| Gap | Tag |
|---|---|
| Peer allowlist, HTTP and WS | `[second-machine]` |
| Accepted stop | `[class-d]` |
| CT-INT-1/2 controls outside the W1 rows | `[policy]`, naming the package-scope rule of the wave-3 brief |
| CT-INT-3 observer | `[candidate-only]` |

There is no `[fixture]` gap: every arm a Linux container with a temporary home can run is written.

A second loopback fixture in the same container does not close the peer-allowlist gap. Its source address is still
loopback, which the tag always admits (`http-auth.js:117`).

- **Peer allowlist, 403 `PEER_NOT_ALLOWED`** (CT-W1-003 for HTTP, CT-W1-008 for WS). This needs a non-loopback
  source address: loopback is always allowed (`http-auth.js:117`, `websocket.js:988`), and the container has only
  `lo`. Owner: **W4**. The check runs before every mode branch (`http-auth.js:205-208`), so one deferral covers the
  JWT, profile and strict cases.
- **I1-HTTP-9 accepted stop (202).** Class D, **CT-INS-06**. W1 stops at 409 `STOP_INSTANCE_MISMATCH` after every
  credential check (`src/daemon-shutdown.js:48-66`).
- **CT-INT-3 observer events** (CT-W1-009). The observer is a candidate-only surface; the tag has nothing to observe.
  Socket lifetime is now measured on the tag (R3).
- **CT-INT-1/2 controls outside the W1 rows** (CT-W1-008). Each is listed with its owner under "Named cases" below.

Out of W1 aspect, therefore not gaps:

- **I1-WS-9 `command` and `owner_pid`** are function (w2h). W1 covers `token` and `owner=1`.
- **Strict-mode requests with no action or an invalid target.** The tag has no admitted arm for them. Action/target
  resolution runs before proof verification (`src/principal/http.js:146-153`; `src/principal/proof.js:52-62`), so
  CT-W1-007 asserts they stay `PRINCIPAL_ACTION_DENIED` even with a well-formed operator proof attached.
  - 31 rows have no strict action. Row 25's repeated `to` key also fails target validation.
  - Rows 15 and 29 have creation actions when a `session_id` is supplied. The table body has none, so they refuse
    here; their signed creation arms are asserted separately.
  - The attached proofs are signed for `daemon.inspect`. They do not authorize the tested route; the refusal comes
    first.
- **Profile-mode admitted inject** to a granted target with a live inbox sender. The inject route is not a W1 row;
  that admission is W5 (profiles). CT-W1-006 asserts the target check.

## Named cases in the selected rows

### CT-INT-1 / CT-INT-2

Selected rows: HTTP-54, 58, WS-1, WS-9. Each tag control is assigned to a case here or recorded as a gap.

| Control | Where |
|---|---|
| Absent, right, wrong, unequal-length and repeated carriers; header and query; HTTP | CT-W1-003; JWT and profile modes also in 004 and 006 |
| Same carriers on the legacy session socket, viewer | CT-W1-008 |
| Same carriers on the legacy session socket, owner (`?owner=1`): none, bearer only, wrong, shorter and repeated header, wrong query, wrong header + right query, foreign Origin | CT-W1-008 |
| Wrong header (or wrong query) plus valid JWT | CT-W1-004 (HTTP and WS) |
| Optional owner-socket bearer, and stale or live owner outcome on the socket: valid claim gets `owner_token`; a live owner displaced by a second claim gets 4001; no, wrong or tampered bearer gets 4003 | CT-W1-008 |
| `/api/bus` upgrade carriers (I1-WS-2) | gap on CT-W1-008; owner W0 CT-I2-16 / w2h |
| Owner `DELETE` with owner token, stale or live teardown (I1-HTTP-71) | gap on CT-W1-008; owner W0 CT-I2-20 / w2h |
| CLI streams and exit of allow, both attach forms, listen | gap on CT-W1-008; owner W0 / w2c |
| Nonce and session publication | gap on CT-W1-008; owner w2h |
| Candidate arms: counting, logging, restart, timing-safe inspection | candidate-only, not written |

### Other named cases

- **CT-INT-3** (HTTP-54, 58). CT-W1-009 is its tag side: status, stable headers, the page envelope, the normalised
  first stack line and socket lifetime, across inputs, credentials and target kinds. The observer is candidate-only
  and recorded as the gap.
- **CT-FIX-05** (HTTP-43). W1 covers only the credential aspect. Recipients are W0/w2h.
- **CT-INS-06** (HTTP-9). Class D, not written.
- Candidate-only rows: none. Candidate-only parts are listed above.

## Design versus tag

1. **Header-only guards.** Three guard implementations cover seven routes: the interaction controller covers
   HTTP-1–5 (both ledger routes included), plus stop and clear-strand. A JWT, with or without a wrong legacy
   carrier beside it, is refused by them too.
2. **Origin on the guarded routes.** An allowlisted Origin is refused by stop and clear-strand. The interaction
   guard ignores Origin and admits it.
3. **Strict refusal codes vary by route.** Among the 45 table requests: 403 `PRINCIPAL_ACTION_DENIED` for the 33 that
   resolve to no action or an invalid target; 401 `PRINCIPAL_PROOF_INVALID` where an action exists; 403
   `PRINCIPAL_SESSION_IDENTITY_UNAVAILABLE` on epoch-bound actions for an absent session
   (`src/principal/http.js:20-62,146-160`). No legacy carrier is consulted.
4. **Client profiles.** Most protected routes refuse a profile token with `PROFILE_ACTION_DENIED` before any target
   check. A profile request must carry exactly one carrier
   (`client-profiles.js:322-328`). The one exception is a single session bearer on the inject or owned-delete shapes
   (`:326,363-380,403-409`), which goes on to the sender or ownership checks. On any other shape the bearer makes
   the request ambiguous.
5. **Profile inbox type.** The registration response says `type: "wrapped"` (`session-records.js:446`), but the
   record is stored as `aterm` (`:356`). The read-back shows `aterm`.
6. **Session bearer.** Self-register is accepted only for the bearer's own id, and the bearer is read only from the
   header. A host token alone cannot renew a lease. The bearer alone is not an upgrade credential.
7. **Owner claim.** The owner claim is decided after the 101 upgrade, not at it. A credentialed session's owner
   claim without its current bearer is upgraded and then closed 4003 (`websocket.js:330-350`). A second valid claim
   displaces the live owner with 4001 (`:466-480`).
8. **Carrier precedence.** A wrong header is not rescued by a right `?token=`. A repeated header (joined by Node) and
   a repeated query key (an array under Express 5) are refused on HTTP. On the WebSocket door, `searchParams.get`
   takes the first query value, so a repeated query with a valid first value opens (`websocket.js:982`).
9. **Pipeline.** The body parser runs before the public routes and auth, so malformed, oversized or wrongly encoded
   bodies get the Express 400/413/415 page on every path, with any credential. The keep-alive connection survives
   the refusal.
10. **Public routes and a foreign Origin.** Health and a configured challenge answer 200 to a foreign Origin.

## Tag defects pinned as controls

- **Body-less POST to a handler that destructures `req.body`.** Derived by reading, not run. Express 5 /
  body-parser 2 leave `req.body` undefined without a JSON body, and `src/routes/coordination.js:27-30` destructures
  it. An authenticated `POST /api/handoff` with `Content-Length: 0` therefore throws, and Express answers with its
  default 500 page.
  - CT-W1-009 pins the stable parts: status 500 with the page headers and envelope, and the normalised first stack
    line `TypeError: Cannot destructure property 'source_session_id' of 'req.body' as it is undefined.` (the V8
    message, HTML escapes undone, frames dropped). Also the kept-alive socket, no handoff created, 401 without a
    credential, and the daemon still answering.
  - The same pattern exists in `src/routes/fanout.js:68,148` and `src/routes/mailbox.js:27`. Those belong to w2h.

## Assumptions to confirm on the first CI run

- body-parser 2.4.0 keeps the 2.2.2 error names and texts read here: `SyntaxError`, `PayloadTooLargeError: request
  entity too large`, `UnsupportedMediaTypeError: unsupported charset "KOI8-R"`. The `SyntaxError` message itself is
  V8-specific and is not pinned.
- V8's destructuring message is identical on Node 20 and 26.13.0.
- Node keeps a keep-alive connection open after Express answers a 413 (finalhandler drains the request body first:
  `finalhandler/index.js` `onFinished(req, write)` with `req.resume()`).
- The binding's `input_generation` is 1 on the first claim and 2 on the replacement, and `geometry_generation` stays
  0 (`websocket.js:496` → `src/interaction.js:282-287`; a fresh registration sets neither generation,
  `session-records.js:349-393`). No probe sends a message that would invalidate again.
- The owner socket's first frame is `owner_token` with exactly four keys (no readiness or cooperative-handoff
  capability is declared: `websocket.js:495-506`), and its `interaction_binding.session_epoch` is the epoch issued
  at registration, re-proven by the claim (`websocket.js:383-392,409-411`).
- With a pre-existing ledger lock, the restore ends at `lock_present` (`ledger-client.js:106-118,161-175`;
  `delivery-runtime.js:444-458`).
- The healthy ledger client document has exactly the 19 keys of `ledger-client.js:500-506`, all defined after a
  successful open (`ledger-client.js:42-48`). For the owner document, only always-defined keys are required.

## Helpers that belong in `isolation.mjs`

The harness owner should lift these at integration. Until then they are self-contained in `cases-w1.mjs`.

1. **A strict-mode identity hook for `fixture()`**, replacing `strictDaemon`. `fixture()` verifies identity with
   the host token on `/api/meta`, which strict mode refuses. The hook should:
   - (a) add an option `principal: { grants }` that writes the trust file into the fixture state and sets
     `TELEPTY_PRINCIPAL_MODE=strict` and `TELEPTY_PRINCIPAL_TRUST_FILE`, generating the key inside `fixture()`'s
     cleanup ownership;
   - (b) replace `verify()`'s meta read in that mode with a signed `daemon.inspect` request (challenge from
     `/api/auth/challenge`), keeping every other identity check: pid, port, host, version, the 24-character instance
     id and its continuity, start tick and listener ownership;
   - (c) expose the key and challenge for signed case requests;
   - (d) keep child ownership in `launch`/`stop`.
2. **Fix `launch` in `compat/isolation.mjs` (lines 56–91) when the hook is lifted (R5).** The same two faults fixed
   here in `strictDaemon` exist there:
   - The completion promise resolves on any child `error` event. A signal-delivery error on a running child
     therefore counts as an exit, so `stop()` can skip SIGKILL and the fixture home can be removed under a live
     process. The fix: settle on `error` only before the `spawn` event (a failed spawn), and after it record signal
     errors and keep waiting for `close`.
   - Each stream is capped separately, which is correct there. The strict launcher here now also counts discarded
     stderr against its own 8 MiB limit.

   `isolation.mjs` was not edited.
3. **`send` / `client` and `exchange`.** Raw HTTP with full header control (Origin, Authorization, repeated headers,
   HEAD, OPTIONS, raw bodies, response headers), and a keep-alive two-request exchange that observes socket
   lifetime. Identity is still checked on a separate connection just before the request.
4. **`wsProbe` and `wsSession`.** A bounded upgrade probe (open, exact refusal, destroyed, timeout), and a bounded
   upgraded-socket session (first frame, close code and reason, close-and-wait).
5. **Evidence and sealing.** `record` (validate then capture, projection or failure envelope), the `remember` /
   `scrub` / `sealed` secret registry, principal signing, HS256 `jwt` and `writeProfiles`. Your central scrubbing in
   `capture` and the runner notes is the second line behind these.

### Where to add `registerSecret` at integration

`daemon.registerSecret(value)` / `suite.registerSecret(value)` do not exist on this branch. Every secret the cases
create or receive already passes through one function, `remember(value)` in `cases-w1.mjs`. The smallest
integration is to make `remember` also call `suite.registerSecret(value)`; the case's `suite` reaches it through
`sealed`. Its call sites, so each can be checked:

| Secret | Where in `cases-w1.mjs` |
|---|---|
| Fixture host token | `using()` after `fixture()`; `strictDaemon()` after `fixture({offline:true})` |
| Throwaway wrong tokens, JWT secret | `secret()` |
| JWTs | `jwt()` |
| Client-profile tokens | `profileToken()` |
| Principal proof nonces and whole assertions | `assertion()` |
| Strict challenge | `challengeDocument()` check |
| Session bearer, nonce and epoch received at registration | `registration()` check |
| Owner token received on the owner socket | `ownerFrame` in CT-W1-008 |
| Generated profile inbox id (not a credential; registered so it cannot reach a failure note) | `inbox` in CT-W1-006 |

The private signing keys are `KeyObject`s that are never serialized. The PEM public keys are not secret.

No CLI command words are needed: W1 uses only HTTP and WebSocket.

## Third review of 90061e8 — disposition

| Finding | Disposition |
|---|---|
| Blocker, owner-frame input generation | **Fixed.** Verified: `websocket.js:496` calls `invalidateInteraction(activeSession, 'owner_replaced')` before the send at `:497-506`. That increments `interactionInputGeneration` from its unset value (`src/interaction.js:282-287`); a fresh registration initialises neither generation (`session-records.js:349-393`); geometry changes only on `resize` (`interaction.js:285`). No other invalidation runs on these sockets: the remaining callers need a bridge message, a resize, a submit or a delivery (`websocket.js:618,652,770,793`; `delivery-runtime.js:2342`; `session-delivery.js:66,444,896`), and the probes send none. `ownerFrame` now takes the expected generation and asserts 1 for the first claim and 2 for the replacement, with geometry 0; the projection records the verified value. |
| Major 1, silent upgraded socket | **Fixed.** `wsSession` terminates the socket locally when the initial bounded wait fails, then rethrows. Once a handle is returned, the owner sockets' finalizers own it, now through `withCleanup`. |
| Major 2, strict child survives cleanup | **Fixed.** When `stopOwned` fails, the launcher calls `child.unref()` (after the pipe destruction already in `stopOwned`) and propagates the failure. The fixture-home cleanup still runs and its failure is kept. In both the strict case body (`withCleanup`) and the launcher's startup path, an action error plus a cleanup error leave together as an AggregateError, and `sealed` keeps both messages. Not changed: a signal-delivery error followed by a confirmed close returns normally, because exit was confirmed (as the review notes). |
| Minor 1, inbox id in labels | **Fixed.** The inbox id is passed through `remember()`, so `sealed` replaces it with `<secret>` in any failure message. |
| Minor 2, failure context | **Fixed.** `wrapFs` wraps only filesystem reads (`realpath`, the claim file, `/proc`). Path-invariant assertions keep their own messages. Evidence writes after an assertion failure go through `rethrowAfter`, which keeps the assertion and adds the write failure. Every cleanup (`using`, the strict case, owner and refused-claim sockets, strict startup) goes through `withCleanup`, which keeps the action error first. |

## Second review of 1bd3c73 — disposition

| Finding | Disposition |
|---|---|
| R1 owner positives stop at 101 | **Fixed.** The owner claims present the bearer issued at registration, kept in memory only, on both the header and query carriers. Each asserts the exact `owner_token` first frame (keys, uuid shapes, `input_policy: guarded`, binding to the session and its issued epoch), recorded only as fixed values and shapes. A second claim displaces the first with close 4001 `Owner replaced`. No, wrong or tampered bearer: upgraded, then close 4003 `Owner claim unauthenticated` with no frame. Every socket is closed and its close awaited, bounded (`wsSession`). |
| R2 projections and error notes | **Fixed.** `record` validates first and then captures raw (fixed bodies), an allow-list projection, or a fixed failure envelope. No projection spreads a response. The export answer is captured as a constant after its exact match. `describe` accepts only upper-snake codes. Each case is sealed: secrets, scratch root and paths are scrubbed from the message, stack frames dropped, fixture stderr cut. HTTP, filesystem and launcher errors carry only a fixed code. The healthy ledger now requires the owner document (readiness polls for it); the unhealthy case asserts `owner: null` as its own outcome. |
| R3 socket lifetime and headers | **Fixed.** Each parser refusal and the defect answer go over one keep-alive connection, followed by `GET /api/health` on the same socket. The case asserts both answers and that the socket stayed open. The page check adds Connection keep-alive, allow-origin `*`, X-Powered-By absent and content-length, and the normalised first stack line with frames removed (full line for 413, 415 and the defect; the `SyntaxError: ` prefix for 400, since V8's JSON message varies). The gap now names only the candidate-only observer and says it is not a tag dependency. |
| R4 exactness | **Fixed.** HEAD pairs assert the companion GET's exact JSON, and the HEAD headers are equal to the expected ones (content-type, content-length of that exact JSON, allow-origin). Registrations assert the full key set, fixed fields, cwd equal to the fixture's, provenance false, nonce shape, and the bearer format `<22>.<43>` bound to the epoch. Read-backs prove stored type (including `aterm` for the profile inbox), epoch equality, command, cwd, backend, locator, alias, owner and policy. The healthy ledger asserts the top-level key set, the client key set, store `available`, client healthy, lock held, and the owner's required keys. |
| R5 strict launcher output and exit | **Fixed** in `strictDaemon`: stderr bytes count against the 8 MiB limit; `done` settles only on `close` after a successful spawn, or on a spawn failure; signal-delivery errors are recorded, surfaced by `verify` and `stopOwned`, and never treated as exit. The same fault in `isolation.mjs:56-91` is noted above for the harness owner. |
| R6 claimed carrier pairs | **Fixed.** Added wrong-query-only sweeps in JWT and profile modes, wrong query plus valid JWT, and WS wrong-query refusals in both modes. Owner-socket negatives now include bearer only, wrong, shorter and repeated header, wrong query, and wrong header plus right query, besides none and foreign Origin. Every named CT-INT-1/2 tag control is assigned to a case or recorded as a gap (table above). |
| r1 strict wording | **Fixed.** The control is described as action/target resolution preceding proof verification. The counts are reconciled: 33 table requests; 31 rows with no strict action; rows 15/29 creation-capable only with a `session_id`; row 25 also an invalid target. |

## First review of 39caf2f — disposition (round two, unchanged)

B1/B2 were coordinator items. M1–M7 and m1–m3 were fixed in round two; R1–R6 above complete M2, M3, M4, M6 and M7
where the second review found them partial.
