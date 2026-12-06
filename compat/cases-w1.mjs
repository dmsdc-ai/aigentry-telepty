// Wave W1 (A-baseline §3.4.3): credential carriers on protected routes, each with a permitted and a
// refused case, in the four daemon modes (default, JWT, client profile, strict), plus the public routes,
// HEAD and the CORS preflight as their own cases. Every expectation below was derived by reading tag
// v0.11.4 (60c5a8b) and its locked dependencies; nothing here was run. Source lines are cited inline.
//
// Evidence rules (reviews M4, R2):
// - Validate first, then capture. A validated answer whose bytes are fixed text is captured raw; every other
//   validated answer is captured as an explicit allow-list projection (capture kind `projected`). An answer that
//   fails validation is captured only as a fixed failure envelope (status and two booleans), never its bytes.
// - Generated bearers, nonces, epochs, challenges, keys, lease times, paths, pids and stacks never reach a capture.
// - Every case runs inside `sealed`: a failure leaves as a new Error whose message has every generated secret of the
//   run, the suite scratch root and absolute paths replaced, and no stack frames.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as edSign } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixture, until, version } from './isolation.mjs';

const loopback = '127.0.0.1';
const defaultPort = 3848;
const machineId = 'compat-fixture'; // TELEPTY_MACHINE_ID set by isolation.mjs
const nosuch = 'w1-nosuch';
const foreignOrigin = 'http://w1-foreign.invalid';
const allowedOrigin = 'http://w1-allowed.invalid';
const text = (bytes) => bytes.toString('utf8');
const hex = (value) => createHash('sha256').update(value).digest('hex');
const health = { status: 200, body: { status: 'ok', version } }; // src/protocol/http-app.js:15-17

// ---- secret registry and error sealing (R2) ----

let liveSecrets = null; // the generated values of the running case; scrubbed from any failure message
function remember(value) {
  if (liveSecrets && typeof value === 'string' && value.length >= 8) liveSecrets.add(value);
  return value;
}
const secret = () => remember(randomBytes(32).toString('hex')); // throwaway, never recorded

