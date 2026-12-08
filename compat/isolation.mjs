import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { connect, createServer as createTcpServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { beginCaseRequest, checkCaseActive, noteRequestFailure, ownCaseResource, requestSignal } from './case-scope.mjs';
import { evidenceSecrets } from './evidence.mjs';
import { assertPrivateFixtureFile, assertWindowsTerminalWitnessDirectory, bridgeCommand, buildDiscoveryFixture, checkSuiteRoot, compileWindowsTerminalWitness,
  defaultPort, fixtureSearchPath, fixtureSystemEnvironment, fixtureTool, killCliPty,
  closeWindowsCliPtyHandles, native, ownsListener, portIsVacant, removeFixtureTree, scratchSpellings, startTick, tarProgram,
  windows, windowsPtyText, windowsRemovalCandidates } from './platform.mjs';
import { admitApproval, admitStrictCli, checkedStateFile, handoffArgv, requestsApprovalFile, strictCliCommands,
  strictOperator } from './strict-cli.mjs';

export const version = '0.11.4';
const loopback = '127.0.0.1';
const fixturePathVariables = [
  'AIGENTRY_MAILBOX_DIR', 'TELEPTY_TRACKED_INJECTIONS_PATH', 'TELEPTY_CLIENT_PROFILES_FILE',
  'TELEPTY_SUPERVISION_TRUST_FILE', 'TELEPTY_PRINCIPAL_CLIENT_FILE', 'TELEPTY_HANDOFF_CREDENTIAL_FILE',
  'TELEPTY_PRINCIPAL_TRUST_FILE',
];
const fixtureOverrides = [
  ...fixturePathVariables,
  'HOST', 'PORT', 'COLUMNS', 'LINES', 'reportTimeoutSecs',
  'CLAUDECODE', 'CLAUDECODE_W2C', 'CODEX_CI', 'CODEX_THREAD_ID', 'W2C_KEEP',
  'DELIBERATION_REPORT_AUTO_SUMMARY_LINES', 'DELIBERATION_REPORT_AUTO_SUMMARY_MAX_BYTES',
  'DELIBERATION_REPORT_AUTO_SUMMARY_ON_QUERY', 'AIGENTRY_ORCHESTRATOR_SIDS',
  'TELEPTY_ALLOWED_ORIGINS', 'TELEPTY_AUDIT_MAX_BYTES', 'TELEPTY_AUDIT_PREVIEW', 'TELEPTY_AUDIT_PREVIEW_BYTES',
  'TELEPTY_AUTO_REPORT_IDLE_SECONDS', 'TELEPTY_AUTO_REPORT_MIN_REAL_SECONDS', 'TELEPTY_COMPLETION_UNKNOWN_PUSH',
  'TELEPTY_COOPERATIVE_HANDOFF', 'TELEPTY_DELIVERY_TIMEOUT_MS', 'TELEPTY_FANOUT_MAX_TARGETS',
  'TELEPTY_HEALTH_POLL_MS', 'TELEPTY_IDLE_REAPER_POLL_MS', 'TELEPTY_IDLE_TTL_MODE',
  'TELEPTY_IDLE_UNCONFIRMED_SETTLE_SECONDS', 'TELEPTY_INTERACTION_PROFILE', 'TELEPTY_JWT_SECRET',
  'TELEPTY_MODAL_REMEDY', 'TELEPTY_PRINCIPAL_MODE', 'TELEPTY_PRINCIPAL_REPLAY_CAPACITY',
  'TELEPTY_SESSION_CLEANUP_SECONDS', 'TELEPTY_SESSION_CREDENTIAL_REFRESH', 'TELEPTY_SESSION_ID',
  'TELEPTY_SESSION_ORIGIN', 'TELEPTY_SESSION_STALE_SECONDS', 'TELEPTY_SESSION_TOKEN',
  'TELEPTY_SHARED_REF_TTL_DAYS', 'TELEPTY_SUBMIT_GATE', 'TELEPTY_SUBMIT_QUEUE_TIMEOUT_MS',
];
const directoryName = 'w4directory';
const directoryRow = Object.freeze({
  id: 'w4-directory-only', host: directoryName, remote: true, command: 'fixture',
  healthStatus: 'CONNECTED', cwd: '/fixture', active_clients: 0,
  idleSeconds: 0, createdAt: '2020-01-01T00:00:00.000Z',
});
const fixtureOwners = new WeakMap();
const brokerRuns = new WeakMap();
const gracefulStopRequest = Symbol('owned graceful stop request');
const gracefulStopRoute = '/api/daemon/stop';
const disconnectGrant = { enabled: true, operations: ['inject'], sessions: ['w4-worker'],
  hop_limit: 1, max_payload_bytes: 64, max_requests: 1, window_ms: 86400000, timeout_ms: 10000 };
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function until(probe, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  do {
    checkCaseActive();
    const value = await probe();
    checkCaseActive();
    if (value) return value;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}


export function assertBrokerListener(run, port) {
  const owner = brokerRuns.get(run);
  assert(owner && !run.closed && !run.overflow && run.child.exitCode === null && run.child.signalCode === null,
    'Expected a live fixture broker child');
  assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== defaultPort && port !== owner.daemonPort,
    'Unsafe broker listener port');
  const pid = windows ? liveWindowsChildPid(run) : run.child.pid;
  if (!windows) assert.equal(startTick(pid), owner.tick, 'Fixture broker process changed');
  assert(ownsListener(pid, port), 'Fixture broker child does not own the IPv4 loopback listener');
}

function liveWindowsChildPid(run) {
  const { child, pid } = run;
  assert(!run.closed && child.exitCode === null && child.signalCode === null &&
    Number.isSafeInteger(pid) && pid > 0 && child.pid === pid, 'Expected the original live Windows child handle');
  return pid;
}

function launch(file, argv, env, cwd) {
  checkCaseActive();
  const child = spawn(file, argv, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const pid = child.pid;
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let closed = false;
  let spawnError;
  let overflow = false;
  const signalErrors = [];
  child.on('error', error => {
    if (child.pid !== undefined) signalErrors.push(error);
    else spawnError = error;
  });
  const done = new Promise(resolve => {
    child.once('close', (rc, signal) => {
      closed = true;
      resolve(spawnError ? { error: spawnError } : { rc, signal });
    });
  });
  function signal(name) {
    if (closed || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    try { child.kill(name); } catch (error) { signalErrors.push(error); }
  }
  function collect(previous, chunk) {
    if (previous.length + chunk.length > 8 * 1024 * 1024) {
      overflow = true;
      signal('SIGKILL');
      return previous;
    }
    return Buffer.concat([previous, chunk]);
  }
  child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
  child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
  child.stdin.on('error', () => {});
  const run = { get child() { return child; }, get pid() { return pid; }, done, signal, signalErrors,
    get closed() { return closed; }, get overflow() { return overflow; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
  run.stop = ownCaseResource(() => terminateChild(run),
    () => pid !== undefined && child.exitCode === null && child.signalCode === null && !closed);
  return run;
}

function waitForClose(run, timeoutMs) {
  const deadline = new AbortController();
  const timeout = sleep(timeoutMs, null, { signal: deadline.signal, ref: false });
  return Promise.race([run.done, timeout]).finally(() => deadline.abort());
}

async function terminateChild(run) {
  run.signal('SIGTERM');
  if (!await waitForClose(run, 3000)) {
    run.signal('SIGKILL');
    await waitForClose(run, 5000);
  }
  if (run.closed) {
    if (run.signalErrors.length) {
      throw new AggregateError(run.signalErrors, 'Could not signal fixture child: ' +
        run.signalErrors.map(error => error.message).join(' | '));
    }
    return;
  }

  // A descendant can retain an inherited pipe even after the owned child exits.
  const errors = [...run.signalErrors];
  for (const pipe of run.child.stdio) {
    try { pipe?.destroy(); } catch (error) { errors.push(error); }
  }
  try { run.child.unref(); } catch (error) { errors.push(error); }
  throw new AggregateError(errors, 'Fixture PID ' + run.child.pid +
    ' did not close after SIGKILL' + (errors.length ? ': ' + errors.map(error => error.message).join(' | ') : ''));
}

const admittedSuites = new WeakMap();

function requireAdmittedSuite(suite) {
  checkCaseActive();
  if (!native) return checkSuiteRoot();
  const admission = admittedSuites.get(suite);
  assert(admission && admission.root === suite.root && fs.realpathSync(suite.root) === suite.root,
    'Native fixture requires an admitted suite');
  checkSuiteRoot(admission.scratch);
}

export function openSuite(archive, digest, dependencyRoot, scratch) {
  checkSuiteRoot(scratch);
  assert.match(digest || '', /^[0-9a-f]{64}$/);
  const buildRoot = path.dirname(path.resolve(archive));
  const inputRoots = native ? [scratch, buildRoot, path.resolve(dependencyRoot)]
    : /^\/tmp\/compat-build\.[^/]+$/.test(buildRoot) ? [buildRoot] : [];
  const root = fs.mkdtempSync(native ? path.join(scratch, 'suite-') : '/tmp/telepty-compat-');
  const evidence = evidenceSecrets(...[root, ...inputRoots].flatMap(scratchSpellings));
  try {
    assert.equal(fs.realpathSync(root), root);
    const bytes = fs.readFileSync(archive);
    assert.equal(sha256(bytes), digest, 'Subject archive digest');
    const copy = path.join(root, 'subject.tgz');
    fs.writeFileSync(copy, bytes, { mode: 0o600 });
    execFileSync(tarProgram, ['-xzf', copy, '-C', root]);
    const subject = path.join(root, 'package');
    const cli = path.join(subject, 'cli.js');
    const daemon = path.join(subject, 'daemon.js');
    for (const file of [cli, daemon]) assert.equal(fs.realpathSync(file), file);
    const manifest = JSON.parse(fs.readFileSync(path.join(subject, 'package.json'), 'utf8'));
    assert.equal(manifest.version, version);
    assert.equal(manifest.bin.telepty, 'cli.js');
    fs.symlinkSync(fs.realpathSync(dependencyRoot), path.join(subject, 'node_modules'), windows ? 'junction' : 'dir');
    const dependency = createRequire(path.join(subject, 'package.json'));
    const fixtures = new Map();
    const suite = { root, cli, daemon, dependency, digest, ...evidence, fixtures,
      close() {
        assert.equal(fixtures.size, 0, 'Retaining scratch for fixture children without a confirmed close');
        fs.rmSync(root, { recursive: true, force: true });
      } };
    if (native) admittedSuites.set(suite, { root, scratch });
    return suite;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw new Error(evidence.scrubText(error.message));
  }
}

const commands = new Set(['boot-capabilities', '--version', '--help', 'allow-check', 'allow-create-v1', 'allow',
  ...strictCliCommands, 'connect-http', 'disconnect', 'peers', 'discover',
  'attach', 'spawn', 'list', 'session', 'read-screen', 'inject', 'inject-bound-v1', 'injects',
  'broadcast', 'send-key', 'listen',
  'deliberate', // cli.js:5193–5422 manages threads and delivers fixture prompts through HTTP.
  'multicast', // cli.js:4816–4866 resolves recipients before posting grouped fixture injects.
  'reply', // cli.js:4619–4651 reads a return locator, then posts a fixture inject.
  'status', // cli.js:4654–4727 reads and prints session state.
  'version', // cli.js:2492–2495 prints the packaged version.
  'w2c-unknown-command', // cli.js:5921–5922 falls through to global help.
  'clear-strand-v1', // cli.js:2515–2519 posts one bound clear to the fixture.
  'readiness', 'wait-ready', // cli.js:2541–2545 polls the fixture handshake.
  'init', // cli.js:2548–2555 prints a packaged snippet.
  'mailbox', // cli.js:2847–2850 reads or acknowledges a fixture mailbox.
  'diagnose', // cli.js:4151–4161 reads diagnostics and can probe fixture TCP.
  'ledger', // cli.js:4538–4548 reads fixture ledger status.
  'handoff', // cli.js:5432–5625 reads stdin and uses local coordination routes.
  'enable', 'wrap', // cli.js:2974–2985,3068–3118 launch fixture-owned bridge children.
  'enter', // cli.js:4457–4497 targets fixture sessions or rejects the synthetic SSH address.
  'status-report', // cli.js:4654–4815 reports locally and refuses SSH targets.
  'delete', // cli.js:4952–4964 removes fixture records or closes their owned PTYs.
  'kill', // cli.js:4966–5006 signals the cases' registered owned targets.
  'clean', // cli.js:5008–5114 deletes PID-less ghosts or kills case-owned aged children.
  'rename', // cli.js:5117–5139 moves a fixture record and its credential mapping.
]);

export async function using(suite, options, action) {
  const daemon = await fixture(suite, options);
  await withCleanup(() => action(daemon), daemon.close);
}

async function withCleanup(action, cleanup) {
  let failure;
  try { return await action(); }
  catch (error) { failure = error; throw error; }
  finally {
    try { await cleanup(); }
    catch (error) {
      if (!failure) throw error;
      throw new AggregateError([failure, error], `${failure.message} | cleanup failed: ${error.message}`);
    }
  }
}

export async function usingStrict(suite, grants, action, { deliveryTimeoutMs, windowsRefusal } = {}) {
  let operator, challenge;
  function preparePrincipal({ state }) {
    operator = strictOperator(state, suite.registerSecret, grants);
    return { trustFile: operator.trustFile,
      observeChallenge: result => { challenge = suite.registerSecret(result.json().challenge); },
      signMeta: value => operator.assertion(value, '/api/meta', 'daemon.inspect') };
  }
  if (windows && windowsRefusal) {
    await assertWindowsBootRefusal(suite, windowsRefusal.capture, windowsRefusal.label,
      'windows-strict-authority', { preparePrincipal });
    return;
  }
  await using(suite, { strictCli: true, strictDeliveryTimeoutMs: deliveryTimeoutMs, preparePrincipal }, async daemon => {
    const origin = 'http://' + loopback + ':' + daemon.port;
    const client = operator.writeClient(origin);
    const request = (route, action, { body, epoch, bearer } = {}) => daemon.request(route, {
      auth: false, method: body === undefined ? 'GET' : 'POST', body,
      headers: { 'x-telepty-principal': operator.assertion(challenge, route, action, { body, epoch }),
        ...(bearer === undefined ? {} : { 'x-telepty-session-token': bearer }) },
    });
    const websocket = (route, action, { epoch, bearer } = {}) => daemon.websocket(route, {
      'x-telepty-principal': operator.assertion(challenge, route, action, { body: {}, epoch, transport: 'websocket' }),
      ...(bearer === undefined ? {} : { 'x-telepty-session-token': bearer }),
    });
    await action(daemon, { client, origin, request, websocket, localPrincipal: operator.localPrincipal });
  });
}

const observedRegistration = Symbol('observed session registration');

export async function register(daemon, id, options = {}, { diagnoseFailure = false } = {}) {
  const result = await daemon.request('/api/sessions/register', {
    method: 'POST',
    body: { session_id: id, cwd: daemon.cwd, command: 'fixture', ...options },
  }, diagnoseFailure ? observedRegistration : undefined);
  assert.equal(result.status, 201, 'Fixture session registration');
  return result.json();
}

export async function wrap(daemon, id, verb = 'allow', command = ['--', fixtureTool('/bin/cat')]) {
  const run = await daemon.cliStart([verb, '--id', id, ...command]);
  await until(() => {
    assert.equal(run.child.exitCode, null, run.stderr.toString('utf8'));
    assert.equal(run.child.signalCode, null, 'Fixture bridge was signalled');
    return run.stdout.includes('\x1b]0;⚡ telepty :: ' + id + '\x07');
  }, verb + ' terminal title for ' + id);
  await until(async () => {
    const result = await daemon.request('/api/sessions/' + id);
    assert.equal(result.status, 200, result.bytes.toString('utf8'));
    const row = result.json();
    return row.healthStatus === 'CONNECTED' && row.ready && row.transport?.bootstrap?.ready;
  }, 'ready wrapped session ' + id);
  return run;
}

export async function observeReadyBridge(daemon, id) {
  return until(async () => {
    const reply = await daemon.request('/api/sessions/' + id);
    assert.equal(reply.status, 200);
    const row = reply.json();
    const readiness = row.transport?.readiness;
    if (readiness?.input_transport_ready?.status !== 'observed') return false;
    assert.equal(readiness.owner_connected, true);
    const started = readiness.process_started;
    assert.equal(started.status, 'observed');
    assert.equal(started.exec, 'unverified');
    assert(Number.isSafeInteger(started.pid) && started.pid > 0);
    assert.equal(readiness.input_transport_ready.child_seq, started.child_seq);
    assert(row.ptyPid === null || row.ptyPid === started.pid, 'Registered PTY PID must agree with the announced child');
    return row;
  }, 'wrapped child to announce input readiness after output');
}

async function closeSocket(socket) {
  if (socket.readyState === socket.CLOSED) return;
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) });
  await withCleanup(() => socket.terminate(), () => closed);
}

async function closeDirectory(server) {
  if (!server.listening) return;
  const closed = once(server, 'close', { signal: AbortSignal.timeout(2000) });
  await withCleanup(() => server.close(), () => withCleanup(() => server.closeAllConnections(), () => closed));
}

export async function usingCliPty(suite, daemon, args, use) {
  requireAdmittedSuite(suite);
  const owner = fixtureOwners.get(daemon);
  assert(owner?.suite === suite && suite.fixtures.has(daemon.root), 'PTY fixture containment');
  const promptRecovery = args.length === 0;
  assert(promptRecovery || (args.length === 1 && args[0] === 'attach') ||
    (args.length === 2 && args[0] === 'handoff' && args[1] === 'drop'), 'PTY command is a reviewed terminal control');
  const { HOME, USERPROFILE, TMPDIR, TMP, TEMP, XDG_CONFIG_HOME, XDG_STATE_HOME,
    XDG_DATA_HOME, XDG_CACHE_HOME, PATH, LANG, NODE_NO_WARNINGS, TELEPTY_HOST, TELEPTY_PORT,
    TELEPTY_AUTH_TOKEN, TELEPTY_NO_TAILNET_AUTO, TELEPTY_CLIENT_RESTART, TELEPTY_SKIP_DAEMON_REPAIR } =
    await owner.prepareCli(args, undefined, promptRecovery);
  return runCliPty(suite, args, daemon.cwd, { HOME, USERPROFILE, TMPDIR, TMP, TEMP, XDG_CONFIG_HOME, XDG_STATE_HOME,
    XDG_DATA_HOME, XDG_CACHE_HOME, PATH, LANG, NODE_NO_WARNINGS, TELEPTY_HOST, TELEPTY_PORT,
    TELEPTY_AUTH_TOKEN, TELEPTY_NO_TAILNET_AUTO, TELEPTY_CLIENT_RESTART, TELEPTY_SKIP_DAEMON_REPAIR }, use, owner.ptys, promptRecovery);
}

export async function usingWindowsPromptRecovery(suite, daemon, use) {
  requireAdmittedSuite(suite);
  const owner = fixtureOwners.get(daemon);
  assert(windows && owner?.suite === suite && suite.fixtures.get(daemon.root) === daemon && daemon.identity,
    'Prompt recovery requires a live Windows fixture in this suite');
  const { HOME, USERPROFILE, TMPDIR, TMP, TEMP, XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_DATA_HOME, XDG_CACHE_HOME,
    PATH, LANG, NODE_NO_WARNINGS, TELEPTY_HOST, TELEPTY_PORT, TELEPTY_AUTH_TOKEN, TELEPTY_NO_TAILNET_AUTO,
    TELEPTY_CLIENT_RESTART, TELEPTY_SKIP_DAEMON_REPAIR } = await owner.prepareCli([], undefined, true);
  const env = { ...fixtureSystemEnvironment, HOME, USERPROFILE, TMPDIR, TMP, TEMP, XDG_CONFIG_HOME, XDG_STATE_HOME,
    XDG_DATA_HOME, XDG_CACHE_HOME, PATH, LANG, NODE_NO_WARNINGS, TELEPTY_HOST, TELEPTY_PORT, TELEPTY_AUTH_TOKEN,
    TELEPTY_NO_TAILNET_AUTO, TELEPTY_CLIENT_RESTART, TELEPTY_SKIP_DAEMON_REPAIR, TERM: 'xterm-256color',
    TELEPTY_TEST_TRIGGER_PROMPT_EIO_ONCE: '1' };
  assert.equal(fs.realpathSync(suite.cli), suite.cli, 'Packaged CLI path');
  const run = launch(process.execPath, [suite.cli], env, daemon.cwd);
  try {
    // Leave stdin open without exposing a writer. A pipe preserves both renders.
    await use({ get stdout() { return suite.scrubBytes(run.stdout); }, get stderr() { return suite.scrubBytes(run.stderr); },
      get running() { return run.child.exitCode === null && run.child.signalCode === null && !run.closed; } });
    assert(!run.overflow && run.signalErrors.length === 0, 'Prompt recovery CLI supervision failed');
  } finally { await run.stop(); }
}

async function runCliPty(suite, args, cwd, env, use, ptys, promptRecovery = false) {
  checkCaseActive();
  assert.equal(fs.realpathSync(suite.cli), suite.cli, 'Packaged CLI path');
  const pty = suite.dependency('node-pty').spawn(process.execPath, [suite.cli, ...args], {
    name: 'xterm-256color', cols: 80, rows: 30, cwd,
    env: { ...fixtureSystemEnvironment, ...env, TERM: 'xterm-256color',
      ...(promptRecovery ? { TELEPTY_TEST_TRIGGER_PROMPT_EIO_ONCE: '1' } : {}) },
  });
  let stdout = '';
  let exit;
  const data = pty.onData(chunk => { stdout += chunk.slice(0, 65536 - stdout.length); });
  const ended = pty.onExit(event => { exit = event; });
  const stopPty = ownCaseResource(async () => {
    await withCleanup(async () => {
      if (!exit) {
        await withCleanup(() => killCliPty(pty),
          () => until(() => exit, 'case-owned CLI PTY to exit', 5000));
      }
    }, () => windows ? closeWindowsCliPtyHandles(pty) : undefined);
    ptys.delete(stopPty);
    await withCleanup(() => data.dispose(), () => ended.dispose());
  }, () => !exit);
  ptys.add(stopPty);
  await withCleanup(async () => {
    // The empty invocation exposes lifecycle actions in its menu. Supply no input.
    await use({ ...(promptRecovery ? {} : { pty }), get stdout() { return stdout; }, get exit() { return exit; } });
  }, stopPty);
}

function fixtureEnvironment(home, tmp, token) {
  return {
    __proto__: null,
    ...fixtureSystemEnvironment,
    HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PATH: fixtureSearchPath(),
    LANG: 'C.UTF-8', TZ: 'UTC', NODE_NO_WARNINGS: '1', TELEPTY_BIND: loopback, TELEPTY_HOST: loopback,
    TELEPTY_MACHINE_ID: 'compat-fixture', TELEPTY_NO_TAILNET_AUTO: '1', TELEPTY_AUTH_TOKEN: token,
    TELEPTY_CLIENT_RESTART: 'off', TELEPTY_SKIP_DAEMON_REPAIR: '1', TELEPTY_PORT: '0',
  };
}

function installWindowsCmuxStandIn(home, entries) {
  const directory = path.join(home, 'stand-in-bin');
  const source = path.join(directory, 'cmux.cs');
  const executable = path.join(directory, 'cmux.exe');
  const ps = path.join(directory, 'ps.exe');
  const log = path.join(directory, 'invocations.log');
  const table = JSON.stringify(entries);
  const selectors = Object.freeze({
    CMUX_WORKSPACE_ID: 'e44f3490-c8a1-4b40-8143-a74595a606cd',
    CMUX_SURFACE_ID: 'd23fb5de-40c0-49da-9a71-5fa9593bd385',
  });
  assert.equal(fs.realpathSync(home), home, 'Stand-in home was redirected');
  assert(path.dirname(directory) === home && !directory.includes(path.delimiter), 'Unsafe stand-in PATH directory');
  fs.mkdirSync(directory, { mode: 0o700 });
  const encode = value => JSON.stringify(Buffer.from(value).toString('base64'));
  const responses = Object.entries(entries).map(([argv, { stdout, stderr, rc }]) => {
    const words = JSON.parse(argv).map(encode).join(', ');
    return `if (Matches(args, new string[] { ${words} })) { Write(${encode(stdout)}, ${encode(stderr)}); return ${rc}; }`;
  }).join('\n');
  const program = String.raw`using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class TerminalWitness {
#pragma warning disable 649 // GetFileInformationByHandle populates this layout.
  [StructLayout(LayoutKind.Sequential)]
  private struct FileInfo {
    public uint Attributes, CreatedLow, CreatedHigh, AccessedLow, AccessedHigh,
      WrittenLow, WrittenHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
#pragma warning restore 649

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFile(string name, uint access, uint share,
    IntPtr security, uint creation, uint flags, IntPtr template);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);

  private static void Log(string[] args) {
    string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "invocations.log");
    const uint AppendAndReadAttributes = 0x84, ShareRead = 1, OpenExisting = 3, OpenReparsePoint = 0x200000;
    using (var handle = CreateFile(file, AppendAndReadAttributes, ShareRead, IntPtr.Zero,
      OpenExisting, OpenReparsePoint, IntPtr.Zero)) {
      FileInfo info;
      const uint DirectoryOrReparsePoint = 0x410;
      if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info) ||
        (info.Attributes & DirectoryOrReparsePoint) != 0 || info.Links != 1) throw new IOException("Unsafe witness log");
      string[] words = Array.ConvertAll(args, word => Convert.ToBase64String(Encoding.UTF8.GetBytes(word)));
      byte[] line = Encoding.ASCII.GetBytes(String.Join("\t", words) + "\n");
      using (var stream = new FileStream(handle, FileAccess.Write)) stream.Write(line, 0, line.Length);
    }
  }

  private static bool Matches(string[] actual, string[] expected) {
    if (actual.Length != expected.Length) return false;
    for (int i = 0; i < actual.Length; i++) {
      if (Convert.ToBase64String(Encoding.UTF8.GetBytes(actual[i])) != expected[i]) return false;
    }
    return true;
  }

  private static void Write(string stdout, string stderr) {
    byte[] output = Convert.FromBase64String(stdout), error = Convert.FromBase64String(stderr);
    Console.OpenStandardOutput().Write(output, 0, output.Length);
    Console.OpenStandardError().Write(error, 0, error.Length);
  }

  public static int Main(string[] args) {
    Log(args);
    if (Path.GetFileName(Assembly.GetExecutingAssembly().Location).Equals("ps.exe", StringComparison.OrdinalIgnoreCase)) {
      int pid;
      if (args.Length != 4 || args[0] != "-o" || args[1] != "tty=" || args[2] != "-p" ||
        !Int32.TryParse(args[3], out pid) || pid <= 0 || args[3] != pid.ToString()) return 125;
      Console.WriteLine("compat-tty");
      return 0;
    }
    ${responses}
    return 125;
  }
}
`;
  fs.writeFileSync(source, program, { mode: 0o600, flag: 'wx' });
  const bytes = compileWindowsTerminalWitness(source, executable);
  fs.writeFileSync(ps, bytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(log, '', { mode: 0o600, flag: 'wx' });
  const files = [[source, Buffer.from(program)], [executable, bytes], [ps, bytes], [log, null]].map(([file, contents]) => {
    const { dev, ino } = fs.lstatSync(file);
    return { file, contents, dev, ino };
  });
  const names = files.map(({ file }) => path.basename(file)).sort();
  const parentIdentity = fs.lstatSync(directory);
  function check() {
    assert.equal(fs.realpathSync(directory), directory, 'Stand-in directory was redirected');
    const parent = fs.lstatSync(directory);
    assert(parent.isDirectory() && parent.dev === parentIdentity.dev && parent.ino === parentIdentity.ino,
      'Stand-in directory changed');
    assertWindowsTerminalWitnessDirectory(directory);
    assert.deepEqual(fs.readdirSync(directory).sort(), names, 'Unexpected file in stand-in PATH directory');
    for (const { file, contents, dev, ino } of files) {
      const stat = fs.lstatSync(file);
      assert(stat.isFile() && stat.dev === dev && stat.ino === ino && stat.nlink === 1 && fs.realpathSync(file) === file,
        'Stand-in file changed: ' + path.basename(file));
      assertPrivateFixtureFile(file);
      if (contents) assert(fs.readFileSync(file).equals(contents), 'Stand-in bytes changed: ' + path.basename(file));
    }
  }
  return { directory, check, selectors, handle: Object.freeze({
    workspaceId: selectors.CMUX_WORKSPACE_ID,
    surfaceId: selectors.CMUX_SURFACE_ID,
    readCalls() {
      check();
      const lines = fs.readFileSync(log, 'ascii').split('\n');
      assert.equal(lines.pop(), '', 'Incomplete Windows terminal invocation');
      return lines.map(line => line.split('\t').map(word => {
        const bytes = Buffer.from(word, 'base64');
        assert.equal(bytes.toString('base64'), word, 'Invalid Windows terminal invocation encoding');
        return bytes.toString('utf8');
      }));
    },
    captureAnswers(capture, label) {
      capture(label, { bytes: Buffer.from(JSON.stringify({ cmux: JSON.parse(table), ps: { stdout: 'compat-tty\r\n' } }) + '\n'),
        transport: 'data' }, 'constructed');
    },
  }) };
}

function installCmuxStandIn(home, responses) {
  assert(Array.isArray(responses), 'cmux stand-in responses must be an array');
  const entries = Object.create(null);
  for (const response of responses) {
    assert(response && typeof response === 'object', 'Invalid cmux stand-in response');
    assert.deepEqual(Object.keys(response).sort(), ['argv', 'rc', 'stderr', 'stdout']);
    const { argv, rc, stderr, stdout } = response;
    assert(Array.isArray(argv) && [...argv].every(arg => typeof arg === 'string' && !arg.includes('\0')),
      'cmux stand-in argv must contain only strings without NUL');
    assert(Number.isInteger(rc) && rc >= 0 && rc <= 255, 'Invalid cmux stand-in exit status');
    assert(typeof stdout === 'string' && typeof stderr === 'string', 'cmux stand-in output must be text');
    const key = JSON.stringify([...argv]);
    assert(!Object.hasOwn(entries, key), 'Duplicate cmux stand-in argv');
    entries[key] = { rc, stderr, stdout };
  }
  if (windows) return installWindowsCmuxStandIn(home, entries);

  const directory = path.join(home, 'stand-in-bin');
  const log = path.join(directory, 'invocations.jsonl');
  const node = fs.realpathSync(process.execPath);
  assert(path.isAbsolute(node) && !/\s/.test(node), 'Unsafe stand-in interpreter path');
  const script = `#!${node}
const fs = require('node:fs');
const argv = JSON.stringify(process.argv.slice(2));
const { O_APPEND, O_WRONLY, O_RDONLY, O_NOFOLLOW } = fs.constants;
const log = fs.openSync(__dirname + '/invocations.jsonl', O_APPEND | O_WRONLY | O_NOFOLLOW);
try {
  const stat = fs.fstatSync(log);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe cmux invocation log');
  fs.appendFileSync(log, argv + '\\n');
} finally {
  fs.closeSync(log);
}
const table = JSON.parse(fs.readFileSync(__dirname + '/responses.json', { encoding: 'utf8', flag: O_RDONLY | O_NOFOLLOW }));
const answer = table[argv];
if (answer) {
  process.stdout.write(answer.stdout);
  process.stderr.write(answer.stderr);
}
process.exitCode = answer ? answer.rc : 125;
`;
  const table = JSON.stringify(entries);
  assert.equal(fs.realpathSync(home), home, 'Stand-in home was redirected');
  assert(path.dirname(directory) === home && !directory.includes(':'), 'Unsafe stand-in PATH directory');
  fs.mkdirSync(directory, { mode: 0o700 });
  const files = [
    { name: 'cmux', mode: 0o500, bytes: script },
    { name: 'responses.json', mode: 0o400, bytes: table },
    { name: 'invocations.jsonl', mode: 0o600, bytes: '' },
  ].map(file => {
    const target = path.join(directory, file.name);
    fs.writeFileSync(target, file.bytes, { flag: 'wx', mode: file.mode });
    const { dev, ino } = fs.lstatSync(target);
    return { ...file, target, dev, ino };
  });
  function check() {
    assert.equal(fs.realpathSync(directory), directory, 'Stand-in directory was redirected');
    const parent = fs.lstatSync(directory);
    assert(parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700,
      'Stand-in directory must be owner-only');
    assert.deepEqual(fs.readdirSync(directory).sort(), files.map(file => file.name).sort(),
      'Unexpected file in stand-in PATH directory');
    for (const file of files) {
      const stat = fs.lstatSync(file.target);
      assert(stat.isFile() && stat.dev === file.dev && stat.ino === file.ino && stat.nlink === 1 &&
        stat.uid === process.getuid() && (stat.mode & 0o7777) === file.mode && fs.realpathSync(file.target) === file.target,
      'Stand-in file changed: ' + file.name);
      if (file.target !== log) {
        assert(fs.readFileSync(file.target, 'utf8') === file.bytes, 'Stand-in bytes changed: ' + file.name);
      }
    }
  }
  const selectors = Object.freeze({
    CMUX_WORKSPACE_ID: 'e44f3490-c8a1-4b40-8143-a74595a606cd',
    CMUX_SURFACE_ID: 'd23fb5de-40c0-49da-9a71-5fa9593bd385',
  });
  return { directory, check, selectors, handle: Object.freeze({
    workspaceId: selectors.CMUX_WORKSPACE_ID,
    surfaceId: selectors.CMUX_SURFACE_ID,
    readCalls() {
      check();
      return fs.readFileSync(log, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line));
    },
    captureAnswers(capture, label) {
      capture(label, { bytes: Buffer.from(table + '\n'), transport: 'data' }, 'constructed');
    },
  }) };
}

export async function useResponder(suite, daemon, { onBoundRequest, onBus, onAttach } = {}) {
  requireAdmittedSuite(suite);
  const source = fixtureOwners.get(daemon);
  assert(source?.suite === suite && suite.fixtures.get(daemon.root) === daemon && daemon.identity,
    'Responder capabilities require a live fixture daemon in this suite');
  const verified = await source.verify();
  assert.equal(verified.version, version);
  assert(Array.isArray(verified.capabilities) && verified.capabilities.every(value => typeof value === 'string'));
  const capabilities = Object.freeze([...verified.capabilities]);

  const root = fs.mkdtempSync(path.join(suite.root, 'responder-'));
  suite.fixtures.set(root, null);
  const home = path.join(root, 'home');
  const state = path.join(home, '.telepty');
  const cwd = path.join(root, 'work');
  const tmp = path.join(root, 'tmp');
  const token = suite.registerSecret(randomBytes(32).toString('hex'));
  const env = fixtureEnvironment(home, tmp, token);
  const claimFile = path.join(state, 'daemon-state.json');
  const instance = randomBytes(18).toString('base64url');
  const boundRoute = '/api/sessions/fixture-bound-response/inject-bound-v1';
  const boundArgv = ['inject-bound-v1', '--from', 'orchestrator', '--expected-epoch', 'fixture-epoch',
    '--expected-owner-generation', 'fixture-owner', '--', 'fixture-bound-response', 'compat-bound-body'];
  const attachRoute = '/api/sessions/attach-carrier';
  const peerFile = path.join(state, 'peers.json');
  const ptys = new Set();
  const rawSockets = new Set();
  const children = [];
  const bind = new AbortController();
  let sentinel, tick, port, claim, endpointError;
  const server = createHttpServer(async (request, response) => {
    try {
      if (request.url?.startsWith('/api/daemon/')) throw new Error('CLI attempted a lifecycle action at the responder');
      assert.equal(request.headers['x-telepty-token'] === token, true, 'Responder HTTP credential mismatch');
      if (request.method === 'GET' && request.url === '/api/meta') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ version, capabilities, pid: sentinel.child.pid,
          instance_id: instance, host: loopback, port }));
        return;
      }
      if (onAttach && request.method === 'GET' && request.url === '/api/sessions') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify([{ id: 'attach-carrier', command: 'fixture', type: 'wrapped' }]));
        return;
      }
      assert(request.method === 'POST' && request.url === boundRoute && onBoundRequest, 'Unexpected responder HTTP request');
      await onBoundRequest(request, response);
    } catch (error) {
      endpointError ??= error;
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  const close = ownCaseResource(async () => {
    const errors = [];
    for (const socket of rawSockets) socket.destroy();
    try { await closeDirectory(server); } catch (error) { errors.push(error); }
    bind.abort();
    for (const stop of [...ptys]) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    for (const child of [...children].reverse()) {
      try { await child.stop(); } catch (error) { errors.push(error); }
    }
    if (!server.listening && ptys.size === 0 && children.every(child => child.closed)) {
      fs.rmSync(root, { recursive: true, force: true });
      suite.fixtures.delete(root);
    }
    if (errors.length) throw new AggregateError(errors, 'Could not close constructed responder');
  }, undefined, { closeBeforeChildren: windows });
  function checkSentinel() {
    const message = 'CLI attempted a lifecycle action: responder sentinel or state claim changed';
    assert(sentinel.child.exitCode === null && sentinel.child.signalCode === null && !sentinel.closed, message);
    try {
      if (windows) liveWindowsChildPid(sentinel);
      else assert.equal(startTick(sentinel.child.pid), tick, message);
      assert.equal(fs.realpathSync(claimFile), claimFile, message);
      assert.equal(fs.readFileSync(claimFile, 'utf8'), claim, message);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw new Error(message, { cause: error });
    }
  }
  function checkLaunch(args, picker = false) {
    requireAdmittedSuite(suite);
    assert(suite.fixtures.has(root), 'Responder has closed');
    if (args[0] === 'listen') {
      assert(onBus);
      assert.deepEqual(args, ['listen', '--json']);
    } else if (args[0] === 'attach') {
      assert(onAttach);
      if (picker) assert.deepEqual(args, ['attach']);
      else assert.deepEqual(args, ['attach', args[1] === 'attach-carrier@attachpeer' ? args[1] : 'attach-carrier']);
    } else {
      assert(onBoundRequest);
      assert.deepEqual(args, boundArgv);
    }
    for (const directory of [root, home, state, cwd, tmp]) assert.equal(fs.realpathSync(directory), directory);
    assert(root.startsWith(suite.root + path.sep) && home !== os.homedir(), 'Responder home containment');
    assert(env.TELEPTY_HOST === loopback && env.TELEPTY_PORT === String(port), 'Responder CLI endpoint changed');
    const address = server.address();
    assert(address?.address === loopback && address.port === port && port > 0 && port !== defaultPort &&
      ownsListener(process.pid, port), 'Responder listener is not owned by this runner');
    assert.equal(fs.realpathSync(suite.cli), suite.cli);
    checkSentinel();
    if (endpointError) throw endpointError;
    if (args[1] === 'attach-carrier@attachpeer') {
      const snapshot = JSON.stringify({ peers: { attachpeer: { transport: 'http', host: loopback, port, token, machineId: 'attachpeer' } } });
      fs.writeFileSync(peerFile, snapshot, { flag: 'wx', mode: 0o600 });
      assert.equal(fs.realpathSync(peerFile), peerFile);
      assert.equal(fs.readFileSync(peerFile, 'utf8') === snapshot, true);
    } else if (onAttach) assert(!fs.existsSync(peerFile), 'Unexpected responder peer configuration');
  }
  function start(args) {
    checkLaunch(args);
    const run = launch(process.execPath, [suite.cli, ...args], env, cwd);
    children.push(run);
    const done = run.done.then(result => {
      checkSentinel();
      if (endpointError) throw endpointError;
      if (result.error) throw result.error;
      assert(!run.overflow && run.signalErrors.length === 0, 'Responder CLI supervision failed');
      return { ...result, stdout: suite.scrubBytes(run.stdout), stderr: suite.scrubBytes(run.stderr) };
    });
    done.catch(() => {}); // A streaming caller can check output before awaiting the result.
    const handle = { done, get stdout() { return suite.scrubBytes(run.stdout); },
      get stderr() { return suite.scrubBytes(run.stderr); },
      async stop() { await run.stop(); return done; } };
    return { run, handle };
  }
  try {
    for (const directory of [home, state, cwd, tmp]) fs.mkdirSync(directory, { mode: 0o700 });
    const { WebSocketServer } = suite.dependency('ws');
    const webSockets = new WebSocketServer({ noServer: true, clientTracking: false });
    server.on('upgrade', (request, rawSocket, head) => {
      rawSockets.add(rawSocket);
      rawSocket.once('close', () => rawSockets.delete(rawSocket));
      rawSocket.on('error', error => { endpointError ??= error; });
      try {
        const url = new URL(request.url, 'http://' + loopback + ':' + port);
        const attach = onAttach && url.pathname === attachRoute;
        assert((attach || onBus && url.pathname === '/api/bus') && request.method === 'GET' &&
          url.origin === 'http://' + loopback + ':' + port && url.searchParams.get('token') === token, 'Unexpected responder upgrade');
        webSockets.handleUpgrade(request, rawSocket, head, socket => {
          socket.on('error', error => { endpointError ??= error; });
          Promise.resolve().then(() => attach ? onAttach(socket, request, token) : onBus(socket, rawSocket)).catch(error => {
            endpointError ??= error;
            rawSocket.destroy();
          });
        });
      } catch (error) {
        endpointError ??= error;
        rawSocket.destroy();
      }
    });
    server.listen({ host: loopback, port: 0, signal: bind.signal });
    await once(server, 'listening', { signal: requestSignal(2000) });
    const address = server.address();
    port = address.port;
    assert(address.address === loopback && port > 0 && port !== defaultPort && port !== verified.port &&
      ownsListener(process.pid, port), 'Unsafe responder listener');
    env.TELEPTY_PORT = String(port);
    Object.freeze(env);
    sentinel = launch(fixtureTool('/bin/cat'), [], env, cwd);
    children.push(sentinel);
    if (!windows) tick = startTick(sentinel.child.pid);
    claim = JSON.stringify({ host: loopback, port, version, pid: sentinel.child.pid, startedAt: new Date().toISOString() });
    fs.writeFileSync(claimFile, claim, { mode: 0o600, flag: 'wx' });
    return { close, async attachPicker(use) {
      checkLaunch(['attach'], true);
      await runCliPty(suite, ['attach'], cwd, env, async terminal => {
        let selected = false;
        await use({ get stdout() { return terminal.stdout; }, get exit() { return terminal.exit; }, selectFirst() {
          const prompt = windows ? '\nSelect a session number to attach:' : 'Select a session number to attach: ';
          const output = windows ? windowsPtyText(terminal.stdout) : terminal.stdout;
          assert(!selected && output.includes(prompt));
          selected = true;
          terminal.pty.write('1\r');
        } });
      }, ptys);
      checkSentinel();
      if (endpointError) throw endpointError;
    }, cliStart: args => start(args).handle, async cli(args) {
      const { run, handle } = start(args);
      if (!await waitForClose(run, 16000)) {
        await handle.stop();
        throw new Error('Constructed responder CLI timed out');
      }
      return handle.done;
    } };
  } catch (error) {
    try { await close(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Could not set up constructed responder');
    }
    throw error;
  }
}

const negativeBootScenario = Symbol('negative boot scenario');

const windowsBootVariables = Object.freeze({
  'windows-strict-authority': 'TELEPTY_PRINCIPAL_TRUST_FILE',
  'windows-supervision-authority': 'TELEPTY_SUPERVISION_TRUST_FILE',
  'windows-client-profiles': 'TELEPTY_CLIENT_PROFILES_FILE',
});

export function observeNegativeBoot(suite, scenario, options = {}) {
  if (['invalid-mode', 'missing-trust'].includes(scenario)) {
    assert.deepEqual(options, {}, 'Unexpected negative boot fixture options');
  } else {
    assert(windows && (Object.hasOwn(windowsBootVariables, scenario) || scenario === 'windows-legacy-host'),
      'Unknown negative boot scenario');
    const allowed = scenario === 'windows-strict-authority'
      ? (Object.hasOwn(options, 'prepare') ? ['prepare', 'preparePrincipal'] : ['preparePrincipal'])
      : scenario === 'windows-legacy-host' ? ['launcher'] : ['prepare'];
    assert.deepEqual(Object.keys(options).sort(), allowed, 'Unexpected Windows negative boot fixture options');
    if (scenario === 'windows-legacy-host') assert.equal(options.launcher, 'legacy-host');
  }
  return fixture(suite, { ...options, [negativeBootScenario]: scenario });
}

export async function assertWindowsBootRefusal(suite, capture, label, scenario, options) {
  const result = await observeNegativeBoot(suite, scenario, options);
  capture(label, result);
  assert.equal(result.rc, 1);
  assert.equal(result.signal, null);
  if (scenario === 'windows-legacy-host') {
    // Express app.listen calls its callback on error. daemon.js:2171–2176 prints the banner anyway.
    assert.equal(String(result.stdout).split(/\r?\n/).filter(line => line.includes('daemon listening on')).join('\n'),
      '🚀 aigentry-telepty daemon listening on http://127.1:' + result.requestedPort);
  } else {
    assert.equal(String(result.stdout), '');
  }
  const lines = String(result.stderr).split(/\r?\n/).map(line => line.trim());
  // Derived from the first Windows run and the tag source.
  const expected = scenario === 'windows-client-profiles'
    ? ['Error: the configured client profiles file is unavailable, unsafe or invalid (CLIENT_PROFILES_UNAVAILABLE: platform_unsupported)',
      "code: 'CLIENT_PROFILES_UNAVAILABLE',", "reason: 'platform_unsupported'"]
    : scenario === 'windows-legacy-host' ? ['Error: getaddrinfo ENOTFOUND 127.1', "code: 'ENOTFOUND',"]
    : ['Error: Principal trust is unavailable or unsafe', "code: 'PRINCIPAL_TRUST_UNAVAILABLE'"];
  assert.deepEqual(lines.filter(line => /^(?:Error:|code:|reason:)/.test(line)), expected,
    'Unexpected negative boot exception fields');
}

export async function fixture(suite, { offline = false, prepare, prepareClient, preparePrincipal,
  sharedToken, cliFileToken = false, replayCapacity, tempVariable,
  strictCli = false, strictDeliveryTimeoutMs, launcher, [negativeBootScenario]: negativeBoot, standIns } = {}) {
  requireAdmittedSuite(suite);
  assert(!strictCli || preparePrincipal, 'Strict CLI requires strict principal verification');
  if (standIns !== undefined) {
    assert(!native || process.platform === 'darwin' || windows, 'The cmux stand-in requires an admitted Linux, macOS or Windows fixture');
    assert(!offline && !negativeBoot, 'Stand-ins require a live daemon fixture');
    assert(standIns && typeof standIns === 'object' && !Array.isArray(standIns), 'Invalid stand-ins');
    assert.deepEqual(Reflect.ownKeys(standIns), ['cmux'], 'Only the cmux stand-in is admitted');
  }
  assert([undefined, 'legacy-host', 'host-precedence', 'legacy-port'].includes(launcher), 'Unknown daemon launcher variant');
  assert(!launcher || (!offline && !preparePrincipal), 'Launcher variants require a live legacy fixture');
  const configuredHost = launcher === 'legacy-host' ? '127.1' : loopback;
  assert(!(offline && preparePrincipal), 'Strict principal mode requires a live fixture');
  assert(replayCapacity === undefined || (preparePrincipal && Number.isSafeInteger(replayCapacity) &&
    replayCapacity >= 2 && replayCapacity <= 65536), 'Invalid strict fixture replay capacity');
  assert(strictDeliveryTimeoutMs === undefined || (strictCli && Number.isSafeInteger(strictDeliveryTimeoutMs) &&
    strictDeliveryTimeoutMs > 4000 && strictDeliveryTimeoutMs < 12000), 'Invalid strict fixture delivery timeout');
  assert([undefined, 'TMP', 'TEMP'].includes(tempVariable), 'Invalid fixture temp variable');
  const fixtureStartedAt = windows ? Date.now() : 0;
  const root = fs.mkdtempSync(path.join(suite.root, 'fixture-'));
  const home = path.join(root, 'home');
  const state = path.join(home, '.telepty');
  const cwd = path.join(root, 'work');
  const tmp = path.join(root, 'tmp');
  const discoveryBin = path.join(home, 'discovery-bin');
  const discoveryProvider = path.join(discoveryBin, windows ? 'tailscale.exe' : 'tailscale');
  const discoverySample = path.join(discoveryBin, 'sample.json');
  for (const directory of [home, state, cwd, tmp]) fs.mkdirSync(directory, { mode: 0o700 });
  const { registerSecret, registerFields, registerJson } = suite;
  const systemPath = fixtureSearchPath();
  const token = registerSecret(sharedToken ?? randomBytes(32).toString('hex'));
  const env = fixtureEnvironment(home, tmp, token);
  const allowedEnvironment = new Set([...Object.keys(env), ...fixtureOverrides]);
  const children = [];
  const brokers = [];
  let brokerRelay;
  async function openBrokerRelay(broker, hubPort) {
    requireAdmittedSuite(suite);
    assert(!windows && preparePrincipal && brokers.includes(broker) && !brokerRelay, 'Expected a strict fixture broker');
    assertBrokerListener(broker, hubPort);
    const pairs = new Set();
    const streamRequest = 'POST /v1/nodes/fixture-node/stream HTTP/1.1\r\n';
    const streamHeader = 'HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n';
    let streamCount = 0;
    let failure;
    const server = createTcpServer(client => {
      try {
        assert.equal(client.remoteAddress, loopback);
        assertBrokerListener(broker, hubPort);
        const upstream = connect({ host: loopback, port: hubPort, family: 4 });
        const pair = { client, upstream, stream: false };
        pairs.add(pair);
        const closePair = () => { client.destroy(); upstream.destroy(); };
        client.on('error', closePair);
        upstream.on('error', closePair);
        client.once('close', closePair);
        upstream.once('close', () => { closePair(); pairs.delete(pair); });
        // Observe the named request and its SSE response. Both directions are piped unchanged.
        let requestSuffix = '';
        let namedStream = false;
        client.on('data', chunk => {
          if (namedStream) return;
          const observed = requestSuffix + chunk.toString('latin1');
          namedStream = observed.includes(streamRequest);
          requestSuffix = observed.slice(1 - streamRequest.length);
        });
        let responseSuffix = '';
        upstream.on('data', chunk => {
          if (!namedStream || pair.stream) return;
          const observed = responseSuffix + chunk.toString('latin1');
          if (observed.includes(streamHeader)) {
            pair.stream = true;
            streamCount++;
          }
          responseSuffix = observed.slice(1 - streamHeader.length);
        });
        client.pipe(upstream).pipe(client);
      } catch (error) {
        failure ??= error;
        client.destroy();
      }
    });
    const bind = new AbortController();
    const close = ownCaseResource(async () => {
      const closed = server.listening ? once(server, 'close', { signal: AbortSignal.timeout(2000) }) : null;
      for (const { client, upstream } of pairs) { client.destroy(); upstream.destroy(); }
      bind.abort();
      if (closed) await closed;
    });
    try {
      server.listen({ host: loopback, port: 0, signal: bind.signal });
      await once(server, 'listening', { signal: requestSignal(2000) });
      const endpoint = server.address().port;
      const origin = `http://${loopback}:${endpoint}`;
      const check = () => {
        if (failure) throw failure;
        assertBrokerListener(broker, hubPort);
        assert(server.address()?.address === loopback && server.address().port === endpoint && endpoint > 0 &&
          endpoint !== defaultPort && endpoint !== hubPort && endpoint !== port && ownsListener(process.pid, endpoint),
        'Broker relay listener is not owned by this runner');
      };
      check();
      brokerRelay = { origin, check, close };
      return { origin, get streamCount() { if (failure) throw failure; return streamCount; }, drop() {
        check();
        const streams = [...pairs].filter(pair => pair.stream && !pair.client.destroyed && !pair.upstream.destroyed);
        assert.equal(streams.length, 1, 'precondition: exactly one live broker stream to reset');
        streams[0].client.resetAndDestroy();
        streams[0].upstream.resetAndDestroy();
      } };
    } catch (error) {
      await close();
      throw error;
    }
  }
  const peers = new Map();
  const aliases = new Set();
  let peerConfiguration;
  let directory;
  let discoveryScript;
  let discoveryBytes;
  let discoverySampleBytes;
  let cmuxStandIn;
  const sockets = [];
  const ptys = new Set();
  suite.fixtures.set(root, null);
  let run, port, tick, identity, principal, principalChallenge, trustFile;
  const close = ownCaseResource(async () => {
    const errors = [];
    for (const result of await Promise.allSettled([
      ...sockets.map(closeSocket), ...[...ptys].map(stopPty => stopPty()),
      ...(brokerRelay ? [brokerRelay.close()] : []),
    ])) {
      if (result.status === 'rejected') errors.push(result.reason);
    }
    for (const child of [...children].reverse()) {
      try { await child.stop(); } catch (error) { errors.push(error); }
    }
    if (directory) {
      try { await closeDirectory(directory.server); } catch (error) { errors.push(error); }
    }
    if (!ptys.size && children.every(child => child.closed)) {
      const removalStarted = performance.now();
      try {
        if (windows) await removeFixtureTree(root);
        else removeFixtureTree(root);
        suite.fixtures.delete(root);
      } catch (error) {
        if (windows && typeof error.path === 'string') {
          const leaf = path.relative(root, error.path).split(path.sep)[0];
          error.compatResource = { work: 'fixture-work', home: 'fixture-home', tmp: 'fixture-temp' }[leaf] ?? 'fixture-root';
          if (['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) {
            error.compatRemovalMs = Math.round(performance.now() - removalStarted);
            try {
              const { candidates, failure } = windowsRemovalCandidates(root, fixtureStartedAt);
              if (candidates) error.compatHolderCandidates = candidates;
              if (failure) error.compatHolderInspection = failure;
            } catch {
              error.compatHolderInspection = { step: 'candidate-recording', kind: 'unexpected-error' };
            }
          }
        }
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join(' | '));
  }, undefined, { closeBeforeChildren: windows });
  function checkHome() {
    assert.equal(fs.realpathSync(state), state, 'Fixture state was redirected');
    assert.equal(fs.realpathSync(cwd), cwd, 'Fixture cwd was redirected');
    assert.equal(fs.realpathSync(tmp), tmp, 'Fixture temp directory was redirected');
    assert.notEqual(home, os.homedir());
    assert.notEqual(state, path.join(os.homedir(), '.telepty'));
    assert(state.startsWith(suite.root + path.sep), 'Fixture state falls outside the suite directory');
    assert.equal(Object.getPrototypeOf(env), null, 'Fixture environment must have no inherited variables');
    for (const name of Object.keys(env)) {
      assert(allowedEnvironment.has(name), 'Unexpected fixture environment variable: ' + name);
    }
    assert.equal(env.PATH, systemPath, 'Fixture PATH was redirected');
    for (const [name, value] of Object.entries(fixtureSystemEnvironment)) assert.equal(env[name], value);
    assert.equal(env.TELEPTY_CLIENT_RESTART, 'off');
    assert.equal(env.TELEPTY_SKIP_DAEMON_REPAIR, '1');
    if (env.HOST !== undefined) assert.equal(env.HOST, '127.0.0.2');
    if (env.PORT !== undefined) assert.equal(env.PORT, '49151');
    for (const name of fixturePathVariables) {
      const file = env[name];
      if (!file) continue;
      assert(path.isAbsolute(file) && path.normalize(file) === file && file.startsWith(home + path.sep),
        name + ' must stay in fixture HOME');
      let current = home;
      for (const component of path.relative(home, file).split(path.sep)) {
        current = path.join(current, component);
        const entry = fs.lstatSync(current, { throwIfNoEntry: false });
        if (!entry) break;
        assert(!entry.isSymbolicLink(), name + ' was redirected');
        // A regular parent is intentional in the ledger persistence refusal.
        if (!entry.isDirectory()) break;
      }
    }
    if (env.TELEPTY_SESSION_ORIGIN) {
      assert([...suite.fixtures.values()].some(peer => peer?.identity && peer.port !== defaultPort &&
        env.TELEPTY_SESSION_ORIGIN === 'http://' + loopback + ':' + peer.port), 'Session origin must name a suite fixture');
    }
    assert.equal(env.HOME, home);
    assert.equal(env.USERPROFILE, home);
    assert.equal(env.TMPDIR, tempVariable === undefined ? tmp : undefined);
    assert.equal(env.TMP, tempVariable === 'TEMP' ? undefined : tmp);
    assert.equal(env.TEMP, tmp);
    for (const name of ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) assert.equal(env[name], home);
    assert.equal(env.TELEPTY_BIND, loopback);
    assert.equal(env.TELEPTY_HOST, loopback);
    assert.equal(env.TELEPTY_NO_TAILNET_AUTO, '1');
    assert.equal(env.TELEPTY_AUTH_TOKEN, token);
    assert.equal(env.TELEPTY_PRINCIPAL_REPLAY_CAPACITY, replayCapacity === undefined ? undefined : String(replayCapacity));
    if (trustFile) {
      assert(trustFile.startsWith(state + path.sep), 'Strict trust file must be in fixture state');
      assert.equal(fs.realpathSync(trustFile), trustFile);
      assert.equal(env.TELEPTY_PRINCIPAL_MODE, 'strict');
      assert.equal(env.TELEPTY_PRINCIPAL_TRUST_FILE, trustFile);
      assert.equal(env.TELEPTY_DELIVERY_TIMEOUT_MS,
        strictDeliveryTimeoutMs === undefined ? undefined : String(strictDeliveryTimeoutMs));
    }
  }
  function checkPort() {
    checkCaseActive();
    checkHome();
    assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== defaultPort, 'Unsafe fixture port');
  }
  function checkListener() {
    checkPort();
    assert(!run.overflow, 'Fixture daemon output exceeded 8 MiB');
    assert.equal(run.signalErrors.length, 0, 'Fixture daemon signal delivery failed');
    const pid = windows ? liveWindowsChildPid(run) : run.child.pid;
    if (!windows) assert.equal(startTick(pid), tick, 'Daemon PID start time changed');
    let observation;
    assert(ownsListener(pid, port, { singleIPv4: launcher === 'legacy-host', onMacObservation: value => { observation = value; } }),
      observation ? 'Fixture child does not own the listener | ' + JSON.stringify(observation)
        : 'Fixture child does not own the listener');
  }
  function diagnoseRequest(error, phase, tracked, observation) {
    noteRequestFailure(suite, error, phase, run?.child, run?.stderr ?? Buffer.alloc(0), tracked, observation);
  }
  async function request(route, { method = 'GET', body, headers = {}, auth = true } = {}, phase = 'http',
    observeIdentityFailure = false) {
    checkCaseActive();
    const done = beginCaseRequest();
    try {
      try { checkListener(); }
      catch (error) { diagnoseRequest(error, 'listener-check', done); throw error; }
      assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${route}`);
      const target = new URL('http://' + loopback + ':' + port + route);
      if (decodeURIComponent(target.pathname).toLowerCase().replace(/\/$/, '') === gracefulStopRoute) {
        assert(phase === gracefulStopRequest && route === gracefulStopRoute && method === 'POST' && auth,
          'Graceful stop requires the fixture-bound admission');
      }
      registerFields(headers);
      registerFields(body);
      for (const [name, value] of target.searchParams) registerFields({ [name]: value });
      let response, raw, signal;
      try {
        signal = requestSignal(12000);
        response = await fetch(target, {
          method, redirect: 'error', signal,
          headers: { ...(auth ? { 'x-telepty-token': token } : {}), ...headers,
            ...(windows && phase === 'http-identity' ? { connection: 'close' } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        raw = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        // The tag logs this marker after persistence and before sending its 201 response.
        const registration = phase === observedRegistration ? {
          operation: 'session-register',
          responseHeadersSeen: response !== undefined,
          registrationSuccessMarkerObserved: run.stdout.includes(`[REGISTER] Registered wrapped session ${body.session_id} (epoch: `),
        } : undefined;
        diagnoseRequest(error, registration ? 'http' : phase === gracefulStopRequest ? 'owned-graceful-stop' : phase,
          done, registration ?? (windows && phase === 'http-identity' && observeIdentityFailure && signal ? {
            operation: 'CT-I2-37-pre-cli-identity',
            responseHeadersSeen: response !== undefined,
          } : undefined));
        throw error;
      }
      registerFields(Object.fromEntries(response.headers));
      registerJson(raw);
      return { status: response.status, headers: response.headers, bytes: raw, json: () => JSON.parse(raw.toString('utf8')) };
    } finally {
      done?.();
    }
  }
  async function verify(observeIdentityFailure = false) {
    let options;
    if (principal) {
      if (!principalChallenge) {
        const challenge = await request('/api/auth/challenge', { auth: false });
        assert.equal(challenge.status, 200, 'Expected a strict principal challenge');
        const value = challenge.json().challenge;
        assert.match(value, /^[A-Za-z0-9_-]{43}$/);
        principal.observeChallenge(challenge);
        principalChallenge = value;
      }
      const proof = principal.signMeta(principalChallenge);
      assert.equal(typeof proof, 'string');
      options = { auth: false, headers: { 'x-telepty-principal': proof } };
    }
    const result = await request('/api/meta', options, 'http-identity', observeIdentityFailure);
    assert.equal(result.status, 200);
    const meta = result.json();
    assert.equal(meta.pid, run.child.pid);
    assert.equal(meta.port, port);
    assert.equal(meta.host, configuredHost);
    assert.equal(meta.version, version);
    assert.match(meta.instance_id, /^[A-Za-z0-9_-]{24}$/);
    if (identity) assert.equal(meta.instance_id, identity.instance_id, 'Daemon instance changed');
    return meta;
  }
  const peerFile = path.join(state, 'peers.json');
  function readPeerConfiguration() {
    const entry = fs.lstatSync(peerFile, { throwIfNoEntry: false });
    if (!entry) return undefined;
    assert(entry.isFile() && fs.realpathSync(peerFile) === peerFile, 'Fixture peer configuration was redirected');
    return fs.readFileSync(peerFile, 'utf8');
  }
  // These two fixed SSH fixtures reach a refusal before a network call (cli.js:4457–4497,
  // 4780–4791; cross-machine.js:41,159–166,375–392).
  function isSshRefusal(command, ref, config) {
    const name = command === 'enter' && ref === 'unused@licensepeer' ? 'licensepeer'
      : command === 'status-report' && ref === 'remote@statuspeer' ? 'statuspeer' : null;
    return name !== null && !peers.size &&
      config === JSON.stringify({ peers: { [name]: { transport: 'ssh', target: '-invalid' } } }) + '\n';
  }
  function isAdmittedTarget(command, target, config, peerChecks, claimedCrossHost) {
    const ref = target?.trim() ?? '';
    if (!ref.includes('@')) return true;
    const match = /^[^@]+@([^@]+)$/.exec(ref);
    if (!match) return false;
    const [, host] = match;
    if (command === 'reply' && ref === 'worker@reply-fixture.invalid') {
      // cli.js:4629–4638 refuses an unregistered claimed return before target resolution.
      return target === ref && claimedCrossHost && config === undefined;
    }
    if (['inject', 'read-screen'].includes(command) && ref === 'missing@fixture-invalid') {
      // cli.js:1380–1386 refuses the file-token control before discovery.
      return target === ref && cliFileToken && config === undefined;
    }
    if (isSshRefusal(command, ref, config)) return true;
    const namedPeer = peerConfiguration !== undefined && config === peerConfiguration && peers.has(host);
    if (command === 'multicast') return namedPeer && /^[\w-]+@[a-z]+$/.test(ref);
    if (['mailbox', 'interaction', 'bound', 'deliberate', 'new-id'].includes(command)) return false;
    if (host === loopback || host === `${loopback}:${port}`) return true;
    const directPeer = [...suite.fixtures.values()].find(peer =>
      peer?.identity && host === `${loopback}:${peer.port}`);
    if (directPeer) {
      peerChecks.set(directPeer, directPeer.port);
      return true;
    }
    // Diagnostics and readiness construct URLs directly from the host. Aliases are resolved
    // only by commands that go through resolveSessionTarget().
    return namedPeer && !['diagnose', 'readiness', 'wait-ready'].includes(command);
  }

  function admitPeerCommand(command, args, config, peerChecks, childEnv) {
    if (command === 'connect-http') {
      assert.equal(config, undefined);
      if (!args.length) return;
      const peer = [...suite.fixtures.values()].find(candidate =>
        candidate?.identity && candidate.root !== root && args[0] === loopback + ':' + candidate.port);
      assert(peer && peer.port !== defaultPort, 'Enrollment requires a different live loopback fixture');
      if (args.length !== 1) assert.deepEqual(args, [args[0], '--name', 'fixturepeer', '--token', peer.token]);
      peerChecks.set(peer, peer.port);
    } else if (command === 'discover') {
      assert.equal(config, undefined);
      assert.deepEqual(args, args[0] === '--refresh' ? ['--refresh', '--json'] : args.length ? ['--json'] : []);
      assert.equal(childEnv.PATH, discoveryBin);
      assert.equal(fs.realpathSync(discoveryBin), discoveryBin);
      assert.deepEqual(fs.readdirSync(discoveryBin).sort(), windows
        ? discoverySampleBytes === undefined ? ['tailscale.exe'] : ['sample.json', 'tailscale.exe']
        : ['tailscale']);
      assert(fs.lstatSync(discoveryProvider).isFile() && fs.realpathSync(discoveryProvider) === discoveryProvider,
        'Expected fixture Tailscale provider');
      if (windows) {
        for (const name of ['tailscale', 'tailscale.exe']) {
          assert(!fs.lstatSync(path.join(cwd, name), { throwIfNoEntry: false }), 'Unexpected fixture cwd executable');
        }
        assert(fs.readFileSync(discoveryProvider).equals(discoveryBytes), 'Fixture Tailscale executable changed');
        if (discoverySampleBytes !== undefined) {
          assert(fs.lstatSync(discoverySample).isFile() && fs.realpathSync(discoverySample) === discoverySample);
          assert.equal(fs.readFileSync(discoverySample, 'utf8'), discoverySampleBytes);
        }
      } else {
        assert.equal(fs.readFileSync(discoveryProvider, 'utf8'), discoveryScript, 'Fixture Tailscale provider changed');
      }
      fs.accessSync(discoveryProvider, fs.constants.X_OK);
    } else if (command === 'disconnect' || command === 'peers') {
      const name = isSavedSshRecord(config) ? 'sshfixture' : 'fixturepeer';
      if (command === 'disconnect' && !args.length) assert.equal(config, undefined);
      else {
        assert(config !== undefined && (name === 'sshfixture' || peers.size === 1 && peers.has(name)));
        if (name === 'fixturepeer') assert.deepEqual(JSON.parse(config).peers[name].forwarding, disconnectGrant);
        if (command === 'disconnect') assert.deepEqual(args, [args[0] === '--all' ? '--all' : name]);
        else if (args.length) assert.deepEqual(args, ['--remove', name]);
      }
    }
  }

  function isSavedSshRecord(config) {
    return peers.size === 0 && config === JSON.stringify({ peers: {
      sshfixture: { transport: 'ssh', target: '-invalid', lastConnected: '2020-01-01T00:00:00.000Z' },
    } }) + '\n';
  }

  function checkLegacyDirectory(command, args, config) {
    const file = path.join(state, 'broker.json');
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return false;
    assert(directory && directory.server.listening, 'Legacy directory requires a live fixture listener');
    assert(command === 'list' && (args.length === 0 || args.length === 1 && args[0] === '--json') ||
      command === 'session' && args.length === 3 && args[0] === 'info' &&
        ['w4-directory-only', 'w4-directory'].includes(args[1]) && args[2] === '--json');
    const { address, port: directoryPort } = directory.server.address();
    assert(address === loopback && directoryPort > 0 && directoryPort !== defaultPort && directoryPort !== port &&
      ownsListener(process.pid, directoryPort), 'Legacy directory listener must belong to this runner');
    assert.equal(directory.url, 'http://' + loopback + ':' + directoryPort);
    assert.equal(fs.readFileSync(checkedStateFile(state, file), 'utf8'), directory.config);
    assert(config === undefined || config === directory.peerSnapshot, 'Unexpected directory peer snapshot');
    return true;
  }

  async function registerDirectory(bearer, rows) {
    checkPort();
    assert(!offline && !directory, 'Expected one directory for a live fixture');
    assert.deepEqual(rows, [directoryRow], 'Unexpected legacy directory row');
    const sessions = Object.freeze([Object.freeze({ ...directoryRow })]);
    const body = JSON.stringify({ sessions });
    const credential = registerSecret(bearer);
    const requests = [];
    const server = createHttpServer((request, response) => {
      const authorized = request.headers.authorization === 'Bearer ' + credential;
      requests.push({ method: request.method, path: request.url, authorized });
      const lookup = request.method === 'GET' && request.url === '/broker/sessions';
      response.writeHead(lookup ? (authorized ? 200 : 401) : 404, { 'content-type': 'application/json' });
      response.end(lookup && authorized ? body : '{"error":"refused"}');
    });
    const bind = new AbortController();
    directory = { server };
    try {
      server.listen({ host: loopback, port: 0, signal: bind.signal });
      await once(server, 'listening', { signal: requestSignal(2000) });
      const { address, port: directoryPort } = server.address();
      assert(address === loopback && directoryPort !== defaultPort && directoryPort !== port &&
        ownsListener(process.pid, directoryPort), 'Unsafe legacy directory listener');
      const url = 'http://' + loopback + ':' + directoryPort;
      const config = JSON.stringify({ url, node: directoryName, jwt: credential, pin: null, accept_from: null });
      const peerSnapshot = JSON.stringify({ peers: {
        [directoryName]: { transport: 'broker', node: directoryName, machineId: directoryName, url },
      } });
      directory = { server, url, config, peerSnapshot };
      return { url, peerSnapshot, get requests() { return requests.map(request => ({ ...request })); } };
    } catch (error) {
      try { await closeDirectory(server); } finally { bind.abort(); }
      throw error;
    }
  }

  function configureDiscoveryProvider(sample) {
    checkPort();
    assert(['first', 'refreshed', 'failure'].includes(sample), 'Unexpected discovery sample');
    if (!discoveryScript && !discoveryBytes) fs.mkdirSync(discoveryBin, { mode: 0o700 });
    assert.equal(fs.realpathSync(discoveryBin), discoveryBin);
    if (discoveryScript) {
      assert(fs.lstatSync(discoveryProvider).isFile());
      assert.equal(fs.realpathSync(discoveryProvider), discoveryProvider);
    }
    const input = {
      BackendState: 'Running', Self: { ID: 'self' }, Peer: {
        up: { ID: 'up', Online: true, TailscaleIPs: ['100.64.0.2'],
          HostName: sample, DNSName: sample + '.fixture.invalid.' },
        down: { ID: 'down', Online: false, TailscaleIPs: ['100.64.0.3'] },
        outside: { ID: 'outside', Online: true, TailscaleIPs: ['192.0.2.1'] },
      },
    };
    if (windows) {
      if (!discoveryBytes) {
        buildDiscoveryFixture(discoveryProvider);
        discoveryBytes = fs.readFileSync(discoveryProvider);
      }
      if (discoverySampleBytes !== undefined) {
        assert.equal(fs.realpathSync(discoverySample), discoverySample);
        fs.unlinkSync(discoverySample);
      }
      discoverySampleBytes = sample === 'failure' ? undefined : JSON.stringify(input) + '\n';
      if (discoverySampleBytes !== undefined) {
        fs.writeFileSync(discoverySample, discoverySampleBytes, { flag: 'wx', mode: 0o600 });
      }
      return input;
    }
    const script = sample === 'failure' ? '#!/bin/sh\nexit 2\n'
      : '#!/bin/sh\n[ "$#" = 2 ] && [ "$1" = status ] && [ "$2" = --json ] || exit 2\n' +
        "printf '%s\\n' '" + JSON.stringify(input) + "'\n";
    fs.writeFileSync(discoveryProvider, script, { mode: 0o700, flag: discoveryScript ? 'w' : 'wx' });
    discoveryScript = script;
    return input;
  }

  function targetForInject(argv) {
    // Match the tag's removal order (cli.js:4179–4252). Its separate approval-file
    // parser isn't a fixture control, so it is excluded at this boundary.
    assert(!argv.includes('--approval-file'), 'Fixture inject does not use approval files');
    const args = argv.slice();
    function remove(flag, takesValue = () => false) {
      const i = args.indexOf(flag);
      if (i !== -1) args.splice(i, takesValue(args[i + 1]) ? 2 : 1);
    }
    remove('--');
    remove('--ref', file => {
      if (!file || file.startsWith('--')) return false;
      let isFile;
      try { isFile = fs.statSync(path.isAbsolute(file) ? file : `${cwd}/${file}`).isFile(); }
      catch { return false; }
      if (isFile) assert(!file.includes('@'), 'Fixture reference file cannot be a qualified target');
      return isFile;
    });
    for (const flag of ['--submit', '--submit-force', '--no-submit-force']) remove(flag);
    remove('--submit-retry', value => Number.isFinite(Number(value)));
    for (const flag of ['--from', '--reply-to']) {
      // The tag leaves either flag in argv when its value is missing.
      const i = args.indexOf(flag);
      if (i !== -1 && args[i + 1]) args.splice(i, 2);
    }
    remove('--reply-expected');
    return args[0];
  }
  // cli.js:5274–5283 reads the context file before discovery, including the ENOENT arm.
  function isFixtureContext(args) {
    const index = args.indexOf('--context');
    const file = args[index + 1];
    if (!file || !path.isAbsolute(file) || args.lastIndexOf('--context') !== index) return false;
    const parent = fs.realpathSync(path.dirname(file));
    if (parent !== home && !parent.startsWith(home + path.sep)) return false;
    if (fs.realpathSync(home) !== home) return false;
    const leaf = fs.lstatSync(path.join(parent, path.basename(file)), { throwIfNoEntry: false });
    return leaf === undefined || leaf.isFile();
  }

  async function checkCliTargets([command, ...args], childEnv) {
    const config = readPeerConfiguration();
    const peerChecks = new Map([...peers.values()].map(({ peer, port }) => [peer, port]));
    const flagValue = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
    function admit(target, mode = command, claimedCrossHost = false) {
      assert(isAdmittedTarget(mode, target, config, peerChecks, claimedCrossHost),
        `Unverified target for fixture command ${command}`);
    }
    let target = args[0];
    if (command === 'status-report') target = flagValue('--id') ?? env.TELEPTY_SESSION_ID;
    if (command === 'enter' || command === 'status-report') admit(target);
    const savedSsh = ['disconnect', 'peers'].includes(command) && isSavedSshRecord(config);
    const legacyDirectory = checkLegacyDirectory(command, args, config);
    assert(config === peerConfiguration || isSshRefusal(command, target, config) || savedSsh || legacyDirectory,
      'Fixture CLI peer configuration must come from usePeer');
    admitPeerCommand(command, args, config, peerChecks, childEnv);
    if (command === 'read-screen' && target === 'missing@fixture-invalid') assert.deepEqual(args, [target, '--json']);

    switch (command) {
      case 'attach': case 'delete': case 'read-screen': case 'send-key': case 'diagnose':
        admit(target);
        break;
      case 'readiness': case 'wait-ready':
        admit(args.find(value => value !== '--json'));
        break;
      case 'status':
        admit(target || env.TELEPTY_SESSION_ID);
        break;
      case 'rename':
        admit(target);
        admit(args[1], 'new-id');
        break;
      case 'kill': {
        const timeout = args.indexOf('--timeout');
        if (timeout !== -1) args.splice(timeout, 2);
        admit(args.find(value => value !== '--force'));
        break;
      }
      case 'inject':
        if (requestsApprovalFile(args)) admitApproval(command, args, state);
        else admit(targetForInject(args));
        break;
      case 'multicast': {
        const separator = args.indexOf('--');
        if (separator !== -1) args.splice(separator, 1);
        for (const ref of (args[0] ?? '').split(',')) admit(ref);
        break;
      }
      case 'reply': {
        if (!env.TELEPTY_SESSION_ID) break;
        const reply = await request('/api/sessions/' + encodeURIComponent(env.TELEPTY_SESSION_ID));
        if (reply.status === 200) {
          const row = reply.json();
          admit(row.lastInjectReplyTo, 'reply', row.lastInjectReturn?.claimed_cross_host === true);
        }
        break;
      }
      case 'deliberate':
        assert(!args.includes('--context') || isFixtureContext(args), 'Hosted deliberate context must stay in fixture HOME');
        for (const ref of (flagValue('--sessions') ?? '').split(',')) admit(ref);
        break;
      case 'clean':
        assert(config === undefined && !args.some(value => value.includes('@')), 'Hosted clean is local only');
        break;
      case 'session':
        if (target === 'info' || target === 'interaction') {
          const alias = /^twin@(.+)$/.exec(args[1] ?? '')?.[1];
          if (config === peerConfiguration && aliases.has(alias)) assert.deepEqual(args, ['info', 'twin@' + alias, '--json']);
          else admit(args[1], target === 'interaction' ? 'interaction' : command);
        }
        break;
      case 'mailbox':
        admit(target === 'ack' ? args[1] : target);
        break;
      case 'inject-bound-v1': case 'clear-strand-v1':
        admit(flagValue('--'), 'bound');
        break;
      case 'allow': case 'allow-create-v1': case 'enable': case 'wrap':
        admit(flagValue('--id'), 'new-id');
        break;
      case 'spawn': {
        const separator = args.indexOf('--');
        const id = args.indexOf('--id');
        if (id !== -1 && (separator === -1 || id < separator)) admit(args[id + 1], 'new-id');
        break;
      }
    }
    for (const [peer, configuredPort] of peerChecks) {
      const owner = fixtureOwners.get(peer);
      assert(owner?.suite === suite && suite.fixtures.get(peer.root) === peer, 'Fixture peer has already closed');
      const meta = await owner.verify();
      assert.equal(meta.host, loopback, 'Fixture peer hostname changed');
      assert.equal(meta.port, configuredPort, 'Fixture peer port differs from its configuration');
    }
    assert(readPeerConfiguration() === config, 'Fixture peer configuration changed before launch');
    if (legacyDirectory) checkLegacyDirectory(command, args, config);
  }

  async function prepareCli(args, executable, promptRecovery = false, handoff, observeIdentityFailure = false) {
    const [command] = args;
    assert(commands.has(command) || promptRecovery && args.length === 0, 'Command outside this work package');
    if (command === 'ledger') assert.equal(args[1], 'status', 'Hosted ledger commands only read status');
    assert.equal(fs.realpathSync(suite.cli), suite.cli);
    checkPort();
    assert(!preparePrincipal || (strictCli && !executable && !promptRecovery),
      'Strict fixtures require a named CLI admission');
    if (preparePrincipal) assert.equal(readPeerConfiguration(), undefined, 'Strict CLI fixture is local only');
    assert.equal(env.TELEPTY_PORT, String(port));
    if (offline) {
      // The two versioned verbs only probe or send to the assigned loopback port.
      assert(['boot-capabilities', '--version', '--help', 'allow-check', 'allow-create-v1', 'inject-bound-v1'].includes(args[0]),
        `Unexpected daemon-free CLI command: ${args[0]}`);
      assert(!fs.existsSync(path.join(state, 'daemon-state.json')), 'Unexpected daemon claim in the offline fixture');
    }
    const childEnv = { ...env };
    if (handoff) {
      assert(strictCli);
      for (const file of ['handoff-witness', 'handoff-witness.tmp', 'handoff-witness.input']) {
        checkedStateFile(home, path.join(home, file), { output: true });
      }
      childEnv.TELEPTY_PRINCIPAL_CLIENT_FILE = handoff.client;
      childEnv.TELEPTY_COOPERATIVE_HANDOFF = '1';
      if (handoff.credential) childEnv.TELEPTY_HANDOFF_CREDENTIAL_FILE = handoff.credential;
    }
    if (cliFileToken) delete childEnv.TELEPTY_AUTH_TOKEN;
    if (prepareClient) {
      const file = await prepareClient({ home, state, port, registerSecret });
      assert(typeof file === 'string' && file.startsWith(state + path.sep), 'Supervision client must be in fixture state');
      assert.equal(fs.realpathSync(file), file);
      childEnv.TELEPTY_SUPERVISION_CLIENT_FILE = file;
    }
    if (!offline) await verify(observeIdentityFailure);
    if (offline && ['allow-create-v1', 'inject-bound-v1'].includes(args[0])) {
      assert(portIsVacant(port), 'Unexpected listener on the offline fixture port');
    }
    if (executable) childEnv.PATH = path.dirname(executable) + path.delimiter + childEnv.PATH;
    if (command === 'discover') childEnv.PATH = discoveryBin;
    await checkCliTargets(args, childEnv);
    admitStrictCli(args, { state, localOrigin: 'http://' + loopback + ':' + port, env: childEnv, tempVariable,
      strict: Boolean(preparePrincipal), handoff: Boolean(handoff),
      registerFields, checkBroker(origin) {
        if (command === 'relay-node-v1' && brokerRelay?.origin === origin) {
          brokerRelay.check();
          return;
        }
        const broker = brokers.find(candidate => {
          if (candidate.closed) return false;
          const match = /^Broker v1 listening on http:\/\/127\.0\.0\.1:(\d+)$/m.exec(String(candidate.stdout));
          return match && origin === 'http://' + loopback + ':' + match[1];
        });
        assert(broker, 'Expected a broker origin owned by this fixture');
        assertBrokerListener(broker, Number(origin.slice(origin.lastIndexOf(':') + 1)));
      } });
    return childEnv;
  }
  async function startCli(args, executable, handoff, observeIdentityFailure = false) {
    const childEnv = await prepareCli(args, executable, false, handoff, observeIdentityFailure);
    if (cmuxStandIn && ['allow', 'allow-create-v1', 'enable', 'wrap'].includes(args[0])) {
      cmuxStandIn.check();
      Object.assign(childEnv, cmuxStandIn.selectors);
    }
    const child = executable ? (windows ? launch(process.execPath, [executable, ...args], childEnv, cwd)
      : launch(executable, args, childEnv, cwd))
      : launch(process.execPath, [suite.cli, ...args], childEnv, cwd);
    children.push(child);
    if (args[0] === 'broker-v1' && args.length === 3) {
      brokerRuns.set(child, { tick: windows ? undefined : startTick(child.child.pid), daemonPort: port });
      brokers.push(child);
    }
    return child;
  }
  const cliStart = args => startCli(args);
  const startStrictHandoff = (client, credential) => startCli(handoffArgv, undefined, { client, credential });
  function linkPackedBin() {
    checkHome();
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin, { mode: 0o700 });
    const executable = path.join(bin, 'telepty');
    fs.symlinkSync(suite.cli, executable);
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    assert.equal(fs.realpathSync(executable), suite.cli);
    fs.accessSync(executable, fs.constants.X_OK);
    return executable;
  }

  async function captureBridgeCommand(executable, verb, id,
    { mode = 'standard', command = ['--', fixtureTool('/bin/cat')], observe } = {}) {
    assert(!offline && ['allow', 'allow-create-v1'].includes(verb), 'Expected a live fixture bridge verb');
    assert.equal(executable, path.join(home, 'bin', 'telepty'));
    assert.equal(fs.realpathSync(executable), suite.cli);
    assert.equal(fs.realpathSync(path.join(home, 'bin', 'node')), fs.realpathSync(process.execPath));
    assert(['standard', 'auto-restart'].includes(mode));
    const restarting = mode === 'auto-restart';
    const admitted = restarting ? ['--auto-restart', '--', fixtureTool('/bin/sh'), '-c',
      'if ! test -f restarted; then touch restarted; exit 17; fi; printf "compat-child-restarted\\n"; exec /bin/cat'] : ['--', fixtureTool('/bin/cat')];
    assert.deepEqual(command, admitted);
    if (restarting) {
      assert.equal(verb, 'allow');
      assert.equal(id, 'restart-child');
      assert.equal(typeof observe, 'function');
    }
    const argv = [verb, '--id', id, ...admitted];
    const bridge = await startCli(argv, executable);
    async function snapshot(requireReady = true) {
      await until(async () => {
        if (bridge.child.exitCode !== null || bridge.child.signalCode !== null || !bridge.child.pid) {
          const ended = await bridge.done;
          throw ended.error ?? new Error('Named fixture bridge exited before registration');
        }
        const reply = await request('/api/sessions/' + id);
        if (reply.status === 404) return false;
        assert.equal(reply.status, 200);
        const row = reply.json();
        return row.ownerPid === bridge.child.pid && (!requireReady || row.ready && row.transport?.bootstrap?.ready);
      }, 'named bridge ' + id + ' to own its registered session');
      const pid = bridge.child.pid;
      return { bytes: bridgeCommand(pid), argv, pid };
    }
    try {
      const firstOwnership = await snapshot(!restarting);
      if (!restarting) {
        if (observe) await observe(firstOwnership);
        return firstOwnership;
      }
      await until(() => {
        assert.equal(bridge.child.exitCode, null, 'Restart bridge exited');
        assert.equal(bridge.child.signalCode, null, 'Restart bridge was signalled');
        return bridge.stdout.includes(`Session '${id}' restarted (attempt 1).`);
      }, 'bridge restart diagnostic');
      const listing = await request('/api/sessions');
      assert.equal(listing.status, 200);
      const rows = listing.json().filter(row => row.id === id);
      assert.equal(rows.length, 1, 'Expected one restart bridge in the public listing');
      assert.equal(rows[0].type, 'wrapped');
      assert(rows[0].ownerPid === bridge.child.pid, 'Listed owner must be the original bridge');
      await observe(firstOwnership, listing);
      return { firstOwnership, afterRestart: await snapshot() };
    } finally {
      await bridge.stop();
      children.splice(children.indexOf(bridge), 1);
    }
  }
  async function cli(args, { observeIdentityFailure = false } = {}) {
    const child = await startCli(args, undefined, undefined, observeIdentityFailure);
    child.child.stdin.end();
    const status = await waitForClose(child, 25000);
    if (!status) {
      await child.stop();
      throw new Error(`Timed out waiting for CLI command ${args[0]}`);
    }
    if (status.error) throw status.error;
    return { ...status, stdout: child.stdout, stderr: child.stderr };
  }
  async function websocket(route, headers = {}, carrier = 'header') {
    await verify();
    checkCaseActive();
    assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${route}`);
    const WebSocket = suite.dependency('ws');
    const url = new URL('ws://' + loopback + ':' + port + route);
    assert(['header', 'query'].includes(carrier));
    if (carrier === 'query') url.searchParams.set('token', token);
    registerFields(headers);
    for (const [name, value] of url.searchParams) registerFields({ [name]: value });
    const socket = new WebSocket(url, {
      headers: carrier === 'query' ? headers : { 'x-telepty-token': token, ...headers },
      handshakeTimeout: 5000, followRedirects: false,
    });
    sockets.push(socket);
    const frames = [];
    const wire = [];
    const messages = [];
    socket.on('message', (data, binary) => {
      const bytes = Buffer.from(data);
      registerJson(bytes);
      wire.push(bytes);
      messages.push({ bytes, binary });
      // Some bus producers send text that is not a JSON document.
      let frame = data;
      if (!binary) {
        try { frame = JSON.parse(data.toString()); } catch { frame = data.toString(); }
      }
      frames.push(frame);
    });
    socket.on('error', () => {}); // Upgrade failures reject the pending open below.
    const done = beginCaseRequest();
    try {
      await once(socket, 'open', { signal: requestSignal(6000) });
    } catch (error) {
      diagnoseRequest(error, 'websocket-upgrade', done);
      throw error;
    } finally {
      done?.();
    }
    return { socket, frames, wire, messages };
  }
  async function withBus(carrier, action) {
    const { socket, messages } = await websocket('/api/bus', {}, carrier);
    try { await action(messages); } finally { await closeSocket(socket); }
  }
  function assertVacantPort(candidate) {
    assert(Number.isInteger(candidate) && candidate > 0 && candidate <= 65535 && candidate !== defaultPort,
      'Unsafe reserved fixture port');
    assert(portIsVacant(candidate),
      'Reserved fixture port was taken after the reservation was released');
  }
  async function reservePort() {
    const reservation = createHttpServer();
    const bind = new AbortController();
    try {
      reservation.listen({ host: loopback, port: 0, signal: bind.signal });
      await once(reservation, 'listening', { signal: requestSignal(2000) });
      const { address, port: candidate } = reservation.address();
      assert(address === loopback && candidate !== defaultPort && ownsListener(process.pid, candidate),
        'Unsafe fixture port reservation');
      await closeDirectory(reservation);
      assertVacantPort(candidate);
      return candidate;
    } finally {
      bind.abort();
    }
  }
  try {
    if (cliFileToken) fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ authToken: token }), { mode: 0o600 });
    if (prepare) prepare({ env, home, state, registerSecret });
    if (tempVariable) delete env.TMPDIR;
    if (tempVariable === 'TEMP') delete env.TMP;
    if (negativeBoot === 'invalid-mode' || negativeBoot === 'missing-trust') {
      env.TELEPTY_PRINCIPAL_MODE = negativeBoot === 'invalid-mode' ? 'compat-invalid-mode' : 'strict';
      if (negativeBoot === 'missing-trust') {
        const missing = path.join(state, 'missing-principal-trust.json');
        assert.equal(fs.realpathSync(path.dirname(missing)), state);
        assert(!fs.lstatSync(missing, { throwIfNoEntry: false }), 'Negative boot trust file must be absent');
        env.TELEPTY_PRINCIPAL_TRUST_FILE = missing;
      }
    }
    if (preparePrincipal) {
      principal = preparePrincipal({ state });
      trustFile = principal.trustFile;
      assert.equal(typeof trustFile, 'string');
      assert.equal(typeof principal.signMeta, 'function');
      assert.equal(typeof principal.observeChallenge, 'function');
      env.TELEPTY_PRINCIPAL_MODE = 'strict';
      env.TELEPTY_PRINCIPAL_TRUST_FILE = trustFile;
      if (replayCapacity !== undefined) env.TELEPTY_PRINCIPAL_REPLAY_CAPACITY = String(replayCapacity);
      if (strictDeliveryTimeoutMs !== undefined) env.TELEPTY_DELIVERY_TIMEOUT_MS = String(strictDeliveryTimeoutMs);
      assert.deepEqual(Object.keys(env).filter(name => /^(TELEPTY|AIGENTRY)_/.test(name)).sort(), [
        'TELEPTY_AUTH_TOKEN', 'TELEPTY_BIND', 'TELEPTY_CLIENT_RESTART',
        ...(strictDeliveryTimeoutMs === undefined ? [] : ['TELEPTY_DELIVERY_TIMEOUT_MS']),
        'TELEPTY_HOST', 'TELEPTY_MACHINE_ID',
        'TELEPTY_NO_TAILNET_AUTO', 'TELEPTY_PORT', 'TELEPTY_PRINCIPAL_MODE',
        ...(replayCapacity === undefined ? [] : ['TELEPTY_PRINCIPAL_REPLAY_CAPACITY']), 'TELEPTY_PRINCIPAL_TRUST_FILE',
        'TELEPTY_SKIP_DAEMON_REPAIR',
      ]);
    }
    registerFields(env);
    checkHome();
    if (negativeBoot && Object.hasOwn(windowsBootVariables, negativeBoot)) {
      const authority = env[windowsBootVariables[negativeBoot]];
      assert(typeof authority === 'string' && authority.startsWith(state + path.sep),
        'Negative boot requires a fixture authority file');
      assert.equal(fs.realpathSync(authority), authority);
      assert(fs.lstatSync(authority).isFile(), 'Expected a regular fixture authority file');
    }
    assert.equal(env.TELEPTY_PORT, '0');
    if (offline) {
      port = await reservePort();
      checkPort();
    } else {
      if (standIns) cmuxStandIn = installCmuxStandIn(home, standIns.cmux);
      const requestedPort = launcher === 'legacy-port' || negativeBoot ? await reservePort() : 0;
      const daemonEnv = { __proto__: null, ...env, TELEPTY_PORT: String(requestedPort) };
      if (launcher === 'legacy-host' || launcher === 'host-precedence') {
        daemonEnv.HOST = '127.1';
      }
      if (launcher === 'legacy-host') delete daemonEnv.TELEPTY_BIND;
      if (launcher === 'legacy-port') {
        delete daemonEnv.TELEPTY_PORT;
        daemonEnv.PORT = String(requestedPort);
      }
      checkHome();
      if (launcher === 'legacy-host') {
        assert.equal(daemonEnv.TELEPTY_BIND, undefined, 'Unexpected explicit daemon bind');
        assert.equal(daemonEnv.HOST, '127.1', 'Unsafe legacy daemon bind');
      } else {
        assert.equal(daemonEnv.TELEPTY_BIND, loopback, 'Unsafe daemon bind');
      }
      assert.equal(daemonEnv.TELEPTY_PORT || daemonEnv.PORT, String(requestedPort), 'Unsafe daemon port');
      if (requestedPort) assertVacantPort(requestedPort);
      assert.equal(fs.realpathSync(suite.daemon), suite.daemon);
      if (cmuxStandIn) {
        cmuxStandIn.check();
        daemonEnv.PATH = [cmuxStandIn.directory, systemPath].join(path.delimiter);
        daemonEnv.CMUX_WORKSPACE_ID = cmuxStandIn.selectors.CMUX_WORKSPACE_ID;
      }
      run = launch(process.execPath, [suite.daemon], daemonEnv, cwd);
      children.push(run);
      if (negativeBoot) {
        await until(() => {
          assertVacantPort(requestedPort);
          return run.closed;
        }, 'negative boot child to exit');
        const result = await run.done;
        assert(!result.error, 'Negative boot child failed to spawn');
        assert(!run.overflow, 'Negative boot daemon output exceeded 8 MiB');
        assert.equal(run.signalErrors.length, 0, 'Negative boot daemon signal delivery failed');
        if (negativeBoot !== 'windows-legacy-host') {
          assert(!run.stdout.includes('daemon listening on'), 'Negative boot daemon announced a listener');
        }
        assert(!fs.existsSync(path.join(state, 'daemon-state.json')), 'Negative boot daemon published a state claim');
        await close();
        return { ...result, requestedPort, stdout: suite.scrubBytes(run.stdout), stderr: suite.scrubBytes(run.stderr) };
      }
      port = await until(() => {
        assert(!run.overflow, 'Fixture daemon output exceeded 8 MiB');
        if (run.closed) {
          if (requestedPort !== 0 && (
            run.stderr.includes(`[DAEMON] Port ${requestedPort} is already in use by another process.`) ||
            run.stdout.includes(`[DAEMON] telepty daemon already running on port ${requestedPort} (v`) ||
            /\bEADDRINUSE\b/.test(String(run.stderr))
          )) throw new Error('Fixture daemon could not bind: the reserved port was taken after release');
          throw new Error('Fixture daemon exited: ' + suite.scrubText(String(run.stderr)));
        }
        if (run.child.exitCode !== null || run.child.signalCode !== null) return false;
        const match = /^🚀 aigentry-telepty daemon listening on http:\/\/(127\.0\.0\.1|127\.1):(\d+)$/m.exec(String(run.stdout));
        if (!match) return false;
        assert.equal(match[1], configuredHost, 'Unexpected advertised daemon host');
        const announcedPort = Number(match[2]);
        if (requestedPort && announcedPort === requestedPort) {
          // A failed bind can run the listen callback before the error handler exits.
          try {
            if (!ownsListener(run.child.pid, requestedPort)) return false;
          } catch (error) {
            if (error.code === 'ENOENT') return false;
            throw error;
          }
        }
        return announcedPort;
      }, 'daemon to announce its assigned port');
      checkPort();
      if (requestedPort) assert.equal(port, requestedPort, 'Daemon did not use the reserved port');
      const claim = JSON.parse(fs.readFileSync(path.join(state, 'daemon-state.json'), 'utf8'));
      assert.equal(claim.pid, run.child.pid);
      assert.equal(claim.host, configuredHost);
      assert.equal(claim.port, requestedPort);
      assert.equal(claim.version, version);
      if (!windows) tick = startTick(claim.pid);
      identity = await verify();
      if (env.TELEPTY_SUPERVISION_TRUST_FILE) {
        const challenge = await request('/api/auth/challenge', { auth: false });
        assert.equal(challenge.status, 200, 'Expected the fixture supervision challenge');
        assert.equal(typeof challenge.json().challenge, 'string');
      }
    }
    env.TELEPTY_PORT = String(port);
    function usePeer(name, peer, credential = peer.token, w4Options) {
      assert.match(name, /^[a-z]+$/);
      assert(fixtureOwners.get(peer)?.suite === suite && suite.fixtures.has(peer.root) && peer.identity &&
        peer.root !== root && peer.root.startsWith(suite.root + path.sep), 'Peer must be another live fixture in this suite');
      assert.notEqual(peer.port, defaultPort);
      registerSecret(credential);
      const records = w4Options?.append ? JSON.parse(peerConfiguration).peers : {};
      if (!w4Options?.append) { peers.clear(); aliases.clear(); }
      const record = {
        transport: 'http', host: loopback, port: peer.port, token: credential, machineId: name,
      };
      if (w4Options) {
        assert(['fixturepeer', 'fixtureother'].includes(name));
        if (w4Options.append) assert(name === 'fixtureother' && peers.size === 1 && peers.has('fixturepeer'));
        if (w4Options.forwarding) {
          assert.deepEqual(w4Options.forwarding, disconnectGrant);
          record.forwarding = w4Options.forwarding;
        }
        for (const [key, allowed] of Object.entries({
          dnsName: ['w4-dns.fixture.invalid', 'w4-shared.fixture.invalid'],
          magicDnsName: ['w4-magic.fixture.invalid'],
        })) {
          if (!w4Options[key]) continue;
          assert(allowed.includes(w4Options[key]));
          record[key] = w4Options[key];
          aliases.add(w4Options[key]);
        }
      }
      peers.set(name, { peer, port: peer.port });
      records[name] = record;
      peerConfiguration = JSON.stringify({ peers: records });
      fs.writeFileSync(path.join(state, 'peers.json'), peerConfiguration, { mode: 0o600 });
    }
    async function stopDaemon() {
      checkListener();
      await run.stop();
    }
    async function stopDaemonGracefully() {
      requireAdmittedSuite(suite);
      assert(windows && !offline && !preparePrincipal && suite.fixtures.get(root) === handle && identity,
        'Graceful stop requires this live Windows legacy fixture');
      const meta = await verify();
      const pid = liveWindowsChildPid(run);
      assert.equal(meta.pid, pid);
      assert.equal(meta.instance_id, identity.instance_id);
      const body = { pid, instance_id: identity.instance_id };
      const reply = await request(gracefulStopRoute, { method: 'POST', body, headers: { connection: 'close' } }, gracefulStopRequest);
      assert.equal(reply.status, 202);
      assert.deepEqual(reply.json(), { success: true, accepted: true, ...body, already_stopping: false });
      assert.deepEqual(await waitForClose(run, 12000), { rc: 0, signal: null }, 'Graceful daemon stop did not exit cleanly');
      assertVacantPort(port);
      assert(!fs.existsSync(path.join(state, 'daemon-state.json')), 'Graceful stop retained the fixture state claim');
    }
    const handle = { root, home, state, cwd, port, token, identity, verify, request, websocket, withBus, cli, cliStart, registerSecret,
      startStrictHandoff, diagnoseRequest,
      linkPackedBin, captureBridgeCommand, usePeer, close, stopDaemon, stopDaemonGracefully,
      registerDirectory, configureDiscoveryProvider,
      ...(cmuxStandIn ? { standIns: Object.freeze({ cmux: cmuxStandIn.handle }) } : {}),
      ...(preparePrincipal && !windows ? { openBrokerRelay } : {}),
      get stdout() { return run?.stdout ?? Buffer.alloc(0); },
      get stderr() { return suite.scrubBytes(run?.stderr ?? Buffer.alloc(0)); } };
    fixtureOwners.set(handle, { suite, prepareCli, verify, ptys });
    suite.fixtures.set(root, handle);
    return handle;
  } catch (error) {
    if (run && !identity && !negativeBoot) diagnoseRequest(error, 'daemon-startup');
    try { await close(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `${error.message} | cleanup failed: ${cleanupError.message}`);
    }
    throw error;
  }
}
