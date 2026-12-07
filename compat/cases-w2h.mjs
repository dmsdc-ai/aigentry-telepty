// Wave W2, package w2h: what each route, socket and MCP tool of telepty 0.11.4 does and emits.
// Credential carriers are wave W1. Expectations were derived by reading the tag source; nothing here was run
// outside CI. See WAVE-W2H.md for the row map, gaps, evidence projection and the tag defects pinned as controls.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { assertStampInWindow, beginCaseRequest, caseCommandTimeout, checkCaseActive, errorCodes, ownCaseResource,
  trackCaseSocket } from './case-scope.mjs';
import { fixture, sha256, until, usingStrict, version } from './isolation.mjs';
import { assertTagFileMode, fixtureTool, windows as windowsHost, windowsPtyText } from './platform.mjs';

const api = '/api/sessions';
const session = (id, suffix = '') => `${api}/${id}${suffix}`;
const text = (bytes) => bytes.toString('utf8');
const uuidRe = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const hexRe = (n) => new RegExp(`^[0-9a-f]{${n}}$`);
const b64url = (n) => new RegExp(`^[A-Za-z0-9_-]{${n}}$`);
const echo = ['--', fixtureTool('/bin/cat')];
const omit = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, object[key]]));
const notFound = (id) => ({ success: false, code: 'SESSION_NOT_FOUND', error: 'Session not found', requested: id });
const R = (reason) => ({ schema_version: 1, stage: 'refused', reason, terminal: true, bytes_written: 0 });
const ownerCapabilities = 'input-transport-ready-v1, immediate-submit-v1, busy-input-v1';

// ── Evidence and messages ──────────────────────────────────────────────────────────────────────────────────
// Generated bearers, nonces, keys and lock contents never reach a capture, a result note or an assertion
// message. Captures hold a deterministic projection: secret-bearing keys are redacted, run-specific keys are
// replaced by their type after the case validated them, and fixture paths, UUIDs and ISO times are masked.
const SECRET = /token|nonce|secret|signature|spki|private|daemon_challenge/i;
const DYNAMIC = new Set(['session_epoch', 'epoch', 'instance_id', 'owner_generation', 'inject_id', 'remote_inject_id', 'msg_id',
  'bootstrap_op_id', 'handoff_id', 'thread_id', 'timestamp', 'ts', 'created_at', 'updated_at', 'closed_at', 'sampled_at',
  'observed_at', 'since', 'since_ms', 'duration_ms', 'last_output_at', 'lease_expires_at', 'expires_at', 'waited_ms',
  'gate_wait_ms', 'injected_at', 'ready_at', 'pid', 'ptyPid', 'ownerPid', 'port', 'session_instance', 'cursor',
  'request_digest', 'receipt_id', 'fingerprint', 'elapsed_ms', 'age_ms', 'idle_seconds', 'idleSeconds',
  'disconnected_seconds', 'last_activity_at', 'last_disconnected_at', 'lastActivityAt', 'createdAt',
  'lastDisconnectedAt', 'lastConnectedAt', 'event_loop', 'at', 'transport']);
let fixtureRoot = /^$/;
function scrub(value) {
  return value.replace(fixtureRoot, '<fixture>').replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<iso>');
}
function project(value, key = null) {
  if (value === null || value === undefined) return null;
  if (key !== null && SECRET.test(key)) return '<redacted>';
  if (key !== null && DYNAMIC.has(key)) return `<${Array.isArray(value) ? 'array' : typeof value}>`;
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map(entry => project(entry));
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, project(v, k)]));
  return value;
}
function summary(bytes) {
  try { return JSON.stringify(project(JSON.parse(text(bytes)))).slice(0, 2000); }
  catch { return `<non-JSON body, ${bytes.length} bytes>`; }
}
// Status 0 marks evidence that is not an HTTP response (MCP text, constructed input); 101 marks an upgrade.
// `fields` is an explicit allow-list for responses that carry secrets: only those keys are recorded.
function bindEvidence(suite, capture) {
  const root = suite.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  fixtureRoot = new RegExp(`${root}/fixture-[^/"\\s]+`, 'g');
  return (label, result, kind = 'projected', fields = null) => {
    let body;
    if (result.text !== undefined) body = { text: scrub(result.text) };
    else if (result.value !== undefined) body = project(fields ? pick(result.value, fields) : result.value);
    else {
      try { const parsed = JSON.parse(text(result.bytes)); body = project(fields ? pick(parsed, fields) : parsed); }
      catch { body = '<non-JSON body>'; }
    }
    capture(label, { status: result.status ?? 0, bytes: Buffer.from(JSON.stringify(body) + '\n') }, kind);
  };
}

function firstDifference(actual, expected, at = '$') {
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') return at;
  const prototype = Object.getPrototypeOf(expected);
  if (Object.getPrototypeOf(actual) !== prototype || ![Object.prototype, Array.prototype, null].includes(prototype)) return at;
  for (const key of Object.keys(expected)) {
    const present = Object.hasOwn(actual, key);
    if (present && isDeepStrictEqual(actual[key], expected[key])) continue;
    // Report expected schema keys. Unexpected keys and non-identifier keys can carry data.
    const segment = Array.isArray(expected) && /^\d+$/.test(key) ? `[${key}]`
      : /^[A-Za-z_]\w{0,31}$/.test(key) ? `.${key}` : '.*';
    const child = at + segment;
    return present ? firstDifference(actual[key], expected[key], child) : child;
  }
  if (Array.isArray(expected) && actual.length !== expected.length) return at + '.length';
  return Object.keys(actual).some(key => !Object.hasOwn(expected, key)) ? at + '.*' : at;
}

// Case boundary: a failure leaves with the case ID, the failing site in this file and a value-free reason.
// Raw actual/expected values, causes and stacks stay behind; publish only allowlisted error fields.
function sanitized(id, error) {
  const site = /cases-w2h\.mjs:(\d+)/.exec(String(error?.stack ?? ''))?.[1];
  let reason;
  if (error instanceof assert.AssertionError) {
    const operator = error.operator;
    if (operator === 'deepStrictEqual') {
      reason = `deepStrictEqual assertion failed at ${firstDifference(error.actual, error.expected)}`;
    } else {
      reason = error.generatedMessage ? `${operator} assertion failed` : error.message;
    }
  } else if (/^Timed out/.test(String(error?.message))) reason = error.message;
  else reason = `${error?.name ?? 'Error'} thrown`;
  const failure = new Error(`${id}: ${reason}${site ? ` (cases-w2h.mjs:${site})` : ''}${error?.teardown ? ` | teardown: ${error.teardown}` : ''}`,
    windowsHost && error instanceof TypeError ? { cause: errorCodes(error) } : undefined);
  failure.stack = failure.message;
  return failure;
}

// Same-runtime date oracle: the MCP server renders with toLocaleString() under LANG=C.UTF-8 TZ=UTC; a Node child
// with exactly that environment renders the same pinned input, so the full text can be compared.
function localeDate(value) {
  return execFileSync(process.execPath, ['-e', 'process.stdout.write(new Date(process.argv[1]).toLocaleString())', value],
    { env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC' }, timeout: caseCommandTimeout(10000), killSignal: 'SIGKILL' }).toString('utf8');
}
function format(value, re, what) {
  assert(typeof value === 'string' && re.test(value), `${what} has an unexpected format`);
}
function response(result, status = 200) {
  assert.equal(result.status, status, `HTTP ${result.status}: ${summary(result.bytes)}`);
  return result.json();
}

// ── Bounded resources owned by one case ────────────────────────────────────────────────────────────────────
async function within(promise, ms, what) {
  const deadline = new AbortController();
  const timeout = sleep(ms, null, { signal: deadline.signal, ref: false })
    .then(() => { throw new Error(`Timed out after ${ms} ms: ${what}`); }, () => new Promise(() => {}));
  try { return await Promise.race([promise, timeout]); } finally { deadline.abort(); }
}

function resources(suite) {
  const sockets = [], processes = [], servers = [];
  return {
    // Helper that belongs in isolation.mjs: a WebSocket whose frames, close and errors are observed from
    // creation, with bounded open and close waits. Identity is verified immediately before the upgrade.
    async socket(daemon, route, headers = {}) {
      await daemon.verify();
      assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${route}`);
      suite.registerFields(headers);
      const url = new URL(`ws://127.0.0.1:${daemon.port}${route}`);
      for (const [name, value] of url.searchParams) suite.registerFields({ [name]: value });
      const WebSocket = suite.dependency('ws');
      const socket = trackCaseSocket(new WebSocket(url, {
        headers: { 'x-telepty-token': daemon.token, ...headers }, handshakeTimeout: 5000, followRedirects: false }));
      sockets.push(socket);
      const frames = [];
      socket.on('message', (data, binary) => {
        suite.registerJson(Buffer.from(data));
        if (binary) return frames.push(data);
        try { frames.push(JSON.parse(data.toString())); } catch { frames.push({ type: '<non-JSON frame>' }); }
      });
      const closed = new Promise(resolve => socket.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') })));
      const opened = new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
        socket.once('unexpected-response', (_req, res) => reject(new Error(`Upgrade refused with HTTP ${res.statusCode}`)));
      });
      socket.on('error', () => {});
      const done = beginCaseRequest();
      try { await within(opened, 8000, `WebSocket open ${route.split('?')[0]}`); }
      catch (error) { daemon.diagnoseRequest(error, 'websocket-upgrade', done); throw error; }
      finally { done?.(); }
      return { socket, frames, send: (frame) => socket.send(JSON.stringify(frame)),
        closed: (ms = 8000) => within(closed, ms, `WebSocket close ${route.split('?')[0]}`),
        frame: (predicate, what) => until(() => frames.find(predicate), what) };
    },
    // Helper that belongs in isolation.mjs: a child the case owns, registered for teardown at creation, started
    // after fixture admission, with spawn errors and exit observed. Liveness and stop use the handle only: the
    // exit state is checked immediately before the one signal, and no PID is ever probed by number.
    async process(file, args) {
      checkCaseActive();
      const child = spawn(file, args, { stdio: 'ignore' });
      let ended = false;
      const exited = new Promise(resolve => { child.once('exit', () => { ended = true; resolve(); }); child.once('error', () => { ended = true; resolve(); }); });
      const alive = () => !ended && child.exitCode === null && child.signalCode === null;
      const owned = {
        pid: child.pid,
        alive,
        stop: ownCaseResource(async () => {
          if (alive()) child.kill('SIGKILL');
          await within(exited, 5000, `${path.basename(file)} exit`);
        }, alive),
      };
      processes.push(owned);
      await within(new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }), 5000, `${path.basename(file)} spawn`);
      return owned;
    },
    track(server, isAlive) { servers.push(ownCaseResource(() => server.close(), isAlive)); },
    async release() {
      const errors = [];
      for (const socket of sockets) { try { socket.terminate(); } catch (error) { errors.push(error); } }
      for (const close of servers.reverse()) { try { await close(); } catch (error) { errors.push(error); } }
      for (const owned of processes) { try { await owned.stop(); } catch (error) { errors.push(error); } }
      if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join(' | '));
    },
  };
}

// Ownerless registrations stay DISCONNECTED rather than STALE for the whole case (daemon.js:396).
const staleHigh = ({ env }) => { env.TELEPTY_SESSION_STALE_SECONDS = '3600'; };

// Teardown always runs; a teardown error is reported beside the first failure, never in place of it.
async function settle(action, teardown) {
  let failure = null;
  try { await action(); } catch (error) { failure = error; }
  try { await teardown(); }
  catch (error) {
    if (!failure) throw error;
    failure.teardown = [failure.teardown, error?.message ?? String(error)].filter(Boolean).join('; ');
  }
  if (failure) throw failure;
}

// The fixture daemon is stopped before the case returns, so no daemon timer outlives the case.
async function using(suite, options, action) {
  const prepare = (context) => { staleHigh(context); options.prepare?.(context); };
  const daemon = await fixture(suite, { ...options, prepare });
  await settle(() => action(daemon), () => daemon.close());
}

async function withResources(suite, action) {
  const owned = resources(suite);
  await settle(() => action(owned), () => owned.release());
}

// Daemon-spawned PTY children in this package end on their own: when released by a marker file in the
// throwaway work directory, or after a fixed 60 s. Cleanup never uses the PID-based kill route.
const selfExiting = (prefix = '') => ['-c', `${prefix}i=0; while [ ! -e compat-release ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done`];
async function releaseSpawned(daemon, ids) {
  fs.writeFileSync(path.join(daemon.cwd, 'compat-release'), '');
  await until(async () => {
    const rows = response(await daemon.request(api)).map(row => row.id);
    return ids.every(id => !rows.includes(id));
  }, 'spawned children to exit on release');
}

const post = (daemon, route, body, extra = {}) => daemon.request(route, { method: 'POST', body, ...extra });

// The extra meta read preserves the pre-request sequence of the original probes.
async function requestWithHeaders(daemon, route, { method = 'GET', body } = {}) {
  await daemon.verify();
  return daemon.request(route, { method, body });
}

async function register(daemon, id, options = {}) {
  return response(await post(daemon, `${api}/register`, { session_id: id, cwd: daemon.cwd, command: 'fixture', ...options }), 201);
}
const poll = (daemon, id) => register(daemon, id, { delivery_type: 'mailbox', lease_seconds: 300 });
const bearer = (token) => ({ auth: false, headers: { 'x-telepty-session-token': token } });

async function wrap(daemon, id, command = echo) {
  const run = await daemon.cliStart(['allow', '--id', id, ...command]);
  await until(() => {
    assert.equal(run.child.exitCode, null, 'allow bridge exited early');
    return text(run.stdout).includes(`\x1b]0;⚡ telepty :: ${id}\x07`);
  }, `allow terminal title for ${id}`);
  await until(async () => {
    const row = response(await daemon.request(session(id)));
    return row.healthStatus === 'CONNECTED' && row.transport?.bootstrap?.ready && row.ready;
  }, `ready wrapped session ${id}`);
  return run;
}

const screenLines = async (daemon, id) => response(await daemon.request(session(id, '/screen?lines=50'))).screen.split('\n');

// First-arrival evidence only: the unique marker arrives as at least one complete screen line, and no line
// carries it inside other text at that moment. It does not establish the eventual count (a wrapped /bin/cat
// echoes the marker and may print it again after a deferred CR); exact cardinality is taken from the
// authoritative mailbox where a case needs it.
async function receivedLine(daemon, id, marker) {
  const lines = await until(async () => {
    const all = await screenLines(daemon, id);
    return all.some(line => line.includes(marker)) && all;
  }, `marker on the screen of ${id}`);
  const carrying = lines.filter(line => line.includes(marker));
  assert(carrying.every(line => line === marker), `${id}: the marker arrived inside other text`);
  assert(carrying.length >= 1 && carrying.length <= 2, `${id}: marker seen ${carrying.length} times`);
}

// Bus helper: frames observed since the previous drain, closed by a marker published through
// POST /api/bus/publish. Frames the daemon emitted synchronously while answering earlier requests precede the
// marker; work it schedules asynchronously after answering is not ordered by it (the cases filter by type).
async function openBus(daemon) {
  const bus = await within(daemon.websocket('/api/bus'), 8000, 'bus upgrade');
  let cursor = 0;
  bus.drain = async () => {
    const tag = `marker-${randomUUID()}`;
    response(await post(daemon, '/api/bus/publish', { type: 'compat.marker', tag }));
    const end = await until(() => {
      const index = bus.frames.findIndex((frame, i) => i >= cursor && frame?.type === 'compat.marker' && frame.tag === tag);
      return index >= 0 && index + 1;
    }, 'bus marker') - 1;
    const frames = bus.frames.slice(cursor, end).filter(frame => frame?.type !== 'compat.marker');
    cursor = end + 1;
    return frames;
  };
  return bus;
}

async function auditRows(daemon, predicate, count, description) {
  return until(async () => {
    const rows = response(await daemon.request('/api/injects')).injects.filter(predicate);
    return rows.length >= count && rows;
  }, description);
}

async function ledgerHealthy(daemon) {
  return until(async () => {
    const status = response(await daemon.request('/api/ledger/status'));
    return status.healthy === true && status;
  }, 'tracked-inject ledger to open');
}

// A fixture-owned owner bridge: claims a registered session with its bearer, optionally advertising the
// 0.11.4 bridge capabilities, and returns the owner_token frame.
async function claimOwner(owned, daemon, id, registration, { capabilities = false, command = 'fixture' } = {}) {
  const owner = await owned.socket(daemon, `/api/sessions/${id}?owner=1&command=${command}`, {
    'x-telepty-session-token': registration.session_token,
    ...(capabilities ? { 'x-telepty-bridge-capabilities': ownerCapabilities } : {}) });
  const claim = await owner.frame(frame => frame.type === 'owner_token', `owner_token for ${id}`);
  if (typeof claim.readiness_nonce === 'string') daemon.registerSecret(claim.readiness_nonce);
  return { owner, claim };
}

function ed25519Policy() {
  const { publicKey } = generateKeyPairSync('ed25519');
  return { public_key_spki: publicKey.export({ type: 'spki', format: 'pem' }) };
}

const mailboxDir = (daemon, id) => path.join(daemon.home, '.aigentry', 'mailbox', id);

// ── MCP over stdio ─────────────────────────────────────────────────────────────────────────────────────────
// Helper that belongs in isolation.mjs: the bundled MCP server, pinned to one fixture daemon (or to a closed
// loopback port for the unreachable arms). Spawn errors, exit, malformed output and close are all bounded.
const mcpEnv = (daemon, port) => ({ HOME: daemon.home, USERPROFILE: daemon.home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8',
  TZ: 'UTC', NODE_NO_WARNINGS: '1', TELEPTY_HOST: '127.0.0.1', TELEPTY_PORT: String(port ?? daemon.port),
  TELEPTY_AUTH_TOKEN: daemon.token, TELEPTY_NO_TAILNET_AUTO: '1' });

async function mcpServer(owned, suite, daemon, port, installedCapture) {
  await daemon.verify();
  const entry = path.join(path.dirname(suite.cli), 'mcp-server', 'index.mjs');
  assert.equal(fs.realpathSync(entry), entry);
  checkCaseActive();
  const child = installedCapture ? await daemon.startMcp(port)
    : spawn(process.execPath, [entry], { cwd: daemon.cwd, env: mcpEnv(daemon, port), stdio: ['pipe', 'pipe', 'pipe'] });
  let failure = null;
  const exited = new Promise(resolve => child.once('close', resolve));
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  child.once('error', error => { failure = error; });
  owned.track({ async close() {
    if (!running()) return;
    const errors = [];
    if (installedCapture) {
      try {
        child.stdin.end();
        await within(exited, 5000, 'installed MCP EOF exit');
        assert.deepEqual([child.exitCode, child.signalCode], [0, null]);
      } catch (error) { errors.push(error); }
      if (!running()) {
        if (errors.length) throw errors[0];
        return;
      }
    }
    try { child.stdin.end(); } catch (error) { errors.push(error); }
    try { child.kill('SIGTERM'); } catch (error) { errors.push(error); }
    try { await within(exited, 3000, 'MCP server exit after SIGTERM'); }
    catch {
      if (running()) {
        try { child.kill('SIGKILL'); } catch (error) { errors.push(error); }
      }
      try { await within(exited, 5000, 'MCP server exit after SIGKILL'); }
      catch (error) { errors.push(error); }
      for (const pipe of child.stdio) {
        try { pipe?.destroy(); } catch (error) { errors.push(error); }
      }
    }
    if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join(' | '));
  } }, running);
  await within(new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }), 5000, 'MCP server spawn');
  const replies = new Map();
  let buffer = '';
  let stderrBytes = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      try { const message = JSON.parse(line); if (message.id !== undefined) replies.set(message.id, message); }
      catch { failure = new Error('MCP server wrote a line that is not JSON'); }
    }
  });
  child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
  child.stdin.on('error', () => {});
  let next = 0;
  async function call(method, params) {
    await daemon.verify();
    const id = ++next;
    const request = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    const label = `installed-mcp/${port ? 'offline' : 'online'}/${id}`;
    installedCapture?.(`${label}/input`, { bytes: Buffer.from(request), transport: 'json' }, 'constructed');
    child.stdin.write(request);
    const reply = await until(() => {
      if (failure) throw failure;
      assert.equal(child.exitCode, null, `MCP server exited (stderr ${stderrBytes} bytes)`);
      return replies.get(id);
    }, `MCP ${method}`);
    installedCapture?.(`${label}/reply`, { bytes: Buffer.from(JSON.stringify(reply) + '\n'), transport: 'json' });
    assert.equal(reply.error, undefined, `MCP ${method} returned a JSON-RPC error`);
    return reply.result;
  }
  return {
    call,
    notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'),
    tool: (name, args) => call('tools/call', { name, arguments: args }),
  };
}

// ── Shared expectations ────────────────────────────────────────────────────────────────────────────────────
const unknownLayer = (reason) => ({ status: 'unknown', reason });
const legacyReadiness = { capability: 'legacy_bridge_no_handshake',
  process_started: unknownLayer('legacy_bridge_no_handshake'), input_transport_ready: unknownLayer('legacy_bridge_no_handshake') };
const diagnosticsLimits = ['No active probe was sent to the wrapped agent.', 'Process existence does not establish agent responsiveness.',
  'PTY read-side strings and counters are bridge-reported; no end-to-end forwarding verification.',
  'Messaging stages require a separately correlated request.'];
// Projected first diagnostics report of an ownerless registration without a PID (src/diagnostics/session.js:22-74).
const diagnosticsProjection = (id) => ({
  schema_version: 1, observed_at: '<string>', read_only: true,
  identity: { machine_id: 'compat-fixture', session_id: id, session_epoch: '<string>', instance_id: '<string>', owner_generation: null, credential_generation: 1 },
  sample: { source: 'daemon_session_record', window_ms: null, previous_observed_at: null, freshness: 'current_record',
    counter_deltas: { bridge_pty_bytes: null, daemon_output_code_units: null }, counters: { bridge_pty_bytes: null, daemon_output_code_units: null } },
  layers: {
    host_network: unknownLayer('server_cannot_independently_measure_client_network_path'),
    daemon_api: { status: 'responding', source: 'authenticated_diagnostic_handler', observed_at: '<string>' },
    registration: { status: 'registered', source: 'exact_session_record', epoch_proof: 'unknown', owner_connected: null },
    bridge_heartbeat: { status: 'unknown', source: 'bridge_heartbeat_frame', observed_at: null, age_ms: null, freshness: 'unknown',
      reason: 'heartbeat_does_not_verify_pty_forwarding' },
    pty: { status: 'unknown', source: 'bridge_report_and_daemon_output_counter', bridge_read_side: null,
      last_actual_output: { observed_at: null, age_ms: null, freshness: 'unknown' },
      last_activity: { observed_at: '<string>', age_ms: '<number>', freshness: 'fresh' },
      forwarding: unknownLayer('no_end_to_end_forwarding_probe'), input_write: unknownLayer('no_correlated_write_receipt'),
      reason: 'output_silence_cannot_distinguish_waiting_suspended_hung_or_blocked_forwarding' },
    bridge_queue: { ...unknownLayer('no_bridge_queue_report'), receipts: 'unsupported_by_bridge' },
    spawn_readiness: legacyReadiness,
    wrapped_process: { presence: unknownLayer('pid_unavailable'), scheduler_state: unknownLayer('process_state_probe_not_requested'),
      responsiveness: unknownLayer('no_agent_response_probe') } },
  messaging: { correlation: 'no_request_selected', request_accepted: unknownLayer('no_correlated_request'),
    input_written: unknownLayer('no_correlated_write_receipt'), acknowledgement: unknownLayer('no_correlated_acknowledgement'),
    consumption: unknownLayer('no_correlated_consumption'), reply: unknownLayer('no_correlated_reply'), completion_fact: null },
  event_loop: '<object>', measured_symptoms: [], hypotheses: [], confirmed_causes: [],
  next_read_only_observation: 'Repeat this exact machine/session/epoch diagnostic within 60s to compare counters; inspect owner-side process state with existing permissions if needed.',
  limits: diagnosticsLimits });