function scrub(message, root) {
  let out = String(message ?? '');
  const marker = out.indexOf('Fixture daemon exited:');
  if (marker !== -1) out = out.slice(0, marker) + 'Fixture daemon exited during startup (daemon stderr withheld)';
  for (const value of [...(liveSecrets ?? [])].sort((a, b) => b.length - a.length)) out = out.split(value).join('<secret>');
  if (root) out = out.split(root).join('<scratch>');
  return out.replace(/\/(?:tmp|proc|worktree|input|evidence|consumer|home|root|usr|var|Users)\/[^\s'"`),]*/g, '<path>');
}

function sealed(run) {
  return async (context) => {
    liveSecrets = new Set();
    try {
      await run(context);
    } catch (error) {
      const parts = error instanceof AggregateError ? error.errors.map((item) => item?.message) : [error?.message];
      const sealedError = new Error(scrub(parts.join(' | '), context?.suite?.root));
      sealedError.stack = `Error: ${sealedError.message}`;
      throw sealedError;
    } finally {
      liveSecrets = null;
    }
  };
}

// ---- fixed answers ----

// src/protocol/http-auth.js:153-158
const CRED = { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' };
const ORIGIN = { error: 'Forbidden: browser origin not allowed.', code: 'ORIGIN_NOT_ALLOWED' };
// src/interaction.js:17-19
const interactionRefusal = (reason) => ({ schema_version: 1, stage: 'refused', reason, terminal: true, bytes_written: 0 });
// src/protocol/clear-strand.js:215-248 (blind refusal: no identity, nothing cleared)
const clearRefusal = (reason) => ({ schema: 'telepty.clear-strand-result/v1', stage: 'refused', reason, session_id: nosuch,
  session_epoch: null, owner_generation: null, cleared_inject_id: null, cleared_strand_reason: null, cleared_strand_at: null,
  basis: null, child_evidence: 'unobservable', bridge_strand: 'not_observable_by_daemon', persisted: false,
  persist_reason: 'not_attempted', pending_bootstrap_ops: 0, body_custody: 0 });
// src/protocol/client-profiles.js:299-310,417-421
const PROFILE_TEXT = {
  CREDENTIAL_AMBIGUOUS: 'A client-profile request must carry exactly one credential carrier.',
  PROFILE_CREDENTIAL_INVALID: 'Unknown, stale or revoked client-profile credential.',
  PROFILE_ACTION_DENIED: 'This action is outside the client-profile scope.',
  PROFILE_NAMESPACE_DENIED: 'The session is outside this profile\'s namespace.',
  PROFILE_TARGET_DENIED: 'The target is not granted to this profile.',
  PROFILE_SENDER_DENIED: 'The sender is not this profile\'s live, credentialed inbox.',
  PROFILE_READ_DENIED: 'The audit query is outside this profile\'s scope.',
};
const profileRefusal = (code) => ({ error: PROFILE_TEXT[code], code });
// src/protocol/http-auth.js:217-221; status per src/principal/http.js:99 and src/principal/proof.js:93-119
const principalRefusal = (code) => ({ status: code === 'PRINCIPAL_PROOF_INVALID' ? 401 : code === 'PRINCIPAL_REPLAY' ? 409 : 403,
  body: { error: 'Principal request refused', code } });

// The three header-only guards behind the general middleware admit only the host token in the x-telepty-token
// HEADER. A query token, a JWT, or a JWT beside a wrong header passes the middleware and is refused here.
// daemon.js:796-805 (five interaction/ledger routes); src/daemon-shutdown.js:48-55; src/routes/session-actions.js:2149-2151.
const nonHeaderRefusal = {
  interaction: { status: 403, body: interactionRefusal('authority_required') },
  stop: { status: 401, body: { success: false, code: 'STOP_AUTH_REQUIRED' } },
  clear: { status: 401, body: clearRefusal('clear_auth_required') },
};
// An allowlisted Origin passes the middleware. Stop and clear-strand refuse ANY Origin (src/daemon-shutdown.js:52,
// src/protocol/clear-strand.js:162); the interaction guard does not look at Origin and admits (daemon.js:796-805).
const browserRefusal = {
  stop: { status: 403, body: { success: false, code: 'STOP_ORIGIN_REFUSED' } },
  clear: { status: 403, body: clearRefusal('clear_origin_refused') },
};

// One side-effect-free request per protected W1 row, with the exact answer the route handler gives once
// admitted on an empty daemon. `strict` is the code src/principal/http.js:20-62,146-160 answers before any route
// when no valid proof is presented. An exact body carrying a run-specific value has a constant `project`.
function protectedRoutes(home) {
  const exportsRoot = path.join(home, '.config', 'aigentry-telepty', 'exports');
  const notFound = { error: 'Session not found', requested: nosuch };
  const coded = { success: false, code: 'SESSION_NOT_FOUND', error: 'Session not found', requested: nosuch };
  const forward = { status: 400, body: { success: false, code: 'FORWARD_INVALID_REQUEST' } };
  const ACTION = 'PRINCIPAL_ACTION_DENIED', PROOF = 'PRINCIPAL_PROOF_INVALID', EPOCH = 'PRINCIPAL_SESSION_IDENTITY_UNAVAILABLE';
  return [
    // daemon.js:806-811
    { row: 'I1-HTTP-1', method: 'GET', path: `/api/sessions/${nosuch}/interaction`, guard: 'interaction', strict: ACTION,
      expect: { status: 404, body: interactionRefusal('wrong_owner') } },
    // daemon.js:818-826; healthy only after the asynchronous restore (src/mailbox/delivery-runtime.js:444-470),
    // which every sweeping case waits for first (ledgerReady). The unhealthy answer is CT-W1-011.
    { row: 'I1-HTTP-2', method: 'GET', path: '/api/ledger/status', guard: 'interaction', strict: ACTION,
      expect: { status: 200, check: ledgerHealthy, project: ledgerProjection } },
    // daemon.js:827-833 (the body names the fixture home; captured as a constant after the exact match)
    { row: 'I1-HTTP-3', method: 'POST', path: '/api/ledger/export', body: {}, guard: 'interaction', strict: ACTION,
      expect: { status: 400, body: { success: false, code: 'EXPORT_PATH_REFUSED',
        error: `out must name a file under ${exportsRoot}`, exports_root: exportsRoot },
      project: () => ({ success: false, code: 'EXPORT_PATH_REFUSED', error: 'out must name a file under <home>/.config/aigentry-telepty/exports',
        exports_root: '<home>/.config/aigentry-telepty/exports' }) } },
    // daemon.js:839-843; src/interaction.js:158-163 (healthy ledger; the unhealthy answer is CT-W1-011)
    { row: 'I1-HTTP-4', method: 'GET', path: `/api/sessions/${nosuch}/interaction/receipts/w1-action`, guard: 'interaction', strict: ACTION,
      expect: { status: 404, body: interactionRefusal('wrong_owner') } },
    // daemon.js:844-845
    { row: 'I1-HTTP-5', method: 'POST', path: `/api/sessions/${nosuch}/interaction`, body: {}, guard: 'interaction', strict: ACTION,
      expect: { status: 409, body: interactionRefusal('wrong_owner') } },
    // daemon.js:1703-1707; src/mailbox/delivery-runtime.js:916-933
    { row: 'I1-HTTP-6', method: 'GET', path: `/api/sessions/${nosuch}/state`, strict: ACTION, expect: { status: 404, body: coded } },
    // src/diagnostics/session.js:74-76
    { row: 'I1-HTTP-7', method: 'GET', path: `/api/sessions/${nosuch}/diagnostics`, strict: PROOF,
      expect: { status: 409, body: { error: 'Exact machine_id required', code: 'MACHINE_MISMATCH' } } },
    // src/daemon-shutdown.js:48-66: every credential check passes, then a foreign pid/instance is refused. A daemon
    // child is never container PID 1 and the tag's instance id is 24 characters (src/daemon-shutdown.js:32-34).
    { row: 'I1-HTTP-9', method: 'POST', path: '/api/daemon/stop', body: { pid: 1, instance_id: 'w1compatinstance00' },
      guard: 'stop', strict: PROOF, expect: { status: 409, body: { success: false, code: 'STOP_INSTANCE_MISMATCH' } } },
    // daemon.js:1808-1818; cross-machine.js:96-101,436-459
    { row: 'I1-HTTP-10', method: 'GET', path: '/api/peers', strict: ACTION, expect: { status: 200, body: { active: [], known: {} } } },
    // daemon.js:2043-2049, 2082-2088
    { row: 'I1-HTTP-12', method: 'GET', path: `/api/pendingReports/${nosuch}`, strict: ACTION,
      expect: { status: 404, body: { error: 'No pending report', requested: nosuch } } },
    { row: 'I1-HTTP-13', method: 'DELETE', path: `/api/pendingReports/${nosuch}`, strict: ACTION,
      expect: { status: 404, body: { error: 'No pending report', requested: nosuch } } },
    // src/routes/session-screen.js:4-8
    { row: 'I1-HTTP-14', method: 'GET', path: `/api/sessions/${nosuch}/screen`, strict: PROOF, expect: { status: 404, body: notFound } },
    // src/routes/spawn.js:42-60 (no session_id, so no strict creation action either: src/principal/http.js:30-35)
    { row: 'I1-HTTP-15', method: 'POST', path: '/api/sessions/spawn', body: {}, strict: ACTION,
      expect: { status: 400, body: { error: 'Invalid session_id.', code: 'INVALID_SESSION_ID' } } },
    // src/peer-forwarding.js:16,128-134,172-236
    { row: 'I1-HTTP-16', method: 'GET', path: '/api/peers/forward-receipts/short', strict: ACTION, expect: forward },
    { row: 'I1-HTTP-17', method: 'POST', path: `/api/peers/w1-peer/sessions/${nosuch}/inject`, body: {}, strict: ACTION, expect: forward },
    { row: 'I1-HTTP-18', method: 'POST', path: `/api/forwarded/sessions/${nosuch}/inject`, body: {}, strict: EPOCH, expect: forward },
    // src/routes/mailbox.js:5-75
    { row: 'I1-HTTP-19', method: 'GET', path: `/api/sessions/${nosuch}/mailbox`, strict: PROOF,
      expect: { status: 404, body: { error: 'Session not found' } } },
    { row: 'I1-HTTP-20', method: 'POST', path: `/api/sessions/${nosuch}/mailbox/ack`, body: {}, strict: EPOCH,
      expect: { status: 404, body: { error: 'Session not found' } } },
    { row: 'I1-HTTP-21', method: 'POST', path: `/api/sessions/${nosuch}/lease`, body: {}, strict: EPOCH,
      expect: { status: 404, body: { error: 'Mailbox session not found.' } } },
    { row: 'I1-HTTP-22', method: 'DELETE', path: `/api/sessions/${nosuch}/mailbox`, strict: ACTION,
      expect: { status: 404, body: { error: 'Session not found' } } },
    { row: 'I1-HTTP-23', method: 'DELETE', path: `/api/sessions/${nosuch}/mailbox/dead-letter`, strict: ACTION,
      expect: { status: 404, body: { error: 'Session not found' } } },
    // src/readiness.js:108-112
    { row: 'I1-HTTP-24', method: 'GET', path: `/api/sessions/${nosuch}/handshake?timeout_ms=x`, strict: PROOF,
      expect: { status: 400, body: { ready: false, status: 'invalid_request', reason: 'timeout_ms_must_be_0_to_30000' } } },
    // src/audit/query-reader.js:9-21,88-92 (a repeated key is an array, not a scalar). In strict mode the repeated key
    // also fails target validation (src/principal/proof.js:52-62); /api/injects has no strict action anyway.
    { row: 'I1-HTTP-25', method: 'GET', path: '/api/injects?to=a&to=b', strict: ACTION, profile: 'PROFILE_READ_DENIED',
      expect: { status: 400, body: { ok: false, code: 'AUDIT_QUERY_INVALID_FILTER', status: 400,
        error: 'Inject audit query unavailable; no empty result was substituted.', reason: 'scalar_filters_required' } } },
    // src/routes/session-inspection.js:237-240 (no sessions registered)
    { row: 'I1-HTTP-28', method: 'POST', path: '/api/sessions/submit-all', body: {}, strict: ACTION,
      expect: { status: 200, body: { success: true, results: { successful: [], failed: [] } } } },
    // src/routes/session-records.js:25-33,122-124 (no session_id: no strict creation action, src/principal/http.js:30-35)
    { row: 'I1-HTTP-29', method: 'POST', path: '/api/sessions/register', body: {}, strict: ACTION, profile: 'PROFILE_NAMESPACE_DENIED',
      expect: { status: 400, body: { error: 'session_id is required' } } },
    // src/routes/session-records.js:452-456
    { row: 'I1-HTTP-30', method: 'PATCH', path: `/api/sessions/${nosuch}`, body: {}, strict: EPOCH, expect: { status: 404, body: notFound } },
    // src/routes/session-actions.js:968-972
    { row: 'I1-HTTP-31', method: 'POST', path: `/api/sessions/${nosuch}/state`, body: {}, strict: EPOCH, expect: { status: 404, body: coded } },
    // src/routes/session-actions.js:988-992
    { row: 'I1-HTTP-32', method: 'POST', path: `/api/sessions/${nosuch}/submit`, body: {}, strict: EPOCH, expect: { status: 404, body: notFound } },
    // src/routes/session-actions.js:1869-1915; src/protocol/bound-inject.js:108-131
    { row: 'I1-HTTP-34', method: 'POST', path: `/api/sessions/${nosuch}/inject-bound-v1`, body: {}, strict: ACTION,
      expect: { status: 404, body: { schema: 'telepty.bound-inject-result/v1', stage: 'refused', reason: 'session_not_found',
        session_id: nosuch, session_epoch: null, owner_generation: null, inject_id: null, body_stage: 'not_sent',
        submit_stage: 'not_sent', bytes_written: 0, consumption: 'unknown' } } },
    // src/routes/session-actions.js:2131-2155; src/protocol/clear-strand.js:176-179
    { row: 'I1-HTTP-35', method: 'POST', path: `/api/sessions/${nosuch}/clear-strand-v1`, body: {}, guard: 'clear', strict: ACTION,
      expect: { status: 400, body: clearRefusal('request_keys') } },
    // src/routes/session-actions.js:2357-2362; src/routes/session-records.js:105-112
    { row: 'I1-HTTP-36', method: 'POST', path: `/api/sessions/${nosuch}/kill`, body: {}, strict: EPOCH, expect: { status: 404, body: notFound } },
    // src/routes/session-actions.js:2499-2510
    { row: 'I1-HTTP-38', method: 'POST', path: '/api/bus/publish', body: { type: 'session_state_report', session_id: nosuch },
      strict: ACTION, expect: { status: 404, body: coded } },
    // src/routes/external-approval.js:4-7
    { row: 'I1-HTTP-40', method: 'POST', path: `/api/sessions/${nosuch}/approval-challenge`, body: {}, strict: ACTION,
      expect: { status: 404, body: { code: 'SESSION_NOT_FOUND', error: 'Exact live session not found.' } } },
    // src/routes/shared-reference.js:7-12; src/shared-reference-transfer.js:12-24
    { row: 'I1-HTTP-41', method: 'POST', path: '/api/shared', body: {}, strict: ACTION,
      expect: { status: 400, body: { success: false, code: 'SHARED_REF_INVALID' } } },
    // src/routes/fanout.js:67-69,147-149
    { row: 'I1-HTTP-42', method: 'POST', path: '/api/sessions/multicast/inject', body: {}, strict: ACTION,
      expect: { status: 400, body: { success: false, code: 'INVALID_REQUEST', error: 'prompt is required' } } },
    { row: 'I1-HTTP-43', method: 'POST', path: '/api/sessions/broadcast/inject', body: {}, strict: ACTION,
      expect: { status: 400, body: { success: false, code: 'INVALID_REQUEST', error: 'prompt is required' } } },
    // src/routes/coordination.js:27-29,66-83,86-96,120-123
    { row: 'I1-HTTP-44', method: 'POST', path: '/api/handoff', body: {}, strict: ACTION,
      expect: { status: 400, body: { error: 'synthesis is required' } } },
    { row: 'I1-HTTP-45', method: 'GET', path: '/api/handoff', strict: ACTION, expect: { status: 200, body: [] } },
    { row: 'I1-HTTP-46', method: 'GET', path: '/api/handoff/w1-nosuch', strict: ACTION,
      expect: { status: 404, body: { error: 'Handoff not found' } } },
    { row: 'I1-HTTP-47', method: 'POST', path: '/api/handoff/w1-nosuch/claim', body: {}, strict: ACTION,
      expect: { status: 404, body: { error: 'Handoff not found' } } },
    { row: 'I1-HTTP-48', method: 'PATCH', path: '/api/handoff/w1-nosuch', body: {}, strict: ACTION,
      expect: { status: 404, body: { error: 'Handoff not found' } } },
    // src/routes/coordination.js:7-14,166-170,204-236
    { row: 'I1-HTTP-49', method: 'POST', path: '/api/threads', body: {}, strict: ACTION, expect: { status: 400, body: { error: 'topic is required' } } },
    { row: 'I1-HTTP-50', method: 'GET', path: '/api/threads', strict: ACTION, expect: { status: 200, body: [] } },
    { row: 'I1-HTTP-51', method: 'GET', path: '/api/threads/w1-nosuch', strict: ACTION,
      expect: { status: 404, body: { error: 'Thread not found' } } },
    { row: 'I1-HTTP-52', method: 'PATCH', path: '/api/threads/w1-nosuch', body: {}, strict: ACTION,
      expect: { status: 404, body: { error: 'Thread not found' } } },
  ];
}

// daemon.js:818-826 with src/session-store/ledger-client.js:42-48,500-506 (client) and ledger-owner.js:1088-1093
// (owner). The owner read is caught to null by the daemon (daemon.js:822-825); a healthy answer requires it present.
const LEDGER_KEYS = ['client', 'healthy', 'owner', 'schema_version', 'txn', 'unavailable_reason'];
const LEDGER_CLIENT_KEYS = ['accounting', 'counts', 'detail', 'dir', 'epoch', 'healthy', 'inflight', 'last_indeterminate', 'legacyPath',
  'lock', 'read_model', 'reason', 'recovery', 'resident', 'resolved_count', 'respawns', 'store', 'unresolved', 'unresolved_count'];
const LEDGER_OWNER_REQUIRED = ['counts', 'epoch', 'live_sids', 'seq_committed', 'seq_next', 'store'];
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
function ledgerHealthy(body) {
  assert.deepEqual(Object.keys(body).sort(), LEDGER_KEYS, 'ledger status keys');
  assert.equal(body.schema_version, 1, 'ledger schema_version');
  assert.equal(body.healthy, true, 'ledger healthy');
  assert.equal(body.unavailable_reason, null, 'ledger unavailable_reason');
  assert.equal(body.txn, null, 'ledger txn');
  assert(plain(body.client), 'ledger client is an object');
  assert.deepEqual(Object.keys(body.client).sort(), LEDGER_CLIENT_KEYS, 'ledger client keys');
  assert.equal(body.client.store, 'available', 'ledger client store');
  assert.equal(body.client.healthy, true, 'ledger client healthy');
  assert(plain(body.client.lock) && body.client.lock.held === true, 'ledger client holds the lock');
  assert(plain(body.owner), 'ledger owner status is present');
  for (const key of LEDGER_OWNER_REQUIRED) assert(Object.hasOwn(body.owner, key), `ledger owner has ${key}`);
  assert.equal(typeof body.owner.store, 'string', 'ledger owner store');
  assert(Number.isSafeInteger(body.owner.live_sids) && Number.isSafeInteger(body.owner.seq_committed), 'ledger owner counters');
}
function ledgerProjection(body) {
  return { keys: LEDGER_KEYS, schema_version: 1, healthy: true, unavailable_reason: null, txn: null,
    client: { keys: LEDGER_CLIENT_KEYS, store: 'available', healthy: true, lock_held: true },
    owner: { required: LEDGER_OWNER_REQUIRED, store: body.owner.store === 'available' ? 'available' : 'string' } };
}

// ---- transport helpers (candidates for isolation.mjs, see WAVE-W1.md) ----

const redact = (route) => route.split('?')[0]; // query values can hold credentials; never put them in a message

// Raw HTTP so the case controls every header (Origin, Authorization, repeated headers, HEAD, OPTIONS, raw bodies).
function send(port, method, route, { headers = {}, body, raw, contentType = 'application/json' } = {}) {
  assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${redact(route)}`);
  const payload = raw ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)));
  return new Promise((resolve, reject) => {
    const fail = (reason) => reject(new Error(`HTTP ${method} ${redact(route)} ${reason}`));
    const request = http.request({ host: loopback, port, method, path: route, agent: false,
      headers: { ...(payload ? { 'content-type': contentType, 'content-length': String(payload.length) } : {}), ...headers } },
    (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', () => fail('response failed'));
      response.on('aborted', () => fail('response aborted'));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }));
    });
    request.setTimeout(12000, () => request.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    request.on('error', (error) => fail(`failed (${/^[A-Z_]{2,32}$/.test(error.code ?? '') ? error.code : 'error'})`));
    request.end(payload ?? undefined);
  });
}

// `verify` re-establishes daemon identity (pid start time, listener owner, meta pid/port/instance) before every call,
// as isolation.mjs request() does.
function client(port, verify) {
  return async (method, route, options) => { await verify(); return send(port, method, route, options); };
}

// R3: one keep-alive connection, two requests. Returns both parsed responses (Content-Length framed), or what arrived
// before the server closed the socket. Bounded by an 8 s deadline; the socket is always destroyed.
async function exchange(port, verify, first, second) {
  await verify();
  return new Promise((resolve) => {
    const socket = net.connect({ host: loopback, port });
    const responses = [];
    let buffer = Buffer.alloc(0);
    let settledExchange = false;
    let closedEarly = false;
    const deadline = setTimeout(() => finish('timeout'), 8000);
    function finish(reason) {
      if (settledExchange) return;
      settledExchange = true;
      clearTimeout(deadline);
      socket.destroy();
      resolve({ responses, closedEarly, reason });
    }
    function parseOne() {
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) return false;
      const [statusLine, ...lines] = buffer.subarray(0, end).toString('latin1').split('\r\n');
      const headers = {};
      for (const line of lines) {
        const colon = line.indexOf(':');
        const name = line.slice(0, colon).trim().toLowerCase();
        headers[name] = name in headers ? `${headers[name]}, ${line.slice(colon + 1).trim()}` : line.slice(colon + 1).trim();
      }
      const length = Number(headers['content-length']);
      if (!Number.isSafeInteger(length)) { finish('unframed'); return false; }
      if (buffer.length < end + 4 + length) return false;
      responses.push({ status: Number(statusLine.split(' ')[1]), headers, bytes: buffer.subarray(end + 4, end + 4 + length) });
      buffer = buffer.subarray(end + 4 + length);
      return true;
    }
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (!settledExchange && parseOne()) {
        if (responses.length === 1) socket.write(second);
        if (responses.length === 2) finish('complete');
      }
    });
    socket.on('error', () => finish('socket-error'));
    socket.on('close', () => { if (responses.length < 2) closedEarly = true; finish('closed'); });
    socket.write(first);
  });
}
function rawRequest(port, method, route, headers, payload, contentType = 'application/json', connection = 'keep-alive') {
  const lines = [`${method} ${route} HTTP/1.1`, `Host: ${loopback}:${port}`, `Connection: ${connection}`];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  if (payload) lines.push(`Content-Type: ${contentType}`, `Content-Length: ${payload.length}`);
  return Buffer.concat([Buffer.from(lines.join('\r\n') + '\r\n\r\n', 'latin1'), payload ?? Buffer.alloc(0)]);
}

// Settles exactly once on open, a refused HTTP answer, a socket error, a broken response or a 6 s deadline, and
// always releases the socket and the pending request. Used where only the upgrade outcome matters.
async function wsProbe(suite, port, verify, route, headers = {}) {
  await verify();
  assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${redact(route)}`);
  const WebSocket = suite.dependency('ws');
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${loopback}:${port}${route}`, { headers, handshakeTimeout: 5000, followRedirects: false });
    let settledProbe = false;
    let pending = null;
    const deadline = setTimeout(() => finish({ kind: 'timeout' }), 6000);
    function finish(value) {
      if (settledProbe) return;
      settledProbe = true;
      clearTimeout(deadline);
      pending?.destroy();
      try { socket.terminate(); } catch { /* already closed */ }
      resolve(value);
    }
    socket.on('error', (error) => finish({ kind: 'error', code: error.code ?? null }));
    socket.once('open', () => finish({ kind: 'open' }));
    socket.once('unexpected-response', (request, response) => {
      pending = request;
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', () => finish({ kind: 'broken-response' }));
      response.on('aborted', () => finish({ kind: 'broken-response' }));
      response.on('end', () => finish({ kind: 'refused', status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }));
    });
  });
}

// R1: an upgraded socket whose application outcome matters. Opens, waits (bounded) for the first frame or a close,
// and exposes close() that waits (bounded) for the close event. Frames stay in memory only.
async function wsSession(suite, port, verify, route, headers) {
  await verify();
  const WebSocket = suite.dependency('ws');
  const socket = new WebSocket(`ws://${loopback}:${port}${route}`, { headers, handshakeTimeout: 5000, followRedirects: false });
  const frames = [];
  let closed = null;
  let failed = null;
  let upgraded = false;
  socket.on('message', (data, binary) => frames.push(binary ? null : text(Buffer.from(data))));
  socket.on('close', (code, reason) => { closed = { code, reason: text(Buffer.from(reason)) }; });
  socket.on('error', (error) => { failed = error.code ?? 'error'; });
  socket.once('upgrade', () => { upgraded = true; });
  socket.once('unexpected-response', (request, response) => { failed = `http-${response.statusCode}`; request.destroy(); });
  // Review 3 major 1: no handle exists yet, so a silent upgraded socket is terminated here before the error leaves.
  try {
    await until(() => frames.length > 0 || closed || failed, 'owner socket first frame or close', 6000);
  } catch (error) {
    try { socket.terminate(); } catch { /* already closed */ }
    throw error;
  }
  return {
    upgraded: () => upgraded, frames, closedWith: () => closed, failed: () => failed,
    waitClose: () => until(() => closed, 'owner socket close', 6000),
    async close() {
      if (!closed) {
        try { socket.close(1000); } catch { /* already closing */ }
        try { await until(() => closed, 'owner socket close', 6000); } catch { socket.terminate(); await until(() => closed, 'owner socket teardown', 3000); }
      }
    },
  };
}

function parse(result) { try { return JSON.parse(text(result.bytes)); } catch { return undefined; } }
function describe(result) {
  const body = parse(result);
  const code = body && typeof body.code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(body.code) ? ` code ${body.code}` : '';
  return `status ${result.status}${code}`;
}
const envelope = (result) => ({ status: Number.isSafeInteger(result.status) ? result.status : 0,
  bytes: Buffer.from(JSON.stringify({ outcome: 'unexpected', status: Number.isSafeInteger(result.status) ? result.status : null,
    json: parse(result) !== undefined, json_content_type: result.headers?.['content-type'] === 'application/json; charset=utf-8' })) });

// Validate, then capture (R2). `expectation` is { status, body } (exact; captured raw unless it has `project`) or
// { status, check, project } (validated, captured as the allow-list projection).
// Review 3 minor 2: the first failure is never replaced. A failing evidence write after an assertion failure, or a
// failing cleanup after an action failure, is kept beside it.
function rethrowAfter(error, write) {
  try { write(); } catch (writeError) {
    throw new AggregateError([error, writeError], `${error?.message} | evidence write failed (${writeError?.code ?? 'error'})`);
  }
  throw error;
}
async function withCleanup(action, cleanup) {
  let failure = null;
  try { await action(); } catch (error) { failure = error; }
  try { await cleanup(); } catch (cleanupError) {
    if (failure) throw new AggregateError([failure, cleanupError], `${failure?.message} | cleanup failed: ${cleanupError?.message}`);
    throw cleanupError;
  }
  if (failure) throw failure;
}

function record(capture, label, result, expectation) {
  let body;
  try {
    assert.equal(result.status, expectation.status, `${label}: expected ${expectation.status}, got ${describe(result)}`);
    assert.equal(result.headers['content-type'], 'application/json; charset=utf-8', `${label}: content-type`);
    body = parse(result);
    assert(body !== undefined, `${label}: body is not JSON`);
    if (expectation.check) expectation.check(body);
    else assert.deepEqual(body, expectation.body, `${label}: body differs from the tag answer (${describe(result)})`);
    assert(expectation.check ? typeof expectation.project === 'function' : true, `${label}: validated body has no projection`);
  } catch (error) {
    rethrowAfter(error, () => capture(`W1/${label}`, envelope(result), 'projected'));
  }
  if (expectation.project) capture(`W1/${label}`, { status: result.status, bytes: Buffer.from(JSON.stringify(expectation.project(body))) }, 'projected');
  else capture(`W1/${label}`, { status: result.status, bytes: result.bytes });
  return body;
}

// src/transport/websocket.js:918-933 — every refused upgrade is this exact, close-delimited response.
function wsRefused(capture, label, result, status, code, error) {
  const body = JSON.stringify({ error, code });
  try {
    assert.equal(result.kind, 'refused', `${label}: expected a refused upgrade, got ${result.kind}`);
    assert.equal(result.status, status, `${label}: status ${result.status}`);
    assert.equal(result.headers['x-telepty-refusal'], code, `${label}: refusal header`);
    assert.equal(result.headers['content-type'], 'application/json', `${label}: content-type`);
    assert.equal(result.headers.connection, 'close', `${label}: connection`);
    assert.equal(result.headers['content-length'], String(Buffer.byteLength(body)), `${label}: content-length`);
    assert(text(result.bytes) === body, `${label}: body differs from the tag refusal`);
  } catch (failure) {
    rethrowAfter(failure, () => capture(`W1/${label}`, { status: 0, bytes: Buffer.from(JSON.stringify({ outcome: 'unexpected',
      kind: ['open', 'refused', 'error', 'timeout', 'broken-response'].includes(result.kind) ? result.kind : 'other', status: result.status ?? null })) }, 'projected'));
  }
  capture(`W1/${label}`, { status: result.status, bytes: result.bytes });
}
function wsOpened(capture, label, result) {
  capture(`W1/${label}`, { status: result.kind === 'open' ? 101 : 0,
    bytes: Buffer.from(JSON.stringify({ outcome: ['open', 'refused', 'error', 'timeout', 'broken-response'].includes(result.kind) ? result.kind : 'other' })) }, 'projected');
  assert.equal(result.kind, 'open', `${label}: expected open, got ${result.kind}`);
}

// Express default error page (finalhandler 2.1.1, index.js:35-50,157-171,240-273). The <pre> holds err.stack; its first
// line (with the HTML escapes of escape-html undone) is the normalised marker; the frames after it are runtime paths.
function firstStackLine(body) {
  const start = body.indexOf('<pre>');
  if (start === -1) return null;
  const rest = body.slice(start + 5);
  const stop = Math.min(...['<br>', '</pre>'].map((token) => { const at = rest.indexOf(token); return at === -1 ? Infinity : at; }));
  if (!Number.isFinite(stop)) return null;
  return rest.slice(0, stop).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
// `marker` is the exact first stack line, or { prefix } when the message text is runtime-specific (V8 JSON errors).
function htmlError(capture, label, result, status, marker, { keepAlive = false } = {}) {
  const body = text(result.bytes);
  const line = firstStackLine(body);
  const markerOk = typeof marker === 'string' ? line === marker : typeof line === 'string' && line.startsWith(marker.prefix);
  const observed = { status: result.status, content_type: result.headers['content-type'] === 'text/html; charset=utf-8',
    csp: result.headers['content-security-policy'] === "default-src 'none'", nosniff: result.headers['x-content-type-options'] === 'nosniff',
    allow_origin: result.headers['access-control-allow-origin'] === '*', powered_by_absent: result.headers['x-powered-by'] === undefined,
    content_length: result.headers['content-length'] === String(result.bytes.length),
    envelope: body.startsWith('<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>')
      && body.endsWith('</pre>\n</body>\n</html>\n'),
    marker: markerOk, ...(keepAlive ? { connection_keep_alive: result.headers.connection === 'keep-alive' } : {}) };
  const expected = { status, content_type: true, csp: true, nosniff: true, allow_origin: true, powered_by_absent: true,
    content_length: true, envelope: true, marker: true, ...(keepAlive ? { connection_keep_alive: true } : {}) };
  capture(`W1/${label}`, { status: Number.isSafeInteger(result.status) ? result.status : 0, bytes: Buffer.from(JSON.stringify({ ...observed,
    marker: markerOk ? (typeof marker === 'string' ? marker : `${marker.prefix}<runtime message>`) : false })) }, 'projected');
  assert.deepEqual(observed, expected, `${label}: error page (status ${result.status})`);
}

function withQuery(route, pair) { return route + (route.includes('?') ? '&' : '?') + pair; }

async function using(suite, options, action) {
  const daemon = await fixture(suite, options);
  remember(daemon.token);
  await withCleanup(() => action(daemon), () => daemon.close());
}

// Run one carrier across every protected route. `outcome(route)` returns the expectation.
async function sweep(call, capture, label, routes, carrier, outcome) {
  for (const route of routes) {
    const target = carrier.query ? withQuery(route.path, carrier.query) : route.path;
    const result = await call(route.method, target, { headers: carrier.headers ?? {}, body: route.body });
    record(capture, `${label}/${route.row}`, result, outcome(route));
  }
}

const admitted = (route) => route.expect;
const nonHeader = (route) => nonHeaderRefusal[route.guard] ?? route.expect;
const browser = (route) => browserRefusal[route.guard] ?? route.expect;
const credential = () => ({ status: 401, body: CRED });
const origin = () => ({ status: 403, body: ORIGIN });

// M1: the tracked ledger restores asynchronously after listen (src/mailbox/delivery-runtime.js:430-470); a sweep that
// reaches the receipts or status route waits, bounded, until the daemon reports a healthy store with an owner.
async function ledgerReady(call, token) {
  await until(async () => {
    const result = await call('GET', '/api/ledger/status', { headers: { 'x-telepty-token': token } });
    const body = result.status === 200 ? parse(result) : undefined;
    return body?.healthy === true && body.unavailable_reason === null && body.client?.store === 'available' && plain(body.owner);
  }, 'tracked ledger to report healthy with an owner', 20000);
}

// HS256 exactly as src/protocol/http-auth.js:6-20 verifies it.
function jwt(key, claims) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return remember(`${head}.${payload}.${createHmac('sha256', key).update(`${head}.${payload}`).digest('base64url')}`);
}

// The client-profile registry file, as CT-FIX-07 writes it (src/protocol/client-profiles.js).
function profileToken() { return remember('tpc1.1.' + randomBytes(32).toString('base64url')); }
function writeProfiles(state, token, targets) {
  const file = path.join(state, 'profiles.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 'telepty.client-profiles/v1', profiles: [{
    profile: 'w1', inbox_prefix: 'w1', targets, generation: 1,
    token_verifier: 'sha256:' + hex(token), not_before: '2020-01-01T00:00:00Z',
  }] }), { mode: 0o600 });
  return file;
}

// R4: a new registration (src/routes/session-records.js:348-389,443-446; credential and nonce formats from
// src/session-store/session-credentials.js:27-28,59-62 and src/audit/provenance.js:32-34). Every key, every fixed value,
// the bearer's format and its binding to the epoch are asserted; the projection records only fixed values and shapes.
const EPOCH_RE = /^[A-Za-z0-9_-]{22}$/;
const BEARER_RE = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{24}$/;
function registration({ id, type, command, cwd, owner = null, lease = false }) {
  const keys = ['command', 'credential_generation', 'cwd', 'provenance_capable', 'session_epoch', 'session_id', 'session_nonce',
    'session_token', 'type', ...(owner ? ['owningPrincipal'] : []), ...(lease ? ['lease_expires_at'] : [])].sort();
  return {
    status: 201,
    check: (body) => {
      remember(body.session_token); remember(body.session_nonce); remember(body.session_epoch);
      assert.deepEqual(Object.keys(body).sort(), keys, `${id}: registration keys`);
      assert.equal(body.session_id, id, `${id}: registration session_id`);
      assert.equal(body.type, type, `${id}: registration type`);
      assert.equal(body.command, command, `${id}: registration command`);
      assert(body.cwd === cwd, `${id}: registration cwd is the fixture work directory`);
      assert.equal(body.credential_generation, 1, `${id}: registration credential_generation`);
      assert.equal(body.provenance_capable, false, `${id}: registration provenance_capable`);
      assert(EPOCH_RE.test(body.session_epoch ?? ''), `${id}: registration epoch shape`);
      assert(BEARER_RE.test(body.session_token ?? '') && body.session_token.startsWith(`${body.session_epoch}.`), `${id}: bearer shape and epoch binding`);
      assert(NONCE_RE.test(body.session_nonce ?? ''), `${id}: nonce shape`);
      if (owner) assert.deepEqual(body.owningPrincipal, owner, `${id}: owningPrincipal`);
      if (lease) assert(Number.isSafeInteger(body.lease_expires_at), `${id}: lease_expires_at`);
    },
    project: () => ({ keys, session_id: id, type, command, cwd: '<fixture work>', credential_generation: 1, provenance_capable: false,
      session_epoch: '<22 base64url>', session_token: '<epoch>.<43 base64url>', session_nonce: '<24 base64url>',
      ...(owner ? { owningPrincipal: owner } : {}), ...(lease ? { lease_expires_at: '<integer>' } : {}) }),
  };
}

// R4: the record read back through GET /api/sessions/:id (src/routes/session-inspection.js:15-42,217-234) proves the
// stored type, owner, epoch binding, command, cwd, backend and policy of what was just created.
function readBack({ id, epoch, type, command, cwd, backend, owner = null, policy = null }) {
  return {
    status: 200,
    check: (row) => {
      assert.equal(row.id, id, `${id}: read-back id`);
      assert(row.session_epoch === epoch, `${id}: read-back epoch equals the issued epoch`);
      assert.equal(row.type, type, `${id}: read-back stored type`);
      assert.equal(row.command, command, `${id}: read-back command`);
      assert(row.cwd === cwd, `${id}: read-back cwd`);
      assert.equal(row.backend, backend, `${id}: read-back backend`);
      assert(row.locator?.machine_id === machineId && row.locator?.session_id === id && row.locator?.project_id === path.basename(cwd),
        `${id}: read-back locator`);
      assert.equal(row.alias, null, `${id}: read-back alias`);
      if (owner) assert.deepEqual(row.owningPrincipal, owner, `${id}: read-back owningPrincipal`);
      else assert(!Object.hasOwn(row, 'owningPrincipal'), `${id}: read-back has no owner`);
      if (policy) assert.deepEqual(row.input_policy, policy, `${id}: read-back external-signer policy`);
      else assert(!Object.hasOwn(row, 'input_policy'), `${id}: read-back has no external policy`);
    },
    project: () => ({ id, session_epoch: '<issued epoch>', type, command, cwd: '<fixture work>', backend,
      locator: { machine_id: machineId, session_id: id, project_id: '<fixture work basename>' }, alias: null,
      owningPrincipal: owner, input_policy: policy }),
  };
}

// ---- principal (strict / supervision) helpers: src/principal/{proof,encoding,http}.js ----

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function principalKey(id) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { id, privateKey, pem: publicKey.export({ type: 'spki', format: 'pem' }) };
}

function writeTrust(state, key, grants) {
  const file = path.join(state, 'principals.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 'telepty.principals/v1', keys: [{
    key_id: key.id, principal_id: key.id, public_key_spki: key.pem, authority: 'operator', grants,
  }] }), { mode: 0o600 });
  return file;
}