const mcpTransport = { status: 'tool_handler_reached', agent_responsiveness: 'unknown', return_path_to_agent: 'unknown' };

export const casesW2H = {
  // I1-HTTP-29: registration answers, variants, refusals and the session_register / session.replaced events.
  async 'CT-W2H-001'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const bus = await openBus(daemon);
      const plainResult = await post(daemon, `${api}/register`, { session_id: 'reg-plain', cwd: daemon.cwd, command: 'fixture' });
      record('W2H/register-plain', plainResult, 'projected', ['session_id', 'type', 'command', 'credential_generation', 'provenance_capable']);
      const plain = response(plainResult, 201);
      assert.deepEqual(Object.keys(plain), ['session_id', 'type', 'command', 'cwd', 'session_token', 'session_epoch',
        'credential_generation', 'session_nonce', 'provenance_capable']);
      assert.deepEqual(omit(plain, ['session_token', 'session_epoch', 'session_nonce']), {
        session_id: 'reg-plain', type: 'wrapped', command: 'fixture', cwd: daemon.cwd, credential_generation: 1, provenance_capable: false });
      format(plain.session_epoch, b64url(22), 'session_epoch');
      format(plain.session_nonce, b64url(24), 'session_nonce');
      assert(plain.session_token.startsWith(plain.session_epoch + '.') && b64url(43).test(plain.session_token.slice(23)),
        'session_token has an unexpected format');

      const before = Date.now();
      const mailboxResult = await post(daemon, `${api}/register`, { session_id: 'reg-poll', cwd: daemon.cwd,
        command: 'fixture', delivery_type: 'mailbox', lease_seconds: 300 });
      const after = Date.now();
      record('W2H/register-mailbox', mailboxResult, 'projected', ['session_id', 'type', 'lease_expires_at', 'command', 'credential_generation', 'provenance_capable']);
      const mailbox = response(mailboxResult, 201);
      assert.deepEqual(Object.keys(mailbox), ['session_id', 'type', 'lease_expires_at', 'command', 'cwd', 'session_token',
        'session_epoch', 'credential_generation', 'session_nonce', 'provenance_capable']);
      assert.deepEqual(pick(mailbox, ['session_id', 'type', 'command', 'cwd', 'credential_generation', 'provenance_capable']), {
        session_id: 'reg-poll', type: 'mailbox', command: 'fixture', cwd: daemon.cwd, credential_generation: 1, provenance_capable: false });
      assertStampInWindow('registration-lease', mailbox.lease_expires_at, before, after, 300000,
        'lease_expires_at is epoch ms now + 300 s');

      // Re-registration without the credential: 200, same epoch, delivery changes ignored.
      const again = await post(daemon, `${api}/register`, { session_id: 'reg-plain', cwd: daemon.cwd, command: 'fixture-two',
        delivery_endpoint: 'compat-ignored' });
      record('W2H/register-again', again, 'projected', ['session_id', 'type', 'command', 'reregistered', 'provenance_capable']);
      const reregistered = response(again);
      assert.deepEqual(Object.keys(reregistered), ['session_id', 'type', 'command', 'cwd', 'reregistered', 'session_epoch', 'provenance_capable']);
      assert.deepEqual(reregistered, { session_id: 'reg-plain', type: 'wrapped', command: 'fixture-two', cwd: daemon.cwd,
        reregistered: true, session_epoch: plain.session_epoch, provenance_capable: false });
      assert.equal(response(await daemon.request(session('reg-plain'))).deliveryEndpoint, null);
      // With the credential the same request applies the delivery endpoint.
      const credentialed = response(await post(daemon, `${api}/register`, { session_id: 'reg-plain', cwd: daemon.cwd, command: 'fixture-two',
        delivery_endpoint: 'compat-applied' }, { headers: { 'x-telepty-session-token': plain.session_token } }));
      assert.deepEqual(credentialed, reregistered);
      assert.equal(response(await daemon.request(session('reg-plain'))).deliveryEndpoint, 'compat-applied');

      // First-registration variants.
      await register(daemon, 'reg-delivery', { delivery: { address: 'compat-address', kind: 'fixture' } });
      assert.deepEqual(pick(response(await daemon.request(session('reg-delivery'))), ['delivery', 'deliveryEndpoint']),
        { delivery: { address: 'compat-address', kind: 'fixture' }, deliveryEndpoint: 'compat-address' });
      await register(daemon, 'reg-ttl', { idle_ttl: '10m' });
      assert.deepEqual(pick(response(await daemon.request(session('reg-ttl'))), ['idleTtl', 'idleTtlMs', 'effectiveIdleTtlMs']),
        { idleTtl: '10m', idleTtlMs: 600000, effectiveIdleTtlMs: 600000 });
      assert.equal(response(await daemon.request(session('reg-poll'))).effectiveIdleTtlMs, null);
      const protectedResult = await post(daemon, `${api}/register`, { session_id: 'reg-protected', cwd: daemon.cwd, command: 'fixture',
        external_approval_policy: ed25519Policy() });
      assert.deepEqual(Object.keys(response(protectedResult, 201)), Object.keys(plain));
      assert.deepEqual(response(await daemon.request(session('reg-protected'))).input_policy,
        { authority: 'external-signer', supported_ingress: ['inject'], other_writes: 'denied' });

      const createOnly = await post(daemon, `${api}/register`, { session_id: 'reg-plain', cwd: daemon.cwd, create_only: true });
      record('W2H/register-create-only-exists', createOnly);
      assert.deepEqual(response(createOnly, 409), { success: false, code: 'SESSION_EXISTS',
        error: 'Session already exists; create_only refused it unchanged.', session_id: 'reg-plain' });

      const wrappedLeaseResult = await post(daemon, `${api}/register`, { session_id: 'reg-lease', cwd: daemon.cwd, lease_seconds: 60 });
      const wrappedLease = response(wrappedLeaseResult, 201);
      record('W2H/register-wrapped-lease', wrappedLeaseResult, 'projected',
        ['session_id', 'type', 'command', 'credential_generation', 'provenance_capable']);
      assert.deepEqual(Object.keys(wrappedLease), Object.keys(plain));
      assert.deepEqual(omit(wrappedLease, ['session_token', 'session_epoch', 'session_nonce']), {
        session_id: 'reg-lease', type: 'wrapped', command: 'wrapped', cwd: daemon.cwd, credential_generation: 1, provenance_capable: false });
      format(wrappedLease.session_epoch, b64url(22), 'session_epoch');
      format(wrappedLease.session_nonce, b64url(24), 'session_nonce');
      assert(wrappedLease.session_token.startsWith(wrappedLease.session_epoch + '.') && b64url(43).test(wrappedLease.session_token.slice(23)),
        'session_token has an unexpected format');
      const wrappedReadback = await daemon.request(session('reg-lease'));
      const wrappedRow = response(wrappedReadback);
      record('W2H/register-wrapped-lease-readback', wrappedReadback, 'projected', ['id', 'type', 'command']);
      assert.deepEqual(pick(wrappedRow, ['id', 'type', 'command', 'session_epoch']),
        { id: 'reg-lease', type: 'wrapped', command: 'wrapped', session_epoch: wrappedLease.session_epoch });
      for (const field of ['lease_seconds', 'lease_expires_at', 'leaseExpiresAt']) {
        assert.equal(Object.hasOwn(wrappedRow, field), false, `Wrapped session has no ${field}`);
      }

      for (const [body, status, expected] of [
        [{}, 400, { error: 'session_id is required' }],
        [{ session_id: 5 }, 400, { error: 'Invalid session_id' }],
        [{ session_id: 'reg-poll-zero', delivery_type: 'mailbox', lease_seconds: 0 }, 400,
          { code: 'INVALID_LEASE', error: 'lease_seconds must be an integer between 1 and 3600.' }],
        [{ session_id: 'reg/poll', delivery_type: 'mailbox' }, 400,
          { code: 'INVALID_SESSION_ID', error: 'Invalid mailbox session identifier.' }],
        [{ session_id: 'reg-poll-endpoint', delivery_type: 'mailbox', delivery_endpoint: 'x' }, 400,
          { code: 'INVALID_DELIVERY', error: 'Mailbox sessions do not accept delivery endpoints.' }],
        [{ session_id: 'reg-ttl-bad', idle_ttl: 'abc' }, 400,
          { error: 'idle_ttl must be a duration like 30m, 1h, 2d, or off', code: 'INVALID_IDLE_TTL' }],
        [{ session_id: 'reg-policy-bad', external_approval_policy: { public_key_spki: 'not a key' } }, 400,
          { code: 'INVALID_APPROVAL_POLICY', error: 'External approval requires an Ed25519 SPKI public key.' }],
        [{ session_id: 'reg-plain', external_approval_policy: ed25519Policy() }, 409,
          { code: 'APPROVAL_POLICY_IMMUTABLE', error: 'External approval policy is immutable for this session instance.' }],
        [{ session_id: 'reg-plain', delivery_type: 'mailbox' }, 403,
          { code: 'SESSION_CREDENTIAL_REQUIRED', error: 'Current session credential is required.' }],
      ]) assert.deepEqual(response(await post(daemon, `${api}/register`, { cwd: daemon.cwd, ...body }), status), expected, JSON.stringify(project(body)));

      await register(daemon, 'rep-1');
      await register(daemon, 'rep-2');
      const events = (await bus.drain()).filter(frame => ['session_register', 'session.replaced'].includes(frame.type));
      for (const event of events) format(event.timestamp, isoRe, 'event timestamp');
      const registered = (id) => ({ type: 'session_register', sender: 'daemon', session_id: id, command: 'fixture', cwd: daemon.cwd });
      assert.deepEqual(events.map(event => omit(event, ['timestamp'])), [
        registered('reg-plain'), registered('reg-poll'), registered('reg-delivery'), registered('reg-ttl'), registered('reg-protected'),
        { ...registered('reg-lease'), command: 'wrapped' }, registered('rep-1'),
        { type: 'session.replaced', sender: 'daemon', old_id: 'rep-1', new_id: 'rep-2', alias: 'rep' },
        registered('rep-2'),
      ], 'One session_register per new instance; session.replaced precedes it; re-registration and refusals emit none');
      assert.equal(response(await daemon.request(session('rep-1'))).id, 'rep-1', 'session.replaced does not remove the older record');
    });
  },

  // I1-HTTP-30: rename answer, refusals and the session_rename event.
  async 'CT-W2H-002'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const original = await register(daemon, 'rename-src');
      await register(daemon, 'rename-taken');
      const bus = await openBus(daemon);
      const renamed = await daemon.request(session('rename-src'), { method: 'PATCH', body: { new_id: 'rename-dst' } });
      record('W2H/rename', renamed);
      assert.deepEqual(response(renamed), { success: true, old_id: 'rename-src', new_id: 'rename-dst' });
      const row = response(await daemon.request(session('rename-dst')));
      assert.equal(row.id, 'rename-dst');
      assert.equal(row.session_epoch, original.session_epoch);
      assert.deepEqual(response(await daemon.request(session('rename-src')), 404), { error: 'Session not found' });
      const [event, ...rest] = await bus.drain();
      assert.deepEqual(rest, []);
      format(event.timestamp, isoRe, 'event timestamp');
      assert.deepEqual(omit(event, ['timestamp']), { type: 'session_rename', sender: 'daemon', old_id: 'rename-src', new_id: 'rename-dst' });
      const patch = (id, body) => daemon.request(session(id), { method: 'PATCH', body });
      assert.deepEqual(response(await patch('rename-absent', { new_id: 'x' }), 404), { error: 'Session not found', requested: 'rename-absent' });
      assert.deepEqual(response(await patch('rename-dst', { new_id: 'rename-taken' }), 409), { error: "Session ID 'rename-taken' is already in use." });
      assert.deepEqual(response(await patch('rename-dst', { new_id: 'rename-dst' }), 409), { error: "Session ID 'rename-dst' is already in use." });
      assert.deepEqual(response(await patch('rename-dst', {}), 400), { error: 'new_id is required' });
      assert.deepEqual(response(await patch('rename-dst', { new_id: 7 }), 400), { error: 'Invalid new_id' });
      assert.deepEqual(await bus.drain(), [], 'Refused renames emit no event');
    });
  },

  // I1-HTTP-15: daemon spawn answer, child start, duplicate and validation refusals, session_spawn event,
  // and the spawn rate limit with Retry-After. Every spawned PTY is killed through the route even on failure.
  async 'CT-W2H-003'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await settle(async () => {
        const bus = await openBus(daemon);
        const body = { session_id: 'spawned', command: fixtureTool('/bin/sh'), args: selfExiting("printf 'compat-spawned\\n'; "), cwd: daemon.cwd };
        const created = await post(daemon, `${api}/spawn`, body);
        record('W2H/spawn', created);
        assert.deepEqual(response(created, 201), { session_id: 'spawned', command: fixtureTool('/bin/sh'), cwd: daemon.cwd });
        const lines = await until(async () => {
          const all = await screenLines(daemon, 'spawned');
          return all.includes('compat-spawned') && all;
        }, 'spawned child output');
        assert.equal(lines.filter(line => line.includes('compat-spawned')).length, 1, 'Child output appears once as a whole line');
        const events = (await bus.drain()).filter(frame => frame.type === 'session_spawn');
        assert.equal(events.length, 1);
        format(events[0].timestamp, isoRe, 'event timestamp');
        assert.deepEqual(omit(events[0], ['timestamp']), { type: 'session_spawn', sender: 'daemon', session_id: 'spawned',
          command: fixtureTool('/bin/sh'), cwd: daemon.cwd });
        const duplicate = await post(daemon, `${api}/spawn`, body);
        record('W2H/spawn-duplicate', duplicate);
        assert.deepEqual(response(duplicate, 409), { error: "Session ID 'spawned' is already active." });
        for (const [patch, expected] of [
          [{ session_id: 'spawn bad' }, { error: 'Invalid session_id.', code: 'INVALID_SESSION_ID' }],
          [{ session_id: 'spawn-nocmd', command: '' }, { error: 'Invalid command.' }],
          [{ session_id: 'spawn-type', type: 'ROBOT' }, { error: 'Invalid type.', code: 'INVALID_SESSION_TYPE' }],
          [{ session_id: 'spawn-args', args: 'not-an-array' }, { error: 'Invalid args.' }],
          [{ session_id: 'spawn-cols', cols: 0 }, { error: 'Invalid cols.' }],
          [{ session_id: 'spawn-policy', require_owner_proof: true }, { error: 'Invalid unsupported protected spawn policy; use register.' }],
        ]) assert.deepEqual(response(await post(daemon, `${api}/spawn`, { ...body, ...patch }), 400), expected, JSON.stringify(patch));
        assert.deepEqual(response(await daemon.request(api)).map(row => row.id), ['spawned']);
      }, () => releaseSpawned(daemon, ['spawned']));
    });
    // Rate limit: 8 tokens refilled at one per second, full in a fresh daemon. Ten concurrent spawns are timed;
    // every reply must be 201 or 429. Only a burst that took at least a second without any 429 counts as a
    // missed measurement window and is retried in a new fixture (at most three).
    let measured = null;
    const windows = [];
    for (let attempt = 0; attempt < 3 && !measured; attempt++) {
      await using(suite, {}, async daemon => {
        const ids = Array.from({ length: 10 }, (_, index) => `burst-${String.fromCharCode(97 + index)}`);
        await settle(async () => {
          const started = Date.now();
          const results = await Promise.all(ids.map(id => requestWithHeaders(daemon, `${api}/spawn`, { method: 'POST',
            body: { session_id: id, command: fixtureTool('/bin/sh'), args: selfExiting(), cwd: daemon.cwd } })));
          const elapsed = Date.now() - started;
          const statuses = results.map(result => result.status);
          windows.push(`${statuses.filter(status => status === 429).length} refused in ${elapsed} ms`);
          assert(statuses.every(status => status === 201 || status === 429), 'Every spawn reply is 201 or 429');
          assert(statuses.filter(status => status === 201).length >= 8, 'The first eight spawns are admitted');
          const refused = results.filter(result => result.status === 429);
          if (!refused.length) { assert(elapsed >= 1000, 'No refusal although the burst fit in one refill period'); return; }
          record('W2H/spawn-rate-limited', refused[0]);
          for (const result of refused) {
            assert.deepEqual(response(result, 429), { error: 'Spawn rate limit exceeded.', code: 'SPAWN_RATE_LIMITED' });
            assert.equal(result.headers.get('retry-after'), '1');
          }
          measured = true;
        }, async () => {
          const rows = response(await daemon.request(api)).map(row => row.id);
          await releaseSpawned(daemon, ids.filter(id => rows.includes(id)));
        });
      });
    }
    assert(measured, `Spawn rate limit never measured within its window: ${windows.join('; ')}`);
  },

  // I1-HTTP-36: kill of process-less records, of an owned registration, of a daemon-spawned PTY, refusals,
  // record removal and the session_closed event.
  async 'CT-W2H-004'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await register(daemon, 'doomed');
      await register(daemon, 'forced');
      const guarded = await register(daemon, 'guarded');
      const bus = await openBus(daemon);
      const kill = (id, body, extra, query = '') => post(daemon, session(id, `/kill${query}`), body, extra);
      const noProcess = { pid: null, signaled: false, escalated: false, reason: 'NO_PROCESS' };
      assert.deepEqual(response(await kill('kill-absent', {}), 404), { error: 'Session not found', requested: 'kill-absent' });
      assert.deepEqual(response(await kill('doomed', { timeout: -1 }), 400),
        { error: 'timeout must be a non-negative number of seconds', code: 'INVALID_TIMEOUT' });
      const killed = await kill('doomed', {});
      record('W2H/kill', killed);
      assert.deepEqual(response(killed), { success: true, session_id: 'doomed', status: 'closed', reason: 'manual', force: false,
        timeout_ms: 5000, kill: noProcess });
      assert.deepEqual(response(await kill('forced', { reason: 'compat', force: true, timeout: 2 })), { success: true,
        session_id: 'forced', status: 'closed', reason: 'compat', force: true, timeout_ms: 2000, kill: noProcess });
      const ownedRefused = await kill('guarded', {}, {}, '?owned=true');
      record('W2H/kill-owned-refused', ownedRefused);
      assert.deepEqual(response(ownedRefused, 403), { success: false, code: 'OWNED_KILL_FORBIDDEN', error: 'Kill requires the current session credential.' });
      assert.deepEqual(response(await kill('guarded', {}, { headers: { 'x-telepty-session-token': guarded.session_token } }, '?owned=true')),
        { success: true, session_id: 'guarded', status: 'closed', reason: 'manual', force: false, timeout_ms: 5000, kill: noProcess });
      assert.deepEqual(response(await daemon.request(session('doomed')), 404), { error: 'Session not found' });
      assert.deepEqual(response(await kill('doomed', {}), 404), { error: 'Session not found', requested: 'doomed' });
      assert.deepEqual(response(await daemon.request(api)), []);
      const closed = (await bus.drain()).filter(frame => frame.type === 'session_closed');
      const closedEvent = (id, reason, force) => ({ type: 'session_closed', event_type: 'session_closed', sender: 'daemon', session_id: id,
        reason, force, pid: null, signal: null, escalated: false, process_action_error: null, source: 'api' });
      assert.deepEqual(closed.map(event => pick(event, ['type', 'event_type', 'sender', 'session_id', 'reason', 'force', 'pid',
        'signal', 'escalated', 'process_action_error', 'source'])),
        [closedEvent('doomed', 'manual', false), closedEvent('forced', 'compat', true), closedEvent('guarded', 'manual', false)]);
      for (const event of closed) format(event.timestamp, isoRe, 'event timestamp');

      // A PTY this fixture daemon spawned for the case (a self-exiting /bin/sh): SIGTERM to its pid ends it before
      // the liveness check. No other process is created between the kill and the observed end; the daemon that
      // holds the kill timer is stopped before the case returns; cleanup never uses the kill route.
      await settle(async () => {
        // Windows uses one process so taskkill cannot race a shell forking its next sleep in the fixture cwd.
        const command = windowsHost ? process.execPath : fixtureTool('/bin/sh');
        const args = windowsHost ? ['-e',
          'const fs = require("node:fs"); const marker = process.argv[1]; ' +
          'process.stdout.write("compat-kill-ready\\n"); ' +
          'setInterval(() => { if (fs.existsSync(marker)) process.exit(0); }, 50); ' +
          'setTimeout(() => process.exit(0), 60000);',
          path.join(daemon.cwd, 'compat-release')] : selfExiting();
        response(await post(daemon, `${api}/spawn`, { session_id: 'kill-pty', command, args, cwd: daemon.cwd }), 201);
        const ptyPid = response(await daemon.request(session('kill-pty'))).ptyPid;
        assert(Number.isSafeInteger(ptyPid) && ptyPid > 0, 'Spawned session publishes its PTY pid');
        if (windowsHost) {
          await until(async () => (await screenLines(daemon, 'kill-pty')).includes('compat-kill-ready'),
            'Windows kill fixture to enter its marker wait');
          assert.equal(response(await daemon.request(session('kill-pty'))).ptyPid, ptyPid);
        }
        const ptyKill = await kill('kill-pty', { timeout: 2 });
        record('W2H/kill-pty', ptyKill, 'projected', ['success', 'session_id', 'status', 'reason', 'force', 'timeout_ms']);
        const ptyBody = response(ptyKill);
        if (windowsHost) {
          record('W2H/windows-kill-outcome', { status: ptyKill.status, value: ptyBody.kill }, 'projected',
            ['signaled', 'signal', 'escalated', 'reason']);
        }
        assert(ptyBody.kill.pid === ptyPid, 'The kill signalled the published PTY pid');
        assert.deepEqual({ ...ptyBody, kill: omit(ptyBody.kill, ['pid']) }, { success: true, session_id: 'kill-pty', status: 'closed',
          reason: 'manual', force: false, timeout_ms: 2000, kill: { signaled: true, signal: 'SIGTERM', escalated: false, reason: null } });
        assert.deepEqual(response(await daemon.request(session('kill-pty')), 404), { error: 'Session not found' });
      }, async () => {
        if ((await daemon.request(session('kill-pty'))).status === 200) await releaseSpawned(daemon, ['kill-pty']);
      });
    });
  },

  // I1-HTTP-60: idle_gt keeps rows with idleSeconds > N only; a non-number filters everything out.
  async 'CT-W2H-005'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await register(daemon, 'idle-old', { last_activity_at: '2000-01-01T00:00:00.000Z' });
      await register(daemon, 'idle-fresh');
      const ids = async (query) => {
        const result = await daemon.request(`${api}${query}`);
        record(`W2H/idle-${query.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'none'}`, result);
        return response(result).map(row => row.id);
      };
      assert.deepEqual(await ids('?idle_gt=1000000'), ['idle-old']);
      assert.deepEqual(await ids('?idle_gt=-1'), ['idle-old', 'idle-fresh']);
      assert.deepEqual(await ids('?idle_gt=abc'), []);
      assert.deepEqual(await ids('?idle_gt='), ['idle-old', 'idle-fresh']);
      assert.deepEqual(await ids(''), ['idle-old', 'idle-fresh']);
    });
  },

  // I1-HTTP-28: submit-all with no sessions, an ownerless session, a ready wrapped child, the rate limit
  // (bounded burst, Retry-After), and the tag defect with a poll session present.
  async 'CT-W2H-006'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    const submitAll = (daemon) => requestWithHeaders(daemon, `${api}/submit-all`, { method: 'POST', body: {} });
    await using(suite, {}, async daemon => {
      const empty = await submitAll(daemon);
      record('W2H/submit-all-empty', empty);
      assert.deepEqual(response(empty), { success: true, results: { successful: [], failed: [] } });
    });
    // One token, full in a fresh daemon, refilled at one per second. Three concurrent calls are timed and every
    // reply classified (200 or 429 only). A burst that took at least a second without a 429 is a missed
    // measurement window and is retried in a new fixture (at most three); anything else is a contract failure.
    let measured = null;
    const windows = [];
    for (let attempt = 0; attempt < 3 && !measured; attempt++) {
      await using(suite, {}, async daemon => {
        await register(daemon, 'submit-plain');
        const started = Date.now();
        const burst = await Promise.all([submitAll(daemon), submitAll(daemon), submitAll(daemon)]);
        const elapsed = Date.now() - started;
        const statuses = burst.map(result => result.status);
        windows.push(`${statuses.filter(status => status === 429).length} refused in ${elapsed} ms`);
        assert(statuses.every(status => status === 200 || status === 429), 'Every submit-all reply is 200 or 429');
        assert(statuses.includes(200), 'The full bucket admits the first call');
        const admitted = burst.find(result => result.status === 200);
        assert.deepEqual(response(admitted), { success: true,
          results: { successful: [], failed: [{ id: 'submit-plain', strategy: 'pty_cr', error: 'Submit failed' }] } });
        const refused = burst.find(result => result.status === 429);
        if (!refused) { assert(elapsed >= 1000, 'No refusal although the burst fit in one refill period'); return; }
        record('W2H/submit-all-plain', admitted);
        record('W2H/submit-all-limited', refused);
        assert.deepEqual(response(refused, 429), { error: 'Submit rate limit exceeded.', code: 'RATE_LIMITED' });
        assert.equal(refused.headers.get('retry-after'), '1');
        measured = true;
      });
    }
    assert(measured, `Submit rate limit never measured within its window: ${windows.join('; ')}`);
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'submit-wrapped');
      const wrapped = await submitAll(daemon);
      record('W2H/submit-all-wrapped', wrapped);
      assert.deepEqual(response(wrapped), { success: true, results: { successful: [{ id: 'submit-wrapped', strategy: 'pty_cr' }], failed: [] } });
    });
    // Tag defect: a poll session makes submitViaPty write to a null PTY; Express answers with its default page.
    await using(suite, {}, async daemon => {
      await poll(daemon, 'submit-poll');
      const crashed = await submitAll(daemon);
      record('W2H/submit-all-poll-defect', crashed);
      assert.equal(crashed.status, 500, `HTTP ${crashed.status}`);
      assert.throws(() => crashed.json(), SyntaxError, 'Defect control: the 500 body is not JSON');
      assert(text(crashed.bytes).startsWith('<!DOCTYPE html>'), 'Defect control: Express default error page');
      await daemon.verify();
      assert.deepEqual(response(await daemon.request(api)).map(row => row.id), ['submit-poll']);
    });
  },

  // I1-HTTP-31, I1-HTTP-6: self-reported state answers with their transport block, readback, refusals,
  // the session_state_report events, and the state read of a fresh registration.
  async 'CT-W2H-007'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const target = await register(daemon, 'stateful');
      const read = await daemon.request(session('stateful', '/state'));
      record('W2H/state-read', read);
      const state = response(read);
      assert.deepEqual(Object.keys(state), ['session_id', 'activity_observation', 'completion', 'self_report', 'last_state_report_at']);
      assert.equal(state.session_id, 'stateful');
      assert.deepEqual(pick(state.activity_observation, ['kind', 'cause', 'emoji', 'tone', 'confidence', 'last_output_preview', 'fields']), {
        kind: 'session_start_phase_observed', cause: 'lifecycle_starting', emoji: '🔄', tone: 'pending', confidence: 1,
        last_output_preview: '', fields: { confidence: 1 } });
      format(state.activity_observation.since, isoRe, 'activity since');
      assert.deepEqual(state.completion, { completion_fact: null, terminal: false, capability: {
        turn_boundary: 'unavailable', observation_tracking: 'persistent', session_authentication: 'unavailable',
        session_authentication_reason: 'no_815_epoch_fact', capability_delivery: 'unavailable',
        capability_delivery_reason: '816_not_implemented', remote_sender_identity: 'unavailable',
        remote_sender_identity_reason: '817_not_implemented', outcome_protocol: 'unavailable',
        outcome_protocol_reason: 'stage_b_deferred_to_0.9.0', outcome_authority: 'orchestrator' } });
      assert.equal(state.self_report, null);
      assert.equal(state.last_state_report_at, null);
      assert.deepEqual(response(await daemon.request(session('state-absent', '/state')), 404), notFound('state-absent'));

      const bus = await openBus(daemon);
      const report = (id, body) => post(daemon, session(id, '/state'), body);
      const first = await report('stateful', { phase: 'compat-phase', current_task: 'compat-task' });
      record('W2H/state-report', first);
      const firstBody = response(first);
      assert.deepEqual(Object.keys(firstBody), ['success', 'session_id', 'transport', 'semantic']);
      assert.equal(firstBody.success, true);
      assert.equal(firstBody.session_id, 'stateful');
      const semantic = { phase: 'compat-phase', current_task: 'compat-task', blocker: null, needs_input: false, thread_id: null,
        source: 'self_report', seq: 1 };
      assert.deepEqual(firstBody.semantic, semantic);
      // Transport block of an ownerless registration with a generic command (delivery-runtime.js:1899-1985).
      const transport = firstBody.transport;
      format(transport.last_activity_at, isoRe, 'transport.last_activity_at');
      format(transport.last_disconnected_at, isoRe, 'transport.last_disconnected_at');
      format(transport.bootstrap?.ready_at, isoRe, 'transport.bootstrap.ready_at');
      assert(Number.isInteger(transport.idle_seconds) && transport.idle_seconds >= 0, 'transport.idle_seconds');
      assert(Number.isInteger(transport.disconnected_seconds) && transport.disconnected_seconds >= 0, 'transport.disconnected_seconds');
      assert.equal(transport.session_epoch, target.session_epoch);
      assert.deepEqual(omit(transport, ['idle_seconds', 'disconnected_seconds', 'last_activity_at', 'last_disconnected_at', 'session_epoch', 'bootstrap']), {
        health_status: 'DISCONNECTED', health_reason: 'OWNER_DISCONNECTED', type: 'wrapped', backend: 'kitty', terminal: 'kitty',
        active_clients: 0, ready: true, last_connected_at: null, last_inject_from: null, last_reply_to: null, last_thread_id: null,
        upstream_silent_seconds: null, upstream_bytes: 0, bridge_heartbeat_at: null, bridge_pty_bytes: null, bridge_read_side: null,
        bridge_receipts: 'unsupported_by_bridge', bridge_queue: null, immediate_submit: 'unsupported_by_bridge', owner_generation: null,
        busy_input: 'unsupported_by_bridge', input_policy: 'guarded', input_policy_source: null, readiness: legacyReadiness,
        instruction_received: { status: 'unknown', reason: 'no_message_bound_provider_acknowledgement' } });
      assert.deepEqual(omit(transport.bootstrap, ['ready_at']), { gated: false, ready: true, reason: 'generic_command_compat', queued: 0, draining: false });

      const second = response(await report('stateful', { phase: 'compat-wait', seq: 5, needs_input: true }));
      assert.deepEqual(second.semantic, { phase: 'compat-wait', current_task: null, blocker: null, needs_input: true,
        thread_id: null, source: 'self_report', seq: 5 });
      const readback = response(await daemon.request(session('stateful', '/state')));
      assert.deepEqual(readback.self_report, second.semantic);
      for (const [body, error] of [
        [{}, 'phase is required'], [{ phase: '   ' }, 'phase is required'],
        [{ phase: 'x', seq: -1 }, 'seq must be a non-negative integer'],
        [{ phase: 'x', needs_input: 'yes' }, 'needs_input must be a boolean'],
      ]) assert.deepEqual(response(await report('stateful', body), 400), { success: false, code: 'INVALID_REQUEST', error }, JSON.stringify(body));
      assert.deepEqual(response(await report('state-absent', { phase: 'x' }), 404), notFound('state-absent'));
      assert.deepEqual(response(await daemon.request(session('stateful', '/state'))).self_report, second.semantic, 'Refusals leave the report');
      const events = (await bus.drain()).filter(frame => frame.type === 'session_state_report');
      assert.deepEqual(events.map(event => pick(event, ['type', 'event_type', 'sender', 'session_id', 'semantic'])), [
        { type: 'session_state_report', event_type: 'session_state_report', sender: 'daemon', session_id: 'stateful', semantic },
        { type: 'session_state_report', event_type: 'session_state_report', sender: 'daemon', session_id: 'stateful', semantic: second.semantic },
      ]);
      // Each event carries the same transport block as its response, apart from the time-derived fields.
      const timeFields = ['idle_seconds', 'disconnected_seconds', 'last_activity_at', 'last_disconnected_at'];
      for (const [index, event] of events.entries()) {
        format(event.timestamp, isoRe, 'event timestamp');
        for (const key of timeFields) assert.equal(typeof event.transport?.[key], typeof [firstBody, second][index].transport[key], `event transport ${key} type`);
        assert.deepEqual(omit(event.transport, timeFields), omit([firstBody, second][index].transport, timeFields), 'Event transport equals the response transport');
      }
      assert.equal(events[1].timestamp, readback.last_state_report_at, 'Event timestamp is the stored report time');
    });
  },

  // I1-HTTP-32: submit on an unknown ID, the immediate path on a ready wrapped child, the gated path through a
  // fixture-owned legacy owner, the bootstrap-gate 504, and the protected-session refusal.
  async 'CT-W2H-008'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      assert.deepEqual(response(await post(daemon, session('submit-absent', '/submit'), {}), 404),
        { error: 'Session not found', requested: 'submit-absent' });
      await wrap(daemon, 'submitter');
      const bus = await openBus(daemon);
      const submitted = await post(daemon, session('submitter', '/submit'), {});
      record('W2H/submit-wrapped', submitted);
      const expected = { success: true, strategy: 'pty_cr', attempts: 1, gated: false, immediate_submit: true,
        submit_stage: 'sent_to_bridge', pty_write: 'reported_by_bridge_receipt', consumption: 'unknown',
        consumption_reason: 'not_observed_by_immediate_submit', submit_confirmed: false, forced: false };
      assert.deepEqual(response(submitted), expected);
      const events = (await bus.drain()).filter(frame => frame.type === 'submit');
      assert.equal(events.length, 1);
      format(events[0].timestamp, isoRe, 'event timestamp');
      assert.deepEqual(omit(events[0], ['timestamp']), { type: 'submit', sender: 'daemon', session_id: 'submitter', ...expected });
      assert.deepEqual(response(await post(daemon, session('submitter', '/submit'), { force: true })), { ...expected, forced: true });

      const gatedOwner = await register(daemon, 'submit-gated', { command: 'claude' });
      const { owner, claim } = await claimOwner(owned, daemon, 'submit-gated', gatedOwner, { command: 'claude' });
      owner.send({ type: 'output', data: '\u001b]133;A\u0007' });
      owner.send({ type: 'ready', ready_kind: 'composer_surface_observed', detector: 'compat', cli_key: 'claude' });
      await until(async () => response(await daemon.request(session('submit-gated'))).transport?.bootstrap?.ready === true,
        'legacy owner ready frame to release bootstrap');
      const gated = await post(daemon, session('submit-gated', '/submit'), { gate_timeout_ms: 3000 });
      record('W2H/submit-gated', gated);
      const gatedBody = response(gated);
      assert(Number.isInteger(gatedBody.gate_wait_ms) && gatedBody.gate_wait_ms >= 0, 'gate_wait_ms');
      assert.deepEqual(omit(gatedBody, ['gate_wait_ms']), { success: true, strategy: 'pty_cr', attempts: 1, gated: true,
        verify: null, confirm: null, prompt_symbol: { found: false, waited_ms: 0, reason: 'no_screen_primitive' } });
      const cr = await owner.frame(frame => frame.type === 'inject' && frame.part === 'submit', 'submit CR frame at the owner');
      format(cr.daemon_msg_id, /^submit:[0-9a-f-]{36}$/, 'daemon_msg_id');
      assert.deepEqual(omit(cr, ['daemon_msg_id']), { type: 'inject', data: '\r', part: 'submit',
        owner_generation: claim.interaction_binding.owner_generation });

      await register(daemon, 'submit-claude', { command: 'claude' });
      const timedOut = await post(daemon, session('submit-claude', '/submit'), { gate_timeout_ms: 500 });
      record('W2H/submit-bootstrap-timeout', timedOut);
      const body = response(timedOut, 504);
      format(body.bootstrap_op_id, uuidRe, 'bootstrap_op_id');
      assert.deepEqual(omit(body, ['bootstrap_op_id']), {
        error: 'Submit bootstrap-timeout — target CLI did not become ready', reason: 'bootstrap_not_ready', last_state: 'starting',
        strategy: 'none', attempts: 0, gated: true, bootstrap_queued: true,
        bootstrap: { gated: true, ready: false, ready_at: null, reason: null, queued: 1, draining: false } });

      await register(daemon, 'submit-protected', { external_approval_policy: ed25519Policy() });
      const denied = await post(daemon, session('submit-protected', '/submit'), {});
      record('W2H/submit-protected', denied);
      assert.deepEqual(response(denied, 403), { success: false, httpStatus: 403, code: 'EXTERNAL_APPROVAL_REQUIRED', bytes_written: 0,
        error: 'This protected session requires an external signature through the supported inject ingress.' });
    }));
  },

  // I1-HTTP-34: inject-bound-v1 closed result for each refusal, the peer-guard block with event and audit
  // line, and the admitted bound send through a fixture-owned owner that negotiated both capabilities.
  async 'CT-W2H-009'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      const result = (fields) => ({ schema: 'telepty.bound-inject-result/v1', stage: 'refused', session_epoch: null,
        owner_generation: null, inject_id: null, body_stage: 'not_sent', submit_stage: 'not_sent', bytes_written: 0,
        consumption: 'unknown', ...fields });
      const request = (fields) => ({ schema: 'telepty.bound-inject/v1', prompt: 'compat-bound', from: 'orchestrator',
        expected_epoch: 'fixture-epoch', expected_owner_generation: 'fixture-generation',
        require: ['immediate-submit-v1', 'busy-input-v1'], ...fields });
      const bound = (id, body) => post(daemon, session(id, '/inject-bound-v1'), body);
      const missing = await bound('bound-absent', {});
      record('W2H/bound-missing', missing);
      assert.deepEqual(response(missing, 404), result({ reason: 'session_not_found', session_id: 'bound-absent' }));
      const target = await register(daemon, 'bound-target');
      const epoch = target.session_epoch;
      for (const [body, reason] of [
        [{}, 'request_keys'], [request({ schema: 'other' }), 'request_schema'], [request({ require: ['busy-input-v1'] }), 'require_invalid'],
        [request({ prompt: 5 }), 'prompt_invalid'], [request({ from: '' }), 'from_invalid'],
      ]) assert.deepEqual(response(await bound('bound-target', body), 400), result({ reason, session_id: 'bound-target', session_epoch: epoch }), reason);
      const wrongEpoch = await bound('bound-target', request({}));
      record('W2H/bound-epoch-mismatch', wrongEpoch);
      assert.deepEqual(response(wrongEpoch, 409), result({ reason: 'epoch_mismatch', session_id: 'bound-target', session_epoch: epoch }));
      assert.deepEqual(response(await bound('bound-target', request({ expected_epoch: epoch })), 409),
        result({ reason: 'owner_generation_mismatch', session_id: 'bound-target', session_epoch: epoch }));

      const bus = await openBus(daemon);
      const blocked = await bound('bound-target', request({ from: 'compat-peer', prompt: 'hi', expected_epoch: epoch }));
      record('W2H/bound-peer-blocked', blocked);
      assert.deepEqual(response(blocked, 403), result({ reason: 'peer_inject_blocked', session_id: 'bound-target', session_epoch: epoch }));
      const events = (await bus.drain()).filter(frame => frame.type === 'peer_inject_blocked');
      assert.deepEqual(events.map(event => pick(event, ['session_id', 'target_agent', 'from', 'reason', 'attempted_kind', 'envelope_present', 'inject_id'])), [
        { session_id: 'bound-target', target_agent: 'bound-target', from: 'compat-peer', reason: 'malformed-envelope', attempted_kind: null,
          envelope_present: false, inject_id: null }]);
      const [audit] = await auditRows(daemon, row => row.source === 'inject-bound-v1', 1, 'bound-inject audit line');
      assert.deepEqual(pick(audit, ['inject_id', 'kind', 'source', 'claimed_from', 'to', 'payload_sha256', 'payload_bytes', 'delivery_result']), {
        inject_id: null, kind: 'inject', source: 'inject-bound-v1', claimed_from: 'compat-peer', to: 'bound-target', payload_sha256: sha256('hi'),
        payload_bytes: 2, delivery_result: 'blocked:malformed-envelope' });
      assert(!Object.hasOwn(audit, 'claimed_return_locator'), 'Bound refusal audit carries no claimed return fields');
      assert.equal(response(await daemon.request('/api/injects')).injects.length, 1, 'Only the guard refusal is audited');

      // Admitted: a scripted owner negotiates input-transport readiness and both bound capabilities.
      const live = await register(daemon, 'bound-live', { command: 'claude' });
      const { owner, claim } = await claimOwner(owned, daemon, 'bound-live', live, { capabilities: true, command: 'claude' });
      assert.equal(claim.transport_readiness, 'input-transport-ready-v1');
      format(claim.readiness_nonce, /^\S+$/, 'readiness_nonce');
      const binding = claim.interaction_binding;
      const child = await owned.process(fixtureTool('/bin/sleep'), ['120']);
      assert(child.alive(), 'Reported child is alive');
      const milestone = { schema: 1, session_id: 'bound-live', session_epoch: binding.session_epoch, owner_generation: binding.owner_generation,
        readiness_nonce: claim.readiness_nonce, child_seq: 1 };
      owner.send({ type: 'process_started', ...milestone, pid: child.pid, exec: 'unverified' });
      owner.send({ type: 'input_transport_ready', ...milestone, input_loop: 'attached' });
      await until(async () => response(await daemon.request(session('bound-live'))).transport?.bootstrap?.ready === true, 'bootstrap release by milestones');
      // Both milestones were accepted, as published by the current owner's handshake view.
      const readinessView = response(await daemon.request(session('bound-live', '/diagnostics?machine_id=compat-fixture'))).layers.spawn_readiness;
      format(readinessView.process_started?.observed_at, isoRe, 'process_started observed_at');
      format(readinessView.input_transport_ready?.observed_at, isoRe, 'input_transport_ready observed_at');
      assert(readinessView.process_started.pid === child.pid, 'process_started carries the reported child pid');
      assert.deepEqual({ ...readinessView, process_started: omit(readinessView.process_started, ['observed_at', 'pid']),
        input_transport_ready: omit(readinessView.input_transport_ready, ['observed_at']) }, {
        capability: 'input-transport-ready-v1', owner_generation: binding.owner_generation, owner_connected: true,
        process_started: { status: 'observed', source: 'current_owner_handshake', child_seq: 1, exec: 'unverified' },
        input_transport_ready: { status: 'observed', source: 'current_owner_handshake', child_seq: 1 },
        meaning: 'transport_only_not_instruction_receipt' }, 'Both milestones accepted, none refused');
      const prompt = `bound-${randomUUID()}`;
      const accepted = await bound('bound-live', request({ prompt, expected_epoch: binding.session_epoch, expected_owner_generation: binding.owner_generation }));
      record('W2H/bound-accepted', accepted);
      const acceptedBody = response(accepted);
      format(acceptedBody.inject_id, uuidRe, 'inject_id');
      assert.deepEqual(acceptedBody, { schema: 'telepty.bound-inject-result/v1', stage: 'accepted', reason: null, session_id: 'bound-live',
        session_epoch: binding.session_epoch, owner_generation: binding.owner_generation, inject_id: acceptedBody.inject_id,
        body_stage: 'sent_to_bridge', submit_stage: 'sent_to_bridge', bytes_written: null, consumption: 'unknown' });
      await until(() => owner.frames.filter(frame => frame.type === 'inject').length >= 2, 'bound body and submit frames');
      const [bodyFrame, submitFrame] = owner.frames.filter(frame => frame.type === 'inject');
      format(bodyFrame.daemon_msg_id, /^bound:[0-9a-f-]{36}$/, 'body daemon_msg_id');
      assert.deepEqual(omit(bodyFrame, ['daemon_msg_id']), { type: 'inject', data: `\u001b[200~${prompt}\u001b[201~`,
        inject_id: acceptedBody.inject_id, part: 'body', owner_generation: binding.owner_generation });
      assert.deepEqual(submitFrame, { type: 'inject', data: '\r', daemon_msg_id: `${bodyFrame.daemon_msg_id}:submit`,
        inject_id: acceptedBody.inject_id, part: 'submit', pair: bodyFrame.daemon_msg_id, owner_generation: binding.owner_generation });
      const [forwarded] = await auditRows(daemon, row => row.inject_id === acceptedBody.inject_id, 1, 'admitted bound audit line');
      assert.deepEqual(pick(forwarded, ['source', 'claimed_from', 'to', 'payload_sha256', 'delivery_result']), {
        source: 'inject-bound-v1', claimed_from: 'orchestrator', to: 'bound-live', payload_sha256: sha256(prompt), delivery_result: 'forwarded' });
    }));
  },

  // I1-HTTP-35: clear-strand-v1 closed result shape: blind refusals before the target is known, and the
  // identified not_stranded refusal with its audit line.
  async 'CT-W2H-010'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const result = (fields) => ({ schema: 'telepty.clear-strand-result/v1', stage: 'refused', session_epoch: null,
        owner_generation: null, cleared_inject_id: null, cleared_strand_reason: null, cleared_strand_at: null, basis: null,
        child_evidence: 'unobservable', bridge_strand: 'not_observable_by_daemon', persisted: false,
        persist_reason: 'not_attempted', pending_bootstrap_ops: 0, body_custody: 0, ...fields });
      const request = { schema: 'telepty.clear-strand/v1', from: 'orchestrator', expected_epoch: 'fixture-epoch',
        expected_owner_generation: 'fixture-generation', stranded_inject_id: null, basis: 'composer_emptied_by_operator' };
      const clear = (id, body) => daemon.request(session(id, '/clear-strand-v1'), { method: 'POST', body });
      assert.deepEqual(response(await clear('clear-target'), 415), result({ reason: 'clear_content_type', session_id: 'clear-target' }));
      for (const [body, reason] of [
        [{}, 'request_keys'], [[1], 'request_not_object'], [{ ...request, schema: 'other' }, 'request_schema'],
        [{ ...request, basis: 'guess' }, 'basis_invalid'], [{ ...request, stranded_inject_id: 'none' }, 'stranded_inject_id_invalid'],
      ]) assert.deepEqual(response(await clear('clear-target', body), 400), result({ reason, session_id: 'clear-target' }), reason);
      const missing = await clear('clear-target', request);
      record('W2H/clear-missing', missing);
      assert.deepEqual(response(missing, 404), result({ reason: 'session_not_found', session_id: 'clear-target' }));
      const target = await register(daemon, 'clear-target');
      const refused = await clear('clear-target', request);
      record('W2H/clear-not-stranded', refused);
      assert.deepEqual(response(refused, 409), result({ reason: 'not_stranded', session_id: 'clear-target',
        session_epoch: target.session_epoch, basis: 'composer_emptied_by_operator' }));
      const [audit] = await auditRows(daemon, row => row.source === 'clear-strand-v1', 1, 'clear-strand audit line');
      assert.deepEqual(pick(audit, ['kind', 'source', 'to', 'payload_bytes', 'delivery_result']), {
        kind: 'operator-clear', source: 'clear-strand-v1', to: 'clear-target', payload_bytes: 0, delivery_result: 'refused:not_stranded' });
      assert.equal(response(await daemon.request('/api/injects')).injects.length, 1, 'Blind refusals write no audit line');
    });
    const { exerciseStrandClear } = await import('./owner.mjs');
    await exerciseStrandClear(suite, capture, 'w2h/clear/owner', async (daemon, id, label, request, status) => {
      const result = await post(daemon, session(id, '/clear-strand-v1'), request);
      record(`W2H/clear-owner-${label}`, result);
      return response(result, status);
    });
  },

  // I1-HTTP-80 (tag control for CT-AC-3): every guard branch of the peer lane on POST /inject, exact queue
  // depths of admitted sends, the raw-versus-resolved target rule, and the orchestrator-list switch.
  async 'CT-W2H-011'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    const envelope = (fields) => JSON.stringify({ kind: 'ask-request', from: 'claude-sender', to: 'codex-target',
      thread_id: 't1', round: 1, question: 'q', ...fields });
    const inject = (daemon, id, body) => post(daemon, session(id, '/inject'), body);
    const blockedBody = (reason) => ({ success: false, code: 'PEER_INJECT_BLOCKED',
      error: 'Peer-lane inject blocked: not a sanctioned ask-request/ask-reply envelope. Use bin/ask.sh.',
      reason, sanctioned_channel: 'bin/ask.sh' });
    function queuedSend(result, pending) {
      const body = response(result);
      assert.deepEqual(Object.keys(body).sort(), ['bootstrap_op_id', 'bootstrap_queued', 'inject_id', 'pending', 'strategy', 'submit', 'success']);
      format(body.inject_id, uuidRe, 'inject_id');
      format(body.bootstrap_op_id, uuidRe, 'bootstrap_op_id');
      assert.deepEqual(omit(body, ['inject_id', 'bootstrap_op_id']),
        { success: true, strategy: 'bootstrap_queue', submit: 'queued', bootstrap_queued: true, pending });
      return body;
    }
    await using(suite, {}, async daemon => {
      await register(daemon, 'codex-target', { command: 'codex' });
      await register(daemon, 'orchestrator', { command: 'codex' });
      await ledgerHealthy(daemon); // a named send first begins durable tracking
      const bus = await openBus(daemon);
      const hello = await inject(daemon, 'codex-target', { prompt: 'hello', from: 'claude-sender' });
      record('W2H/peer-guard-malformed', hello);
      assert.deepEqual(response(hello, 403), blockedBody('malformed-envelope'));
      for (const [prompt, reason] of [
        [JSON.stringify({ kind: 'chat' }), 'wrong-kind'],
        [JSON.stringify({ kind: 'ask-request', from: 'claude-sender' }), 'invalid-field'],
        [envelope({ from: 'someone-else' }), 'from-mismatch'],
      ]) {
        const result = await inject(daemon, 'codex-target', { prompt, from: 'claude-sender' });
        record(`W2H/peer-guard-${reason}`, result);
        assert.deepEqual(response(result, 403), blockedBody(reason));
      }
      const events = (await bus.drain()).filter(frame => frame.type === 'peer_inject_blocked');
      assert.deepEqual(events.map(event => pick(event, ['type', 'event_type', 'sender', 'session_id', 'target_agent', 'from', 'reason',
        'attempted_kind', 'envelope_present'])), ['malformed-envelope', 'wrong-kind', 'invalid-field', 'from-mismatch'].map(reason => ({
        type: 'peer_inject_blocked', event_type: 'peer_inject_blocked', sender: 'daemon', session_id: 'codex-target',
        target_agent: 'codex-target', from: 'claude-sender', reason, attempted_kind: null, envelope_present: reason !== 'malformed-envelope' })));
      for (const event of events) format(event.inject_id, uuidRe, 'event inject_id');
      const [audit] = await auditRows(daemon, row => row.inject_id === events[0].inject_id, 1, 'peer-guard audit line');
      assert.deepEqual(pick(audit, ['kind', 'source', 'claimed_from', 'verified_sender_sid', 'spoof_suspected', 'to', 'to_alias', 'origin',
        'origin_host', 'payload_sha256', 'payload_bytes', 'payload_preview', 'delivery_result', 'claimed_return_locator',
        'return_locator_verification', 'claimed_cross_host']), {
        kind: 'inject', source: 'inject', claimed_from: 'claude-sender', verified_sender_sid: null, spoof_suspected: false,
        to: 'codex-target', to_alias: null, origin: 'trusted-local', origin_host: 'compat-fixture', payload_sha256: sha256('hello'),
        payload_bytes: 5, payload_preview: null, delivery_result: 'blocked:malformed-envelope', claimed_return_locator: 'claude-sender',
        return_locator_verification: 'unverified', claimed_cross_host: false });

      // Untouched by the guard; each queues behind the previous one on the ownerless target.
      const sanctioned = await inject(daemon, 'codex-target', { prompt: envelope({}), from: 'claude-sender' });
      record('W2H/peer-guard-sanctioned', sanctioned);
      queuedSend(sanctioned, 1);
      queuedSend(await inject(daemon, 'codex-target', { prompt: 'hello', from: 'orchestrator' }), 2);
      const anonymous = response(await inject(daemon, 'codex-target', { prompt: 'hello' }));
      assert.deepEqual(pick(anonymous, ['success', 'strategy', 'submit', 'bootstrap_queued', 'pending']),
        { success: true, strategy: 'bootstrap_queue', submit: 'queued', bootstrap_queued: true, pending: 3 });
      queuedSend(await inject(daemon, 'orchestrator', { prompt: 'hello', from: 'claude-sender' }), 1);
      assert.deepEqual((await bus.drain()).filter(frame => frame.type === 'peer_inject_blocked'), []);
    });
    // The guard reads the raw requested ID: the orchestrator alias passes, the resolved ID itself is blocked.
    await using(suite, {}, async daemon => {
      await register(daemon, 'orchestrator-1', { command: 'codex' });
      await ledgerHealthy(daemon);
      const viaAlias = await inject(daemon, 'orchestrator', { prompt: 'hello', from: 'claude-sender' });
      record('W2H/peer-guard-raw-alias', viaAlias);
      queuedSend(viaAlias, 1);
      assert.deepEqual(response(await inject(daemon, 'orchestrator-1', { prompt: 'hello', from: 'claude-sender' }), 403),
        blockedBody('malformed-envelope'));
    });
    // Whitespace-only orchestrator list disables the guard; an empty string selects the defaults.
    for (const [value, open] of [['   ', true], ['', false]]) {
      await using(suite, { prepare: ({ env }) => { env.AIGENTRY_ORCHESTRATOR_SIDS = value; } }, async daemon => {
        await register(daemon, 'codex-target', { command: 'codex' });
        await ledgerHealthy(daemon);
        const result = await inject(daemon, 'codex-target', { prompt: 'hello', from: 'claude-sender' });
        record(`W2H/peer-guard-env-${open ? 'whitespace' : 'empty'}`, result);
        if (open) queuedSend(result, 1);
        else assert.deepEqual(response(result, 403), blockedBody('malformed-envelope'));
      });
    }
  },

  // I1-HTTP-38: bus publish relays the body unchanged, refuses a missing body, applies a state report.
  async 'CT-W2H-012'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await register(daemon, 'bus-state');
      const bus = await openBus(daemon);
      assert.deepEqual(response(await daemon.request('/api/bus/publish', { method: 'POST' }), 400), { error: 'Payload must be a JSON object' });
      const payload = { type: 'compat.custom', value: 7, nested: { list: [1, 'two'] } };
      const published = await post(daemon, '/api/bus/publish', payload);
      record('W2H/bus-publish', published);
      assert.deepEqual(response(published), { success: true, delivered: 1 });
      assert.deepEqual(response(await post(daemon, '/api/bus/publish', [1, 2])), { success: true, delivered: 1 });
      assert.deepEqual(response(await post(daemon, '/api/bus/publish', { type: 'session_state_report', session_id: 'bus-absent', phase: 'x' }), 404),
        notFound('bus-absent'));
      assert.deepEqual(await bus.drain(), [payload, [1, 2]]);
      const applied = await post(daemon, '/api/bus/publish', { type: 'session_state_report', session_id: 'bus-state', phase: 'compat-bus' });
      record('W2H/bus-publish-state', applied);
      const body = response(applied);
      assert.deepEqual(Object.keys(body), ['success', 'delivered', 'event']);
      assert.deepEqual(pick(body, ['success', 'delivered']), { success: true, delivered: 1 });
      const semantic = { phase: 'compat-bus', current_task: null, blocker: null, needs_input: false, thread_id: null, source: 'self_report', seq: 1 };
      assert.deepEqual(pick(body.event, ['type', 'event_type', 'sender', 'session_id', 'semantic']),
        { type: 'session_state_report', event_type: 'session_state_report', sender: 'daemon', session_id: 'bus-state', semantic });
      const frames = await bus.drain();
      assert.deepEqual(frames, [body.event], 'Subscribers receive exactly the applied event, not the raw payload');
      assert.deepEqual(response(await daemon.request(session('bus-state', '/state'))).self_report, semantic);

      // A turn_request is relayed and also routed into its target (src/routes/session-actions.js:835-960).
      const failure = (id, code, error, turn, message) => ({ type: 'inject_failed', event_type: 'inject_failed', sender: 'daemon',
        session_id: id, target_agent: id, code, error, source: 'bus_auto_route', turn_id: turn, original_message_id: message });
      const failureFields = ['type', 'event_type', 'sender', 'session_id', 'target_agent', 'code', 'error', 'source', 'turn_id', 'original_message_id'];
      const absentTurn = { type: 'turn_request', target: 'turn-absent', message_id: 'm1', payload: { turn_id: 't1', prompt: 'x' } };
      assert.deepEqual(response(await post(daemon, '/api/bus/publish', absentTurn)), { success: true, delivered: 1 });
      const missingEvent = await until(() => bus.frames.find(frame => frame?.type === 'inject_failed' && frame.session_id === 'turn-absent'), 'route failure event');
      assert.deepEqual(pick(missingEvent, failureFields), failure('turn-absent', 'SESSION_NOT_FOUND', 'Target session was not found.', 't1', 'm1'));
      assert(bus.frames.some(frame => frame?.type === 'turn_request' && frame.message_id === 'm1'), 'The turn request itself is relayed');

      await poll(daemon, 'turn-box');
      const turnPrompt = `turn-${randomUUID()}`;
      const routed = await post(daemon, '/api/bus/publish', { type: 'turn_request', target: 'turn-box', message_id: 'm2', payload: { turn_id: 't2', prompt: turnPrompt } });
      record('W2H/bus-turn-routed', routed);
      assert.deepEqual(response(routed), { success: true, delivered: 1 });
      const written = await until(() => bus.frames.find(frame => frame?.type === 'inject_written' && frame.turn_id === 't2'), 'route written event');
      assert.deepEqual(pick(written, ['session_id', 'target_agent', 'source_type', 'turn_id', 'original_message_id', 'delivered', 'delivery_result']), {
        session_id: 'turn-box', target_agent: 'turn-box', source_type: 'bus_auto_route', turn_id: 't2', original_message_id: 'm2',
        delivered: false, delivery_result: 'queued' });
      assert.deepEqual(response(await daemon.request(session('turn-box', '/mailbox'))).pending.filter(row => row.payload === turnPrompt)
        .map(row => pick(row, ['state', 'to'])), [{ state: 'pending', to: 'turn-box' }]);
      const [routedAudit] = await auditRows(daemon, row => row.source === 'bus' && row.delivery_result === 'queued', 1, 'routed audit line');
      assert.deepEqual(pick(routedAudit, ['kind', 'claimed_from', 'to', 'to_alias', 'origin', 'payload_sha256']), {
        kind: 'inject', claimed_from: null, to: 'turn-box', to_alias: null, origin: 'trusted-local', payload_sha256: sha256(turnPrompt) });

      const blockedTurn = { type: 'turn_request', target: 'turn-box', from: 'turn-peer', message_id: 'm3', payload: { turn_id: 't3', prompt: 'hello' } };
      assert.deepEqual(response(await post(daemon, '/api/bus/publish', blockedTurn)), { success: true, delivered: 1 });
      const blockedEvent = await until(() => bus.frames.find(frame => frame?.type === 'peer_inject_blocked' && frame.turn_id === 't3'), 'route block event');
      assert.deepEqual(pick(blockedEvent, ['session_id', 'target_agent', 'from', 'reason', 'attempted_kind', 'envelope_present', 'source', 'turn_id']), {
        session_id: 'turn-box', target_agent: 'turn-box', from: 'turn-peer', reason: 'malformed-envelope', attempted_kind: null,
        envelope_present: false, source: 'bus_auto_route', turn_id: 't3' });
      const blockedFailure = await until(() => bus.frames.find(frame => frame?.type === 'inject_failed' && frame.turn_id === 't3'), 'route block failure');
      assert.deepEqual(pick(blockedFailure, failureFields),
        failure('turn-box', 'PEER_INJECT_BLOCKED', 'Peer-lane inject blocked: malformed-envelope', 't3', 'm3'));
      await auditRows(daemon, row => row.source === 'bus' && row.delivery_result === 'blocked:malformed-envelope' && row.claimed_from === 'turn-peer', 1, 'blocked route audit line');
      assert.deepEqual(response(await daemon.request(session('turn-box', '/mailbox'))).pending.filter(row => row.payload === 'hello'), [],
        'A blocked route delivers nothing');
    });
  },

  // I1-HTTP-40: approval challenge: unknown session, no policy, invalid request, issued challenge, capacity.
  async 'CT-W2H-013'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const body = { operation: 'inject', no_enter: false, payload_sha256: sha256('compat') };
      const challenge = (id, request = body) => post(daemon, session(id, '/approval-challenge'), request);
      const missing = await challenge('approval-target');
      record('W2H/approval-missing', missing);
      assert.deepEqual(response(missing, 404), { code: 'SESSION_NOT_FOUND', error: 'Exact live session not found.' });
      await register(daemon, 'approval-target');
      const refused = await challenge('approval-target');
      record('W2H/approval-no-policy', refused);
      assert.deepEqual(response(refused, 400), { ok: false, code: 'APPROVAL_POLICY_REQUIRED' });
      const protectedSession = await register(daemon, 'approval-protected', { external_approval_policy: ed25519Policy() });
      for (const request of [{ ...body, payload_sha256: 'ABC' }, { ...body, operation: 'submit' }, { ...body, no_enter: 'no' }]) {
        assert.deepEqual(response(await challenge('approval-protected', request), 400), { ok: false, code: 'INVALID_APPROVAL_REQUEST' });
      }
      const before = Date.now();
      const issued = await challenge('approval-protected');
      const after = Date.now();
      record('W2H/approval-issued', issued, 'projected', ['ok', 'write_ingress']);
      const answer = response(issued);
      assert.deepEqual(Object.keys(answer), ['ok', 'approval', 'write_ingress']);
      const { approval } = answer;
      format(approval.nonce, b64url(32), 'approval nonce');
      format(approval.daemon_challenge, b64url(43), 'daemon challenge');
      assertStampInWindow('approval', approval.expires_at, before, after, 60000,
        'Challenge expires 60 s after issue');
      assert.deepEqual(omit(approval, ['nonce', 'daemon_challenge', 'expires_at']), { version: 1, sid: 'approval-protected',
        epoch: protectedSession.session_epoch, owner_generation: null, operation: 'inject', no_enter: false, payload_sha256: body.payload_sha256 });
      assert.deepEqual(pick(answer, ['ok', 'write_ingress']), { ok: true, write_ingress: 'inject-only' });
      const second = response(await challenge('approval-protected')).approval;
      assert(second.daemon_challenge === approval.daemon_challenge, 'The daemon challenge is fixed per daemon process');
      assert(second.nonce !== approval.nonce, 'Each challenge has a fresh nonce');
      // The first two challenges already occupy the cache. Fill the remaining entries one at a time.
      const started = performance.now();
      for (let count = 2; count < 256; count++) {
        assert.equal((await challenge('approval-protected')).status, 200, 'Every challenge below capacity is issued');
      }
      assert(performance.now() - started < 30000, 'precondition: cache fill must finish within half of the 60 s challenge lifetime');
      const full = await challenge('approval-protected');
      record('W2H/approval-capacity', full);
      assert.deepEqual(response(full, 429), { ok: false, code: 'APPROVAL_CAPACITY' });
    });
  },

  // I1-HTTP-41: shared reference upload: stored bytes and mode, idempotent repeat, refusals.
  async 'CT-W2H-014'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const content = Buffer.from('compat shared reference fixture\n');
      const hash = sha256(content);
      const body = { content_base64: content.toString('base64'), hash, fileName: `${hash}.md` };
      const created = await post(daemon, '/api/shared', body);
      record('W2H/shared-created', created);
      const answer = { success: true, hash, fileName: `${hash}.md`, promptPath: `~/.telepty/shared/${hash}.md`, created: true };
      assert.deepEqual(response(created), answer);
      const file = path.join(daemon.state, 'shared', `${hash}.md`);
      assert.deepEqual(fs.readFileSync(file), content);
      assertTagFileMode(file);
      assert.deepEqual(response(await post(daemon, '/api/shared', body)), { ...answer, created: false });
      const other = sha256('other');
      for (const [request, status, code] of [
        [{ ...body, extra: 1 }, 400, 'SHARED_REF_INVALID'],
        [{ ...body, content_base64: Buffer.from('   ').toString('base64'), hash: sha256('   '), fileName: `${sha256('   ')}.md` }, 400, 'SHARED_REF_INVALID'],
        [{ ...body, hash: other, fileName: `${other}.md` }, 409, 'SHARED_REF_HASH_MISMATCH'],
      ]) assert.deepEqual(response(await post(daemon, '/api/shared', request), status), { success: false, code });
      const large = Buffer.alloc(65537, 'a');
      const tooLarge = await post(daemon, '/api/shared', { content_base64: large.toString('base64'), hash: sha256(large), fileName: `${sha256(large)}.md` });
      record('W2H/shared-too-large', tooLarge);
      assert.deepEqual(response(tooLarge, 413), { success: false, code: 'SHARED_REF_TOO_LARGE' });
      assert.deepEqual(fs.readdirSync(path.join(daemon.state, 'shared')), [`${hash}.md`]);
    });
  },

  // I1-HTTP-42 (and the cap arm of I1-HTTP-43): multicast per-target results, bus frames, receiver
  // evidence, refusals, the peer lane including a sanctioned envelope with no recipient, and the cap.
  async 'CT-W2H-015'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    const blockedBody = (ids, reason) => ({ success: false, code: 'PEER_INJECT_BLOCKED',
      error: 'Peer-lane fan-out blocked: broadcast/multicast is operator-only. Use bin/ask.sh for peer→peer.',
      reason, sanctioned_channel: 'bin/ask.sh', results: { successful: [], failed: ids.map(id => ({ id, code: 'PEER_INJECT_BLOCKED', error: 'Peer-lane fan-out blocked' })) } });
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'mc-wrapped');
      const box = await poll(daemon, 'mc-poll');
      const pending = async () => response(await daemon.request(session('mc-poll', '/mailbox'), bearer(box.session_token))).pending;
      const bus = await openBus(daemon);
      const prompt = `multicast-${randomUUID()}`;
      const sent = await post(daemon, `${api}/multicast/inject`, { session_ids: ['mc-wrapped', 'mc-poll', 'mc-absent'], prompt });
      record('W2H/multicast', sent);
      const body = response(sent);
      const msgId = body.results.successful[1]?.msg_id;
      format(msgId, /^inject:\d+:[0-9a-f]{8}$/, 'msg_id');
      assert.deepEqual(body, { success: true, results: {
        successful: [{ id: 'mc-wrapped', strategy: 'mailbox' }, { id: 'mc-poll', strategy: 'mailbox', queued: true, delivered: false, msg_id: msgId }],
        failed: [{ id: 'mc-absent', code: 'SESSION_NOT_FOUND', error: 'Session not found' }] } });
      const frames = (await bus.drain()).filter(frame => frame.type === 'injection');
      for (const frame of frames) format(frame.timestamp, isoRe, 'event timestamp');
      assert.deepEqual(frames.map(frame => omit(frame, ['timestamp'])), ['mc-wrapped', 'mc-poll'].map(target_agent =>
        ({ type: 'injection', sender: 'cli', target_agent, content: prompt })));
      await receivedLine(daemon, 'mc-wrapped', prompt);
      assert.deepEqual((await pending()).filter(row => row.msg_id === msgId).map(row => pick(row, ['payload', 'state', 'to'])),
        [{ payload: prompt, state: 'pending', to: 'mc-poll' }]);

      assert.deepEqual(response(await post(daemon, `${api}/multicast/inject`, { session_ids: ['mc-poll'] }), 400),
        { success: false, code: 'INVALID_REQUEST', error: 'prompt is required' });
      assert.deepEqual(response(await post(daemon, `${api}/multicast/inject`, { session_ids: 'mc-poll', prompt }), 400),
        { error: 'session_ids must be an array' });
      const peer = await post(daemon, `${api}/multicast/inject`, { session_ids: ['mc-wrapped', 'mc-absent'], prompt: 'hello', from: 'mc-peer' });
      record('W2H/multicast-peer-lane', peer);
      assert.deepEqual(response(peer, 403), blockedBody(['mc-wrapped', 'mc-absent'], 'malformed-envelope'));
      const sanctionedPrompt = JSON.stringify({ kind: 'ask-request', from: 'mc-peer', to: 'mc-poll', thread_id: 't1', round: 1, question: `q-${randomUUID()}` });
      const sanctioned = await post(daemon, `${api}/multicast/inject`, { session_ids: ['mc-poll'], prompt: sanctionedPrompt, from: 'mc-peer' });
      record('W2H/multicast-peer-sanctioned', sanctioned);
      assert.deepEqual(response(sanctioned, 403), blockedBody(['mc-poll'], 'sanctioned-envelope'));
      assert.deepEqual((await pending()).filter(row => row.payload === sanctionedPrompt), [], 'A blocked fan-out reaches no recipient');
      const blocked = (await bus.drain()).filter(frame => frame.type === 'peer_inject_blocked');
      assert.deepEqual(blocked.map(frame => pick(frame, ['type', 'target_agent', 'from', 'reason', 'source'])), [
        ...['mc-wrapped', 'mc-absent'].map(target_agent => ({ type: 'peer_inject_blocked', target_agent, from: 'mc-peer', reason: 'malformed-envelope', source: 'multicast' })),
        { type: 'peer_inject_blocked', target_agent: 'mc-poll', from: 'mc-peer', reason: 'sanctioned-envelope', source: 'multicast' }]);
      assert.deepEqual(response(await post(daemon, `${api}/multicast/inject`, { session_ids: [], prompt })),
        { success: true, results: { successful: [], failed: [] } });
    });
    await using(suite, { prepare: ({ env }) => { env.TELEPTY_FANOUT_MAX_TARGETS = '1'; } }, async daemon => {
      await poll(daemon, 'cap-a');
      await poll(daemon, 'cap-b');
      for (const [route, body] of [['multicast', { session_ids: ['cap-a', 'cap-b'], prompt: 'cap' }], ['broadcast', { prompt: 'cap' }]]) {
        const result = await post(daemon, `${api}/${route}/inject`, body);
        record(`W2H/${route}-cap`, result);
        assert.deepEqual(response(result, 429), { success: false, code: 'FANOUT_TARGET_CAP',
          error: `${route} target count 2 exceeds cap 1`, cap: 1, requested: 2 });
      }
    });
  },

  // I1-HTTP-43, I1-HTTP-74 (with CT-FIX-05): broadcast named results incl. a refused target, receivers read
  // back, the single bus event only on success, zero sessions, and the peer lane reaching no session.
  async 'CT-W2H-016'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    const blockedBody = (ids, reason) => ({ success: false, code: 'PEER_INJECT_BLOCKED',
      error: 'Peer-lane fan-out blocked: broadcast/multicast is operator-only. Use bin/ask.sh for peer→peer.',
      reason, sanctioned_channel: 'bin/ask.sh', results: { successful: [], failed: ids.map(id => ({ id, code: 'PEER_INJECT_BLOCKED', error: 'Peer-lane fan-out blocked' })) } });
    await using(suite, {}, async daemon => {
      const bus = await openBus(daemon);
      const broadcast = (body) => post(daemon, `${api}/broadcast/inject`, body);
      const nobody = await broadcast({ prompt: 'nobody' });
      record('W2H/broadcast-empty', nobody);
      assert.deepEqual(response(nobody), { success: true, results: { successful: [], failed: [] } });
      assert.deepEqual(await bus.drain(), [], 'No bus event when nothing succeeded');
      await wrap(daemon, 'bc-wrapped');
      const box = await poll(daemon, 'bc-poll');
      const pending = async () => response(await daemon.request(session('bc-poll', '/mailbox'), bearer(box.session_token))).pending;
      await register(daemon, 'bc-down');
      await bus.drain();
      const prompt = `broadcast-${randomUUID()}`;
      const sent = await broadcast({ prompt });
      record('W2H/broadcast-mixed', sent);
      const body = response(sent);
      const msgId = body.results.successful[1]?.msg_id;
      format(msgId, /^inject:\d+:[0-9a-f]{8}$/, 'msg_id');
      assert.deepEqual(body, { success: true, results: {
        successful: [{ id: 'bc-wrapped', strategy: 'mailbox' }, { id: 'bc-poll', strategy: 'mailbox', queued: true, delivered: false, msg_id: msgId }],
        failed: [{ id: 'bc-down', code: 'DISCONNECTED', error: 'Session owner is disconnected.' }] } });
      const events = (await bus.drain()).filter(frame => frame.type === 'injection');
      assert.equal(events.length, 1, 'Exactly one injection event per broadcast');
      format(events[0].timestamp, isoRe, 'event timestamp');
      assert.deepEqual(omit(events[0], ['timestamp']), { type: 'injection', sender: 'cli', target_agent: 'all', content: prompt,
        session_ids: body.results.successful });
      await receivedLine(daemon, 'bc-wrapped', prompt);
      assert.deepEqual((await pending()).filter(row => row.msg_id === msgId).map(row => pick(row, ['msg_id', 'payload', 'state', 'to'])),
        [{ msg_id: msgId, payload: prompt, state: 'pending', to: 'bc-poll' }]);

      for (const [peerPrompt, reason] of [['hello', 'malformed-envelope'],
        [JSON.stringify({ kind: 'ask-request', from: 'bc-peer', to: 'bc-poll', thread_id: 't1', round: 1, question: `q-${randomUUID()}` }), 'sanctioned-envelope']]) {
        const peer = await broadcast({ prompt: peerPrompt, from: 'bc-peer' });
        record(`W2H/broadcast-peer-${reason}`, peer);
        assert.deepEqual(response(peer, 403), blockedBody(['bc-wrapped', 'bc-poll', 'bc-down'], reason));
        assert.deepEqual((await pending()).filter(row => row.payload === peerPrompt), [], 'A blocked broadcast reaches no recipient');
        const blocked = (await bus.drain()).filter(frame => frame.type === 'peer_inject_blocked');
        assert.deepEqual(blocked.map(frame => pick(frame, ['type', 'target_agent', 'from', 'reason', 'source'])), ['bc-wrapped', 'bc-poll', 'bc-down']
          .map(target_agent => ({ type: 'peer_inject_blocked', target_agent, from: 'bc-peer', reason, source: 'broadcast' })));
      }
    });
    // Zero sessions with a peer sender: refusal with no rows and no event.
    await using(suite, {}, async daemon => {
      const bus = await openBus(daemon);
      assert.deepEqual(response(await post(daemon, `${api}/broadcast/inject`, { prompt: 'hello', from: 'bc-peer' }), 403), blockedBody([], 'malformed-envelope'));
      assert.deepEqual(await bus.drain(), []);
    });
  },

  // I1-HTTP-44 … 48, I1-HTTP-65, I1-WS-13: handoff records, transitions, filters and their bus events.
  async 'CT-W2H-017'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const bus = await openBus(daemon);
      assert.deepEqual(response(await daemon.request('/api/handoff')), []);
      assert.deepEqual(response(await post(daemon, '/api/handoff', {}), 400), { error: 'synthesis is required' });
      const createdResult = await post(daemon, '/api/handoff', { source_session_id: 'src', deliberation_id: 'd1',
        synthesis: { tasks: ['a', 'b'] }, auto_execute: 1 });
      record('W2H/handoff-created', createdResult);
      const created = response(createdResult, 201);
      assert.deepEqual(Object.keys(created), ['handoff_id', 'status']);
      format(created.handoff_id, uuidRe, 'handoff_id');
      assert.equal(created.status, 'pending');
      const id = created.handoff_id;
      const second = response(await post(daemon, '/api/handoff', { synthesis: 'plain text' }), 201).handoff_id;
      const first = response(await daemon.request(`/api/handoff/${id}`));
      assert.deepEqual(Object.keys(first), ['id', 'source_session_id', 'deliberation_id', 'synthesis', 'status', 'auto_execute',
        'claimed_by', 'created_at', 'updated_at', 'progress', 'result']);
      assert.deepEqual(omit(first, ['created_at', 'updated_at']), { id, source_session_id: 'src', deliberation_id: 'd1',
        synthesis: { tasks: ['a', 'b'] }, status: 'pending', auto_execute: true, claimed_by: null, progress: [], result: null });
      format(first.created_at, isoRe, 'created_at');
      format(first.updated_at, isoRe, 'updated_at');
      assert(Date.parse(first.updated_at) >= Date.parse(first.created_at), 'updated_at must not precede created_at');
      const listed = response(await daemon.request('/api/handoff'));
      assert.deepEqual(listed.map(row => omit(row, ['created_at', 'updated_at'])), [
        { id, status: 'pending', deliberation_id: 'd1', source_session_id: 'src', auto_execute: true, claimed_by: null, task_count: 2 },
        { id: second, status: 'pending', deliberation_id: null, source_session_id: null, auto_execute: false, claimed_by: null, task_count: 0 },
      ]);
      assert.deepEqual(response(await daemon.request(`/api/handoff/${randomUUID()}`), 404), { error: 'Handoff not found' });

      const claim = (hid, body) => post(daemon, `/api/handoff/${hid}/claim`, body);
      const claimed = await claim(id, { agent_session_id: 'agent' });
      record('W2H/handoff-claimed', claimed);
      assert.deepEqual(response(claimed), { success: true, handoff_id: id, status: 'claimed' });
      assert.deepEqual(response(await claim(id, { agent_session_id: 'other' }), 409), { error: 'Handoff already claimed', claimed_by: 'agent' });
      assert.deepEqual(response(await claim(second, {}), 400), { error: 'agent_session_id is required' });
      assert.deepEqual(response(await claim(randomUUID(), { agent_session_id: 'agent' }), 404), { error: 'Handoff not found' });
      const statusFilter = async (query) => response(await daemon.request(`/api/handoff${query}`)).map(row => row.id);
      assert.deepEqual(await statusFilter('?status=claimed'), [id]);
      assert.deepEqual(await statusFilter('?status=pending'), [second]);
      assert.deepEqual(await statusFilter('?status='), [id, second]);
      assert.deepEqual(await statusFilter('?status=claimed&status=pending'), []);

      const patch = (hid, body) => daemon.request(`/api/handoff/${hid}`, { method: 'PATCH', body });
      assert.deepEqual(response(await patch(id, { status: 'executing', message: 'm1' })), { success: true, handoff_id: id, status: 'executing' });
      assert.deepEqual(response(await patch(id, { status: 'completed', result: { ok: 1 } })), { success: true, handoff_id: id, status: 'completed' });
      assert.deepEqual(response(await patch(id, { status: 'failed' }), 400), { error: 'Invalid transition: completed -> failed' });
      assert.deepEqual(response(await patch(second, { status: 'executing' }), 400), { error: 'Invalid transition: pending -> executing' });
      assert.deepEqual(response(await patch(randomUUID(), { status: 'claimed' }), 404), { error: 'Handoff not found' });
      const done = response(await daemon.request(`/api/handoff/${id}`));
      assert.deepEqual(pick(done, ['status', 'claimed_by', 'result']), { status: 'completed', claimed_by: 'agent', result: { ok: 1 } });
      assert.deepEqual(done.progress.map(entry => entry.message), ['m1']);
      format(done.progress[0].timestamp, isoRe, 'progress timestamp');

      const events = (await bus.drain()).filter(frame => /^handoff\./.test(frame.type));
      for (const event of events) format(event.timestamp, isoRe, 'event timestamp');
      assert.equal(events[0].timestamp, first.created_at);
      assert.equal(events[4].timestamp, done.updated_at);
      assert.deepEqual(events.map(event => omit(event, ['timestamp'])), [
        { type: 'handoff.created', handoff_id: id, source_session_id: 'src', deliberation_id: 'd1', auto_execute: true, task_count: 2 },
        { type: 'handoff.created', handoff_id: second, source_session_id: null, deliberation_id: null, auto_execute: false, task_count: 0 },
        { type: 'handoff.claimed', handoff_id: id, agent_session_id: 'agent' },
        { type: 'handoff.executing', handoff_id: id, claimed_by: 'agent', message: 'm1' },
        { type: 'handoff.completed', handoff_id: id, claimed_by: 'agent', message: null },
      ]);
    });
  },

  // I1-HTTP-49 … 52, I1-HTTP-66: deliberation threads, filters, close event.
  async 'CT-W2H-018'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const bus = await openBus(daemon);
      assert.deepEqual(response(await daemon.request('/api/threads')), []);
      assert.deepEqual(response(await post(daemon, '/api/threads', { participant_session_ids: 'x', topic: 't' }), 400),
        { error: 'Invalid participant_session_ids' });
      assert.deepEqual(response(await post(daemon, '/api/threads', { participant_session_ids: [''], topic: 't' }), 400),
        { error: 'Invalid participant_session_ids' });
      assert.deepEqual(response(await post(daemon, '/api/threads', {}), 400), { error: 'topic is required' });
      const createdResult = await post(daemon, '/api/threads', { topic: 'compat-topic', orchestrator_session_id: 'orch',
        participant_session_ids: ['p1', 'p2'], context: { note: 'c' } });
      record('W2H/thread-created', createdResult);
      const created = response(createdResult, 201);
      assert.deepEqual(Object.keys(created), ['thread_id', 'status']);
      format(created.thread_id, uuidRe, 'thread_id');
      assert.equal(created.status, 'active');
      const id = created.thread_id;
      const other = response(await post(daemon, '/api/threads', { topic: 'second' }), 201).thread_id;
      const thread = response(await daemon.request(`/api/threads/${id}`));
      assert.deepEqual(Object.keys(thread), ['id', 'topic', 'orchestrator_session_id', 'participant_session_ids', 'context', 'status',
        'message_count', 'created_at', 'updated_at', 'closed_at']);
      assert.deepEqual(omit(thread, ['created_at', 'updated_at']), { id, topic: 'compat-topic', orchestrator_session_id: 'orch',
        participant_session_ids: ['p1', 'p2'], context: { note: 'c' }, status: 'active', message_count: 0, closed_at: null });
      assert.deepEqual(response(await daemon.request(`/api/threads/${randomUUID()}`), 404), { error: 'Thread not found' });
      const patch = (tid, body) => daemon.request(`/api/threads/${tid}`, { method: 'PATCH', body });
      assert.deepEqual(response(await patch(id, { message_count: -1 }), 400), { error: 'Invalid message_count' });
      assert.deepEqual(response(await patch(id, { message_count: 1.5 }), 400), { error: 'Invalid message_count' });
      assert.deepEqual(response(await patch(randomUUID(), { status: 'closed' }), 404), { error: 'Thread not found' });
      assert.deepEqual(response(await patch(id, { message_count: 3 })), { success: true, thread_id: id, status: 'active' });
      assert.deepEqual(response(await patch(id, { message_count: '9' })), { success: true, thread_id: id, status: 'active' });
      assert.deepEqual(response(await patch(id, { status: 'closed', message_count: 4 })), { success: true, thread_id: id, status: 'closed' });
      assert.deepEqual(response(await patch(id, { status: 'closed' })), { success: true, thread_id: id, status: 'closed' });
      assert.deepEqual(response(await patch(other, { status: 'paused' })), { success: true, thread_id: other, status: 'active' });
      const closed = response(await daemon.request(`/api/threads/${id}`));
      assert.equal(closed.message_count, 4);
      format(closed.closed_at, isoRe, 'closed_at');
      const list = response(await daemon.request('/api/threads'));
      assert.deepEqual(list.map(row => omit(row, ['created_at', 'updated_at'])), [
        { id, topic: 'compat-topic', status: 'closed', orchestrator_session_id: 'orch', participant_count: 2, message_count: 4 },
        { id: other, topic: 'second', status: 'active', orchestrator_session_id: null, participant_count: 0, message_count: 0 },
      ]);
      const filter = async (query) => response(await daemon.request(`/api/threads${query}`)).map(row => row.id);
      assert.deepEqual(await filter('?status=closed'), [id]);
      assert.deepEqual(await filter('?status=active'), [other]);
      assert.deepEqual(await filter('?status=active&status=closed'), []);
      const events = (await bus.drain()).filter(frame => /^thread\./.test(frame.type));
      assert.equal(events[0].timestamp, thread.created_at);
      assert.equal(events[2].timestamp, closed.closed_at);
      assert.deepEqual(events.map(event => omit(event, ['timestamp'])), [
        { type: 'thread.opened', thread_id: id, topic: 'compat-topic', orchestrator_session_id: 'orch', participant_session_ids: ['p1', 'p2'] },
        { type: 'thread.opened', thread_id: other, topic: 'second', orchestrator_session_id: null, participant_session_ids: [] },
        { type: 'thread.closed', thread_id: id, topic: 'compat-topic', message_count: 3 },
      ]);
    });
  },

  // I1-HTTP-24, I1-HTTP-64: readiness snapshots and status mapping for unknown, unsupported, changed,
  // timeout, capacity and qualified-ready (through a fixture-owned owner), and request validation.
  async 'CT-W2H-019'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      const target = await register(daemon, 'hs-plain');
      const handshake = (id, query) => daemon.request(session(id, `/handshake${query}`));
      const snapshot = (fields) => ({ schema: 'telepty.readiness/v1', session_id: null, machine_id: 'compat-fixture', session_epoch: null,
        owner_generation: null, ready: false, observed_at: null, source: null, completion_fact: null, terminal: false, ...fields });
      const baseKeys = ['schema', 'session_id', 'machine_id', 'session_epoch', 'owner_generation', 'ready', 'status', 'reason',
        'observed_at', 'sampled_at', 'source', 'completion_fact', 'terminal'];
      function readiness(body, fields, extraKeys = [], dynamic = []) {
        assert.deepEqual(Object.keys(body), [...baseKeys, ...extraKeys, 'waited_ms']);
        format(body.sampled_at, isoRe, 'sampled_at');
        assert(Number.isInteger(body.waited_ms) && body.waited_ms >= 0, 'waited_ms');
        assert.deepEqual(omit(body, ['sampled_at', 'waited_ms', ...dynamic]), omit(snapshot(fields), dynamic));
        return body;
      }
      const missing = await handshake('hs-absent', '?timeout_ms=0');
      record('W2H/handshake-missing', missing);
      readiness(response(missing, 404), { status: 'not_found', reason: 'exact_session_not_found' });
      const ready = response(await daemon.request(session('hs-plain'))).ready === true;
      const plain = { session_id: 'hs-plain', session_epoch: target.session_epoch, status: 'unsupported',
        reason: 'qualified_composer_unavailable', compatibility_ready: ready };
      const unsupported = await handshake('hs-plain', '?timeout_ms=0');
      record('W2H/handshake-unsupported', unsupported);
      readiness(response(unsupported), plain, ['compatibility_ready']);
      readiness(response(await handshake('hs-plain', '?timeout_ms=100'), 422), plain, ['compatibility_ready']);
      readiness(response(await handshake('hs-plain', '?timeout_ms=0&session_epoch=compat-other'), 409), { ...plain, status: 'changed',
        reason: 'session_instance_changed' }, ['compatibility_ready']);
      for (const query of ['?timeout_ms=abc', '?timeout_ms=-1', '?timeout_ms=30001', '?timeout_ms=1.5']) {
        assert.deepEqual(response(await handshake('hs-plain', query), 400),
          { ready: false, status: 'invalid_request', reason: 'timeout_ms_must_be_0_to_30000' }, query);
      }
      assert.deepEqual(response(await handshake('hs-plain', '?timeout_ms=0&session_epoch=a&session_epoch=b'), 400),
        { ready: false, status: 'invalid_request', reason: 'invalid_session_epoch' });

      // A known CLI registration with a fixture-owned owner that presented the session credential.
      const claude = await register(daemon, 'hs-claude', { command: 'claude' });
      const { owner, claim } = await claimOwner(owned, daemon, 'hs-claude', claude, { command: 'claude' });
      const ownerFields = { session_id: 'hs-claude', session_epoch: claude.session_epoch, owner_generation: claim.interaction_binding.owner_generation };
      const timedOut = await handshake('hs-claude', '?timeout_ms=200');
      record('W2H/handshake-timeout', timedOut);
      readiness(response(timedOut, 408), { ...ownerFields, status: 'timeout', reason: 'composer_wait_timed_out', last_reason: 'no_current_composer_evidence' }, ['last_reason']);
      readiness(response(await handshake('hs-claude', '?timeout_ms=0')), { ...ownerFields, status: 'unknown', reason: 'no_current_composer_evidence' });
      // Capacity: 32 concurrent waits; the 33rd is refused at once, the 32 are released by qualified evidence.
      // Every outcome is classified; the ready frame is sent only once a refusal shows the 32 slots are taken.
      const outcomes = Array(33).fill(null);
      const settled = Array.from({ length: 33 }, (_, index) => handshake('hs-claude', '?timeout_ms=10000')
        .then(result => { outcomes[index] = { result }; return outcomes[index]; }, error => { outcomes[index] = { error }; return outcomes[index]; }));
      const refusal = await until(() => {
        assert(outcomes.every(entry => !entry || (entry.result && [200, 429].includes(entry.result.status))),
          'Before release only capacity refusals may return');
        return outcomes.find(entry => entry?.result?.status === 429);
      }, 'capacity refusal');
      record('W2H/handshake-capacity', refusal.result);
      assert.deepEqual(response(refusal.result, 429), { ready: false, status: 'busy', reason: 'readiness_wait_capacity' });
      owner.send({ type: 'ready', ready_kind: 'composer_surface_observed', detector: 'compat_detector', cli_key: 'claude' });
      const all = await within(Promise.all(settled), 12000, 'readiness waits released');
      assert(all.every(entry => entry.result), 'A readiness wait failed outright');
      const statuses = all.map(entry => entry.result.status);
      assert(!statuses.includes(408), 'A wait expired before the ready frame: measurement window missed');
      assert.deepEqual(statuses.sort(), [...Array(32).fill(200), 429]);
      const readyFields = { ...ownerFields, ready: true, status: 'ready', reason: 'qualified_composer_observed', source: 'owner_bridge',
        detector: 'compat_detector', cli_key: 'claude' };
      for (const entry of all.filter(item => item.result.status === 200)) {
        const body = entry.result.json();
        format(body.observed_at, isoRe, 'observed_at');
        readiness(body, readyFields, ['detector', 'cli_key'], ['observed_at']);
      }
      const now = await handshake('hs-claude', '?timeout_ms=0');
      record('W2H/handshake-ready', now);
      readiness(response(now), readyFields, ['detector', 'cli_key'], ['observed_at']);
    }));
  },

  // I1-HTTP-25: audit query on a fresh daemon, a non-empty filtered page, the non-scalar refusal, lenient
  // limit and cursor. Pagination and the remaining filters are the W0 control CT-FIX-06.
  async 'CT-W2H-020'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      for (const query of ['', '?limit=abc', '?limit=0', '?cursor=abc']) {
        assert.deepEqual(response(await daemon.request(`/api/injects${query}`)), { injects: [], next_cursor: null }, query);
      }
      for (const query of ['?to=a&to=b', `?from=${'x'.repeat(4097)}`]) {
        const refused = await daemon.request(`/api/injects${query}`);
        if (query.startsWith('?to')) record('W2H/injects-non-scalar', refused);
        assert.deepEqual(response(refused, 400), { ok: false, code: 'AUDIT_QUERY_INVALID_FILTER', status: 400,
          error: 'Inject audit query unavailable; no empty result was substituted.', reason: 'scalar_filters_required' }, query.slice(0, 12));
      }
      await poll(daemon, 'audit-box');
      await ledgerHealthy(daemon);
      const sent = response(await post(daemon, session('audit-box', '/inject'), { prompt: 'audit-one', from: 'orchestrator' }));
      await auditRows(daemon, row => row.inject_id === sent.inject_id, 1, 'audit line to flush');
      const page = await daemon.request('/api/injects?to=audit-box');
      record('W2H/injects-filtered', page);
      const body = response(page);
      assert.deepEqual(Object.keys(body), ['injects', 'next_cursor']);
      assert.equal(body.next_cursor, null);
      assert.equal(body.injects.length, 1);
      const [row] = body.injects;
      assert.equal(row.v, 1);
      format(row.ts, isoRe, 'ts');
      assert.deepEqual(pick(row, ['inject_id', 'kind', 'source', 'claimed_from', 'verified_sender_sid', 'spoof_suspected', 'to', 'to_alias',
        'origin', 'origin_host', 'ref_path', 'payload_sha256', 'payload_bytes', 'payload_preview', 'delivery_result']), {
        inject_id: sent.inject_id, kind: 'inject', source: 'inject', claimed_from: 'orchestrator', verified_sender_sid: null,
        spoof_suspected: false, to: 'audit-box', to_alias: null, origin: 'trusted-local', origin_host: 'compat-fixture', ref_path: null,
        payload_sha256: sha256('audit-one'), payload_bytes: 9, payload_preview: null, delivery_result: 'queued' });
      assert.deepEqual(response(await daemon.request('/api/injects?to=audit-other')), { injects: [], next_cursor: null });
    });
  },

  // I1-HTTP-19, I1-HTTP-68, I1-HTTP-76: mailbox read shape, row semantics, exclusive since cursor and its
  // refusal, a constructed in_flight poll row, and a wrapped session's rows without payload.
  async 'CT-W2H-021'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const box = await poll(daemon, 'mbx');
      await register(daemon, 'mbx-plain');
      await ledgerHealthy(daemon);
      const read = (id, query = '', extra = {}) => daemon.request(session(id, `/mailbox${query}`), extra);
      assert.deepEqual(response(await read('mbx')), { session_id: 'mbx', pending: [], dead_letter: [] });
      assert.deepEqual(response(await read('mbx-plain')), { session_id: 'mbx-plain', pending: [], dead_letter: [] });
      assert.deepEqual(response(await read('mbx-absent'), 404), { error: 'Session not found' });
      const before = Date.now();
      for (const prompt of ['m-one', 'm-two']) response(await post(daemon, session('mbx', '/inject'), { prompt, from: 'orchestrator' }));
      const after = Date.now();
      const full = await read('mbx');
      record('W2H/mailbox-pending', full);
      const body = response(full);
      assert.deepEqual(Object.keys(body), ['session_id', 'pending', 'dead_letter']);
      assert.equal(body.session_id, 'mbx');
      assert.deepEqual(body.dead_letter, []);
      assert.deepEqual(body.pending.map(row => Object.keys(row).sort()), Array(2).fill(['attempt', 'created_at', 'from', 'msg_id', 'payload', 'state', 'to']));
      assert.deepEqual(body.pending.map(row => omit(row, ['msg_id', 'created_at'])), ['m-one', 'm-two'].map(payload =>
        ({ from: 'orchestrator', attempt: 0, state: 'pending', payload, to: 'mbx' })));
      for (const [index, row] of body.pending.entries()) {
        format(row.msg_id, /^orchestrator:\d+:[0-9a-f]{8}$/, 'msg_id');
        assertStampInWindow('mailbox-' + index, Number.isInteger(row.created_at) ? row.created_at * 1000 : NaN,
          before, after, 0, 'created_at is unix seconds of the send', { resolutionMs: 1000 });
      }
      const [first, second] = body.pending;
      assert.deepEqual(response(await read('mbx', `?since=${encodeURIComponent(first.msg_id)}`)), { ...body, pending: [second] });
      assert.deepEqual(response(await read('mbx', `?since=${encodeURIComponent(second.msg_id)}`)), { ...body, pending: [] });
      assert.deepEqual(response(await read('mbx', '?since=')), body);
      const unknown = await read('mbx', '?since=compat-unknown');
      record('W2H/mailbox-unknown-cursor', unknown);
      assert.deepEqual(response(unknown, 400), { code: 'UNKNOWN_CURSOR', error: 'since must name a mailbox message.' });
      assert.deepEqual(response(await read('mbx', '', bearer(box.session_token))), body);

      // Constructed in_flight row, in the tag's own JSONL formats (labelled constructed).
      const dir = mailboxDir(daemon, 'mbx');
      const seeded = { msg_id: 'compat-inflight', from: 'orchestrator', to: 'mbx', payload: 'constructed', created_at: 1767225600, attempt: 1 };
      fs.appendFileSync(path.join(dir, 'inbox.jsonl'), JSON.stringify(seeded) + '\n');
      fs.appendFileSync(path.join(dir, 'state.jsonl'), JSON.stringify({ msg_id: 'compat-inflight', state: 'in_flight', ts: 1767225600 }) + '\n');
      record('W2H/mailbox-inflight-seed', { value: seeded }, 'constructed');
      const withInflight = response(await read('mbx'));
      assert.equal(withInflight.pending.length, 3);
      assert.deepEqual(withInflight.pending[2], { msg_id: 'compat-inflight', from: 'orchestrator', created_at: 1767225600, attempt: 1,
        state: 'in_flight', payload: 'constructed', to: 'mbx' });

      // A wrapped session's mailbox: delivered rows stay visible, without payload or recipient.
      await wrap(daemon, 'mbx-wrapped');
      const marker = `wrapped-${randomUUID()}`;
      const sent = response(await post(daemon, session('mbx-wrapped', '/inject'), { prompt: marker, from: 'orchestrator' }));
      assert.deepEqual(pick(sent, ['success', 'strategy', 'submit']), { success: true, strategy: 'mailbox', submit: 'deferred' });
      const rows = await until(async () => {
        const pending = response(await read('mbx-wrapped')).pending;
        return pending.length === 1 && pending[0].state === 'acked' && pending;
      }, 'wrapped mailbox row to be acknowledged');
      format(rows[0].msg_id, /^orchestrator:\d+:[0-9a-f]{8}$/, 'wrapped msg_id');
      assert(Number.isInteger(rows[0].created_at), 'wrapped created_at is unix seconds');
      assert.deepEqual(omit(rows[0], ['msg_id', 'created_at']), { from: 'orchestrator', attempt: 0, state: 'acked' });
      await receivedLine(daemon, 'mbx-wrapped', marker);
    });
  },

  // I1-HTTP-20, I1-HTTP-77: ack refusals and success; an acked poll message is filtered, not deleted.
  async 'CT-W2H-022'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const box = await poll(daemon, 'acked');
      await register(daemon, 'acked-plain');
      await ledgerHealthy(daemon);
      for (const prompt of ['a-one', 'a-two']) response(await post(daemon, session('acked', '/inject'), { prompt, from: 'orchestrator' }));
      const pending = async () => response(await daemon.request(session('acked', '/mailbox'))).pending.map(row => row.msg_id);
      const [first, second] = await pending();
      const ack = (id, body, extra = {}) => post(daemon, session(id, '/mailbox/ack'), body, extra);
      assert.deepEqual(response(await ack('acked', {}), 400), { error: 'msg_id is required' });
      assert.deepEqual(response(await ack('acked', { msg_id: '' }), 400), { error: 'msg_id is required' });
      const unknown = await ack('acked', { msg_id: 'compat-unknown' });
      record('W2H/ack-unknown', unknown);
      assert.deepEqual(response(unknown, 404), { code: 'MESSAGE_NOT_FOUND', error: 'Pending mailbox message not found.' });
      assert.deepEqual(response(await ack('acked-absent', { msg_id: first }), 404), { error: 'Session not found' });
      const done = await ack('acked', { msg_id: first });
      record('W2H/ack', done);
      assert.deepEqual(response(done), { success: true, msg_id: first });
      assert.deepEqual(await pending(), [second]);
      // The acked row is still stored: it remains a valid cursor although the poll read filters it out.
      const after = response(await daemon.request(session('acked', `/mailbox?since=${encodeURIComponent(first)}`)));
      assert.deepEqual(after.pending.map(row => row.msg_id), [second]);
      assert.deepEqual(response(await ack('acked', { msg_id: first }), 404), { code: 'MESSAGE_NOT_FOUND', error: 'Pending mailbox message not found.' });
      assert.deepEqual(response(await ack('acked', { msg_id: second }, bearer(box.session_token))), { success: true, msg_id: second });
      assert.deepEqual(await pending(), []);
      assert.deepEqual(response(await ack('acked-plain', { msg_id: 'compat-anything' })), { success: true, msg_id: 'compat-anything' });
    });
  },

  // I1-HTTP-21, I1-HTTP-78: lease renewal answers and refusals, and a persistence failure with rollback.
  async 'CT-W2H-023'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const box = await poll(daemon, 'leased');
      const other = await poll(daemon, 'leased-other');
      await register(daemon, 'leased-plain');
      const lease = (id, body, extra = bearer(box.session_token)) => post(daemon, session(id, '/lease'), body, extra);
      const credentialRequired = { code: 'SESSION_CREDENTIAL_REQUIRED', error: 'Current session credential is required.' };
      const hostOnly = await lease('leased', { lease_seconds: 60 }, {});
      record('W2H/lease-host-token-only', hostOnly);
      assert.deepEqual(response(hostOnly, 403), credentialRequired);
      assert.deepEqual(response(await lease('leased', { lease_seconds: 60 }, { headers: { 'x-telepty-session-token': other.session_token } }), 403),
        credentialRequired, 'Host admission plus another session\'s bearer');
      let current = null;
      for (const [body, seconds] of [[{ lease_seconds: 60 }, 60], [{}, 300]]) {
        const before = Date.now();
        const result = await lease('leased', body);
        const after = Date.now();
        record(`W2H/lease-${seconds}`, result);
        const answer = response(result);
        assert.deepEqual(omit(answer, ['lease_expires_at']), { success: true, session_id: 'leased', type: 'mailbox' });
        assertStampInWindow('renewal-' + seconds, answer.lease_expires_at, before, after, seconds * 1000,
          `lease_expires_at is now + ${seconds} s`);
        current = answer.lease_expires_at;
      }
      assert.equal(response(await daemon.request(session('leased'))).lease_expires_at, current);
      for (const value of [0, 3601, 1.5, 'x', null, '300']) {
        assert.deepEqual(response(await lease('leased', { lease_seconds: value }), 400),
          { code: 'INVALID_LEASE', error: 'lease_seconds must be an integer between 1 and 3600.' }, String(value));
      }
      for (const id of ['leased-plain', 'leased-absent', 'leased-7']) {
        assert.deepEqual(response(await lease(id, {}, {}), 404), { error: 'Mailbox session not found.' }, id);
      }
      // Persistence failure: the session store path is obstructed by a directory inside the private store.
      const store = path.join(daemon.home, '.config', 'aigentry-telepty', 'sessions.json');
      assert(fs.statSync(store).isFile(), 'Session store file exists after registration');
      fs.rmSync(store);
      fs.mkdirSync(store, { mode: 0o700 });
      try {
        const failed = await lease('leased', { lease_seconds: 120 });
        record('W2H/lease-store-failure', failed);
        assert.deepEqual(response(failed, 503), { success: false, code: 'SESSION_STORE_WRITE_FAILED', error: 'Session store write failed.' });
        assert.equal(response(await daemon.request(session('leased'))).lease_expires_at, current, 'The failed renewal was rolled back');
      } finally {
        fs.rmSync(store, { recursive: true, force: true });
      }
      const recovered = response(await lease('leased', { lease_seconds: 120 }));
      assert.deepEqual(omit(recovered, ['lease_expires_at']), { success: true, session_id: 'leased', type: 'mailbox' });
      assert(fs.statSync(store).isFile(), 'The store is written again once unobstructed');
    });
  },

  // I1-HTTP-22, I1-HTTP-23: mailbox purge and dead-letter purge. The dead-letter row is seeded in the tag's
  // file format because no HTTP path dead-letters a poll message (provenance: constructed).
  async 'CT-W2H-024'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await poll(daemon, 'purged');
      await ledgerHealthy(daemon);
      response(await post(daemon, session('purged', '/inject'), { prompt: 'p-one', from: 'orchestrator' }));
      const read = async () => response(await daemon.request(session('purged', '/mailbox')));
      const [old] = (await read()).pending.map(row => row.msg_id);
      format(old, /^orchestrator:/, 'msg_id');
      const seeded = { msg_id: 'compat-dead', from: 'orchestrator', payload: 'dead', state: 'dead_letter' };
      const deadFile = path.join(mailboxDir(daemon, 'purged'), 'dead-letter.jsonl');
      fs.writeFileSync(deadFile, JSON.stringify(seeded) + '\n', { mode: 0o600 });
      record('W2H/dead-letter-seed', { value: seeded }, 'constructed');
      assert.deepEqual((await read()).dead_letter, [seeded]);
      const purge = await daemon.request(session('purged', '/mailbox'), { method: 'DELETE' });
      record('W2H/mailbox-purge', purge);
      assert.deepEqual(response(purge), { success: true, session_id: 'purged' });
      assert.deepEqual(await read(), { session_id: 'purged', pending: [], dead_letter: [seeded] }, 'Purge leaves dead letters');
      assert.deepEqual(response(await daemon.request(session('purged', `/mailbox?since=${encodeURIComponent(old)}`)), 400),
        { code: 'UNKNOWN_CURSOR', error: 'since must name a mailbox message.' });
      assert.deepEqual(response(await post(daemon, session('purged', '/mailbox/ack'), { msg_id: old }), 404),
        { code: 'MESSAGE_NOT_FOUND', error: 'Pending mailbox message not found.' });
      const deadPurge = await daemon.request(session('purged', '/mailbox/dead-letter'), { method: 'DELETE' });
      record('W2H/dead-letter-purge', deadPurge);
      assert.deepEqual(response(deadPurge), { success: true, session_id: 'purged' });
      assert.deepEqual(await read(), { session_id: 'purged', pending: [], dead_letter: [] });
      for (const suffix of ['/mailbox', '/mailbox/dead-letter']) {
        assert.deepEqual(response(await daemon.request(session('purge-absent', suffix), { method: 'DELETE' }), 404), { error: 'Session not found' });
      }
    });
  },

  // I1-WS-1, I1-WS-9, I1-WS-10: session socket owner claim and query parameters, implicit owner, viewer relay
  // of output, input (with its audit lines) and resize, ring replay, owner replacement and claim refusal.
  async 'CT-W2H-025'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      const holder = await owned.process(fixtureTool('/bin/sleep'), ['120']);
      assert(holder.alive(), 'The owner_pid child is alive before it is reported');
      const ownerRoute = `/api/sessions/ws-owned?owner=1&owner_pid=${holder.pid}&command=fixture`;
      const owner = await owned.socket(daemon, ownerRoute);
      const claim = await owner.frame(frame => frame.type === 'owner_token', 'owner_token frame');
      format(claim.token, uuidRe, 'owner token');
      format(claim.interaction_binding?.owner_generation, uuidRe, 'owner_generation');
      assert.deepEqual(omit(claim, ['token', 'interaction_binding']), { type: 'owner_token', input_policy: 'guarded' });
      // The claim itself invalidates interaction state once, so the first claim reports input generation 1.
      assert.deepEqual(omit(claim.interaction_binding, ['owner_generation']), { sid: 'ws-owned', session_epoch: null,
        credential_generation: 1, input_generation: 1, geometry_generation: 0, surface_id: 'ws-owned' });
      record('W2H/ws-owner-token', { status: 101, value: claim }, 'projected', ['type', 'input_policy']);
      const row = response(await daemon.request(session('ws-owned')));
      assert.equal(row.ownerPid === holder.pid, true, 'ownerPid is the reported owner_pid');
      assert.deepEqual(pick(row, ['id', 'type', 'command', 'healthStatus', 'healthReason']), { id: 'ws-owned', type: 'wrapped',
        command: 'fixture', healthStatus: 'CONNECTED', healthReason: 'OWNER_CONNECTED' });

      const viewer = await owned.socket(daemon, '/api/sessions/ws-owned');
      owner.send({ type: 'output', data: 'compat-out', stream_id: 'ignored' });
      await until(() => viewer.frames.length >= 1, 'viewer output frame');
      assert.deepEqual(viewer.frames, [{ type: 'output', data: 'compat-out' }], 'Empty ring: no replay, then the relayed frame only');
      viewer.send({ type: 'input', data: 'compat-in' });
      viewer.send({ type: 'resize', cols: 100, rows: 40 });
      await until(() => owner.frames.some(frame => frame.type === 'resize'), 'owner resize frame');
      assert.deepEqual(owner.frames.filter(frame => frame.type !== 'owner_token'),
        [{ type: 'inject', data: 'compat-in' }, { type: 'resize', cols: 100, rows: 40 }]);
      const audits = await auditRows(daemon, entry => entry.to === 'ws-owned', 2, 'viewer input audit lines');
      assert.equal(audits.length, 2);
      assert.equal(audits[0].inject_id, audits[1].inject_id);
      format(audits[0].inject_id, uuidRe, 'viewer inject_id');
      const audited = (source, result) => ({ kind: 'inject', source, claimed_from: null, verified_sender_sid: null, to: 'ws-owned',
        origin: 'trusted-local', payload_sha256: sha256('compat-in'), payload_bytes: 9, delivery_result: result });
      assert.deepEqual(audits.map(entry => pick(entry, ['kind', 'source', 'claimed_from', 'verified_sender_sid', 'to', 'origin', 'payload_sha256',
        'payload_bytes', 'delivery_result'])).sort((a, b) => a.source.localeCompare(b.source)),
        [audited('ws-viewer', 'forwarded'), audited('ws-viewer-admission', 'authorized')]);
      const late = await owned.socket(daemon, '/api/sessions/ws-owned');
      await until(() => late.frames.length >= 1, 'late viewer replay');
      assert.deepEqual(late.frames, [{ type: 'output', data: 'compat-out' }]);

      const replacement = await owned.socket(daemon, ownerRoute);
      const second = await replacement.frame(frame => frame.type === 'owner_token', 'replacement owner_token');
      assert(second.interaction_binding.owner_generation !== claim.interaction_binding.owner_generation, 'A replacement owner gets a new generation');
      assert.deepEqual(await owner.closed(), { code: 4001, reason: 'Owner replaced' });

      // Owner heartbeat: bridge liveness, PTY byte counter and read side, as published by diagnostics.
      replacement.send({ type: 'heartbeat', pty_bytes: 42, read_side: 'open' });
      const beat = await until(async () => {
        const report = response(await daemon.request(session('ws-owned', '/diagnostics?machine_id=compat-fixture')));
        return report.layers.bridge_heartbeat.status === 'observed' && report;
      }, 'heartbeat in diagnostics');
      format(beat.layers.bridge_heartbeat.observed_at, isoRe, 'heartbeat observed_at');
      assert.deepEqual(omit(beat.layers.bridge_heartbeat, ['observed_at', 'age_ms']), { status: 'observed', source: 'bridge_heartbeat_frame',
        freshness: 'fresh', reason: 'heartbeat_does_not_verify_pty_forwarding' });
      assert.equal(beat.layers.pty.bridge_read_side, 'open');
      assert.equal(beat.sample.counters.bridge_pty_bytes, 42);

      // A plain connect to an unknown ID creates the record and holds the implicit owner slot without a token.
      const implicit = await owned.socket(daemon, '/api/sessions/ws-implicit');
      const implicitRow = await until(async () => {
        const result = await daemon.request(session('ws-implicit'));
        return result.status === 200 && result.json();
      }, 'implicit record');
      assert.deepEqual(pick(implicitRow, ['id', 'type', 'command', 'healthStatus']), { id: 'ws-implicit', type: 'wrapped', command: 'wrapped', healthStatus: 'CONNECTED' });
      assert.deepEqual(implicit.frames, []);

      const registered = await register(daemon, 'ws-registered');
      const anonymous = await owned.socket(daemon, '/api/sessions/ws-registered?owner=1&command=fixture');
      assert.deepEqual(await anonymous.closed(), { code: 4003, reason: 'Owner claim unauthenticated' });
      assert.deepEqual(anonymous.frames, []);
      const { claim: proven } = await claimOwner(owned, daemon, 'ws-registered', registered);
      assert.deepEqual(omit(proven.interaction_binding, ['owner_generation']), { sid: 'ws-registered', session_epoch: registered.session_epoch,
        credential_generation: 1, input_generation: 1, geometry_generation: 0, surface_id: 'ws-registered' });

      const { scriptedOwner } = await import('./owner.mjs');
      const id = 'bridge-stage-owner';
      const registration = await register(daemon, id);
      const bridge = await scriptedOwner(daemon, id, registration, capture, 'w2h/bridge-stage');
      const queue = { pending: 1, in_flight: 0, oldest_age_ms: 0, phase: 'waiting', reason: 'fixture',
        first_ready_observed: true, ready_source: 'tail', vt: 'fixture', bridge_version: null, bridge_code_digest: null };
      bridge.send({ type: 'ready' });
      bridge.send({ type: 'bridge_queue', schema: 1, owner_generation: bridge.binding.owner_generation, ...queue });
      const detail = await until(async () => {
        const result = await daemon.request(session(id));
        const view = response(result);
        return view.ready && view.bridge_queue && result;
      }, 'bridge queue visible with ready owner');
      record('W2H/bridge-stage-queue', detail);
      const view = detail.json();
      assert.equal(view.bridge_receipts, 'supported');
      format(view.bridge_queue.observed_at, isoRe, 'bridge queue observed_at');
      assert.deepEqual(omit(view.bridge_queue, ['observed_at']), { ...queue, source: 'bridge_report' });
      assert.deepEqual(view.transport.bridge_queue, view.bridge_queue);
      await ledgerHealthy(daemon);
      const delivered = await post(daemon, session(id, '/inject'), { prompt: 'bridge receipt control', no_enter: true, from: 'orchestrator' });
      record('W2H/bridge-stage-inject', delivered);
      const inject = response(delivered);
      assert.equal(inject.success, true);
      const frame = await bridge.receive('inject');
      assert.deepEqual(pick(frame, ['data', 'part', 'inject_id', 'owner_generation']), { data: 'bridge receipt control',
        part: 'body', inject_id: inject.inject_id, owner_generation: bridge.binding.owner_generation });
      const receipt = { daemon_msg_id: frame.daemon_msg_id, inject_id: frame.inject_id, part: frame.part,
        bridge_msg_id: 'compat-receipt', stage: 'pty_written', reason: null, certainty: 'written',
        bridge_seq: 1, at_ms: 0, clock: 'bridge_wall', owner_generation: bridge.binding.owner_generation };
      bridge.send({ type: 'bridge_receipt', schema: 1, ...receipt });
      const observed = await until(async () => {
        const result = await daemon.request(`/api/inject-observations/${inject.inject_id}`);
        return response(result).observations?.some(item => item.kind === 'bridge_receipt') && result;
      }, 'committed owner bridge receipt');
      record('W2H/bridge-stage-receipt', observed);
      const observedBody = observed.json();
      const observedReceipt = observedBody.observations.find(item => item.kind === 'bridge_receipt');
      const { inject_id, at_ms, ...fields } = receipt;
      assert.equal(observedBody.inject_id, inject_id);
      assert.deepEqual(pick(observedReceipt, [...Object.keys(fields), 'kind', 'trigger', 'bridge_at_ms']),
        { ...fields, kind: 'bridge_receipt', trigger: 'pty_written:body', bridge_at_ms: at_ms });
      assert.deepEqual(pick(observedBody, ['terminal', 'completion_fact']), { terminal: false, completion_fact: null });
    }));
    {
      const id = 'handoff-ack';
      const route = session(id, '/handoff');
      const grants = ['session.register', 'session.owner', 'session.takeover', 'session.inspect']
        .map(action => ({ action, targets: [id] }));
      await usingStrict(suite, grants, async (daemon, operator) => {
        const registration = { session_id: id, cooperative_handoff: true };
        record('W2H/handoff-register-input', { value: registration }, 'constructed');
        const registered = await operator.request(`${api}/register`, 'session.register', { body: registration });
        const enrolled = response(registered, 201);
        const epoch = daemon.registerSecret(enrolled.session_epoch);
        const bearer = daemon.registerSecret(enrolled.session_token);
        daemon.registerSecret(enrolled.session_nonce);
        format(epoch, b64url(22), 'incumbent epoch');
        assert.equal(enrolled.credential_generation, 1);
        capture('W2H/handoff-register', registered);

        const ownerRoute = `/api/owner/sessions/${id}`;
        const opening = Date.now();
        const { socket, frames, wire } = await operator.websocket(ownerRoute, 'session.owner', { epoch, bearer });
        let closure;
        socket.once('close', (code, reason) => { closure = { code, reason: String(reason) }; });
        const claim = await until(() => frames.find(frame => frame.type === 'owner_token'), 'strict owner binding');
        const ownerGen = daemon.registerSecret(claim.interaction_binding.owner_generation);
        const connectionId = daemon.registerSecret(claim.connection_id);
        daemon.registerSecret(claim.token);
        format(ownerGen, uuidRe, 'strict owner generation');
        format(connectionId, uuidRe, 'strict connection ID');
        format(claim.token, uuidRe, 'strict owner token');
        assert.deepEqual([claim.input_policy, claim.cooperative_handoff], ['guarded', true]);
        assert.deepEqual(pick(claim.interaction_binding, ['sid', 'session_epoch', 'credential_generation']),
          { sid: id, session_epoch: epoch, credential_generation: 1 });
        assert.equal(claim.sequence, 1);
        assertStampInWindow('handoff-owner-expiry', claim.expires_at, opening, Date.now(), 60000,
          'strict owner proof expiry', { resolutionMs: 1000 });
        capture('W2H/handoff-owner-binding', { frame: wire[frames.indexOf(claim)] });

        const diagnostics = session(id, '/diagnostics?machine_id=compat-fixture&inject_id=00000000-0000-4000-8000-000000000001');
        await until(async () => {
          const reply = await operator.request(diagnostics, 'session.inspect', { epoch });
          if (reply.status === 503) {
            assert.deepEqual(reply.json(), { code: 'OBSERVATION_LEDGER_UNAVAILABLE' });
            return false;
          }
          assert.deepEqual(response(reply, 404), { code: 'INJECT_NOT_OBSERVED' });
          return true;
        }, 'strict handoff ledger ready');
        const intent = daemon.registerSecret(randomUUID());
        const body = { intent_id: intent, expected_epoch: epoch, credential_generation: 1,
          owner_generation: ownerGen, pending_policy: 'empty' };
        record('W2H/handoff-intent-input', { value: body }, 'constructed');
        const before = Date.now();
        const [released] = await Promise.all([
          operator.request(route, 'session.takeover', { body, epoch, bearer }),
          (async () => {
            const precondition = 'precondition: live handoff_stop ACK window';
            const stop = await until(() => frames.find(frame => frame.type === 'handoff_stop'), precondition, 5000);
            const binding = pick(stop, ['intent_id', 'session_epoch', 'credential_generation', 'owner_generation']);
            assert.deepEqual(binding, { intent_id: intent, session_epoch: epoch, credential_generation: 1, owner_generation: ownerGen });
            assert.equal(stop.connection_id, connectionId);
            assert.equal(stop.sequence, claim.sequence + 1);
            assertStampInWindow('handoff-stop', stop.deadline, before, Date.now(), 4000, 'handoff ACK deadline');
            assert(Date.now() < stop.deadline && socket.readyState === socket.OPEN, precondition);
            const ack = { type: 'handoff_ack', ...binding, connection_id: connectionId, sequence: 1,
              status: 'exited', exit_code: 0, exit_signal: null };
            capture('W2H/handoff-stop', { frame: wire[frames.indexOf(stop)] });
            record('W2H/handoff-ack-input', { value: ack }, 'constructed');
            assert(Date.now() < stop.deadline, precondition);
            socket.send(JSON.stringify(ack));
          })(),
        ]);
        const answer = response(released);
        const newEpoch = daemon.registerSecret(answer.session_epoch);
        const newBearer = daemon.registerSecret(answer.session_token);
        daemon.registerSecret(answer.session_nonce);
        format(newEpoch, b64url(22), 'released epoch');
        assert.notEqual(newEpoch, epoch);
        assert.equal(newBearer.split('.')[0], newEpoch);
        format(newBearer.split('.')[1], b64url(43), 'released bearer suffix');
        assert.deepEqual(pick(answer, ['success', 'session_id', 'intent_id', 'state', 'previous_epoch', 'credential_generation',
          'owner_generation', 'pending_policy', 'pending_count', 'pending_transport', 'child_exit', 'process_tree', 'retryable']),
        { success: true, session_id: id, intent_id: intent, state: 'committed', previous_epoch: epoch, credential_generation: 2,
          owner_generation: null, pending_policy: 'empty', pending_count: 0, pending_transport: 'unavailable',
          child_exit: 'incumbent_report_only', process_tree: 'unknown', retryable: false });
        capture('W2H/handoff-release', released);
        const closed = await until(() => closure, 'released strict owner close');
        record('W2H/handoff-close', { value: closed });
        assert.deepEqual(closed, { code: 4004, reason: 'Cooperative release recorded' });
      }, { windowsRefusal: { capture, label: 'W2H/handoff-windows-boot' } });
    }
  },

  // I1-MCP-1 … 4 (tag control of CT-MCP): exactly four tools, their argument shapes, complete result texts
  // (locale date positions masked), complete diagnostics reports, exact error flags, unreachable daemon.
  async 'CT-W2H-026'({ suite, capture, installedMcp }) {
    const record = bindEvidence(suite, capture);
    const measure = daemon => withResources(suite, async owned => {
      const machineId = installedMcp?.machineId ?? 'compat-fixture';
      const mcp = await mcpServer(owned, suite, daemon, undefined, installedMcp && capture);
      const init = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {},
        clientInfo: { name: 'compat', version: '0' } });
      assert.equal(init.protocolVersion, '2025-06-18');
      assert.deepEqual(init.serverInfo, { name: 'telepty', version });
      mcp.notify('notifications/initialized');
      const { tools } = await mcp.call('tools/list', {});
      assert.deepEqual(tools.map(tool => tool.name), ['telepty_list_sessions', 'telepty_session_status',
        'telepty_diagnose_session', 'telepty_inject_session']);
      const shape = (tool) => ({ type: tool.inputSchema.type, required: [...(tool.inputSchema.required ?? [])].sort(),
        properties: Object.fromEntries(Object.entries(tool.inputSchema.properties ?? {}).map(([key, value]) =>
          [key, pick(value, ['type', 'maxLength', 'format', 'default'].filter(field => Object.hasOwn(value, field)))])) });
      assert.deepEqual(tools.map(shape), [
        { type: 'object', required: [], properties: {} },
        { type: 'object', required: ['session_id'], properties: { session_id: { type: 'string' } } },
        { type: 'object', required: ['machine_id', 'target'], properties: { target: { type: 'string', maxLength: 513 },
          machine_id: { type: 'string', maxLength: 256 }, session_epoch: { type: 'string', maxLength: 256 },
          inject_id: { type: 'string', format: 'uuid' }, tcp_probe: { type: 'boolean' }, process_state: { type: 'boolean' } } },
        { type: 'object', required: ['session_id', 'text'], properties: { session_id: { type: 'string' }, text: { type: 'string' },
          from: { type: 'string' }, no_enter: { type: 'boolean', default: false } } },
      ]);
      // The handlers return { content } on success and add isError: true on error (mcp-server/index.mjs:124-246).
      const textOf = (result, isError) => {
        assert.deepEqual(Object.keys(result).sort(), isError ? ['content', 'isError'] : ['content'], 'Result keys and error flag presence');
        if (isError) assert.equal(result.isError, true);
        assert.equal(result.content.length, 1);
        assert.equal(result.content[0].type, 'text');
        return result.content[0].text;
      };
      assert.equal(textOf(await mcp.tool('telepty_list_sessions', {}), false), 'No active sessions.');

      // Distinct pinned times, rendered by a Node child with the server's own LANG and TZ, compared in full.
      // Only the captures mask the locale-specific renderings.
      const pinned = { created_at: '2026-01-02T03:04:05.000Z', last_activity_at: '2026-02-03T14:15:16.000Z' };
      const createdText = localeDate(pinned.created_at);
      const activeText = localeDate(pinned.last_activity_at);
      assert(createdText !== activeText && createdText.length > 0, 'The two pinned times render differently');
      const maskDates = (value) => value.split(createdText).join('<created>').split(activeText).join('<active>');
      await register(daemon, 'mcp-a1', pinned);
      const listed = textOf(await mcp.tool('telepty_list_sessions', {}), false);
      record('W2H/mcp-list', { text: maskDates(listed) });
      assert.equal(listed, ['## Active Sessions (1)', '', '| ID | Type | Connectivity | Activity observation | Last Activity |',
        '|----|------|--------------|----------------------|---------------|',
        `| mcp-a1 | wrapped | DISCONNECTED (OWNER_DISCONNECTED) | session_start_phase_observed (cause: lifecycle_starting) | ${activeText} |`, '',
        'Completion fact: none observed for any session — telepty measures transport and activity, not task outcome.',
        'Outcome protocol: unavailable (Stage B deferred: #816, #817)', ''].join('\n'), 'Complete list text');
      await register(daemon, 'mcp-a', pinned);
      const statusText = (id) => [`## Session: ${id}`, '', '- **Type:** wrapped', '- **Connectivity:** DISCONNECTED (OWNER_DISCONNECTED)',
        '- **Activity observation:** session_start_phase_observed (cause: lifecycle_starting)', '- **Completion fact:** none observed',
        '- **Outcome protocol:** unavailable (Stage B deferred: #816, #817)', '- **Command:** fixture', `- **CWD:** ${daemon.cwd}`,
        '- **Backend:** kitty', `- **Created:** ${createdText}`, `- **Last Activity:** ${activeText}`, ''].join('\n');
      const exact = textOf(await mcp.tool('telepty_session_status', { session_id: 'mcp-a1' }), false);
      record('W2H/mcp-status', { text: maskDates(exact) });
      assert.equal(exact, statusText('mcp-a1'), 'Complete status text');
      assert.equal(textOf(await mcp.tool('telepty_session_status', { session_id: 'mcp-a' }), false), statusText('mcp-a1'),
        'First row in list order matching exactly or by prefix wins');
      assert.equal(textOf(await mcp.tool('telepty_session_status', { session_id: 'mcp-zzz' }), false), 'Session "mcp-zzz" not found.');

      const mismatch = '{"error":"Target must name the configured daemon host exactly","status":"identity_mismatch"}';
      for (const target of ['mcp-a1', 'mcp-a1@localhost', 'mcp-a1@compat-fixture']) {
        assert.equal(textOf(await mcp.tool('telepty_diagnose_session', { target, machine_id: machineId }), true), mismatch, target);
      }
      const reportText = textOf(await mcp.tool('telepty_diagnose_session', { target: 'mcp-a1@127.0.0.1', machine_id: machineId }), false);
      const report = JSON.parse(reportText);
      record('W2H/mcp-diagnose', { value: report });
      const clientProbe = { source: 'authenticated_http_requests', observed_at: '<string>', elapsed_ms: '<number>', timeout_ms_per_request: 2000,
        requests: 2, host_network: 'http_path_responded', authentication: 'accepted', mcp_transport: 'not_measured', agent_responsiveness: 'unknown' };
      const expectedReport = diagnosticsProjection('mcp-a1');
      expectedReport.identity.machine_id = machineId;
      // src/diagnostics/session.js:8-11,49-50 uses a 15-second freshness window for lastActivityAt.
      expectedReport.layers.pty.last_activity.freshness = 'stale';
      const lastActivity = report.layers.pty.last_activity;
      assert.equal(lastActivity.observed_at, pinned.last_activity_at);
      assert.equal(lastActivity.age_ms, Date.parse(report.observed_at) - Date.parse(pinned.last_activity_at));
      assert.deepEqual(project(report), { ...expectedReport, network_probe: unknownLayer('tcp_probe_not_requested'),
        target: { host: '127.0.0.1', session_id: 'mcp-a1' }, client_probe: clientProbe, mcp_transport: mcpTransport });
      const failureReport = (id, status, phase, httpStatus) => ({ schema_version: 1, observed_at: '<string>', read_only: true,
        target: { session_id: id, host: '127.0.0.1' }, identity: null,
        layers: { host_network: { status: httpStatus ? 'http_path_responded' : 'unknown', reason: 'no_independent_host_or_tcp_probe' },
          daemon_api: { status, phase, http_status: httpStatus, elapsed_ms: '<number>', source: 'client_http_probe' },
          authentication: { status: 'unknown' }, agent_responsiveness: unknownLayer('daemon_probe_does_not_probe_agent') },
        network_probe: unknownLayer('tcp_probe_not_requested'), confirmed_causes: [], completion_fact: null,
        next_read_only_observation: 'Verify the exact configured host and existing credentials; repeat the read-only probe.', mcp_transport: mcpTransport });
      const unknown = JSON.parse(textOf(await mcp.tool('telepty_diagnose_session', { target: 'mcp-none@127.0.0.1', machine_id: machineId }), true));
      assert.deepEqual(project(unknown), failureReport('mcp-none', 'not_registered', 'session', 404));

      const missing = textOf(await mcp.tool('telepty_inject_session', { session_id: 'mcp-nowhere', text: 'compat' }), true);
      assert.equal(missing, 'Error injecting to mcp-nowhere: telepty daemon 404: '
        + '{"success":false,"code":"SESSION_NOT_FOUND","error":"Session not found","requested":"mcp-nowhere"}');
      const ownerless = textOf(await mcp.tool('telepty_inject_session', { session_id: 'mcp-a1', text: 'compat' }), true);
      assert.equal(ownerless.replace(/"inject_id":"[0-9a-f-]{36}"/, '"inject_id":"<uuid>"'), 'Error injecting to mcp-a1: telepty daemon 503: '
        + '{"success":false,"code":"DISCONNECTED","error":"Session owner is disconnected.","inject_id":"<uuid>","tracking_state":"unavailable"}');
      await poll(daemon, 'mcp-box');
      const queuedPayload = `mcp-queued-${randomUUID()}`;
      assert.equal(textOf(await mcp.tool('telepty_inject_session', { session_id: 'mcp-box', text: queuedPayload }), false), 'Injected to mcp-box.');
      const boxRows = response(await daemon.request(session('mcp-box', '/mailbox'))).pending;
      assert.deepEqual(boxRows.filter(row => row.payload === queuedPayload).map(row => pick(row, ['state', 'to'])), [{ state: 'pending', to: 'mcp-box' }]);
      await wrap(daemon, 'mcp-live');
      const payload = `mcp-${randomUUID()}`;
      const injected = textOf(await mcp.tool('telepty_inject_session', { session_id: 'mcp-live', text: payload }), false);
      record('W2H/mcp-inject', { text: injected });
      assert.equal(injected, 'Injected to mcp-live.');
      await receivedLine(daemon, 'mcp-live', payload);

      // Daemon unreachable: a second server pointed at a closed loopback port.
      let closedPort = installedMcp?.offlinePort;
      if (closedPort === undefined) {
        const { createServer } = await import('node:net');
        const reservation = createServer();
        owned.track({ close: () => (reservation.listening ? within(new Promise(resolve => reservation.close(resolve)), 5000, 'port reservation close') : null) });
        await within(new Promise((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); }), 5000, 'port reservation');
        closedPort = reservation.address().port;
        await within(new Promise(resolve => reservation.close(resolve)), 5000, 'port reservation release');
      }
      assert.notEqual(closedPort, 3848);
      const offline = await mcpServer(owned, suite, daemon, closedPort, installedMcp && capture);
      await offline.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'compat', version: '0' } });
      offline.notify('notifications/initialized');
      assert.equal(textOf(await offline.tool('telepty_list_sessions', {}), true), 'Error listing sessions: fetch failed');
      assert.equal(textOf(await offline.tool('telepty_session_status', { session_id: 'mcp-a1' }), true), 'Error querying session: fetch failed');
      assert.equal(textOf(await offline.tool('telepty_inject_session', { session_id: 'mcp-a1', text: 'x' }), true), 'Error injecting to mcp-a1: fetch failed');
      const unreachable = JSON.parse(textOf(await offline.tool('telepty_diagnose_session', { target: 'mcp-a1@127.0.0.1', machine_id: machineId }), true));
      assert.deepEqual(project(unreachable), failureReport('mcp-a1', 'unavailable', 'meta', null));
    });
    if (installedMcp) await measure(installedMcp);
    else await using(suite, {}, measure);
  },

  // I1-HTTP-14: screen of an unknown and an output-less session, fixture-produced output in plain, raw and
  // json modes, the cursor delta after controlled new output, and validation.
  async 'CT-W2H-027'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const screen = (id, query) => daemon.request(session(id, `/screen${query}`));
      assert.deepEqual(response(await screen('screen-absent', ''), 404), { error: 'Session not found', requested: 'screen-absent' });
      await register(daemon, 'screen-quiet');
      for (const query of ['', '?lines=0', '?lines=abc']) {
        assert.deepEqual(response(await screen('screen-quiet', query)), { session_id: 'screen-quiet', screen: '', lines: 0, raw: false }, query);
      }
      const snapshot = response(await screen('screen-quiet', '?json=1'));
      format(snapshot.session_instance, uuidRe, 'session_instance');
      const empty = { session_id: 'screen-quiet', session_instance: snapshot.session_instance, cursor: `${snapshot.session_instance}:1`,
        revision: 1, changed: true, reset: false, reset_reason: null, truncated: false, total_bytes: 0, available_bytes: 0,
        returned_bytes: 0, kind: 'snapshot', raw: false, lines: 50, content: '' };
      assert.deepEqual(snapshot, empty);
      assert.deepEqual(response(await screen('screen-quiet', `?json=1&since=${encodeURIComponent(snapshot.cursor)}`)),
        { ...empty, changed: false, kind: 'unchanged' });
      assert.deepEqual(response(await screen('screen-quiet', '?json=1&since=bogus')), { ...empty, reset: true, reset_reason: 'stale_cursor' });
      for (const query of ['?json=1&max_bytes=x', '?json=1&max_bytes=262145']) {
        assert.deepEqual(response(await screen('screen-quiet', query), 400), { error: 'max_bytes must be an integer from 0 to 262144' }, query);
      }
      for (const query of ['?json=1&lines=0', '?json=1&lines=abc', '?json=1&lines=-1']) {
        assert.deepEqual(response(await screen('screen-quiet', query), 400), { error: 'lines must be a positive integer' }, query);
      }

      // Output the child writes on its own; the third line only after the case creates the trigger file.
      await wrap(daemon, 'screen-out', ['--', fixtureTool('/bin/sh'), '-c',
        "printf 'compat-l1\\ncompat-l2\\n'; while [ ! -e compat-go ]; do sleep 0.1; done; printf 'compat-l3\\n'; exec /bin/cat"]);
      const plain = await until(async () => {
        const body = response(await screen('screen-out', '?lines=10'));
        return body.screen === 'compat-l1\ncompat-l2' && body;
      }, 'two fixture lines');
      record('W2H/screen-plain', { status: 200, value: plain });
      if (windowsHost) {
        for (const [label, query] of [['raw', '?lines=10&raw=true'], ['snapshot', '?json=1&lines=10']]) {
          const reply = await screen('screen-out', query);
          capture('W2H/windows-screen-' + label, { status: reply.status, bytes: reply.bytes.subarray(0, 8192) });
        }
      }
      if (windowsHost) {
        const raw = response(await screen('screen-out', '?lines=10&raw=true'));
        for (const [row, rawMode] of [[plain, false], [raw, true]]) {
          const total = row.total_lines;
          assert(Number.isSafeInteger(total) && total >= row.screen.split('\n').length, 'Screen total lines');
          const visible = rawMode ? windowsPtyText(row.screen).trim() : row.screen;
          assert(visible === 'compat-l1\ncompat-l2', 'Screen shows the two fixture lines');
          assert.deepEqual(row, { session_id: 'screen-out', screen: row.screen,
            lines: Math.min(10, total), total_lines: total, raw: rawMode });
        }
      } else {
        assert.deepEqual(plain, { session_id: 'screen-out', screen: 'compat-l1\ncompat-l2', lines: 3, total_lines: 3, raw: false });
        assert.deepEqual(response(await screen('screen-out', '?lines=10&raw=true')),
          { session_id: 'screen-out', screen: 'compat-l1\r\ncompat-l2', lines: 3, total_lines: 3, raw: true });
      }
      const first = response(await screen('screen-out', '?json=1&lines=10'));
      format(first.session_instance, uuidRe, 'session_instance');
      assert.deepEqual(first, { session_id: 'screen-out', session_instance: first.session_instance, cursor: `${first.session_instance}:1`,
        revision: 1, changed: true, reset: false, reset_reason: null, truncated: false, total_bytes: 19, available_bytes: 19, returned_bytes: 19,
        kind: 'snapshot', raw: false, lines: 10, content: 'compat-l1\ncompat-l2' });
      fs.writeFileSync(path.join(daemon.cwd, 'compat-go'), '');
      const delta = await until(async () => {
        const body = response(await screen('screen-out', `?json=1&lines=10&since=${encodeURIComponent(first.cursor)}`));
        return body.kind === 'delta' && body;
      }, 'screen delta after the third line');
      record('W2H/screen-delta', { status: 200, value: delta });
      assert.deepEqual(delta, { session_id: 'screen-out', session_instance: first.session_instance, cursor: `${first.session_instance}:2`,
        revision: 2, changed: true, reset: false, reset_reason: null, truncated: false, total_bytes: 29, available_bytes: 10,
        returned_bytes: 10, kind: 'delta', raw: false, lines: 10,
        splice: { start: 19, delete_count: 0, index_unit: 'unicode_code_points' }, content: '\ncompat-l3' });
    });
  },

  // I1-HTTP-1, 4, 5, 67 (and the healthy arms of HTTP-2, 3): controller interaction routes incl. a persisted
  // refused receipt through a fixture-owned owner, ledger status, txn lookup, export refusals and file.
  async 'CT-W2H-028'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      await register(daemon, 'ia');
      const observed = await daemon.request(session('ia', '/interaction'));
      record('W2H/interaction-read', observed);
      const unbound = { schema_version: 1, mode: 'unknown', available: false, reason: 'observation_unavailable',
        supported_operations: [], evidence: 'no_measured_current_frame_provider', identity: null, protocol_version: 1,
        live_adapter: false, task_binding_available: false, retained_pending: [] };
      assert.deepEqual(response(observed), unbound);
      assert.deepEqual(response(await daemon.request(session('ia-absent', '/interaction')), 404), R('wrong_owner'));
      const act = (id, body) => post(daemon, session(id, '/interaction'), body);
      assert.deepEqual(response(await act('ia', {}), 409), R('wrong_owner'));
      assert.deepEqual(response(await act('ia', { identity: { sid: 'ia' } }), 409), R('invalid_request'));

      const status = await ledgerHealthy(daemon);
      record('W2H/ledger-status', { status: 200, value: { schema_version: status.schema_version, healthy: status.healthy,
        unavailable_reason: status.unavailable_reason, client_store: status.client?.store, owner_keys: Object.keys(status.owner ?? {}).sort() } });
      assert.deepEqual(Object.keys(status), ['schema_version', 'healthy', 'unavailable_reason', 'client', 'owner', 'txn']);
      assert.deepEqual(pick(status, ['schema_version', 'healthy', 'unavailable_reason', 'txn']),
        { schema_version: 1, healthy: true, unavailable_reason: null, txn: null });
      const store = path.join(daemon.home, '.config', 'aigentry-telepty');
      assert.deepEqual(pick(status.client, ['store', 'healthy', 'read_model', 'inflight', 'unresolved', 'unresolved_count', 'resolved_count',
        'last_indeterminate', 'respawns', 'dir', 'legacyPath']), { store: 'available', healthy: true, read_model: { records: 0, actions: 0, pending: 0 },
        inflight: 0, unresolved: [], unresolved_count: 0, resolved_count: 0, last_indeterminate: null, respawns: 0,
        dir: path.join(store, 'tracked-injections.json'), legacyPath: path.join(store, 'tracked-injections.json') });
      assert.deepEqual(omit(status.client.lock, ['pid', 'contents']), { path: path.join(store, 'tracked-injections.lock'), held: true, durability_pending: false });
      // Owner status: the stable shape (src/session-store/ledger-owner.js:1088-1093); its counters are runtime values.
      assert.deepEqual(Object.keys(status.owner ?? {}).sort(), ['checkpoint', 'cold_index_bytes', 'counts', 'dir', 'durability', 'epoch',
        'frames_since_checkpoint', 'io', 'legacy', 'live_sids', 'lockPath', 'possibly_durable', 'reason', 'recovery', 'resident',
        'segments', 'seq_committed', 'seq_next', 'store', 'unapplied'], 'Owner status keys');
      assert(Number.isInteger(status.owner.seq_committed) && Number.isInteger(status.owner.seq_next), 'Owner sequence numbers are integers');
      assert.deepEqual(response(await daemon.request('/api/ledger/status?txn=compat-txn')).txn, { txn: 'compat-txn', outcome: 'unresolved' });
      assert.equal(response(await daemon.request(`/api/ledger/status?txn=${'t'.repeat(129)}`)).txn, null);

      // Export of the empty ledger: path refusals, the answer, and the file it writes.
      const root = path.join(store, 'exports');
      const refusal = { success: false, code: 'EXPORT_PATH_REFUSED', error: `out must name a file under ${root}`, exports_root: root };
      for (const out of [undefined, '../x.json', 'a..b.json', 'sub/x.json', '/tmp/x.json', root, `${root}/../x.json`, 'bad name.json']) {
        assert.deepEqual(response(await post(daemon, '/api/ledger/export', out === undefined ? {} : { out }), 400), refusal, String(project(out)));
      }
      const exported = await post(daemon, '/api/ledger/export', { out: 'compat.json' });
      record('W2H/ledger-export', exported);
      assert.deepEqual(response(exported), { success: true, ok: true, out: path.join(root, 'compat.json'), records: 0, offline_cold_files: 0 });
      const file = JSON.parse(fs.readFileSync(path.join(root, 'compat.json'), 'utf8'));
      assert(Number.isInteger(file.generation) && file.generation >= 1, 'generation');
      assert.deepEqual(omit(file, ['generation']), { schema_version: 3, injections: {}, interactions: { actions: {}, pending: {} } });
      assert.deepEqual(Object.keys(file), ['schema_version', 'generation', 'injections', 'interactions']);

      const valid = (sid, epoch, fields) => ({ schema_version: 1, action_id: 'a1', interaction_request_id: 'r1', identity: { kind: 'manual', sid },
        expected: { sid, session_epoch: epoch, credential_generation: 1, owner_generation: 'g', input_generation: 0, geometry_generation: 0,
          prompt_revision: 0, frame_digest: 'a'.repeat(64), surface_id: sid, cols: 80, rows: 24, question_id: 'q1' },
        operation: 'key', value: 'enter', authority: { provenance: 'controller-policy', reference: 'ref1' },
        expires_at: Date.now() + 30000, ...fields });
      const unboundAct = await act('ia', valid('ia', 'e', {}));
      record('W2H/interaction-unbound', unboundAct);
      assert.deepEqual(response(unboundAct, 409), R('wrong_owner'));
      assert.deepEqual(response(await act('ia', valid('ia', 'e', { expires_at: 0 })), 409), R('expired'));
      assert.deepEqual(response(await act('ia', valid('ia', 'e', { authority: { provenance: 'x', reference: 'ref1' } })), 409), R('authority_required'));
      assert.deepEqual(response(await act('ia', valid('ia', 'e', { value: 'nope' })), 409), R('unsupported_capability'));
      assert.deepEqual(response(await daemon.request(session('ia', '/interaction/receipts/a1')), 404), R('wrong_owner'));

      // A bearer-claimed owner proves the epoch; with no frame provider the act is persisted as refused.
      const bound = await register(daemon, 'ia-owned');
      const { claim } = await claimOwner(owned, daemon, 'ia-owned', bound);
      const read = response(await daemon.request(session('ia-owned', '/interaction')));
      assert.deepEqual(omit(read, ['identity']), omit(unbound, ['identity']));
      assert.deepEqual(pick(read.identity, ['sid', 'session_epoch', 'credential_generation', 'owner_generation', 'surface_id']), {
        sid: 'ia-owned', session_epoch: bound.session_epoch, credential_generation: 1,
        owner_generation: claim.interaction_binding.owner_generation, surface_id: 'ia-owned' });
      const request = valid('ia-owned', bound.session_epoch, { action_id: 'a2', interaction_request_id: 'r2' });
      const persisted = await act('ia-owned', request);
      record('W2H/interaction-persisted', persisted);
      const receipt = response(persisted, 409);
      format(receipt.request_digest, hexRe(64), 'request_digest');
      assert(Number.isSafeInteger(receipt.updated_at), 'updated_at is epoch ms');
      assert.deepEqual(omit(receipt, ['request_digest', 'updated_at']), { schema_version: 1, action_id: 'a2', interaction_request_id: 'r2',
        sid: 'ia-owned', stage: 'refused', reason: 'observation_unavailable', terminal: true, bytes_written: 0, receipt_seq: 2, pending_inject_id: null });
      assert.deepEqual(response(await daemon.request(session('ia-owned', '/interaction/receipts/a2'))), receipt);
      assert.deepEqual(response(await daemon.request(session('ia', '/interaction/receipts/a2')), 404), R('wrong_owner'));
      assert.deepEqual(response(await act('ia-owned', request), 409), receipt, 'A replay returns the stored receipt');
      assert.deepEqual(response(await act('ia-owned', { ...request, value: 'escape' }), 409), R('payload_conflict'));

      const { scriptedOwner, writtenInteraction } = await import('./owner.mjs');
      const registration = await register(daemon, 'ia-measured', { command: 'claude' });
      const owner = await scriptedOwner(daemon, 'ia-measured', registration, capture, 'w2h/interaction/live');
      await writtenInteraction(owner, capture, 'w2h/interaction/live', async () => {
        const result = await daemon.request(session('ia-measured', '/interaction'));
        const observation = response(result);
        if (observation.available) record('W2H/interaction-live-observe', result);
        return observation;
      }, async request => {
        const result = await act('ia-measured', request);
        record('W2H/interaction-live-act', result);
        return response(result);
      }, async action => {
        const result = await daemon.request(session('ia-measured', `/interaction/receipts/${action}`));
        record('W2H/interaction-live-receipt', result);
        return response(result);
      });
    }));
  },

  // I1-HTTP-7, I1-HTTP-69 (and the unavailable arms of HTTP-2, 3): the complete diagnostics report of a
  // registered session, live process state of a PID the case owns, every query refusal, and the ledger held
  // by a pre-seeded lock.
  async 'CT-W2H-029'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => withResources(suite, async owned => {
      const target = await register(daemon, 'diag');
      const diagnose = (id, query) => daemon.request(session(id, `/diagnostics${query}`));
      const first = await diagnose('diag', '?machine_id=compat-fixture');
      record('W2H/diagnostics', first);
      const report = response(first);
      assert.equal(report.identity.session_epoch, target.session_epoch);
      assert.equal(report.identity.instance_id, target.session_epoch);
      assert.deepEqual(project(report), diagnosticsProjection('diag'));
      const missingProbe = await diagnose('diag', '?machine_id=compat-fixture&process_state=1');
      if (process.platform !== 'linux') record('W2H/diagnostics-scheduler-missing', missingProbe);
      const state = response(missingProbe).layers.wrapped_process.scheduler_state;
      const unsupported = { status: 'unknown', reason: 'scheduler_state_unavailable_on_platform', source: 'unsupported_platform' };
      format(state.observed_at, isoRe, 'observed_at');
      assert.deepEqual(omit(state, ['observed_at']), process.platform === 'linux'
        ? { status: 'unknown', reason: 'pid_unavailable', source: 'linux_proc_stat' } : unsupported);

      // Only the case's own child is registered; the daemon probes it with signal 0 and reads /proc, no signal
      // is delivered. Liveness is checked on the handle immediately before and after the diagnostics call.
      const child = await owned.process(fixtureTool('/bin/sleep'), ['120']);
      await register(daemon, 'diag-live', { command: 'compat', pty_pid: child.pid });
      assert(child.alive(), 'The registered child is alive (handle) before the probe');
      const liveProbe = await diagnose('diag-live', '?machine_id=compat-fixture&process_state=1');
      if (process.platform !== 'linux') record('W2H/diagnostics-scheduler-live', liveProbe);
      const live = response(liveProbe).layers.wrapped_process;
      assert(child.alive(), 'The registered child is still alive (handle) after the probe');
      format(live.scheduler_state.observed_at, isoRe, 'observed_at');
      // The scheduler state is an instantaneous sample: pin its vocabulary, not one value (src/diagnostics/process-state.js:16).
      if (process.platform === 'linux') {
        assert(['running', 'sleeping', 'uninterruptible_sleep', 'idle'].includes(live.scheduler_state.state), 'A live-process scheduler state');
      }
      assert.deepEqual({ ...live, scheduler_state: omit(live.scheduler_state, ['observed_at', 'state']) }, {
        presence: { status: 'exists', source: 'signal_zero', reason: 'existence_does_not_establish_running_or_responsive' },
        scheduler_state: process.platform === 'linux'
          ? { status: 'observed', source: 'linux_proc_stat', identity: 'pid_only_not_process_start_identity',
            reason: 'scheduler_snapshot_does_not_establish_agent_responsiveness_or_provider_health' } : unsupported,
        responsiveness: unknownLayer('no_agent_response_probe') });

      assert.deepEqual(response(await diagnose('diag', ''), 409), { error: 'Exact machine_id required', code: 'MACHINE_MISMATCH' });
      assert.deepEqual(response(await diagnose('diag-absent', '?machine_id=other'), 409), { error: 'Exact machine_id required', code: 'MACHINE_MISMATCH' });
      assert.deepEqual(response(await diagnose('diag-absent', '?machine_id=compat-fixture'), 404), { error: 'Exact session ID not registered', code: 'SESSION_NOT_FOUND' });
      assert.deepEqual(response(await diagnose('diag', '?machine_id=compat-fixture&session_epoch=compat-other'), 409), { error: 'Session epoch changed', code: 'EPOCH_MISMATCH' });
      assert.deepEqual(response(await diagnose('diag', '?machine_id=compat-fixture&inject_id=bad'), 400), { code: 'INVALID_INJECT_ID' });
      await ledgerHealthy(daemon);
      assert.deepEqual(response(await diagnose('diag', `?machine_id=compat-fixture&inject_id=${randomUUID()}`), 404), { code: 'INJECT_NOT_OBSERVED' });
    }));
    // A lock file present before start: the ledger never opens (no stale detection), the daemon still serves.
    const lock = { pid: 1, started_at: '2026-01-01T00:00:00.000Z', holder: 'compat-constructed' };
    const prepare = ({ home }) => {
      const dir = path.join(home, '.config', 'aigentry-telepty');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, 'tracked-injections.lock'), JSON.stringify(lock), { mode: 0o600 });
    };
    await using(suite, { prepare }, async daemon => {
      record('W2H/ledger-lock-seed', { value: { constructed: 'tracked-injections.lock present before start' } }, 'constructed');
      await register(daemon, 'diag-locked');
      await poll(daemon, 'locked-box');
      const status = response(await daemon.request('/api/ledger/status'));
      const lockPath = path.join(daemon.home, '.config', 'aigentry-telepty', 'tracked-injections.lock');
      assert.deepEqual(pick(status, ['schema_version', 'healthy', 'unavailable_reason', 'owner', 'txn']),
        { schema_version: 1, healthy: false, unavailable_reason: 'lock_present', owner: null, txn: null });
      assert.deepEqual(pick(status.client, ['store', 'reason', 'healthy', 'read_model', 'inflight', 'unresolved_count']),
        { store: 'lock_present', reason: 'lock_present', healthy: false, read_model: { records: 0, actions: 0, pending: 0 }, inflight: 0, unresolved_count: 0 });
      assert(JSON.stringify(status.client.detail) === JSON.stringify({ lockPath, contents: lock, code: null }), 'Lock detail echoes the seeded lock');
      assert(JSON.stringify(omit(status.client.lock, ['pid'])) === JSON.stringify({ path: lockPath, held: false, durability_pending: false, contents: lock }),
        'The daemon reports the lock as not held by it');
      const unavailable = await daemon.request(session('diag-locked', `/diagnostics?machine_id=compat-fixture&inject_id=${randomUUID()}`));
      record('W2H/diagnostics-ledger-unavailable', unavailable);
      assert.deepEqual(response(unavailable, 503), { code: 'OBSERVATION_LEDGER_UNAVAILABLE' });
      assert.deepEqual(response(await post(daemon, '/api/ledger/export', { out: 'compat.json' }), 503),
        { success: false, code: 'LEDGER_UNAVAILABLE', reason: 'lock_present' });
      const tracked = response(await post(daemon, session('locked-box', '/inject'), { prompt: 'x', from: 'orchestrator' }), 503);
      format(tracked.inject_id, uuidRe, 'inject_id');
      assert.deepEqual(omit(tracked, ['inject_id']), { success: false, code: 'TRACKING_CAPACITY',
        error: 'Observation tracking capacity is not available; no task bytes were delivered.', tracking_state: 'unavailable', reason: 'lock_present' });
      assert.deepEqual(response(await daemon.request(session('locked-box', '/mailbox'))).pending, [], 'No task bytes were delivered');
    });
  },

  // I1-HTTP-10, 16, 17, 18: peer list, forwarding egress to a second loopback fixture through a grant, receipt
  // lookup and replay, refusals, and the forwarded ingress (refusals and an admitted local delivery).
  async 'CT-W2H-030'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const peers = await daemon.request('/api/peers');
      record('W2H/peers-empty', peers);
      assert.deepEqual(response(peers), { active: [], known: {} });
      const refuse = (code) => ({ success: false, code });
      assert.deepEqual(response(await daemon.request('/api/peers/forward-receipts/short'), 400), refuse('FORWARD_INVALID_REQUEST'));
      assert.deepEqual(response(await daemon.request(`/api/peers/forward-receipts/${'k'.repeat(16)}`), 404), refuse('RECEIPT_NOT_FOUND'));
      const egress = (peer, sid, body) => post(daemon, `/api/peers/${peer}/sessions/${sid}/inject`, body);
      const key = () => daemon.registerSecret(randomBytes(12).toString('hex'));
      assert.deepEqual(response(await egress('nobody', 'remote', { prompt: 'p', idempotency_key: key(), expected_epoch: 'e', extra: 1 }), 400), refuse('FORWARD_INVALID_REQUEST'));
      assert.deepEqual(response(await egress('nobody', 'remote', { prompt: 'p', idempotency_key: 'short', expected_epoch: 'e' }), 400), refuse('FORWARD_INVALID_REQUEST'));
      const unknownPeer = await egress('nobody', 'remote', { prompt: 'p', idempotency_key: key(), expected_epoch: 'e' });
      record('W2H/forward-peer-unknown', unknownPeer);
      assert.deepEqual(response(unknownPeer, 404), refuse('PEER_UNKNOWN'));

      await using(suite, {}, async remote => {
        const box = await poll(remote, 'fwd-box');
        const lonelyToken = daemon.registerSecret(randomBytes(16).toString('hex'));
        const write = (beta) => fs.writeFileSync(path.join(daemon.state, 'peers.json'), JSON.stringify({ peers: {
          lonely: { transport: 'http', host: '127.0.0.1', port: 9, token: lonelyToken, machineId: 'lonely' },
          beta: { transport: 'http', host: '127.0.0.1', port: remote.port, token: daemon.registerSecret(remote.token), machineId: 'beta', ...beta } } }), { mode: 0o600 });
        write({});
        const known = response(await daemon.request('/api/peers')).known;
        assert.deepEqual(Object.keys(known).sort(), ['beta', 'lonely']);
        for (const entry of Object.values(known)) {
          assert.equal(entry.has_token, true);
          assert(!Object.hasOwn(entry, 'token'), 'Peer listing must not disclose the stored token');
        }
        const denied = await egress('lonely', 'fwd-box', { prompt: 'p', idempotency_key: key(), expected_epoch: box.session_epoch });
        record('W2H/forward-denied', denied);
        assert.deepEqual(response(denied, 403), refuse('FORWARD_DENIED'));
        assert.deepEqual(response(await egress('beta', 'fwd-box', { prompt: 'p', idempotency_key: key(), expected_epoch: box.session_epoch }), 403),
          refuse('FORWARD_DENIED'), 'A token peer without a grant is not a forwarding target');
        write({ forwarding: { enabled: true, operations: ['inject'], sessions: ['fwd-box', 'fwd-absent'], hop_limit: 1,
          max_payload_bytes: 65536, max_requests: 100, window_ms: 60000, timeout_ms: 10000 } });
        await remote.verify();
        const payload = `forwarded-${randomUUID()}`;
        const sentKey = key();
        const request = { prompt: payload, idempotency_key: sentKey, expected_epoch: box.session_epoch };
        const sent = await egress('beta', 'fwd-box', request);
        record('W2H/forward-accepted', sent);
        const accepted = response(sent);
        format(accepted.receipt_id, hexRe(64), 'receipt_id');
        format(accepted.fingerprint, hexRe(64), 'fingerprint');
        format(accepted.remote_inject_id, uuidRe, 'remote_inject_id');
        assert(Number.isSafeInteger(accepted.created_at), 'created_at is epoch ms');
        assert.deepEqual(omit(accepted, ['receipt_id', 'fingerprint', 'created_at', 'remote_inject_id', 'inject_id']), {
          direction: 'outbound', peer: 'beta', session: 'fwd-box', expected_epoch: box.session_epoch, remote_status: 200, remote_queued: true,
          state: 'accepted', verified_foreign_identity: false, success: true,
          routing_receipt: { peer: 'beta', session: 'fwd-box', remote_inject_id: accepted.remote_inject_id, verified_foreign_identity: false } });
        assert.equal(accepted.inject_id, accepted.remote_inject_id);
        const delivered = response(await remote.request(session('fwd-box', '/mailbox'))).pending.filter(row => row.payload === payload);
        assert.deepEqual(delivered.map(row => pick(row, ['state', 'to'])), [{ state: 'pending', to: 'fwd-box' }], 'Exactly one remote delivery');
        assert.deepEqual(response(await daemon.request(`/api/peers/forward-receipts/${sentKey}`)), accepted);
        assert.deepEqual(response(await egress('beta', 'fwd-box', request)), accepted, 'A replay returns the stored outcome');
        assert.equal(response(await remote.request(session('fwd-box', '/mailbox'))).pending.filter(row => row.payload === payload).length, 1,
          'A replay sends nothing');
        assert.deepEqual(response(await egress('beta', 'fwd-box', { ...request, prompt: 'different' }), 409), refuse('IDEMPOTENCY_CONFLICT'));
        const missing = await egress('beta', 'fwd-absent', { prompt: 'p', idempotency_key: key(), expected_epoch: 'e' });
        record('W2H/forward-remote-missing', missing);
        assert.deepEqual(omit(response(missing, 404), ['receipt_id', 'fingerprint', 'created_at']), { direction: 'outbound', peer: 'beta',
          session: 'fwd-absent', expected_epoch: 'e', remote_status: 404, code: 'SESSION_NOT_FOUND', state: 'failed', verified_foreign_identity: false,
          success: false, routing_receipt: { peer: 'beta', session: 'fwd-absent', remote_inject_id: null, verified_foreign_identity: false } });
      });

      const ingress = (id, body) => post(daemon, `/api/forwarded/sessions/${id}/inject`, body);
      const forwarding = () => ({ hop: 1, key: daemon.registerSecret(randomBytes(32).toString('hex')) });
      assert.deepEqual(response(await ingress('fwd', { prompt: 'p', exact_target: true, expected_epoch: 'e' }), 400), refuse('FORWARD_INVALID_REQUEST'));
      assert.deepEqual(response(await ingress('fwd', { prompt: 'p', exact_target: false, expected_epoch: 'e', forwarding: forwarding() }), 400), refuse('FORWARD_INVALID_REQUEST'));
      assert.deepEqual(response(await ingress('fwd', { prompt: 'p', exact_target: true, expected_epoch: 'e', forwarding: forwarding() }), 404), refuse('SESSION_NOT_FOUND'));
      const local = await poll(daemon, 'fwd');
      const mismatch = await ingress('fwd', { prompt: 'p', exact_target: true, expected_epoch: 'compat-other', forwarding: forwarding() });
      record('W2H/forward-ingress-epoch', mismatch);
      assert.deepEqual(response(mismatch, 409), refuse('TARGET_EPOCH_MISMATCH'));
      const admitted = await ingress('fwd', { prompt: 'forwarded-local', exact_target: true, expected_epoch: local.session_epoch, forwarding: forwarding() });
      record('W2H/forward-ingress-admitted', admitted);
      const admittedBody = response(admitted);
      format(admittedBody.inject_id, uuidRe, 'inject_id');
      format(admittedBody.msg_id, /^inject:\d+:[0-9a-f]{8}$/, 'msg_id');
      assert.deepEqual(omit(admittedBody, ['inject_id', 'msg_id']), { success: true, strategy: 'mailbox', submit: 'not_applicable', queued: true,
        delivered: false, bytes_written: 0, pending: 1, poll_only: true, exact_target: true, session_id: 'fwd' });
      assert.deepEqual(response(await daemon.request(session('fwd', '/mailbox'))).pending.map(row => pick(row, ['msg_id', 'payload'])),
        [{ msg_id: admittedBody.msg_id, payload: 'forwarded-local' }]);
    });
  },

  // I1-HTTP-12, I1-HTTP-13: pending report created by a named, bootstrap-queued inject; read, dismissal event.
  async 'CT-W2H-031'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      const absent = { error: 'No pending report', requested: 'pr-target' };
      assert.deepEqual(response(await daemon.request('/api/pendingReports/pr-target'), 404), absent);
      assert.deepEqual(response(await daemon.request('/api/pendingReports/pr-target', { method: 'DELETE' }), 404), absent);
      await register(daemon, 'pr-target', { command: 'codex' });
      await ledgerHealthy(daemon);
      const sent = response(await post(daemon, session('pr-target', '/inject'), { prompt: 'compat-report', from: 'orchestrator' }));
      assert.equal(sent.strategy, 'bootstrap_queue');
      const read = await daemon.request('/api/pendingReports/pr-target');
      record('W2H/pending-report', read);
      const report = response(read);
      assert.deepEqual(Object.keys(report).sort(), ['auto_summary', 'awaiting_report', 'completion_fact', 'idle_at', 'inject_id', 'injected_at',
        'last_observation', 'saw_working_after_inject', 'session_id', 'source', 'submit_confirmed_at', 'submit_expected', 'submit_in_progress',
        'submit_unconfirmed_at', 'terminal', 'tracking_state']);
      format(report.injected_at, isoRe, 'injected_at');
      assert.deepEqual(omit(report, ['injected_at', 'last_observation']), { session_id: 'pr-target', source: 'orchestrator', inject_id: sent.inject_id,
        tracking_state: 'tracked', completion_fact: null, terminal: false, idle_at: null, awaiting_report: true, submit_expected: false,
        submit_in_progress: false, submit_confirmed_at: null, submit_unconfirmed_at: null, saw_working_after_inject: false, auto_summary: '' });
      assert.deepEqual(pick(report.last_observation ?? {}, ['kind', 'trigger', 'reason', 'bytes_written']),
        { kind: 'inject_parked', trigger: 'bootstrap_queue', reason: 'bootstrap_not_ready', bytes_written: 0 });
      const bus = await openBus(daemon);
      const removed = await daemon.request('/api/pendingReports/pr-target', { method: 'DELETE' });
      record('W2H/pending-report-delete', removed);
      assert.deepEqual(response(removed), { success: true, session_id: 'pr-target' });
      const dismissed = (await bus.drain()).filter(frame => frame.type === 'TASK_DISMISSED');
      assert.equal(dismissed.length, 1);
      format(dismissed[0].timestamp, isoRe, 'event timestamp');
      assert.deepEqual(pick(dismissed[0], ['type', 'event_type', 'sender', 'session_id', 'semantic', 'source', 'inject_id', 'dismissed_by', 'injected_at']), {
        type: 'TASK_DISMISSED', event_type: 'TASK_DISMISSED', sender: 'daemon', session_id: 'pr-target', semantic: null, source: 'orchestrator',
        inject_id: sent.inject_id, dismissed_by: 'orchestrator', injected_at: report.injected_at });
      assert.deepEqual(response(await daemon.request('/api/pendingReports/pr-target'), 404), absent);
      assert.deepEqual(response(await daemon.request('/api/pendingReports/pr-target', { method: 'DELETE' }), 404), absent);
    });
  },

  // I1-HTTP-30 with I1-HTTP-19 (tag defect pinned as a control): renaming a poll session strands its queued
  // messages under the old mailbox directory; the new ID reads an empty mailbox and the old ID is gone.
  async 'CT-W2H-032'({ suite, capture }) {
    const record = bindEvidence(suite, capture);
    await using(suite, {}, async daemon => {
      await poll(daemon, 'rn-box');
      await ledgerHealthy(daemon);
      const payload = `rename-${randomUUID()}`;
      response(await post(daemon, session('rn-box', '/inject'), { prompt: payload, from: 'orchestrator' }));
      const [queued] = response(await daemon.request(session('rn-box', '/mailbox'))).pending;
      assert.equal(queued?.payload, payload);
      assert.deepEqual(response(await daemon.request(session('rn-box'), { method: 'PATCH', body: { new_id: 'rn-new' } })),
        { success: true, old_id: 'rn-box', new_id: 'rn-new' });
      const renamed = await daemon.request(session('rn-new', '/mailbox'));
      record('W2H/rename-poll-mailbox', renamed);
      assert.deepEqual(response(renamed), { session_id: 'rn-new', pending: [], dead_letter: [] },
        'Defect control: the queued message is not visible under the new ID');
      assert.deepEqual(response(await daemon.request(session('rn-box', '/mailbox')), 404), { error: 'Session not found' });
      assert.deepEqual(response(await post(daemon, session('rn-new', '/mailbox/ack'), { msg_id: queued.msg_id }), 404),
        { code: 'MESSAGE_NOT_FOUND', error: 'Pending mailbox message not found.' });
      const stranded = fs.readFileSync(path.join(mailboxDir(daemon, 'rn-box'), 'inbox.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(stranded.filter(row => row.msg_id === queued.msg_id).map(row => row.payload), [payload],
        'Defect control: the message stays on disk under the old directory');
      assert.equal(fs.existsSync(mailboxDir(daemon, 'rn-new')), false);
    });
  },
};

for (const [id, run] of Object.entries(casesW2H)) {
  casesW2H[id] = async (context) => {
    try { await run(context); } catch (error) { throw sanitized(id, error); }
  };
}