// src/principal/proof.js:63-90 (document, canonical JSON, domain-separated Ed25519 signature)
function assertion(key, challenge, { method, target, body, action, sessionEpoch }) {
  const at = Math.floor(Date.now() / 1000);
  const document = { v: 1, key_id: key.id, principal_id: key.id, audience: machineId, challenge, method, target, action,
    transport: 'http', body_sha256: hex(body === undefined ? '' : canonical(body)),
    nonce: remember(randomBytes(24).toString('base64url')), issued_at: at, expires_at: at + 60,
    ...(sessionEpoch === undefined ? {} : { session_epoch: sessionEpoch }) };
  const encoded = canonical(document);
  const signature = edSign(null, Buffer.from('telepty.principal-assertion/v1\n' + encoded), key.privateKey);
  return remember(`v1.${Buffer.from(encoded).toString('base64url')}.${signature.toString('base64url')}`);
}

// src/protocol/http-app.js:19-22; src/principal/http.js:107-108. The challenge is validated, kept in memory and
// recorded only by shape.
const CHALLENGE_KEYS = ['audience', 'challenge', 'identity_source', 'max_lifetime_seconds', 'schema', 'transport'];
function challengeDocument(capture, label, result) {
  const body = record(capture, label, result, { status: 200,
    check: (doc) => {
      remember(doc.challenge);
      assert.deepEqual(Object.keys(doc).sort(), CHALLENGE_KEYS, `${label}: keys`);
      assert.equal(doc.schema, 'telepty.principal-challenge/v1', `${label}: schema`);
      assert.equal(doc.audience, machineId, `${label}: audience`);
      assert(/^[A-Za-z0-9_-]{43}$/.test(doc.challenge ?? ''), `${label}: challenge shape`);
      assert.equal(doc.max_lifetime_seconds, 60, `${label}: lifetime`);
      assert.equal(doc.transport, 'http', `${label}: transport`);
      assert.equal(doc.identity_source, 'configured-ed25519-key', `${label}: identity source`);
      assert.equal(result.headers['cache-control'], 'no-store', `${label}: cache-control`);
    },
    project: () => ({ keys: CHALLENGE_KEYS, schema: 'telepty.principal-challenge/v1', audience: machineId, challenge: '<43 base64url>',
      max_lifetime_seconds: 60, transport: 'http', identity_source: 'configured-ed25519-key', cache_control: 'no-store' }) });
  return body.challenge;
}

// ---- strict-mode daemon (reviews M5, R5) ----
// Strict mode refuses the host token on /api/meta (src/principal/http.js:24,146-183), so isolation.mjs fixture() cannot
// verify such a daemon. This launcher reuses fixture({offline:true}) for the container check (requireContainer), the
// private home/state/work/tmp and fresh credentials, then repeats every fixture check that applies to a daemon it owns:
// realpath and containment of the directories, the explicit child environment, full port validation, the state claim,
// the PID start tick, listener-socket ownership and a signed daemon.inspect meta read with instance continuity.

// /proc readers, copied from isolation.mjs:39-54 (not exported there).
function startTick(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}
function ownsListener(pid, port) {
  const address = '0100007F:' + port.toString(16).padStart(4, '0').toUpperCase();
  const listeners = fs.readFileSync('/proc/net/tcp', 'utf8').trim().split('\n').slice(1)
    .map((line) => line.trim().split(/\s+/)).filter((row) => row[1] === address && row[3] === '0A');
  if (listeners.length !== 1) return false;
  const fds = `/proc/${pid}/fd`;
  return fs.readdirSync(fds).some((fd) => {
    try { return fs.readlinkSync(path.join(fds, fd)) === `socket:[${listeners[0][9]}]`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  });
}

// Cancelable bounded wait, as isolation.mjs:72-76.
async function settled(done, timeoutMs) {
  const deadline = new AbortController();
  const timeout = sleep(timeoutMs, null, { signal: deadline.signal, ref: false }).catch(() => null);
  try { return await Promise.race([done, timeout]); } finally { deadline.abort(); }
}

const OUTPUT_LIMIT = 8 * 1024 * 1024; // isolation.mjs:64-70, applied to stdout and stderr each

// R5: `done` settles only on 'close' after a successful spawn, or on a spawn failure. A signal-delivery error on a
// running child is recorded and surfaced; it never counts as an exit.
async function stopOwned(owned) {
  owned.child.kill('SIGTERM');
  if (await settled(owned.done, 3000)) return;
  owned.child.kill('SIGKILL');
  if (await settled(owned.done, 5000)) return;
  for (const pipe of owned.child.stdio) pipe?.destroy();
  const signalErrors = owned.signalErrors.length ? ` (signal delivery failed: ${owned.signalErrors.join(', ')})` : '';
  throw new Error(`Strict daemon did not close within 5 seconds of SIGKILL${signalErrors}`);
}

const STRICT_ENV_KEYS = ['TELEPTY_BIND', 'TELEPTY_HOST', 'TELEPTY_MACHINE_ID', 'TELEPTY_NO_TAILNET_AUTO', 'TELEPTY_AUTH_TOKEN',
  'TELEPTY_CLIENT_RESTART', 'TELEPTY_SKIP_DAEMON_REPAIR', 'TELEPTY_PORT', 'TELEPTY_PRINCIPAL_MODE', 'TELEPTY_PRINCIPAL_TRUST_FILE'];

async function strictDaemon(suite, capture, grants, keyId) {
  const base = await fixture(suite, { offline: true });
  remember(base.token);
  let owned = null;
  // Review 3 major 2: a child that survives bounded TERM/KILL is released (unref) so it cannot keep the runner alive; the
  // stop failure is propagated, and a fixture-close failure is kept beside it.
  const close = async () => {
    const errors = [];
    if (owned) {
      try { await stopOwned(owned); } catch (error) { try { owned.child.unref(); } catch { /* already released */ } errors.push(error); }
    }
    try { await base.close(); } catch (error) { errors.push(error); }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, errors.map((error) => error?.message).join(' | '));
  };
  try {
    const key = principalKey(keyId);
    const tmp = path.join(base.root, 'tmp');
    const trust = writeTrust(base.state, key, grants);
    const env = {
      HOME: base.home, USERPROFILE: base.home, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CONFIG_HOME: base.home,
      XDG_STATE_HOME: base.home, XDG_DATA_HOME: base.home, XDG_CACHE_HOME: base.home, PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8', TZ: 'UTC', NODE_NO_WARNINGS: '1', TELEPTY_BIND: loopback, TELEPTY_HOST: loopback,
      TELEPTY_MACHINE_ID: machineId, TELEPTY_NO_TAILNET_AUTO: '1', TELEPTY_AUTH_TOKEN: base.token,
      TELEPTY_CLIENT_RESTART: 'off', TELEPTY_SKIP_DAEMON_REPAIR: '1', TELEPTY_PORT: '0',
      TELEPTY_PRINCIPAL_MODE: 'strict', TELEPTY_PRINCIPAL_TRUST_FILE: trust,
    };
    let port = null;
    // Review 3 minor 2: only the filesystem read is wrapped (its error carries a path); assertions keep their own label.
    const wrapFs = (read, what) => { try { return read(); } catch (error) { throw new Error(`Strict fixture ${what} unreadable (${error.code ?? 'error'})`); } };
    const real = (target, what) => wrapFs(() => fs.realpathSync(target), what);
    const checkHome = () => { // isolation.mjs:154-170
      for (const directory of [base.state, base.cwd, tmp]) assert(real(directory, 'directory') === directory, 'Strict fixture directory was redirected');
      assert(base.state === path.join(base.home, '.telepty'), 'Strict fixture state is not the home state directory');
      assert(base.state.startsWith(suite.root + '/'), 'Strict fixture state falls outside the suite directory');
      assert(base.home !== os.homedir(), 'Strict fixture home is the runner home');
      assert(real(trust, 'trust file') === trust, 'Strict trust file was redirected');
      assert(trust.startsWith(base.state + '/'), 'Strict trust file falls outside the fixture state');
      assert(env.HOME === base.home && env.USERPROFILE === base.home, 'Strict fixture home variables changed');
      assert(env.TMPDIR === tmp && env.TMP === tmp && env.TEMP === tmp, 'Strict fixture temp variables changed');
      assert(env.TELEPTY_BIND === loopback && env.TELEPTY_HOST === loopback, 'Strict fixture is not bound to loopback');
      assert(env.TELEPTY_NO_TAILNET_AUTO === '1', 'Strict fixture tailnet auto-discovery is not disabled');
      assert(env.TELEPTY_AUTH_TOKEN === base.token, 'Strict fixture credential changed');
      assert(env.TELEPTY_PORT === '0' && env.TELEPTY_PRINCIPAL_MODE === 'strict', 'Strict fixture port or mode changed');
      assert.deepEqual(Object.keys(env).filter((name) => /^(TELEPTY|AIGENTRY)_/.test(name)).sort(), [...STRICT_ENV_KEYS].sort(),
        'Strict fixture environment carries an unexpected TELEPTY_/AIGENTRY_ variable');
    };
    const checkPort = () => { // isolation.mjs:171-175
      checkHome();
      assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== defaultPort, 'Unsafe strict fixture port');
    };
    checkHome();
    assert(real(suite.daemon, 'daemon path') === suite.daemon, 'Daemon path was redirected');
    const child = spawn(process.execPath, [suite.daemon], { env, cwd: base.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    owned = { child, signalErrors: [], done: null };
    let spawned = false;
    let spawnError = null;
    let overflow = null;
    let stdout = Buffer.alloc(0);
    let stderrBytes = 0;
    owned.done = new Promise((resolve) => {
      child.once('spawn', () => { spawned = true; });
      child.on('error', (error) => {
        if (!spawned) { spawnError = error.code ?? 'error'; resolve({ spawnError }); }
        else owned.signalErrors.push(/^[A-Z_]{2,32}$/.test(error.code ?? '') ? error.code : 'error');
      });
      child.once('close', (rc, signal) => resolve({ rc, signal }));
    });
    const overflowed = (stream) => { overflow = stream; child.kill('SIGKILL'); };
    child.stdout.on('data', (chunk) => {
      if (overflow) return;
      if (stdout.length + chunk.length > OUTPUT_LIMIT) return overflowed('stdout');
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on('data', (chunk) => { // counted against the limit, never kept or recorded (it can carry paths)
      if (overflow) return;
      stderrBytes += chunk.length;
      if (stderrBytes > OUTPUT_LIMIT) overflowed('stderr');
    });
    port = await until(() => {
      assert(!spawnError, `Strict daemon failed to spawn (${spawnError})`);
      assert(!overflow, `Strict daemon ${overflow} exceeded 8 MiB`);
      assert(child.exitCode === null && child.signalCode === null, `Strict daemon exited (code ${child.exitCode}, signal ${child.signalCode})`);
      const match = /daemon listening on http:\/\/127\.0\.0\.1:(\d+)\b/.exec(text(stdout));
      return match && Number(match[1]);
    }, 'strict daemon to announce its assigned port');
    checkPort();
    const claim = wrapFs(() => JSON.parse(fs.readFileSync(path.join(base.state, 'daemon-state.json'), 'utf8')), 'state claim');
    assert(claim.pid === child.pid, 'Strict claim pid differs from the owned child');
    assert(claim.port === 0, 'Strict claim does not record the requested port 0');
    assert(claim.version === version, 'Strict claim version differs');
    const tick = wrapFs(() => startTick(child.pid), 'process start tick');
    let challenge = null;
    let instance = null;
    const verify = async () => {
      checkPort();
      assert(!overflow, `Strict daemon ${overflow} exceeded 8 MiB`);
      assert(!owned.signalErrors.length, 'Strict daemon signal delivery failed');
      assert(wrapFs(() => startTick(child.pid), 'process start tick') === tick, 'Strict daemon PID start time changed');
      assert(wrapFs(() => ownsListener(child.pid, port), 'listener table'), 'Strict daemon does not own the listener');
      if (!challenge) challenge = challengeDocument(capture, 'strict/public/challenge', await send(port, 'GET', '/api/auth/challenge'));
      const meta = await send(port, 'GET', '/api/meta', { headers: {
        'x-telepty-principal': assertion(key, challenge, { method: 'GET', target: '/api/meta', action: 'daemon.inspect' }) } });
      assert(meta.status === 200, `Strict signed meta: ${describe(meta)}`);
      const body = parse(meta) ?? {};
      assert(body.pid === child.pid, 'Strict meta pid differs from the owned child');
      assert(body.port === port, 'Strict meta port differs from the announced port');
      assert(body.host === loopback, 'Strict meta host differs');
      assert(body.version === version, 'Strict meta version differs');
      assert(typeof body.instance_id === 'string' && /^[A-Za-z0-9_-]{24}$/.test(body.instance_id), 'Strict meta instance id is malformed');
      if (instance === null) instance = body.instance_id;
      assert(body.instance_id === instance, 'Strict daemon instance changed');
    };
    await verify();
    return { root: base.root, home: base.home, state: base.state, cwd: base.cwd, token: base.token, port, key, verify, close,
      get challenge() { return challenge; } };
  } catch (error) {
    try { await close(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `${error?.message} | cleanup failed: ${cleanupError?.message}`);
    }
    throw error;
  }
}

export const casesW1 = {
  // Public routes: health needs no credential in any form; HEAD is GET through the same middleware;
  // the challenge route exists only in strict or supervision mode (CT-W1-007, CT-W1-010).
  'CT-W1-001': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      for (const [label, route, headers] of [
        ['none', '/api/health', {}],
        ['wrong-token', '/api/health', { 'x-telepty-token': secret() }],
        ['valid-token', '/api/health', { 'x-telepty-token': daemon.token }],
        ['query-token', `/api/health?token=${daemon.token}`, {}],
        ['query-wrong', `/api/health?token=${secret()}`, {}],
        ['foreign-origin', '/api/health', { origin: foreignOrigin }],
        ['jwt-unconfigured', '/api/health', { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` }],
        ['profile-token-unconfigured', '/api/health', { 'x-telepty-client-token': profileToken() }],
      ]) record(capture, `default/public/health-${label}`, await call('GET', route, { headers }), health);
      // Express 5 routes HEAD to the GET handler after the same middleware (src/protocol/http-app.js:15,25). Each companion
      // GET is the exact tag answer; each HEAD carries exactly that answer's headers and no body.
      for (const [label, route, headers, expectation] of [
        ['health', '/api/health', {}, health],
        ['protected-none', '/api/peers', {}, credential()],
        ['protected-token', '/api/peers', { 'x-telepty-token': daemon.token }, { status: 200, body: { active: [], known: {} } }],
        ['protected-foreign-origin', '/api/peers', { 'x-telepty-token': daemon.token, origin: foreignOrigin }, origin()],
      ]) {
        record(capture, `default/public/get-${label}`, await call('GET', route, { headers }), expectation);
        const head = await call('HEAD', route, { headers });
        const observed = { status: head.status, body_bytes: head.bytes.length, content_type: head.headers['content-type'] ?? null,
          content_length: head.headers['content-length'] ?? null, allow_origin: head.headers['access-control-allow-origin'] ?? null };
        const expected = { status: expectation.status, body_bytes: 0, content_type: 'application/json; charset=utf-8',
          content_length: String(Buffer.byteLength(JSON.stringify(expectation.body))), allow_origin: '*' };
        const matches = JSON.stringify(observed) === JSON.stringify(expected);
        capture(`W1/default/public/head-${label}`, matches ? { status: head.status, bytes: Buffer.from(JSON.stringify(observed)) } : envelope(head), 'projected');
        assert.deepEqual(observed, expected, `HEAD ${label} (status ${head.status})`);
      }
      // Default mode registers no challenge route: unauthenticated → the general 401; authenticated → Express 404
      // (finalhandler 2.1.1 index.js:35-50,107,206-212: fixed page, no stack).
      record(capture, 'default/public/challenge-none', await call('GET', '/api/auth/challenge'), credential());
      const challengeToken = await call('GET', '/api/auth/challenge', { headers: { 'x-telepty-token': daemon.token } });
      const page = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n'
        + '</head>\n<body>\n<pre>Cannot GET /api/auth/challenge</pre>\n</body>\n</html>\n';
      const fixedPage = challengeToken.status === 404 && text(challengeToken.bytes) === page;
      capture('W1/default/public/challenge-token', fixedPage ? { status: 404, bytes: challengeToken.bytes } : envelope(challengeToken), fixedPage ? 'captured' : 'projected');
      assert(fixedPage, `default challenge with token: expected the fixed 404 page, got status ${challengeToken.status}`);
      assert.equal(challengeToken.headers['content-type'], 'text/html; charset=utf-8', 'default challenge content-type');
      assert.equal(challengeToken.headers['content-security-policy'], "default-src 'none'", 'default challenge CSP');
      assert.equal(challengeToken.headers['x-content-type-options'], 'nosniff', 'default challenge nosniff');
      assert.equal(challengeToken.headers['content-length'], String(Buffer.byteLength(page)), 'default challenge content-length');
    });
  }),

  // CORS: cors() is the first middleware (http-app.js:6), so OPTIONS is answered 204 on every path before the
  // parser and auth, with or without a foreign Origin (cors 2.8.6 lib/index.js:11-12,94-110,173-180).
  'CT-W1-002': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      const requested = 'x-telepty-token,content-type';
      const preflight = { origin: foreignOrigin, 'access-control-request-method': 'POST', 'access-control-request-headers': requested };
      for (const [label, route, headers, allowHeaders] of [
        ['protected', '/api/sessions', preflight, requested],
        ['health', '/api/health', preflight, requested],
        ['stop', '/api/daemon/stop', preflight, requested],
        ['clear', `/api/sessions/${nosuch}/clear-strand-v1`, preflight, requested],
        ['unrouted', '/api/w1-unrouted', preflight, requested],
        ['bare', '/api/sessions', {}, null],
      ]) {
        const result = await call('OPTIONS', route, { headers });
        const observed = { status: result.status, body_bytes: result.bytes.length, allow_origin: result.headers['access-control-allow-origin'] ?? null,
          allow_methods: result.headers['access-control-allow-methods'] ?? null, allow_headers: result.headers['access-control-allow-headers'] ?? null,
          vary: result.headers.vary ?? null, content_length: result.headers['content-length'] ?? null, content_type: result.headers['content-type'] ?? null };
        const expected = { status: 204, body_bytes: 0, allow_origin: '*', allow_methods: 'GET,HEAD,PUT,PATCH,POST,DELETE', allow_headers: allowHeaders,
          vary: 'Access-Control-Request-Headers', content_length: '0', content_type: null };
        const matches = JSON.stringify(observed) === JSON.stringify(expected);
        capture(`W1/default/cors/preflight-${label}`, { status: result.status, bytes: Buffer.from(JSON.stringify(matches ? observed : { outcome: 'unexpected', status: result.status })) }, 'projected');
        assert.deepEqual(observed, expected, `preflight ${label} (status ${result.status})`);
      }
      const refused = await call('GET', '/api/sessions');
      record(capture, 'default/cors/refused', refused, credential());
      assert.equal(refused.headers['access-control-allow-origin'], '*', 'refused allow-origin');
      const healthy = await call('GET', '/api/health', { headers: { origin: foreignOrigin } });
      record(capture, 'default/cors/health-foreign-origin', healthy, health);
      assert.equal(healthy.headers['access-control-allow-origin'], '*', 'health allow-origin');
    });
  }),

  // Default mode (env host token only): every protected route, every legacy carrier.
  'CT-W1-003': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      await ledgerReady(call, daemon.token);
      const routes = protectedRoutes(daemon.home);
      const sweepWith = (label, carrier, outcome) => sweep(call, capture, `default/${label}`, routes, carrier, outcome);
      await sweepWith('none', {}, credential);
      await sweepWith('header', { headers: { 'x-telepty-token': daemon.token } }, admitted);
      await sweepWith('header-wrong', { headers: { 'x-telepty-token': secret() } }, credential);
      await sweepWith('header-wrong-shorter', { headers: { 'x-telepty-token': secret().slice(0, 16) } }, credential);
      // A repeated header reaches the middleware joined as "t, t" (Node http) and does not equal the token.
      await sweepWith('header-repeated', { headers: { 'x-telepty-token': [daemon.token, daemon.token] } }, credential);
      await sweepWith('query', { query: `token=${daemon.token}` }, nonHeader);
      await sweepWith('query-wrong', { query: `token=${secret()}` }, credential);
      await sweepWith('query-wrong-shorter', { query: `token=${secret().slice(0, 16)}` }, credential);
      // A repeated query key is an array under Express 5's simple parser (http-auth.js:225) and never equals the token.
      await sweepWith('query-repeated', { query: `token=${daemon.token}&token=${daemon.token}` }, credential);
      // A wrong header is not rescued by a valid query token: the header wins (http-auth.js:225).
      await sweepWith('header-wrong-query-right', { headers: { 'x-telepty-token': secret() }, query: `token=${daemon.token}` }, credential);
      await sweepWith('jwt-unconfigured', { headers: { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` } }, credential);
      await sweepWith('session-bearer-unknown', { headers: { 'x-telepty-session-token': secret() } }, credential);
      await sweepWith('profile-token-unconfigured', { headers: { 'x-telepty-client-token': profileToken() } }, credential);
      await sweepWith('origin-foreign', { headers: { 'x-telepty-token': daemon.token, origin: foreignOrigin } }, origin);
      await sweepWith('origin-null', { headers: { 'x-telepty-token': daemon.token, origin: 'null' } }, origin);
      await sweepWith('origin-foreign-none', { headers: { origin: foreignOrigin } }, origin);
      record(capture, 'default/after-sweep', await call('GET', '/api/peers', { headers: { 'x-telepty-token': daemon.token } }),
        { status: 200, body: { active: [], known: {} } });
    });
  }),

  // JWT mode (TELEPTY_JWT_SECRET, daemon.js:577) with an origin allowlist (TELEPTY_ALLOWED_ORIGINS, daemon.js:482).
  'CT-W1-004': sealed(async ({ suite, capture }) => {
    const key = secret();
    const prepare = ({ env }) => { env.TELEPTY_JWT_SECRET = key; env.TELEPTY_ALLOWED_ORIGINS = allowedOrigin; };
    await using(suite, { prepare }, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      await ledgerReady(call, daemon.token);
      const routes = protectedRoutes(daemon.home);
      const sweepWith = (label, carrier, outcome) => sweep(call, capture, `jwt/${label}`, routes, carrier, outcome);
      const valid = jwt(key, { sub: 'w1', exp: Math.floor(Date.now() / 1000) + 600 });
      await sweepWith('bearer', { headers: { authorization: `Bearer ${valid}` } }, nonHeader);
      // A wrong host header beside a valid JWT: the middleware falls through to the JWT (http-auth.js:225-234) and the
      // header-only guards then see a wrong header.
      await sweepWith('header-wrong-bearer-valid', { headers: { 'x-telepty-token': secret(), authorization: `Bearer ${valid}` } }, nonHeader);
      await sweepWith('query-wrong-bearer-valid', { query: `token=${secret()}`, headers: { authorization: `Bearer ${valid}` } }, nonHeader);
      await sweepWith('bearer-bad-signature', { headers: { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` } }, credential);
      await sweepWith('bearer-expired', { headers: { authorization: `Bearer ${jwt(key, { sub: 'w1', exp: 1 })}` } }, credential);
      await sweepWith('bearer-malformed', { headers: { authorization: 'Bearer w1-not-a-jwt' } }, credential);
      await sweepWith('bearer-lowercase-scheme', { headers: { authorization: `bearer ${valid}` } }, credential);
      await sweepWith('bearer-in-query', { query: `token=${valid}` }, credential);
      await sweepWith('header', { headers: { 'x-telepty-token': daemon.token } }, admitted);
      await sweepWith('header-wrong', { headers: { 'x-telepty-token': secret() } }, credential);
      await sweepWith('query', { query: `token=${daemon.token}` }, nonHeader);
      await sweepWith('query-wrong', { query: `token=${secret()}` }, credential);
      await sweepWith('none', {}, credential);
      await sweepWith('origin-allowed', { headers: { 'x-telepty-token': daemon.token, origin: allowedOrigin } }, browser);
      await sweepWith('origin-allowed-bearer', { headers: { authorization: `Bearer ${valid}`, origin: allowedOrigin } },
        (route) => browserRefusal[route.guard] ?? nonHeader(route));
      await sweepWith('origin-foreign', { headers: { 'x-telepty-token': daemon.token, origin: foreignOrigin } }, origin);
      // WebSocket (websocket.js:982-1012): the JWT opens the legacy session socket, also beside a wrong header.
      record(capture, 'jwt/ws-target-registration', await call('POST', '/api/sessions/register', { headers: { 'x-telepty-token': daemon.token },
        body: { session_id: 'w1-ws', cwd: daemon.cwd, command: 'fixture' } }), registration({ id: 'w1-ws', type: 'wrapped', command: 'fixture', cwd: daemon.cwd }));
      const probe = (headers, route = '/api/sessions/w1-ws') => wsProbe(suite, daemon.port, daemon.verify, route, headers);
      wsOpened(capture, 'jwt/ws/bearer', await probe({ authorization: `Bearer ${valid}` }));
      wsOpened(capture, 'jwt/ws/header-wrong-bearer-valid', await probe({ 'x-telepty-token': secret(), authorization: `Bearer ${valid}` }));
      wsOpened(capture, 'jwt/ws/origin-allowed', await probe({ 'x-telepty-token': daemon.token, origin: allowedOrigin }));
      wsRefused(capture, 'jwt/ws/bearer-bad-signature', await probe({ authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` }), 401, 'PERMISSION_DENIED', CRED.error);
      wsRefused(capture, 'jwt/ws/bearer-expired', await probe({ authorization: `Bearer ${jwt(key, { sub: 'w1', exp: 1 })}` }), 401, 'PERMISSION_DENIED', CRED.error);
      wsRefused(capture, 'jwt/ws/query-wrong', await probe({}, `/api/sessions/w1-ws?token=${secret()}`), 401, 'PERMISSION_DENIED', CRED.error);
      wsRefused(capture, 'jwt/ws/origin-foreign', await probe({ authorization: `Bearer ${valid}`, origin: foreignOrigin }), 403, 'ORIGIN_NOT_ALLOWED', ORIGIN.error);
    });
  }),

  // Session bearer (x-telepty-session-token): only the mailbox's own read, ack, lease and self-register
  // (src/mailbox/poll-session.js:21-37); every other protected request is the general 401.
  'CT-W1-005': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      const host = { 'x-telepty-token': daemon.token };
      const issued = record(capture, 'bearer/register-mailbox', await call('POST', '/api/sessions/register', { headers: host,
        body: { session_id: 'w1-mbox', delivery_type: 'mailbox', cwd: daemon.cwd, command: 'fixture' } }),
      registration({ id: 'w1-mbox', type: 'mailbox', command: 'fixture', cwd: daemon.cwd, lease: true }));
      record(capture, 'bearer/read-back', await call('GET', '/api/sessions/w1-mbox', { headers: host }),
        readBack({ id: 'w1-mbox', epoch: issued.session_epoch, type: 'mailbox', command: 'fixture', cwd: daemon.cwd, backend: 'mailbox' }));
      const bearer = { 'x-telepty-session-token': issued.session_token };

      // Valid bearer across the whole protected table: every request there names another id, no id, or a method
      // outside the poll surface, so each is the general 401.
      await sweep(call, capture, 'bearer/valid-outside-surface', protectedRoutes(daemon.home), { headers: bearer }, credential);

      record(capture, 'bearer/I1-HTTP-19-own', await call('GET', '/api/sessions/w1-mbox/mailbox', { headers: bearer }),
        { status: 200, body: { session_id: 'w1-mbox', pending: [], dead_letter: [] } });
      record(capture, 'bearer/I1-HTTP-20-own', await call('POST', '/api/sessions/w1-mbox/mailbox/ack', { headers: bearer, body: { msg_id: 'w1-absent' } }),
        { status: 404, body: { code: 'MESSAGE_NOT_FOUND', error: 'Pending mailbox message not found.' } });
      record(capture, 'bearer/I1-HTTP-21-own', await call('POST', '/api/sessions/w1-mbox/lease', { headers: bearer, body: { lease_seconds: 60 } }), {
        status: 200,
        check: (body) => {
          assert.deepEqual(Object.keys(body).sort(), ['lease_expires_at', 'session_id', 'success', 'type'], 'lease keys');
          assert(body.success === true && body.session_id === 'w1-mbox' && body.type === 'mailbox', 'lease fixed fields');
          assert(Number.isSafeInteger(body.lease_expires_at), 'lease_expires_at');
        },
        project: () => ({ success: true, session_id: 'w1-mbox', type: 'mailbox', lease_expires_at: '<integer>' }),
      });
      record(capture, 'bearer/I1-HTTP-29-self', await call('POST', '/api/sessions/register', { headers: bearer, body: { session_id: 'w1-mbox', delivery_type: 'mailbox' } }), {
        status: 200,
        check: (body) => {
          assert.deepEqual(Object.keys(body).sort(), ['lease_expires_at', 'reregistered', 'session_id', 'success', 'type'], 'self re-register keys');
          assert(body.success === true && body.reregistered === true && body.session_id === 'w1-mbox' && body.type === 'mailbox', 'self re-register fixed fields');
          assert(Number.isSafeInteger(body.lease_expires_at), 'self re-register lease');
        },
        project: () => ({ success: true, reregistered: true, session_id: 'w1-mbox', type: 'mailbox', lease_expires_at: '<integer>' }),
      });
      // The host token alone does not renew a mailbox lease (src/routes/mailbox.js:45-47).
      record(capture, 'bearer/I1-HTTP-21-host-token', await call('POST', '/api/sessions/w1-mbox/lease', { headers: host, body: {} }),
        { status: 403, body: { code: 'SESSION_CREDENTIAL_REQUIRED', error: 'Current session credential is required.' } });
      // Own-id requests outside the poll surface, the bearer in the query, and a tampered bearer on the poll surface.
      const tampered = { 'x-telepty-session-token': issued.session_token + 'x' };
      for (const [label, method, route, body, headers] of [
        ['I1-HTTP-22-own-delete', 'DELETE', '/api/sessions/w1-mbox/mailbox', undefined, bearer],
        ['I1-HTTP-23-own-dead-letter', 'DELETE', '/api/sessions/w1-mbox/mailbox/dead-letter', undefined, bearer],
        ['I1-HTTP-6-own-state', 'GET', '/api/sessions/w1-mbox/state', undefined, bearer],
        ['I1-HTTP-24-own-handshake', 'GET', '/api/sessions/w1-mbox/handshake', undefined, bearer],
        ['I1-HTTP-30-own-rename', 'PATCH', '/api/sessions/w1-mbox', { new_id: 'w1-other' }, bearer],
        ['I1-HTTP-36-own-kill', 'POST', '/api/sessions/w1-mbox/kill', {}, bearer],
        ['I1-HTTP-29-other', 'POST', '/api/sessions/register', { session_id: 'w1-other', delivery_type: 'mailbox' }, bearer],
        ['I1-HTTP-19-query-bearer', 'GET', `/api/sessions/w1-mbox/mailbox?token=${issued.session_token}`, undefined, {}],
        ['I1-HTTP-19-tampered', 'GET', '/api/sessions/w1-mbox/mailbox', undefined, tampered],
        ['I1-HTTP-20-tampered', 'POST', '/api/sessions/w1-mbox/mailbox/ack', { msg_id: 'w1-absent' }, tampered],
        ['I1-HTTP-21-tampered', 'POST', '/api/sessions/w1-mbox/lease', {}, tampered],
      ]) record(capture, `bearer/${label}`, await call(method, route, { headers, body }), credential());
    });
  }),

  // Client-profile mode (TELEPTY_CLIENT_PROFILES_FILE): the profile carrier is decided only by the profile gate
  // (http-auth.js:213-215, client-profiles.js:315-424); the legacy carriers are unchanged beside it.
  'CT-W1-006': sealed(async ({ suite, capture }) => {
    const token = profileToken();
    const prepare = ({ env, state }) => { env.TELEPTY_CLIENT_PROFILES_FILE = writeProfiles(state, token, ['w1-granted']); };
    await using(suite, { prepare }, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      await ledgerReady(call, daemon.token);
      const routes = protectedRoutes(daemon.home);
      const sweepWith = (label, carrier, outcome) => sweep(call, capture, `profile/${label}`, routes, carrier, outcome);
      const profile = { 'x-telepty-client-token': token };
      await sweepWith('header', { headers: { 'x-telepty-token': daemon.token } }, admitted);
      await sweepWith('query', { query: `token=${daemon.token}` }, nonHeader);
      await sweepWith('query-wrong', { query: `token=${secret()}` }, credential);
      await sweepWith('none', {}, credential);
      await sweepWith('header-wrong', { headers: { 'x-telepty-token': secret() } }, credential);
      await sweepWith('jwt-unconfigured', { headers: { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` } }, credential);
      await sweepWith('client-token', { headers: profile },
        (route) => ({ status: 403, body: profileRefusal(route.profile ?? 'PROFILE_ACTION_DENIED') }));
      await sweepWith('client-token-unknown', { headers: { 'x-telepty-client-token': profileToken() } },
        () => ({ status: 401, body: profileRefusal('PROFILE_CREDENTIAL_INVALID') }));
      await sweepWith('client-token-malformed', { headers: { 'x-telepty-client-token': 'w1-not-a-profile-token' } },
        () => ({ status: 401, body: profileRefusal('PROFILE_CREDENTIAL_INVALID') }));
      // A profile request carries exactly one credential carrier (client-profiles.js:322-328). The one exception, a
      // single session bearer on the inject or owned-delete shapes (client-profiles.js:326,363-380,403-409), names no
      // route in this table.
      for (const [label, carrier] of [
        ['client-token-plus-host', { headers: { ...profile, 'x-telepty-token': daemon.token } }],
        ['client-token-plus-query', { headers: profile, query: `token=${daemon.token}` }],
        ['client-token-plus-jwt', { headers: { ...profile, authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` } }],
        ['client-token-plus-session', { headers: { ...profile, 'x-telepty-session-token': secret() } }],
        ['client-token-repeated', { headers: { 'x-telepty-client-token': [token, token] } }],
      ]) await sweepWith(label, carrier, () => ({ status: 400, body: profileRefusal('CREDENTIAL_AMBIGUOUS') }));
      await sweepWith('client-token-foreign-origin', { headers: { ...profile, origin: foreignOrigin } }, origin);

      // Permitted on the two W1 rows the profile allow table names (client-profiles.js:284-296,349-362,382-401).
      // Review 3 minor 1: the generated inbox id is registered for scrubbing, so a failing label shows <secret>.
      const inbox = remember('w1-i' + randomBytes(16).toString('hex'));
      record(capture, 'profile/permitted/I1-HTTP-25', await call('GET', `/api/injects?to=${inbox}`, { headers: profile }),
        { status: 200, body: { injects: [], next_cursor: null } });
      record(capture, 'profile/refused/I1-HTTP-25-not-own', await call('GET', '/api/injects?to=w1-granted', { headers: profile }),
        { status: 403, body: profileRefusal('PROFILE_READ_DENIED') });
      const endpoint = () => `http://127.0.0.1:9/${randomBytes(32).toString('base64url')}`;
      record(capture, 'profile/refused/I1-HTTP-29-not-own', await call('POST', '/api/sessions/register', { headers: profile,
        body: { session_id: 'w1-outside', delivery_type: 'aterm', create_only: true, delivery_endpoint: endpoint() } }),
      { status: 403, body: profileRefusal('PROFILE_NAMESPACE_DENIED') });
      // The response says `wrapped` (session-records.js:446) while the record is stored as `aterm` (:356); the read-back
      // proves the stored type.
      const inboxExpectation = registration({ id: inbox, type: 'wrapped', command: 'wrapped', cwd: daemon.cwd });
      const issued = record(capture, 'profile/permitted/I1-HTTP-29', await call('POST', '/api/sessions/register', { headers: profile,
        body: { session_id: inbox, delivery_type: 'aterm', create_only: true, delivery_endpoint: endpoint() } }),
      { ...inboxExpectation, project: () => ({ ...inboxExpectation.project(), session_id: 'w1-i<32 hex>' }) });
      const inboxBack = readBack({ id: inbox, epoch: issued.session_epoch, type: 'aterm', command: 'wrapped', cwd: daemon.cwd, backend: 'kitty' });
      record(capture, 'profile/read-back', await call('GET', `/api/sessions/${inbox}`, { headers: { 'x-telepty-token': daemon.token } }),
        { ...inboxBack, project: () => ({ ...inboxBack.project(), id: 'w1-i<32 hex>', locator: { machine_id: machineId, session_id: 'w1-i<32 hex>', project_id: '<fixture work basename>' } }) });
      // Granted versus other targets on the inject route (not a W1 row; the carrier table's target arm).
      const injectBody = { prompt: 'w1', exact_target: true };
      record(capture, 'profile/target/other', await call('POST', '/api/sessions/w1-other/inject', { headers: profile, body: injectBody }),
        { status: 403, body: profileRefusal('PROFILE_TARGET_DENIED') });
      record(capture, 'profile/target/granted-without-sender', await call('POST', '/api/sessions/w1-granted/inject', { headers: profile, body: injectBody }),
        { status: 403, body: profileRefusal('PROFILE_SENDER_DENIED') });
      // WebSocket: a profile carrier never opens one, whatever rides along, even empty (websocket.js:993-999).
      record(capture, 'profile/ws-target-registration', await call('POST', '/api/sessions/register', { headers: { 'x-telepty-token': daemon.token },
        body: { session_id: 'w1-ws', cwd: daemon.cwd, command: 'fixture' } }), registration({ id: 'w1-ws', type: 'wrapped', command: 'fixture', cwd: daemon.cwd }));
      const probe = (headers, route = '/api/sessions/w1-ws') => wsProbe(suite, daemon.port, daemon.verify, route, headers);
      for (const [label, headers] of [['client-token', profile], ['client-token-plus-host', { ...profile, 'x-telepty-token': daemon.token }],
        ['client-token-empty', { 'x-telepty-client-token': '', 'x-telepty-token': daemon.token }]]) {
        wsRefused(capture, `profile/ws/${label}`, await probe(headers), 401, 'PROFILE_WEBSOCKET_UNSUPPORTED', 'Client-profile credentials cannot open a WebSocket.');
      }
      wsRefused(capture, 'profile/ws/query-wrong', await probe({}, `/api/sessions/w1-ws?token=${secret()}`), 401, 'PERMISSION_DENIED', CRED.error);
      wsOpened(capture, 'profile/ws/host-token', await probe({ 'x-telepty-token': daemon.token }));
    });
  }),

  // Strict mode (TELEPTY_PRINCIPAL_MODE=strict): no legacy carrier is consulted on a protected route; only a signed
  // principal is admitted (http-auth.js:217-221). Full-duplex WebSockets are refused (websocket.js:961-963).
  'CT-W1-007': sealed(async ({ suite, capture }) => {
    const grants = [
      { action: 'daemon.inspect', targets: ['*'] }, { action: 'session.inspect', targets: ['*'] },
      { action: 'session.register', targets: ['w1-strict', 'w1-guarded'] }, { action: 'session.create', targets: ['w1-spawn'] },
      { action: 'daemon.stop', targets: ['daemon'] }, { action: 'mailbox.read', targets: ['w1-strict'] },
      { action: 'mailbox.ack', targets: ['w1-strict'] }, { action: 'mailbox.renew', targets: ['w1-strict'] },
      { action: 'session.forwarded_inject', targets: ['w1-strict'] }, { action: 'session.state', targets: ['w1-strict'] },
      { action: 'session.input', targets: ['w1-guarded'] }, { action: 'session.rename', targets: ['w1-strict', 'w1-guarded'] },
      { action: 'session.destroy', targets: ['w1-strict'] },
    ];
    const daemon = await strictDaemon(suite, capture, grants, 'w1-operator');
    await withCleanup(async () => {
      const call = client(daemon.port, daemon.verify);
      const routes = protectedRoutes(daemon.home);
      const sweepWith = (label, carrier, outcome) => sweep(call, capture, `strict/${label}`, routes, carrier, outcome);
      const principal = (route) => principalRefusal(route.strict);
      await sweepWith('none', {}, principal);
      await sweepWith('header', { headers: { 'x-telepty-token': daemon.token } }, principal);
      await sweepWith('jwt', { headers: { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` } }, principal);
      await sweepWith('session-token', { headers: { 'x-telepty-session-token': secret() } }, principal);
      await sweepWith('profile-token-unconfigured', { headers: { 'x-telepty-client-token': profileToken() } }, principal);
      // A `token` query key makes the request target invalid for every route (src/principal/proof.js:52-61).
      await sweepWith('query', { query: `token=${daemon.token}` }, () => principalRefusal('PRINCIPAL_ACTION_DENIED'));
      await sweepWith('origin-foreign', { headers: { 'x-telepty-token': daemon.token, origin: foreignOrigin } }, origin);
      // Action/target resolution precedes proof verification (src/principal/http.js:146-153): the 33 table requests that
      // resolve to no action, or to an invalid target, are refused even when they carry a well-formed operator proof.
      // These proofs are signed for daemon.inspect, so they do not authorize the tested route; the refusal arrives first.
      for (const route of routes.filter((item) => item.strict === 'PRINCIPAL_ACTION_DENIED')) {
        const result = await call(route.method, route.path, { body: route.body, headers: { 'x-telepty-principal':
          assertion(daemon.key, daemon.challenge, { method: route.method, target: route.path, body: route.body, action: 'daemon.inspect' }) } });
        record(capture, `strict/resolution-before-proof/${route.row}`, result, principalRefusal('PRINCIPAL_ACTION_DENIED'));
      }
      for (const [label, headers] of [['none', {}], ['foreign-origin', { origin: foreignOrigin }]]) {
        record(capture, `strict/public/health-${label}`, await call('GET', '/api/health', { headers }), health);
      }
      challengeDocument(capture, 'strict/public/challenge-foreign-origin', await call('GET', '/api/auth/challenge', { headers: { origin: foreignOrigin } }));

      // Signed operator requests reach every route that has a strict action, through sessions this operator owns.
      const signed = (method, target, action, body, { epoch, headers = {} } = {}) => call(method, target, { body,
        headers: { ...headers, 'x-telepty-principal': assertion(daemon.key, daemon.challenge, { method, target, body, action, sessionEpoch: epoch }) } });
      const owner = { id: 'w1-operator', source: 'ed25519', audience: machineId };
      const approval = { authority: 'external-signer', supported_ingress: ['inject'], other_writes: 'denied' };
      const register = async (id, extra, policy) => {
        const issued = record(capture, `strict/signed/I1-HTTP-29-${id}`,
          await signed('POST', '/api/sessions/register', 'session.register', { session_id: id, cwd: daemon.cwd, command: 'fixture', ...extra }),
          registration({ id, type: 'wrapped', command: 'fixture', cwd: daemon.cwd, owner }));
        record(capture, `strict/signed/read-back-${id}`, await signed('GET', `/api/sessions/${id}`, 'session.inspect'),
          readBack({ id, epoch: issued.session_epoch, type: 'wrapped', command: 'fixture', cwd: daemon.cwd, backend: 'kitty', owner, policy }));
        return issued.session_epoch;
      };
      const epoch = await register('w1-strict', {}, null);
      const guarded = await register('w1-guarded', { external_approval_policy: { public_key_spki: principalKey('w1-approval').pem } }, approval);
      record(capture, 'strict/signed/I1-HTTP-7', await signed('GET', '/api/sessions/w1-strict/diagnostics', 'session.inspect'),
        { status: 409, body: { error: 'Exact machine_id required', code: 'MACHINE_MISMATCH' } });
      record(capture, 'strict/signed/I1-HTTP-14', await signed('GET', '/api/sessions/w1-strict/screen', 'session.inspect'),
        { status: 200, body: { session_id: 'w1-strict', screen: '', lines: 0, raw: false } }); // session-screen.js:20-22
      record(capture, 'strict/signed/I1-HTTP-19', await signed('GET', '/api/sessions/w1-strict/mailbox', 'mailbox.read'),
        { status: 200, body: { session_id: 'w1-strict', pending: [], dead_letter: [] } }); // mailbox.js:5-18
      const handshakeTarget = '/api/sessions/w1-strict/handshake?timeout_ms=x';
      const handshakeProof = assertion(daemon.key, daemon.challenge, { method: 'GET', target: handshakeTarget, action: 'session.inspect' });
      record(capture, 'strict/signed/I1-HTTP-24', await call('GET', handshakeTarget, { headers: { 'x-telepty-principal': handshakeProof } }),
        { status: 400, body: { ready: false, status: 'invalid_request', reason: 'timeout_ms_must_be_0_to_30000' } });
      record(capture, 'strict/signed/replay', await call('GET', handshakeTarget, { headers: { 'x-telepty-principal': handshakeProof } }),
        principalRefusal('PRINCIPAL_REPLAY'));
      record(capture, 'strict/signed/I1-HTTP-15', await signed('POST', '/api/sessions/spawn', 'session.create', { session_id: 'w1-spawn' }),
        { status: 400, body: { error: 'Invalid command.' } }); // spawn.js:61, before any process starts
      record(capture, 'strict/signed/I1-HTTP-18', await signed('POST', '/api/forwarded/sessions/w1-strict/inject', 'session.forwarded_inject',
        { expected_epoch: epoch }, { epoch }), { status: 400, body: { success: false, code: 'FORWARD_INVALID_REQUEST' } }); // peer-forwarding.js:234-236
      record(capture, 'strict/signed/I1-HTTP-20', await signed('POST', '/api/sessions/w1-strict/mailbox/ack', 'mailbox.ack', {}, { epoch }),
        { status: 400, body: { error: 'msg_id is required' } }); // mailbox.js:27-28
      record(capture, 'strict/signed/I1-HTTP-21', await signed('POST', '/api/sessions/w1-strict/lease', 'mailbox.renew', {}, { epoch }),
        { status: 404, body: { error: 'Mailbox session not found.' } }); // mailbox.js:42-44 (a wrapped session)
      record(capture, 'strict/signed/I1-HTTP-30', await signed('PATCH', '/api/sessions/w1-strict', 'session.rename', { new_id: 'w1-guarded' }, { epoch }),
        { status: 409, body: { error: "Session ID 'w1-guarded' is already in use." } }); // session-records.js:469-472
      record(capture, 'strict/signed/I1-HTTP-31', await signed('POST', '/api/sessions/w1-strict/state', 'session.state', {}, { epoch }),
        { status: 400, body: { success: false, code: 'INVALID_REQUEST', error: 'phase is required' } }); // session-actions.js:594-602,968-976
      record(capture, 'strict/signed/I1-HTTP-32', await signed('POST', '/api/sessions/w1-guarded/submit', 'session.input', {}, { epoch: guarded }),
        { status: 403, body: { success: false, httpStatus: 403, code: 'EXTERNAL_APPROVAL_REQUIRED', bytes_written: 0,
          error: 'This protected session requires an external signature through the supported inject ingress.' } }); // external-approval.js:18-23
      record(capture, 'strict/signed/I1-HTTP-36', await signed('POST', '/api/sessions/w1-strict/kill', 'session.destroy', { timeout: -1 }, { epoch }),
        { status: 400, body: { error: 'timeout must be a non-negative number of seconds', code: 'INVALID_TIMEOUT' } }); // session-actions.js:2373-2378
      // Epoch binding: the same signed request carrying another session's epoch is refused before the route.
      record(capture, 'strict/signed/epoch-mismatch', await signed('POST', '/api/sessions/w1-strict/state', 'session.state', {}, { epoch: guarded }),
        principalRefusal('PRINCIPAL_PROOF_INVALID'));
      // Grant binding: a valid proof for an action this key holds no grant for on that target.
      record(capture, 'strict/signed/grant-denied', await signed('POST', '/api/sessions/w1-guarded/state', 'session.state', {}, { epoch: guarded }),
        principalRefusal('PRINCIPAL_GRANT_DENIED'));
      // The stop route keeps its own header-token check behind a valid proof (src/daemon-shutdown.js:18-21,53).
      const stopBody = { pid: 1, instance_id: 'w1compatinstance00' };
      record(capture, 'strict/signed/I1-HTTP-9-no-token', await signed('POST', '/api/daemon/stop', 'daemon.stop', stopBody),
        { status: 401, body: { success: false, code: 'STOP_AUTH_REQUIRED' } });
      record(capture, 'strict/signed/I1-HTTP-9-token', await signed('POST', '/api/daemon/stop', 'daemon.stop', stopBody, { headers: { 'x-telepty-token': daemon.token } }),
        { status: 409, body: { success: false, code: 'STOP_INSTANCE_MISMATCH' } });
      const stranger = principalKey('w1-operator');
      record(capture, 'strict/signed/untrusted-key', await call('GET', '/api/sessions/w1-strict/diagnostics', { headers: { 'x-telepty-principal':
        assertion(stranger, daemon.challenge, { method: 'GET', target: '/api/sessions/w1-strict/diagnostics', action: 'session.inspect' }) } }),
      principalRefusal('PRINCIPAL_PROOF_INVALID'));
      record(capture, 'strict/header/existing-session', await call('GET', '/api/sessions/w1-strict/diagnostics', { headers: { 'x-telepty-token': daemon.token } }),
        principalRefusal('PRINCIPAL_PROOF_INVALID'));
      for (const [label, route, headers] of [['session-header', '/api/sessions/w1-strict', { 'x-telepty-token': daemon.token }],
        ['session-query', `/api/sessions/w1-strict?token=${daemon.token}`, {}],
        ['session-owner', '/api/sessions/w1-strict?owner=1', { 'x-telepty-token': daemon.token }],
        ['session-none', '/api/sessions/w1-strict', {}], ['other-path', '/api/w1-unrouted', { 'x-telepty-token': daemon.token }]]) {
        wsRefused(capture, `strict/ws/${label}`, await wsProbe(suite, daemon.port, daemon.verify, route, headers),
          401, 'PRINCIPAL_WEBSOCKET_UNSUPPORTED', 'Full-duplex WebSocket routes are unsupported in strict principal mode.');
      }
      await daemon.verify();
    }, () => daemon.close());
  }),

  // Legacy WebSocket upgrades in default mode: header and `?token=` carriers for viewer and owner connections, the owner
  // claim after the upgrade, refusals, and other paths (websocket.js:236-506,954-1030).
  'CT-W1-008': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      const host = { 'x-telepty-token': daemon.token };
      const issued = record(capture, 'default/ws-target-registration', await call('POST', '/api/sessions/register', { headers: host,
        body: { session_id: 'w1-ws', cwd: daemon.cwd, command: 'fixture' } }), registration({ id: 'w1-ws', type: 'wrapped', command: 'fixture', cwd: daemon.cwd }));
      const mailbox = record(capture, 'default/ws-mailbox-registration', await call('POST', '/api/sessions/register', { headers: host,
        body: { session_id: 'w1-wsbox', delivery_type: 'mailbox', cwd: daemon.cwd, command: 'fixture' } }),
      registration({ id: 'w1-wsbox', type: 'mailbox', command: 'fixture', cwd: daemon.cwd, lease: true }));
      const bearer = issued.session_token; // in memory only
      const probe = (route, headers) => wsProbe(suite, daemon.port, daemon.verify, route, headers);

      // Viewers: the shared upgrade gate (websocket.js:982-1012) admits; a credential-holding session gives a viewer
      // without its bearer no authority (websocket.js:366-369), so these sockets stay plain viewers.
      wsOpened(capture, 'default/ws/viewer-header', await probe('/api/sessions/w1-ws', host));
      wsOpened(capture, 'default/ws/viewer-query', await probe(`/api/sessions/w1-ws?token=${daemon.token}`, {}));
      // websocket.js:982 reads searchParams.get('token'): the first of repeated query values.
      wsOpened(capture, 'default/ws/viewer-query-repeated', await probe(`/api/sessions/w1-ws?token=${daemon.token}&token=${secret()}`, {}));

      // R1 — owners. A claim that passes the upgrade gate is decided after the 101 (websocket.js:330-350,393-506): with the
      // session's current bearer it receives the owner_token frame bound to that session and epoch; without it, close 4003.
      const ownerFrame = (session, label, inputGeneration) => {
        try {
          assert(session.upgraded(), `${label}: upgraded`);
          assert(session.frames.length >= 1 && typeof session.frames[0] === 'string', `${label}: first frame is text`);
          let frame;
          try { frame = JSON.parse(session.frames[0]); } catch { frame = null; }
          assert(plain(frame), `${label}: first frame is a JSON object`);
          remember(frame.token);
          assert.deepEqual(Object.keys(frame).sort(), ['input_policy', 'interaction_binding', 'token', 'type'], `${label}: owner frame keys`);
          assert.equal(frame.type, 'owner_token', `${label}: owner frame type`);
          assert(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(frame.token ?? ''), `${label}: owner token shape`);
          assert.equal(frame.input_policy, 'guarded', `${label}: input policy`);
          const binding = frame.interaction_binding;
          assert(plain(binding), `${label}: interaction binding`);
          assert.deepEqual(Object.keys(binding).sort(), ['credential_generation', 'geometry_generation', 'input_generation', 'owner_generation',
            'session_epoch', 'sid', 'surface_id'], `${label}: binding keys`);
          assert(binding.sid === 'w1-ws' && binding.surface_id === 'w1-ws', `${label}: binding names the session`);
          assert(binding.session_epoch === issued.session_epoch, `${label}: binding epoch is the proven epoch`);
          assert(binding.credential_generation === 1, `${label}: binding credential generation`);
          assert(binding.input_generation === inputGeneration, `${label}: binding input generation ${inputGeneration}`);
          assert(binding.geometry_generation === 0, `${label}: binding geometry generation`);
          assert(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(binding.owner_generation ?? ''), `${label}: owner generation shape`);
          assert(binding.owner_generation !== frame.token, `${label}: owner generation differs from the owner token`);
        } catch (error) {
          rethrowAfter(error, () => capture(`W1/${label}`, { status: 0, bytes: Buffer.from(JSON.stringify({ outcome: 'unexpected',
            upgraded: session.upgraded(), frames: session.frames.length, close: Number.isSafeInteger(session.closedWith()?.code) ? session.closedWith().code : null })) }, 'projected'));
        }
        capture(`W1/${label}`, { status: 101, bytes: Buffer.from(JSON.stringify({ upgraded: true, first_frame: { type: 'owner_token',
          token: '<uuid v4>', input_policy: 'guarded', interaction_binding: { sid: 'w1-ws', session_epoch: '<issued epoch>', credential_generation: 1,
            owner_generation: '<uuid v4>', input_generation: inputGeneration, geometry_generation: 0, surface_id: 'w1-ws' } } })) }, 'projected');
      };
      // `claimed`: the socket received its owner_token first (a displaced owner) or no frame at all (a refused claim).
      const ownerClose = async (session, label, code, reason, claimed = false) => {
        try { await session.waitClose(); } catch { /* reported below */ }
        const closedWith = session.closedWith();
        const observed = { upgraded: session.upgraded(), frames: claimed ? session.frames.length >= 1 : session.frames.length === 0,
          code: closedWith?.code ?? null, reason: closedWith?.reason === reason ? reason : closedWith ? '<other>' : null };
        capture(`W1/${label}`, { status: 101, bytes: Buffer.from(JSON.stringify(observed)) }, 'projected');
        assert.deepEqual(observed, { upgraded: true, frames: true, code, reason }, `${label}: owner close (code ${closedWith?.code ?? 'none'})`);
      };
      // Each successful claim calls invalidateInteraction(…, 'owner_replaced') just before sending the frame
      // (websocket.js:496; src/interaction.js:282-287), and a fresh registration sets no interaction generation
      // (session-records.js:349-393): input generation 1 on the first claim, 2 on the replacement; geometry stays 0.
      const ownerHeader = await wsSession(suite, daemon.port, daemon.verify, '/api/sessions/w1-ws?owner=1', { ...host, 'x-telepty-session-token': bearer });
      await withCleanup(async () => {
        ownerFrame(ownerHeader, 'default/ws/owner-header-bearer', 1);
        // A second valid claim on the query carrier displaces the live owner with close 4001 (websocket.js:466-480).
        const ownerQuery = await wsSession(suite, daemon.port, daemon.verify, `/api/sessions/w1-ws?owner=1&token=${daemon.token}`, { 'x-telepty-session-token': bearer });
        await withCleanup(async () => {
          ownerFrame(ownerQuery, 'default/ws/owner-query-bearer', 2);
          await ownerClose(ownerHeader, 'default/ws/owner-header-displaced', 4001, 'Owner replaced', true);
        }, () => ownerQuery.close());
      }, () => ownerHeader.close());
      // Upgraded, then refused: the claim without the bearer, and with a wrong bearer, closes 4003 with no frame.
      for (const [label, headers] of [['owner-header-no-bearer', host], ['owner-header-wrong-bearer', { ...host, 'x-telepty-session-token': secret() }],
        ['owner-header-tampered-bearer', { ...host, 'x-telepty-session-token': bearer + 'x' }]]) {
        const session = await wsSession(suite, daemon.port, daemon.verify, '/api/sessions/w1-ws?owner=1', headers);
        await withCleanup(() => ownerClose(session, `default/ws/${label}`, 4003, 'Owner claim unauthenticated'), () => session.close());
      }

      for (const [label, route, headers] of [
        ['viewer-none', '/api/sessions/w1-ws', {}],
        ['viewer-header-wrong', '/api/sessions/w1-ws', { 'x-telepty-token': secret() }],
        ['viewer-header-wrong-shorter', '/api/sessions/w1-ws', { 'x-telepty-token': secret().slice(0, 16) }],
        ['viewer-header-repeated', '/api/sessions/w1-ws', { 'x-telepty-token': [daemon.token, daemon.token] }],
        ['viewer-query-wrong', `/api/sessions/w1-ws?token=${secret()}`, {}],
        ['viewer-header-wrong-query-right', `/api/sessions/w1-ws?token=${daemon.token}`, { 'x-telepty-token': secret() }],
        ['viewer-jwt-unconfigured', '/api/sessions/w1-ws', { authorization: `Bearer ${jwt(secret(), { sub: 'w1' })}` }],
        ['viewer-session-bearer', '/api/sessions/w1-wsbox', { 'x-telepty-session-token': mailbox.session_token }],
        // Owner claims refused at the same gate, before any owner logic: the bearer alone is not an upgrade credential.
        ['owner-none', '/api/sessions/w1-ws?owner=1', {}],
        ['owner-bearer-only', '/api/sessions/w1-ws?owner=1', { 'x-telepty-session-token': bearer }],
        ['owner-header-wrong', '/api/sessions/w1-ws?owner=1', { 'x-telepty-token': secret(), 'x-telepty-session-token': bearer }],
        ['owner-header-wrong-shorter', '/api/sessions/w1-ws?owner=1', { 'x-telepty-token': secret().slice(0, 16), 'x-telepty-session-token': bearer }],
        ['owner-header-repeated', '/api/sessions/w1-ws?owner=1', { 'x-telepty-token': [daemon.token, daemon.token], 'x-telepty-session-token': bearer }],
        ['owner-query-wrong', `/api/sessions/w1-ws?owner=1&token=${secret()}`, { 'x-telepty-session-token': bearer }],
        ['owner-header-wrong-query-right', `/api/sessions/w1-ws?owner=1&token=${daemon.token}`, { 'x-telepty-token': secret(), 'x-telepty-session-token': bearer }],
        ['other-path-none', '/api/w1-unrouted', {}],
      ]) wsRefused(capture, `default/ws/${label}`, await probe(route, headers), 401, 'PERMISSION_DENIED', CRED.error);
      for (const [label, route] of [['viewer-origin-foreign', '/api/sessions/w1-ws'], ['owner-origin-foreign', '/api/sessions/w1-ws?owner=1'],
        ['other-path-origin-foreign', '/api/w1-unrouted']]) {
        wsRefused(capture, `default/ws/${label}`, await probe(route, { ...host, 'x-telepty-session-token': bearer, origin: foreignOrigin }),
          403, 'ORIGIN_NOT_ALLOWED', ORIGIN.error);
      }
      // I1-WS-12: an authenticated upgrade on any other path is destroyed without an HTTP answer (websocket.js:1028-1030).
      const other = await probe('/api/w1-unrouted', host);
      capture('W1/default/ws/other-path-token', { status: 0, bytes: Buffer.from(JSON.stringify({ outcome: other.kind === 'error' ? 'destroyed' : 'unexpected',
        code: other.code === 'ECONNRESET' ? 'ECONNRESET' : 'other' })) }, 'projected');
      assert.equal(other.kind, 'error', `ws other path: expected a destroyed socket, got ${other.kind}`);
      assert.equal(other.code, 'ECONNRESET', 'ws other path: socket error code');
      record(capture, 'default/ws/health-after', await call('GET', '/api/health'), health);
    });
  }),

  // Pipeline order, tag side of CT-INT-3: the JSON body parser runs after CORS and before the public routes and the auth
  // middleware (http-app.js:6-8,15,25). A malformed, oversized or wrongly encoded body is refused by the parser —
  // Express's default 400/413/415 page (body-parser json.js:69-75,143-157; read.js:70-75) — on protected, public and
  // unrouted paths, with no, a valid or a foreign-Origin credential; valid JSON then follows the auth order. Each refusal
  // is sent on a keep-alive connection followed by GET /api/health on the same socket (R3): the server keeps the socket.
  // Tag defect pinned: an authenticated body-less POST reaches a handler that destructures req.body.
  'CT-W1-009': sealed(async ({ suite, capture }) => {
    await using(suite, {}, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      const healthClose = rawRequest(daemon.port, 'GET', '/api/health', {}, null, undefined, 'close');
      const healthOnSocket = (response, label) => {
        const observed = { status: response?.status ?? null, json: response ? text(response.bytes) === JSON.stringify(health.body) : false,
          connection: response?.headers.connection ?? null };
        assert.deepEqual(observed, { status: 200, json: true, connection: 'close' }, `${label}: health on the kept-alive socket`);
      };
      const inputs = [
        ['malformed', Buffer.from('{"session_id":'), 'application/json', 400, { prefix: 'SyntaxError: ' }],
        ['oversized', Buffer.from(JSON.stringify({ x: 'a'.repeat(110 * 1024) })), 'application/json', 413, 'PayloadTooLargeError: request entity too large'],
        ['charset', Buffer.from('{}'), 'application/json; charset=koi8-r', 415, 'UnsupportedMediaTypeError: unsupported charset "KOI8-R"'],
      ];
      const credentials = [['none', {}], ['token', { 'x-telepty-token': daemon.token }], ['foreign-origin', { origin: foreignOrigin }]];
      const targets = [['protected', 'POST', '/api/sessions/register'], ['public', 'GET', '/api/health'], ['unrouted', 'POST', '/api/w1-unrouted']];
      for (const [inputLabel, payload, contentType, status, marker] of inputs) {
        for (const [credentialLabel, headers] of credentials) {
          for (const [targetLabel, method, route] of targets) {
            const label = `pipeline/${inputLabel}-${credentialLabel}-${targetLabel}`;
            const result = await exchange(daemon.port, daemon.verify, rawRequest(daemon.port, method, route, headers, payload, contentType), healthClose);
            const first = result.responses[0] ?? { status: null, headers: {}, bytes: Buffer.alloc(0) };
            htmlError(capture, label, first, status, marker, { keepAlive: true });
            const lifetime = { kept_alive: result.responses.length === 2 && !result.closedEarly, reason: result.reason };
            capture(`W1/${label}-socket`, { status: 0, bytes: Buffer.from(JSON.stringify(lifetime)) }, 'projected');
            assert.deepEqual(lifetime, { kept_alive: true, reason: 'complete' }, `${label}: socket kept alive after the parser refusal`);
            healthOnSocket(result.responses[1], label);
          }
        }
      }
      record(capture, 'pipeline/health-after-parser', await call('GET', '/api/health'), health);
      // Valid JSON follows the auth order: the protected and unrouted paths refuse, the public route answers.
      for (const [label, method, route, headers, expectation] of [
        ['valid-none-protected', 'POST', '/api/sessions/register', {}, credential()],
        ['valid-origin-protected', 'POST', '/api/sessions/register', { 'x-telepty-token': daemon.token, origin: foreignOrigin }, origin()],
        ['valid-none-public', 'GET', '/api/health', {}, health],
        ['valid-none-unrouted', 'POST', '/api/w1-unrouted', {}, credential()],
      ]) record(capture, `pipeline/${label}`, await call(method, route, { headers, body: {} }), expectation);
      // Defect: Express 5 / body-parser 2 leave req.body undefined without a JSON body, and src/routes/coordination.js:27-30
      // destructures it → TypeError → 500 page. Pinned: status, page headers and envelope, the normalised first stack line
      // (V8's destructuring message), the kept-alive socket; no handoff is created; the daemon keeps answering.
      const bodiless = await exchange(daemon.port, daemon.verify,
        rawRequest(daemon.port, 'POST', '/api/handoff', { 'x-telepty-token': daemon.token, 'Content-Length': '0' }, null), healthClose);
      htmlError(capture, 'pipeline/defect-handoff-no-body', bodiless.responses[0] ?? { status: null, headers: {}, bytes: Buffer.alloc(0) }, 500,
        "TypeError: Cannot destructure property 'source_session_id' of 'req.body' as it is undefined.", { keepAlive: true });
      healthOnSocket(bodiless.responses[1], 'pipeline/defect-handoff-no-body');
      record(capture, 'pipeline/defect-handoff-list', await call('GET', '/api/handoff', { headers: { 'x-telepty-token': daemon.token } }), { status: 200, body: [] });
      record(capture, 'pipeline/defect-handoff-no-body-none', await call('POST', '/api/handoff'), credential());
      record(capture, 'pipeline/health-after-500', await call('GET', '/api/health'), health);
    });
  }),

  // Supervision (combined) mode, TELEPTY_SUPERVISION_TRUST_FILE: the challenge route is public (http-app.js:22); ordinary
  // host-token auth is unchanged for every other request (http-auth.js:161-183,225-228).
  'CT-W1-010': sealed(async ({ suite, capture }) => {
    const prepare = ({ env, state }) => {
      env.TELEPTY_SUPERVISION_TRUST_FILE = writeTrust(state, principalKey('w1-supervisor'), [{ action: 'session.register', targets: ['w1-supervised'] }]);
    };
    await using(suite, { prepare }, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      for (const [label, headers] of [['none', {}], ['foreign-origin', { origin: foreignOrigin }], ['wrong-token', { 'x-telepty-token': secret() }]]) {
        challengeDocument(capture, `supervision/public/challenge-${label}`, await call('GET', '/api/auth/challenge', { headers }));
      }
      record(capture, 'supervision/public/health-none', await call('GET', '/api/health'), health);
      for (const [label, route, headers, expectation] of [
        ['none', '/api/peers', {}, credential()],
        ['token', '/api/peers', { 'x-telepty-token': daemon.token }, { status: 200, body: { active: [], known: {} } }],
        ['query', `/api/peers?token=${daemon.token}`, {}, { status: 200, body: { active: [], known: {} } }],
        ['foreign-origin', '/api/peers', { 'x-telepty-token': daemon.token, origin: foreignOrigin }, origin()],
      ]) record(capture, `supervision/protected/${label}`, await call('GET', route, { headers }), expectation);
    });
  }),

  // M1: the unhealthy ledger answer, made deterministic. A lock file present before the daemon starts makes every
  // acquisition fail with lock_present (src/session-store/ledger-lock.js:64-66; ledger-client.js:78-90,161-175), so the
  // store never becomes healthy (src/mailbox/delivery-runtime.js:440-458) and the receipts lookup reads no ledger
  // (src/interaction.js:158-160 → daemon.js:839-843: 503 storage_unavailable). The lock holds a fixed placeholder.
  'CT-W1-011': sealed(async ({ suite, capture }) => {
    const prepare = ({ home }) => {
      const directory = path.join(home, '.config', 'aigentry-telepty');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(directory, 'tracked-injections.lock'), '{"pid":1,"token":"w1-placeholder"}\n', { mode: 0o600, flag: 'wx' });
    };
    await using(suite, { prepare }, async (daemon) => {
      const call = client(daemon.port, daemon.verify);
      const host = { 'x-telepty-token': daemon.token };
      await until(async () => {
        const result = await call('GET', '/api/ledger/status', { headers: host });
        return result.status === 200 && parse(result)?.unavailable_reason === 'lock_present';
      }, 'ledger to settle as lock_present', 20000);
      record(capture, 'ledger-unhealthy/I1-HTTP-2', await call('GET', '/api/ledger/status', { headers: host }), {
        status: 200,
        check: (doc) => {
          assert.deepEqual(Object.keys(doc).sort(), LEDGER_KEYS, 'ledger status keys');
          assert.equal(doc.schema_version, 1, 'ledger schema_version');
          assert.equal(doc.healthy, false, 'ledger healthy');
          assert.equal(doc.unavailable_reason, 'lock_present', 'ledger unavailable_reason');
          assert.equal(doc.owner, null, 'no ledger owner without the lock');
          assert.equal(doc.txn, null, 'ledger txn');
          assert(plain(doc.client), 'ledger client is an object');
          assert.deepEqual(Object.keys(doc.client).sort(), LEDGER_CLIENT_KEYS, 'ledger client keys');
          assert.equal(doc.client.store, 'lock_present', 'ledger client store state');
          assert.equal(doc.client.healthy, false, 'ledger client healthy');
          assert(plain(doc.client.lock) && doc.client.lock.held === false, 'ledger client does not hold the lock');
        },
        project: () => ({ keys: LEDGER_KEYS, schema_version: 1, healthy: false, unavailable_reason: 'lock_present', owner: null, txn: null,
          client: { keys: LEDGER_CLIENT_KEYS, store: 'lock_present', healthy: false, lock_held: false } }),
      });
      const receiptsPath = `/api/sessions/${nosuch}/interaction/receipts/w1-action`;
      for (const [label, route, headers, expectation] of [
        ['header', receiptsPath, host, { status: 503, body: interactionRefusal('storage_unavailable') }],
        ['query', withQuery(receiptsPath, `token=${daemon.token}`), {}, nonHeaderRefusal.interaction],
        ['none', receiptsPath, {}, credential()],
      ]) record(capture, `ledger-unhealthy/I1-HTTP-4-${label}`, await call('GET', route, { headers }), expectation);
    });
  }),
};
