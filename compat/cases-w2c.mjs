import strictAssert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertStampInWindow, checkCaseActive, ownCaseResource } from './case-scope.mjs';
import { fixture, observeReadyBridge, sha256, until, useResponder, usingCliPty } from './isolation.mjs';
import { fixtureTool, windows, windowsPtyText, windowsPtyTitles } from './platform.mjs';

const pathFor = (sid, suffix = '') => `/api/sessions/${sid}${suffix}`;
// Derived from the first Windows run and cli.js:4015–4018.
const windowsReadinessWarning = '[allow] transport readiness not announced: pid=unavailable socket=open binding=ok handoff=none\n';
const jsonLine = value => `${JSON.stringify(value)}\n`;
const pretty = value => `${JSON.stringify(value, null, 2)}\n`;
const text = bytes => bytes.toString('utf8');
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// The runner publishes error.message separately from wire evidence. Report the check and its
// caller without Node's operand diff, which can contain fixture PIDs, ports, timestamps or IDs.
function assertionFailure(label, boundary) {
  const error = new Error();
  Error.captureStackTrace(error, boundary);
  const frames = error.stack.split('\n').slice(1);
  const locations = frames.flatMap(frame => {
    const site = frame.match(/cases-w2c\.mjs:\d+/)?.[0];
    return site ? [{ site, helper: /\bat (?:async )?(?:command|body|parseJson|register|enqueue|missingSession|captureRunning|wrapped)\b/.test(frame) }] : [];
  });
  const check = locations[0]?.site;
  const caller = locations.find(location => !location.helper)?.site;
  error.message = `${label} failed${check ? ` at ${check}` : ''}${caller && caller !== check ? ` (called from ${caller})` : ''}`;
  error.stack = [`Error: ${error.message}`, ...frames].join('\n');
  return error;
}

const assert = Object.assign(function checkPredicate(condition, label = 'Fixture predicate') {
  if (!condition) throw assertionFailure(label, checkPredicate);
}, Object.fromEntries(['equal', 'deepEqual', 'match'].map(method => [method, function checkComparison(actual, expected, label) {
  try { strictAssert[method](actual, expected); } catch { throw assertionFailure(label || `${method} assertion`, checkComparison); }
}])));

function parseJson(value, label = 'Fixture JSON') {
  try { return JSON.parse(value); } catch { throw assertionFailure(label, parseJson); }
}

async function using(suite, run, options = {}) {
  const daemon = await fixture(suite, options);
  try {
    await run(daemon);
    assert.equal((await daemon.verify()).instance_id, daemon.identity.instance_id, 'Fixture daemon identity after case');
  } finally { await daemon.close(); }
}

async function command(daemon, capture, label, args, rc = 0, stderr = '') {
  const result = await daemon.cli(args);
  capture(label, result);
  assert.equal(result.rc, rc, `${label} exit status`);
  assert.equal(result.signal, null, `${label} signal`);
  assert.equal(text(result.stderr), stderr, `${label} stderr`);
  return text(result.stdout);
}

function body(result, status = 200, label = 'Fixture HTTP response') {
  assert.equal(result.status, status, `${label} status ${status}`);
  return parseJson(text(result.bytes), `${label} JSON`);
}

async function register(daemon, sid, options = {}) {
  const registration = body(await daemon.request('/api/sessions/register', { method: 'POST', body: {
    session_id: sid, command: 'fixture', cwd: daemon.cwd, ...options,
  } }), 201);
  for (const value of [registration.session_token, registration.session_nonce]) {
    if (typeof value === 'string') daemon.registerSecret(value);
  }
  return registration;
}

async function enqueue(daemon, sid, prompt, fields = {}, headers = {}) {
  if (fields.from) await waitForLedger(daemon);
  const result = body(await daemon.request(pathFor(sid, '/inject'), {
    method: 'POST', body: { prompt, ...fields }, headers,
  }));
  assert.equal(result.success, true, 'Fixture message accepted');
  assert.equal(typeof result.msg_id, 'string', 'Fixture mailbox message ID');
  return result;
}

async function waitForLedger(daemon) {
  return until(async () => {
    const status = body(await daemon.request('/api/ledger/status'), 200, 'Fixture ledger');
    return status.healthy === true && status.client?.store === 'available';
  }, 'fixture ledger healthy and available');
}

function captureRunning(capture, label, run) {
  assert.equal(run.child.exitCode, null, `${label} exited before capture`);
  assert.equal(run.child.signalCode, null, `${label} signalled before capture`);
  capture(label, { stdout: run.stdout, stderr: run.stderr, rc: null, signal: null, running: true });
}

async function closed(run, label) {
  let result;
  run.done.then(value => { result = value; });
  return until(() => result, label);
}

async function wrapped(daemon, capture, label, verb, sid, childArgs = [fixtureTool('/bin/cat')]) {
  const run = await daemon.cliStart([verb, '--id', sid, '--', ...childArgs]);
  await until(async () => {
    assert.equal(run.child.exitCode, null, `${verb} wrapper exited`);
    const result = await daemon.request(pathFor(sid));
    if (result.status === 404) return false;
    const row = body(result);
    return row.healthStatus === 'CONNECTED' && row.transport?.bootstrap?.ready && row.ready;
  }, `${sid} owner readiness`);
  captureRunning(capture, label, run);
  assert(text(run.stdout).includes(`\x1b]0;⚡ telepty :: ${sid}\x07`), `${verb} owner title`);
  return run;
}

async function mailbox(daemon, sid) {
  return body(await daemon.request(pathFor(sid, '/mailbox'))).pending;
}

async function missingSession(daemon, capture, label, sid) {
  const response = await daemon.request(pathFor(sid));
  capture(label, response);
  assert.deepEqual(body(response, 404), { error: 'Session not found' });
}

async function usingSignalChild(suite, run, { ignoreTerm = false, stopBeforeDaemon = false } = {}) {
  let cleanup;
  try {
    await using(suite, async daemon => {
      const script = (ignoreTerm ? 'process.on("SIGTERM", () => {}); ' : '')
        + 'setInterval(() => {}, 1000); process.send("ready");';
      checkCaseActive();
      const child = spawn(process.execPath, ['-e', script], {
        cwd: daemon.cwd, env: { HOME: daemon.home, USERPROFILE: daemon.home },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      const running = () => Boolean(child.pid && child.exitCode === null && child.signalCode === null);
      cleanup = ownCaseResource(async () => {
        if (!running()) return;
        child.kill('SIGKILL');
        await until(() => !running(), 'owned signal child cleanup');
      }, running);
      let ready = false;
      let error;
      child.once('message', message => { ready = message === 'ready'; });
      child.once('error', failure => { error = failure; });
      await until(() => { if (error) throw error; return ready; }, 'owned signal child to announce readiness');
      const pid = child.pid;
      assert(Number.isSafeInteger(pid) && pid > 1 && pid !== daemon.identity.pid, 'Owned signal target is a fixture child');
      const alive = () => {
        assert.deepEqual([child.exitCode, child.signalCode], [null, null], 'Owned signal child is still running');
        assert.equal(child.kill(0), true, 'Owned child handle is live');
      };
      const exited = async (signal, observe) => {
        await until(() => child.exitCode !== null || child.signalCode !== null, 'owned signal child exit');
        if (windows) observe?.({ exitCode: child.exitCode, signal: child.signalCode, expectedSignal: signal });
        assert.deepEqual([child.exitCode, child.signalCode], windows ? [1, null] : [null, signal], 'Owned child exit status');
      };
      try {
        await run(daemon, { pid, alive, exited });
      } finally {
        if (windows && stopBeforeDaemon) await cleanup();
      }
    });
  } finally {
    // using() closes and reaps the daemon before fallback cleanup of the signal target.
    await cleanup?.();
  }
}


const clearUsage = 'Usage: telepty clear-strand-v1 --from FROM --expected-epoch E --expected-owner-generation G'
  + ' --stranded-inject-id (UUID|none) --basis (composer_emptied_by_operator|child_replaced_observed) -- EXACT_SID\n';
const clearFlags = ['--from', 'operator', '--expected-epoch', 'epoch', '--expected-owner-generation', 'generation',
  '--stranded-inject-id', 'none', '--basis', 'composer_emptied_by_operator'];
const localClear = reason => jsonLine({ transport: 'refused_locally', reason, http_status: null, result: null });
const refusedInteraction = reason => ({ schema_version: 1, stage: 'refused', reason, terminal: true, bytes_written: 0 });
const globalHelp = `
\x1b[1mtelepty\x1b[0m — Connect any terminal to any terminal, any machine.

\x1b[1mSession Management:\x1b[0m
  telepty daemon                                 Start the daemon in the foreground (port 3848)
  telepty daemon start|stop|restart              Start (detached) / stop / restart the background daemon
  telepty spawn --id <id> [--background] [--] <command> [args...]  Spawn and enter; --background returns
  telepty allow [--id <id>] [--idle-ttl 1h|off] [--auto-restart] <command> [args...]  Wrap a CLI for remote control
  telepty allow-check --input-policy user-supervised  Local, non-mutating check of the user-supervised allow admission
  telepty list [--json]                          List sessions (local + Tailnet)
  telepty attach [id[@host]]                     Attach interactively (picker if no ID)
  telepty rename <old_id[@host]> <new_id>        Rename a session
  telepty kill <id[@host]> [--owned] [--force] [--timeout N]  Gracefully terminate a session
  telepty clean [--older-than 7d] [--idle] [--dry-run]  Clean ghost or old sessions
  telepty session info <id[@host]> [--json]      Show session metadata
  telepty session interaction <sid> observe     Typed capabilities (live adapter unavailable)
  telepty session interaction <sid> receipt <action-id>  Read durable action receipt
  telepty session interaction <sid> act <JSON>  Bound opt-in action; JSON response, no legacy force

\x1b[1mInject & Communicate:\x1b[0m
  telepty inject [--ref [file]] [--from <id>] <id[@host]> "<prompt>"  Inject text
  telepty approval-challenge [--no-enter] <exact-id[@host]> -- "<prompt>"  Digest-only signing document
  telepty inject --approval-file <private-file> [--no-enter] <exact-id[@host]> -- "<prompt>"  Signed direct inject
  telepty enter <id[@host]>                      Send Enter/Return
  telepty clear-strand-v1 --from F --expected-epoch E --expected-owner-generation G --stranded-inject-id (UUID|none) --basis B -- <exact-id>
    Clear ONE stranded composer after an operator assertion; sends no text and no key (see docs)
  telepty reply "<text>"                         Reply to last injector
  telepty multicast <id1,id2> "<prompt>"         Inject into multiple sessions
  telepty broadcast [--ref [file]] "<prompt>"    Inject into ALL sessions
  telepty diagnose <exact-id@host> [--json] [--machine-id ID] [--epoch EPOCH]
    --inject-id UUID correlates ledger facts; --tcp adds one bounded connection probe
    --process-state reads bounded Linux /proc scheduler state (no responsiveness claim)
    Read-only, two bounded authenticated probes; no discovery or automatic repair
  telepty read-screen <id[@host]> [--lines N]    Read session screen buffer
    --json [--max-bytes N] [--since CURSOR]      Bounded snapshots/deltas (default 4096 content bytes; max 262144)
    --lines N selects last N lines before byte limiting; --raw preserves ANSI
    Cursors are scoped to session instance and raw/lines mode; reset requires refresh
    Delta splice indices use Unicode code points; truncated snapshots are partial
  telepty mailbox <id> [--json] [--since msg_id] Read a local mailbox
  telepty mailbox ack <id> <msg_id>            Acknowledge one local mailbox message

\x1b[1mCross-Machine:\x1b[0m
  telepty ssh <user@host> --id <id> [--persistent] [--remote-command <agent>] [--cwd <path>] [--resume <id>]
  telepty connect <user@host> [--name N] [--port P]      SSH tunnel to remote host
  telepty connect-http <host>[:port] [--name N] [--token T]  Register remote daemon via HTTP (no SSH)
  telepty disconnect <name> | --all              Disconnect remote host
  telepty peers [--remove <name>]                List connected peers
  telepty discover [--json] [--refresh]           Read-only local tailnet candidates; never enroll or authorize
  telepty principal-bus-v1 --config <private-file> --session <id> --epoch <epoch> --request <private-file>\n  telepty principal-bus-receipt-v1 --config <private-file> --session <id> --epoch <epoch> --effect <effect> --key <key>\n  telepty principal-input-v1 --config <private-file> --session <id> --epoch <epoch> --request <private-file>\n  telepty principal-input-receipt-v1 --config <private-file> --session <id> --epoch <epoch> --key <key>\n  telepty principal-readiness-v1 --config <private-file> --session <exact-id> --epoch <epoch>\n  telepty principal-observe-v1 --config <private-file> --session <exact-id> --epoch <epoch>\n  telepty broker-v1 --config <file>              Opt-in signed SSE hub (exact inject only)
  telepty relay-node-v1 --config <file>          Outbound recipient bridge, no auto-enrollment
  telepty broker-inject-v1 --config <file> <node> <sid> <epoch> <key> <prompt>
  telepty broker-receipt-v1 --config <file> <key> Query acceptance/uncertainty; no resend
  telepty broker-broadcast-v1 --config <file> --request <private-file>
  telepty broker-broadcast-receipt-v1 --config <file> <key>
  telepty broker-reply-context-v1 --config <file> <receipt-id>
  telepty broker-reply-v1 --config <file> <receipt-id> --request <private-file>
  telepty broker-discover-v1 --config <file> <exact-node> Read scoped node-reported metadata

\x1b[1mMonitoring:\x1b[0m
  telepty readiness <exact-id>[@host] [--json]     Inspect qualified composer evidence (read-only)
  telepty wait-ready <exact-id>[@host] [--timeout-ms N] [--json]  Bounded composer wait
  telepty monitor                                Real-time event billboard
  telepty listen                                 Stream event bus as JSON

\x1b[1mHandoff:\x1b[0m
  telepty handoff list [--status=S]              List handoffs
  telepty handoff drop [options]                 Create handoff from synthesis
  telepty handoff claim <id> [--agent=S]         Claim a pending handoff
  telepty handoff status <id> [status]           Get/update handoff status

\x1b[1mDeliberation:\x1b[0m
  telepty deliberate --topic "..." [--sessions s1,s2]  Start multi-session discussion
  telepty deliberate status [thread_id]          Show thread details
  telepty deliberate end <thread_id>             Close a thread

\x1b[1mOther:\x1b[0m
  telepty update                                 Update to latest version (Windows self-update guarded)
  telepty update --plan [--json]                  Read-only external quiescence/recovery plan
  telepty service status|install|uninstall|start|stop|restart  Manage the OS service
  telepty uninstall [--purge] [--dry-run]        Stop daemon + unload service; keep user data unless --purge
  telepty status-report --phase <p> [options]    Emit structured status event
  telepty ledger status [--txn <id>]             Tracked-injection ledger status (owner/client; txn receipt lookup)
  telepty ledger export-v3 --out <file>          Write a schema-3 ledger export under ~/.config/aigentry-telepty/exports
  telepty ledger unlock --confirm                Remove a stale ledger lock (refuses while a daemon is alive)

\x1b[1mExamples:\x1b[0m
  \x1b[2m# Wrap Claude Code for remote control\x1b[0m
  telepty allow --id my-claude claude

  \x1b[2m# Send a prompt to a session\x1b[0m
  telepty inject my-claude "explain the auth module"

  \x1b[2m# Read what a session is showing\x1b[0m
  telepty read-screen my-claude --lines 30

  \x1b[2m# Broadcast to all sessions\x1b[0m
  telepty broadcast "status report please"

  \x1b[2m# Inject into a session on another machine\x1b[0m
  telepty inject my-claude@server-01 "run the tests"
\n`;

export const casesW2C = {
  async 'CT-W2C-001'({ suite, capture, w0 }) {
    await using(suite, async daemon => {
      const top = await daemon.cli(['--help']);
      capture('w2c/help/global', top);
      assert.deepEqual([top.rc, top.signal, text(top.stderr)], [0, null, ''], 'Global help status and stderr');
      const help = text(top.stdout);
      assert.equal(help, globalHelp, 'Exact global help');
      for (const [label, args] of [
        ['unknown', ['w2c-unknown-command']], ['long', ['mailbox', '--help']], ['short', ['handoff', 'drop', '-h']],
      ]) assert.equal(await command(daemon, capture, `w2c/help/${label}`, args), help);
      assert.equal(await command(daemon, capture, 'w2c/help/version', ['version', '--help']), '0.11.4\n');
      assert.equal(await command(daemon, capture, 'w2c/help/allow-check', ['allow-check', '--help'], 2,
        'Usage: telepty allow-check --input-policy user-supervised\n'), '');
      assert.equal(await command(daemon, capture, 'w2c/help/boot', ['boot-capabilities', '--help'], 2,
        'Usage: telepty boot-capabilities\n'), '');
      assert.equal(await command(daemon, capture, 'w2c/help/bound', ['inject-bound-v1', '--help'], 2,
        'Usage: telepty inject-bound-v1 --from FROM --expected-epoch E --expected-owner-generation G -- EXACT_SID PROMPT\n'),
      jsonLine({ transport: 'refused_locally', reason: 'separator_required', result: null }));
      assert.equal(await command(daemon, capture, 'w2c/help/clear', ['clear-strand-v1', '--help'], 2, clearUsage),
        localClear('separator_required'));
      const deliberate = await daemon.cli(['deliberate', '--help']);
      const inject = await daemon.cli(['inject']);
      const denied = await daemon.request('/api/sessions', { auth: false });
      capture('w2c/help/devkit-deliberate', deliberate);
      capture('w2c/help/devkit-inject', inject);
      capture('w2c/help/devkit-api-refusal', denied);
      assert.deepEqual([deliberate.rc, deliberate.signal, text(deliberate.stderr), text(deliberate.stdout)],
        [0, null, '', help], 'Deliberate uses global help');
      assert.deepEqual([inject.rc, inject.signal, text(inject.stdout), text(inject.stderr)], [1, null, '',
        '❌ Usage: telepty inject [--ref [file]] [--from <id>] [--reply-to <id>] <session_id> "<prompt text>"\n'],
      'Bare inject usage');
      assert.equal(denied.status, 401, 'Devkit sessions API refusal');
      assert.deepEqual(w0.devkitFeatures({ '--help': top, 'deliberate --help': deliberate, inject }, denied, daemon.port), {
        current_session_id: 'orchestrator', has_sessions_api: false, has_deliberate: true,
        has_reply: true, has_handoff: true, supports_routing_flags: true,
      }, 'Pinned devkit feature decision');
    });
  },

  async 'CT-W2C-002'({ suite, capture }) {
    await using(suite, async daemon => {
      const run = (label, args, rc, err) => command(daemon, capture, `w2c/clear/${label}`,
        ['clear-strand-v1', ...args], rc, err);
      for (const [label, args, reason] of [
        ['no-separator', [...clearFlags, 'absent'], 'separator_required'],
        ['two-separators', [...clearFlags, '--', '--', 'absent'], 'separator_required'],
        ['no-target', [...clearFlags, '--'], 'positional_count'],
        ['two-targets', [...clearFlags, '--', 'absent', 'other'], 'positional_count'],
        ...['from_invalid', 'expected_epoch_invalid', 'expected_owner_generation_invalid',
          'stranded_inject_id_invalid', 'basis_invalid'].map((reason, index) => {
          const args = [...clearFlags, '--', 'absent'];
          args[index * 2 + 1] = ['bad\tvalue', 'bad\tvalue', 'bad\tvalue', 'null', 'other'][index];
          return [reason, args, reason];
        }),
      ]) assert.equal(await run(label, args, 2, clearUsage), localClear(reason));

      const result = { schema: 'telepty.clear-strand-result/v1', stage: 'refused', reason: 'session_not_found',
        session_id: 'absent', session_epoch: null, owner_generation: null, cleared_inject_id: null,
        cleared_strand_reason: null, cleared_strand_at: null, basis: null, child_evidence: 'unobservable',
        bridge_strand: 'not_observable_by_daemon', persisted: false, persist_reason: 'not_attempted',
        pending_bootstrap_ops: 0, body_custody: 0 };
      // The CLI request sets content-type and auth. The tag relies on Node fetch omitting Origin.
      assert.equal(await run('exact-miss', [...clearFlags, '--', 'absent'], 1, ''), jsonLine({
        transport: 'refused', reason: 'session_not_found', http_status: 404, result,
      }));
    });
    const { exerciseStrandClear } = await import('./owner.mjs');
    await exerciseStrandClear(suite, capture, 'w2c/clear/owner', async (daemon, id, label, request, status) => {
      const result = parseJson(await command(daemon, capture, `w2c/clear/owner-${label}`, ['clear-strand-v1',
        '--from', request.from, '--expected-epoch', request.expected_epoch,
        '--expected-owner-generation', request.expected_owner_generation, '--stranded-inject-id',
        request.stranded_inject_id ?? 'none', '--basis', request.basis, '--', id], status === 200 ? 0 : 1));
      assert.deepEqual(result, { transport: status === 200 ? 'cleared' : 'refused', reason: result.result.reason,
        http_status: status, result: result.result });
      return result.result;
    });
  },

  async 'CT-W2C-003'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'readiness-box';
      const registered = await register(daemon, sid, { delivery_type: 'mailbox' });
      const report = { schema: 'telepty.readiness/v1', session_id: sid, machine_id: daemon.identity.machine_id,
        session_epoch: registered.session_epoch, owner_generation: null, ready: false, status: 'unsupported',
        reason: 'qualified_composer_unavailable', observed_at: null, source: null, completion_fact: null,
        terminal: false, compatibility_ready: true };
      const human = `${sid}: unsupported (qualified_composer_unavailable)\n`;
      for (const [verb, opts, rc, label] of [
        ['readiness', [], 0, 'read-now'], ['wait-ready', [], 1, 'wait-default'],
        ['readiness', ['--timeout-ms', '30000'], 1, 'read-upper-bound'],
        ['wait-ready', ['--timeout-ms', '0'], 1, 'wait-zero'],
      ]) {
        assert.equal(await command(daemon, capture, `w2c/readiness/${label}-text`, [verb, sid, ...opts], rc), human);
        const { sampled_at, waited_ms, ...stable } = parseJson(await command(daemon, capture,
          `w2c/readiness/${label}-json`, [verb, sid, ...opts, '--json'], rc));
        assert.match(sampled_at, iso);
        assert(Number.isSafeInteger(waited_ms) && waited_ms >= 0, 'Readiness elapsed time');
        assert.deepEqual(stable, report);
      }
      const usage = 'Usage: telepty readiness|wait-ready <exact-id>[@host] [--timeout-ms 0..30000] [--json]';
      for (const [label, verb, args] of [
        ['too-large', 'wait-ready', ['--timeout-ms', '30001']], ['extra', 'readiness', ['extra']],
      ]) assert.equal(await command(daemon, capture, `w2c/readiness/${label}`, [verb, sid, '--json', ...args], 1),
        jsonLine({ ready: false, status: 'error', reason: usage }));

      const { scriptedOwner } = await import('./owner.mjs');
      const liveId = 'readiness-owner';
      const registration = await register(daemon, liveId, { command: 'claude' });
      const owner = await scriptedOwner(daemon, liveId, registration, capture, 'w2c/readiness/live');
      assert.equal(owner.binding.input_generation, 1);
      const check = (output, timeout, expected) => {
        const { sampled_at, waited_ms, ...stable } = parseJson(output);
        assert.match(sampled_at, iso);
        assert(Number.isSafeInteger(waited_ms) && waited_ms >= timeout);
        if (expected.ready) {
          assert.match(stable.observed_at, iso);
          assert.deepEqual(stable, { ...expected, observed_at: stable.observed_at });
        } else {
          assert.deepEqual(stable, expected);
        }
      };
      const unknown = { schema: 'telepty.readiness/v1', session_id: liveId, machine_id: daemon.identity.machine_id,
        session_epoch: registration.session_epoch, owner_generation: owner.binding.owner_generation,
        ready: false, status: 'unknown', reason: 'no_current_composer_evidence', observed_at: null,
        source: null, completion_fact: null, terminal: false };
      check(await command(daemon, capture, 'w2c/readiness/live-unknown', ['readiness', liveId, '--json']), 0, unknown);
      check(await command(daemon, capture, 'w2c/readiness/live-timeout',
        ['wait-ready', liveId, '--timeout-ms', '200', '--json'], 1), 200, { ...unknown, status: 'timeout',
        reason: 'composer_wait_timed_out', last_reason: unknown.reason });
      const capacity = 32;
      const held = Promise.allSettled(Array.from({ length: capacity - 1 }, () =>
        daemon.request(pathFor(liveId, '/handshake?timeout_ms=10000'))));
      const qualify = () => owner.send({ type: 'ready', ready_kind: 'composer_surface_observed', detector: 'compat', cli_key: 'claude' });
      let waiter;
      try {
        waiter = await daemon.cliStart(['wait-ready', liveId, '--timeout-ms', '5000', '--json']);
        assert(registration.session_epoch !== 'compat-probe-other-epoch');
        const full = await until(async () => {
          // A mismatched epoch returns 409 immediately if admitted. The probe never parks
          // in the last slot, so its 429 proves that the CLI is the remaining waiter.
          const probe = await daemon.request(pathFor(liveId, '/handshake?timeout_ms=1&session_epoch=compat-probe-other-epoch'));
          if (probe.status === 429) return probe;
          check(jsonLine(body(probe, 409)), 0, { ...unknown, status: 'changed', reason: 'session_instance_changed' });
          return false;
        }, 'CLI wait-ready to fill the last readiness slot', 4000);
        capture('w2c/readiness/wait-capacity', full);
        assert.deepEqual(body(full, 429), { ready: false, status: 'busy', reason: 'readiness_wait_capacity' });
      } finally {
        try { qualify(); } finally { await held; }
      }
      const result = { ...await closed(waiter, 'wait-ready after owner qualification'), stdout: waiter.stdout, stderr: waiter.stderr };
      capture('w2c/readiness/live-ready', result);
      assert.equal(result.rc, 0);
      assert.equal(result.signal, null);
      assert.equal(text(result.stderr), '');
      const ready = { ...unknown, ready: true, status: 'ready', reason: 'qualified_composer_observed',
        source: 'owner_bridge', detector: 'compat', cli_key: 'claude' };
      check(text(result.stdout), 1, ready);
      const { observed_at } = parseJson(text(result.stdout));
      for (const [index, outcome] of (await held).entries()) {
        assert.equal(outcome.status, 'fulfilled', 'Held readiness request completed');
        capture(`w2c/readiness/held-${index + 1}`, outcome.value);
        body(outcome.value, 200, 'Held readiness request released');
        check(text(outcome.value.bytes), 1, ready);
        assert.equal(outcome.value.json().observed_at, observed_at, 'Waiters observed the same owner transition');
      }
    });
  },

  async 'CT-W2C-004'({ suite, capture }) {
    await using(suite, async daemon => {
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/snippet/${label}`, ['init', ...args], rc, err);
      const blobs = new Map([['claude', 'c72ee7c895541202280cafbea850e2d9d1166429'],
        ['agents', 'ad706d462f2208cd73271a53d3a90084cd2e4e17'], ['gemini', '1f81af13046da1e23033365665fb155d2878b2fd']]);
      const all = await cli('all-json', ['--print-snippet', '--target=all', '--format=json']);
      const rows = all.trimEnd().split('\n').map(line => parseJson(line));
      assert.deepEqual(rows.map(row => row.target), [...blobs.keys()]);
      const markdown = [];
      for (const row of rows) {
        const digest = sha256(row.body);
        assert.deepEqual(row, { version: 'telepty-snippet/v1', target: row.target, sha256: digest, body: row.body });
        const blob = createHash('sha1').update(`blob ${Buffer.byteLength(row.body)}\0`).update(row.body).digest('hex');
        assert.equal(blob, blobs.get(row.target), `${row.target} tag snippet bytes`);
        assert.equal(await cli(row.target, ['--print-snippet', '--target', row.target, '--format', 'json']), jsonLine(row));
        markdown.push(`<!-- telepty-snippet/v1 BEGIN target=${row.target} sha256=${digest.slice(0, 8)} -->\n`
          + `${row.body}<!-- telepty-snippet/v1 END target=${row.target} -->\n`);
      }
      assert.equal(all, rows.map(jsonLine).join(''));
      assert.equal(await cli('default', ['--print-snippet']), markdown.join('\n'));
      assert.equal(await cli('help', ['--help']),
        'usage: telepty init --print-snippet [--target {claude|agents|gemini|all}] [--format {markdown|json}]\n');
      assert.equal(await cli('invalid-target', ['--print-snippet', '--target=other'], 2,
        'error: --target must be one of claude, agents, gemini, all\n'), '');
      assert.equal(await cli('invalid-format', ['--print-snippet', '--format', 'other'], 2,
        'error: --format must be one of markdown, json\n'), '');
    });
  },

  async 'CT-W2C-005'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'mailbox-w2c';
      await register(daemon, sid, { delivery_type: 'mailbox' });
      const first = await enqueue(daemon, sid, 'first message', { from: 'orchestrator' });
      const second = await enqueue(daemon, sid, 'second message', { from: 'orchestrator' });
      const route = pathFor(sid, '/mailbox');
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/mailbox/${label}`, ['mailbox', ...args], rc, err);
      const snapshot = await daemon.request(route);
      capture('w2c/mailbox/http', snapshot);
      const { pending, ...envelope } = body(snapshot);
      assert.deepEqual(envelope, { session_id: sid, dead_letter: [] });
      assert.deepEqual(pending.map(({ msg_id, from, payload, state }) => ({ msg_id, from, payload, state })), [
        { msg_id: first.msg_id, from: 'orchestrator', payload: 'first message', state: 'pending' },
        { msg_id: second.msg_id, from: 'orchestrator', payload: 'second message', state: 'pending' },
      ]);
      assert.equal(await cli('text', [sid]), `${first.msg_id}\torchestrator\tfirst message\n${second.msg_id}\torchestrator\tsecond message\n`);
      assert.equal(await cli('json', [sid, '--json']), pretty({ session_id: sid, pending, dead_letter: [] }));
      assert.equal(await cli('since', [sid, '--json', '--since', first.msg_id]),
        pretty({ session_id: sid, pending: [pending[1]], dead_letter: [] }));
      assert.equal(await cli('bad-cursor', [sid, '--since', 'missing'], 1, 'Mailbox request failed (400): UNKNOWN_CURSOR\n'), '');
      assert.equal(await cli('ack', ['ack', sid, first.msg_id]), pretty({ success: true, msg_id: first.msg_id }));
      assert.equal(await cli('ack-repeat', ['ack', sid, first.msg_id], 1, 'Mailbox request failed (404): MESSAGE_NOT_FOUND\n'), '');
      assert.equal(await cli('remaining', [sid]), `${second.msg_id}\torchestrator\tsecond message\n`);
    });
  },

  async 'CT-W2C-006'({ suite, capture }) {
    const sentinels = ['CLAUDECODE', 'CLAUDECODE_W2C', 'CODEX_CI', 'CODEX_THREAD_ID', 'W2C_KEEP'];
    await using(suite, async daemon => {
      const script = 'printf "sid=%s;env=%s,%s,%s,%s,%s\\n" "$TELEPTY_SESSION_ID" '
        + '"${CLAUDECODE-unset}" "${CLAUDECODE_W2C-unset}" "${CODEX_CI-unset}" "${CODEX_THREAD_ID-unset}" '
        + '"${W2C_KEEP-unset}"; exec /bin/cat';
      assert.equal(await command(daemon, capture, 'w2c/spawn/background',
        ['spawn', '--id', 'env-child', '--background', '--', fixtureTool('/bin/sh'), '-c', script]),
      "✅ Session 'env-child' spawned in background.\n");
      const output = await until(async () => {
        const result = await daemon.request(pathFor('env-child', '/screen'));
        return body(result).screen === 'sid=env-child;env=unset,unset,unset,unset,fixture-parent' && result;
      }, 'daemon-spawned environment report');
      capture('w2c/spawn/child-screen', output);
      assert.equal(body(output).screen, 'sid=env-child;env=unset,unset,unset,unset,fixture-parent');
      const row = body(await daemon.request(pathFor('env-child')));
      assert.deepEqual({ id: row.id, type: row.type, command: row.command, cwd: row.cwd },
        { id: 'env-child', type: 'spawned', command: fixtureTool('/bin/sh'), cwd: daemon.cwd });
    }, { prepare({ env }) {
      for (const name of sentinels) env[name] = 'fixture-parent';
    } });
  },

  async 'CT-W2C-007'({ suite, capture }) {
    await using(suite, async peer => {
      const sid = 'screen-child';
      const colored = '\x1b[31malpha\x1b[0m';
      const hasColoredAlpha = raw => {
        if (windowsPtyText(raw).trim() !== 'alpha') return false;
        const withSgr = windowsPtyText(raw, { keepSgr: true });
        const red = withSgr.search(/\x1b\[(?:[0-9:]*;)*31(?:;[0-9:]*)*m/);
        return red >= 0 && red < withSgr.indexOf('alpha');
      };
      const marker = path.join(peer.home, 'screen-advance');
      const rollover = path.join(peer.home, 'screen-rollover');
      const script = 'const fs = require("node:fs"); const [marker, rollover] = process.argv.slice(1); let advanced = false; '
        + 'const watcher = fs.watch(require("node:path").dirname(marker), () => { '
        + 'if (!advanced && fs.existsSync(marker)) { advanced = true; process.stdout.write("beta"); } '
        + 'if (fs.existsSync(rollover)) { watcher.close(); process.stdout.write("r".repeat(220000) + "\\nrollover-done\\n"); } }); '
        + 'process.stdin.resume(); process.stdout.write("\\x1b[31malpha\\x1b[0m");';
      assert.equal(await command(peer, capture, 'w2c/screen/spawn', ['spawn', '--id', sid, '--background', '--',
        process.execPath, '-e', script, marker, rollover]),
      "✅ Session 'screen-child' spawned in background.\n");
      let lastScreen;
      try {
        const raw = await until(async () => {
          lastScreen = await peer.request(pathFor(sid, '/screen?raw=1'));
          const row = body(lastScreen);
          return (windows ? hasColoredAlpha(row.screen) : row.screen === colored) && row;
        }, 'screen fixture to finish writing ANSI bytes');
        if (windows) {
          const total = raw.total_lines;
          assert(Number.isSafeInteger(total) && total >= raw.screen.split('\n').length, 'Raw screen total lines');
          assert.deepEqual(raw, { session_id: sid, screen: raw.screen, lines: Math.min(50, total), total_lines: total, raw: true });
        }
      } catch (error) {
        if (windows && lastScreen) capture('w2c/screen/windows-last-raw', {
          status: lastScreen.status, bytes: lastScreen.bytes.subarray(0, 4096),
        });
        throw error;
      }
      await using(suite, async local => {
        local.usePeer('screenpeer', peer);
        const cli = (label, args, rc, err) => command(local, capture, `w2c/screen/${label}`,
          ['read-screen', `${sid}@screenpeer`, ...args], rc, err);
        assert.equal(await cli('plain', []), 'alpha\n');
        const raw = await cli('raw', ['--raw']);
        if (windows) {
          const screen = raw.trim();
          assert(raw === `${screen}\n`, 'Raw CLI prints the trimmed screen with one newline');
          assert(hasColoredAlpha(screen), 'Raw CLI shows red SGR before alpha');
        } else assert.equal(raw, `${colored}\n`);
        const first = parseJson(await cli('snapshot', ['--json', '--max-bytes', '3']));
        assert.match(first.session_instance, uuid);
        const snapshot = { session_id: sid, session_instance: first.session_instance, cursor: `${first.session_instance}:1`,
          revision: 1, changed: true, reset: false, reset_reason: null, truncated: true, total_bytes: 5,
          available_bytes: 5, returned_bytes: 3, kind: 'snapshot', raw: false, lines: 50, content: 'alp' };
        assert.deepEqual(first, snapshot);
        assert.equal(await cli('unchanged', ['--json', '--since', snapshot.cursor]), jsonLine({
          ...snapshot, changed: false, truncated: false, available_bytes: 0, returned_bytes: 0, kind: 'unchanged', content: '',
        }));
        const stale = parseJson(await cli('stale', ['--json', '--since', 'stale', '--max-bytes', '3']));
        assert.deepEqual(stale, { ...snapshot, reset: true, reset_reason: 'stale_cursor' });
        assert.equal(await cli('text-budget-refused', ['--max-bytes', '3'], 1,
          '❌ --since and --max-bytes require --json\n'), '');
        fs.writeFileSync(marker, 'advance');
        await until(async () => body(await peer.request(pathFor(sid, '/screen'))).screen === 'alphabeta', 'changed fixture screen');
        const delta = parseJson(await cli('changed', ['--json', '--since', snapshot.cursor]));
        assert.deepEqual(delta, { ...snapshot, revision: 2, cursor: `${snapshot.session_instance}:2`, truncated: false,
          total_bytes: 9, available_bytes: 4, returned_bytes: 4, kind: 'delta',
          splice: { start: 5, delete_count: 0, index_unit: 'unicode_code_points' }, content: 'beta' });
        const otherMode = parseJson(await cli('other-mode', ['--json', '--lines', '1', '--since', delta.cursor]));
        const { splice, ...prior } = delta;
        assert.deepEqual(otherMode, { ...prior, cursor: `${snapshot.session_instance}:3`, revision: 3, reset: true,
          reset_reason: 'stale_cursor', available_bytes: 9, returned_bytes: 9, kind: 'snapshot', lines: 1,
          content: 'alphabeta' });
        fs.writeFileSync(rollover, 'roll over');
        const full = await until(async () => {
          const screen = body(await peer.request(pathFor(sid, '/screen'))).screen;
          return screen.endsWith('rollover-done') && screen;
        }, 'screen output ring to roll over');
        const reset = parseJson(await cli('rollover', ['--json', '--since', delta.cursor, '--max-bytes', '0']));
        assert.deepEqual(reset, { ...snapshot, cursor: `${snapshot.session_instance}:4`, revision: 4,
          reset: true, reset_reason: 'ring_rollover', total_bytes: Buffer.byteLength(full), available_bytes: Buffer.byteLength(full),
          returned_bytes: 0, content: '' });
      }, { sharedToken: peer.token });
    });
  },

  async 'CT-W2C-008'({ suite, capture }) {
    await using(suite, async daemon => {
      const source = await register(daemon, 'audit-source', { delivery_type: 'mailbox' });
      await register(daemon, 'audit-target', { delivery_type: 'mailbox' });
      assert.equal(await command(daemon, capture, 'w2c/audit/empty', ['injects']), 'No inject audit records found.\n');
      const ordinary = await enqueue(daemon, 'audit-target', 'ordinary audit', { from: 'orchestrator' });
      const spoof = await enqueue(daemon, 'audit-target', 'spoof audit', { from: 'orchestrator' },
        { 'x-telepty-session-token': source.session_token });
      const wire = await until(async () => {
        const response = await daemon.request('/api/injects');
        const ids = body(response).injects.map(row => row.inject_id);
        return ids.includes(ordinary.inject_id) && ids.includes(spoof.inject_id) && response;
      }, 'both daemon audit rows to flush');
      capture('w2c/audit/http', wire);
      const { injects } = body(wire);
      const spoofRow = injects.find(row => row.inject_id === spoof.inject_id);
      assert.deepEqual(injects.map(row => row.inject_id), [spoof.inject_id, ordinary.inject_id]);
      assert.deepEqual(injects.map(row => [row.to, row.claimed_from, row.spoof_suspected, row.payload_sha256]), [
        ['audit-target', 'orchestrator', true, sha256('spoof audit')], ['audit-target', 'orchestrator', false, sha256('ordinary audit')],
      ]);
      assert.equal(await command(daemon, capture, 'w2c/audit/spoof', ['injects', '--json', '--spoof']),
        pretty({ injects: [spoofRow], next_cursor: null }));
      const lines = injects.map(row => `  ${row.ts}  \x1b[36morchestrator\x1b[0m→audit-target  verified=`
        + `${row.spoof_suspected ? 'audit-source' : '\x1b[90mnull\x1b[0m'}  inject/queued`
        + `${row.spoof_suspected ? ' \x1b[31m⚠ SPOOF\x1b[0m' : ''}\n`);
      assert.equal(await command(daemon, capture, 'w2c/audit/nonempty', ['injects']),
        `\x1b[1mInject audit log (newest first):\x1b[0m\n${lines.join('')}`);

      const tail = await daemon.cliStart(['injects', '--tail', '--json', '--spoof']);
      const readTail = () => {
        assert.equal(tail.child.exitCode, null, 'Audit tail exited');
        return text(tail.stdout).split('\n').slice(0, -1).map(line => parseJson(line));
      };
      assert.deepEqual(await until(() => readTail().length && readTail(), 'initial filtered audit window'), [spoofRow]);
      const follow = await enqueue(daemon, 'audit-target', 'tail audit', { from: 'orchestrator' },
        { 'x-telepty-session-token': source.session_token });
      const rows = await until(() => {
        const emitted = readTail();
        return emitted.some(row => row.inject_id === follow.inject_id) && emitted;
      }, 'new row on the audit tail');
      capture('w2c/audit/tail', { stdout: tail.stdout, stderr: tail.stderr, rc: null, signal: null, running: true });
      assert.equal(text(tail.stderr), '');
      const newest = body(await daemon.request('/api/injects?spoof=1')).injects;
      assert.deepEqual(newest.map(row => row.inject_id), [follow.inject_id, spoof.inject_id]);
      assert.deepEqual(rows, [...newest].reverse());
    });
  },

  async 'CT-W2C-009'({ suite, capture }) {
    const unsupported = { status: 'unknown', reason: 'scheduler_state_unavailable_on_platform', source: 'unsupported_platform' };
    await using(suite, async daemon => {
      const sid = 'diagnosed';
      const host = '127.0.0.1';
      const target = `${sid}@${host}`;
      const registration = await register(daemon, sid);
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/diagnose/${label}`, ['diagnose', ...args], rc, err);
      assert.equal(await cli('host-required', [sid], 1, 'diagnose requires an exact session_id@host\n'), '');
      const human = await cli('human', [target]);
      const heading = 'Read-only layered diagnostics\n';
      const humanReport = parseJson(human.slice(heading.length));
      assert.equal(human, `${heading}${pretty(humanReport)}`);
      assert.deepEqual(humanReport.network_probe, { status: 'unknown', reason: 'tcp_probe_not_requested' });
      assert.deepEqual(humanReport.layers.wrapped_process.scheduler_state, { status: 'unknown', reason: 'process_state_probe_not_requested' });
      const machine = daemon.identity.machine_id;
      const report = parseJson(await cli('exact', [target, '--json', '--machine-id', machine,
        '--epoch', registration.session_epoch, '--tcp', '--process-state']));
      assert.deepEqual(report.identity, { machine_id: machine, session_id: sid, session_epoch: registration.session_epoch,
        instance_id: registration.session_epoch, owner_generation: null, credential_generation: registration.credential_generation });
      assert.deepEqual(report.target, { host, session_id: sid });
      assert.equal(report.schema_version, 1);
      assert.equal(report.read_only, true);
      const { elapsed_ms, observed_at, ...probe } = report.network_probe;
      assert(typeof observed_at === 'string' && iso.test(observed_at), 'TCP probe observation time');
      assert(Number.isSafeInteger(elapsed_ms) && elapsed_ms >= 0, 'TCP probe elapsed time');
      assert.deepEqual(probe, { status: 'connected', phase: 'tcp_connect', reason: null, source: 'client_dns_and_tcp_connect',
        timeout_ms: 1000, freshness: 'fresh_probe', attempts: 1, dns_family: 4,
        agent_responsiveness: 'unknown', endpoint: { host, port: daemon.port } });
      const { observed_at: schedulerSample, ...scheduler } = report.layers.wrapped_process.scheduler_state;
      assert(typeof schedulerSample === 'string' && iso.test(schedulerSample), 'scheduler observation time');
      assert.deepEqual(scheduler, process.platform === 'linux'
        ? { status: 'unknown', reason: 'pid_unavailable', source: 'linux_proc_stat' } : unsupported);
      assert.equal(report.messaging.completion_fact, null);
      assert.equal(Object.hasOwn(report, 'completion_fact'), false);
      for (const [label, args, status, phase] of [
        ['wrong-machine', ['--machine-id', 'other'], 'machine_mismatch', 'meta'],
        ['wrong-epoch', ['--epoch', 'other'], 'identity_mismatch', 'session'],
      ]) {
        const { observed_at: at, layers, ...rest } = parseJson(await cli(label, [target, '--json', ...args], 1));
        const { elapsed_ms: elapsed, ...api } = layers.daemon_api;
        assert.match(at, iso);
        assert(Number.isSafeInteger(elapsed) && elapsed >= 0, `${label} elapsed time`);
        assert.deepEqual({ ...layers, daemon_api: api }, {
          host_network: { status: 'http_path_responded', reason: 'no_independent_host_or_tcp_probe' },
          daemon_api: { status, phase, http_status: phase === 'meta' ? 200 : 409, source: 'client_http_probe' },
          authentication: { status: 'unknown' }, agent_responsiveness: { status: 'unknown', reason: 'daemon_probe_does_not_probe_agent' },
        });
        assert.deepEqual(rest, { schema_version: 1, read_only: true, target: { session_id: sid, host }, identity: null,
          network_probe: { status: 'unknown', reason: 'tcp_probe_not_requested' }, confirmed_causes: [], completion_fact: null,
          next_read_only_observation: 'Verify the exact configured host and existing credentials; repeat the read-only probe.' });
      }
      assert.equal(await cli('bad-inject-id', [target, '--inject-id', 'not-an-id'], 1, 'invalid exact inject ID\n'), '');
      const missingId = randomUUID();
      const route = pathFor(sid, `/diagnostics?${new URLSearchParams({ machine_id: machine, inject_id: missingId })}`);
      const refusal = await until(async () => {
        const answer = await daemon.request(route);
        return answer.status !== 503 && answer;
      }, 'diagnostic ledger to answer the correlation lookup');
      capture('w2c/diagnose/missing-inject-http', refusal);
      assert.deepEqual(body(refusal, 404), { code: 'INJECT_NOT_OBSERVED' });
      const missing = parseJson(await cli('missing-inject-id', [target, '--json', '--inject-id', missingId], 1));
      assert.equal(missing.identity, null);
      assert.deepEqual(Object.fromEntries(Object.entries(missing.layers.daemon_api).filter(([key]) => key !== 'elapsed_ms')),
        { status: 'not_registered', phase: 'session', http_status: 404, source: 'client_http_probe' });
      assert.equal((await daemon.verify()).instance_id, daemon.identity.instance_id, 'Daemon still answers after diagnostic refusal');
      const box = 'diagnose-correlated';
      const owned = await register(daemon, box, { delivery_type: 'mailbox' });
      const sent = await enqueue(daemon, box, 'correlate the observation', { from: 'orchestrator' });
      const correlated = parseJson(await cli('correlated', [`${box}@${host}`, '--json', '--inject-id', sent.inject_id]));
      assert.equal(correlated.identity.session_epoch, owned.session_epoch, 'Correlated registration epoch');
      assert.deepEqual([correlated.messaging.correlation, correlated.messaging.inject_id,
        correlated.messaging.request_accepted.status, correlated.messaging.completion_fact],
      ['exact_epoch_owner_unavailable', sent.inject_id, 'observed', null]);
    });
    await usingSignalChild(suite, async (daemon, target) => {
      await register(daemon, 'diagnose-live', { pty_pid: target.pid });
      target.alive();
      const live = parseJson(await command(daemon, capture, 'w2c/diagnose/live-scheduler',
        ['diagnose', 'diagnose-live@127.0.0.1', '--json', '--process-state']));
      const { state, observed_at, ...fact } = live.layers.wrapped_process.scheduler_state;
      assert.match(observed_at, iso);
      if (process.platform !== 'linux') {
        assert.equal(state, undefined);
        assert.deepEqual(fact, unsupported);
        return;
      }
      assert(['running', 'sleeping', 'uninterruptible_sleep', 'idle'].includes(state), 'Live scheduler state');
      assert.deepEqual(fact, { status: 'observed', source: 'linux_proc_stat', identity: 'pid_only_not_process_start_identity',
        reason: 'scheduler_snapshot_does_not_establish_agent_responsiveness_or_provider_health' });
    }, { stopBeforeDaemon: true });
  },

  async 'CT-W2C-010'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'interaction-target';
      await register(daemon, sid);
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/interaction/${label}`,
        ['session', 'interaction', sid, ...args], rc, err);
      assert.equal(await cli('observe', ['observe'], 1), jsonLine({ schema_version: 1, mode: 'unknown', available: false,
        reason: 'observation_unavailable', supported_operations: [], evidence: 'no_measured_current_frame_provider',
        identity: null, protocol_version: 1, live_adapter: false, task_binding_available: false, retained_pending: [],
      }));
      assert.equal(await cli('receipt-miss', ['receipt', 'no-action'], 1), jsonLine(refusedInteraction('wrong_owner')));
      assert.equal(await cli('malformed-act', ['act', '{}'], 1,
        jsonLine({ ...refusedInteraction('invalid_request'), detail: 'invalid_request' })), '');
      const act = { schema_version: 1, action_id: 'w2c-act', interaction_request_id: 'w2c-request',
        identity: { kind: 'manual', sid: 'different-owner' }, expected: { sid: 'different-owner', session_epoch: 'epoch',
          credential_generation: 1, owner_generation: 'generation', input_generation: 0, geometry_generation: 0,
          prompt_revision: 0, frame_digest: sha256('constructed frame'), surface_id: 'surface', cols: 80, rows: 24,
          question_id: 'question' }, operation: 'key', value: 'enter',
        authority: { provenance: 'controller-policy', reference: 'fixture' }, expires_at: 4102444800000 };
      const input = JSON.stringify(act);
      capture('w2c/interaction/constructed-act', { stdout: input, stderr: '', rc: null }, 'constructed');
      assert.equal(await cli('wrong-owner', ['act', input], 1,
        jsonLine({ ...refusedInteraction('invalid_request'), detail: 'wrong_owner' })), '');

      const { scriptedOwner, writtenInteraction } = await import('./owner.mjs');
      const liveId = 'interaction-live';
      const registration = await register(daemon, liveId, { command: 'claude' });
      const owner = await scriptedOwner(daemon, liveId, registration, capture, 'w2c/interaction/live');
      const run = (label, args) => command(daemon, capture, `w2c/interaction/${label}`,
        ['session', 'interaction', liveId, ...args]);
      await writtenInteraction(owner, capture, 'w2c/interaction/live', async () => {
        const observed = await daemon.cli(['session', 'interaction', liveId, 'observe']);
        const view = parseJson(String(observed.stdout));
        assert.equal(String(observed.stderr), '');
        assert.equal(observed.rc, view.available ? 0 : 1);
        if (view.available) capture('w2c/interaction/live-observe', observed);
        return view;
      }, async request => parseJson(await run('live-act', ['act', JSON.stringify(request)])),
      async action => parseJson(await run('live-receipt', ['receipt', action])));
    });
  },

  async 'CT-W2C-011'({ suite, capture }) {
    await using(suite, async daemon => {
      const read = async route => body(await daemon.request(route));
      await until(async () => {
        const status = await read('/api/ledger/status');
        return status.healthy === true && status.owner && status;
      }, 'clean fixture ledger to become available');
      for (const [label, opts, txn] of [
        ['plain', [], null],
        ['unknown-txn', ['--txn', 'unknown-transaction'], { txn: 'unknown-transaction', outcome: 'unresolved' }],
      ]) {
        const output = await command(daemon, capture, `w2c/ledger/${label}`, ['ledger', 'status', ...opts]);
        const report = parseJson(output);
        assert.equal(output, pretty(report));
        assert.deepEqual(Object.keys(report), ['schema_version', 'healthy', 'unavailable_reason', 'client', 'owner', 'txn']);
        assert.deepEqual({ schema: report.schema_version, healthy: report.healthy, reason: report.unavailable_reason,
          txn: report.txn, clientStore: report.client.store, model: report.client.read_model },
        { schema: 1, healthy: true, reason: null, txn, clientStore: 'available',
          model: { records: 0, actions: 0, pending: 0 } });
        assert.deepEqual(Object.keys(report.client), ['store', 'reason', 'detail', 'epoch', 'healthy', 'lock', 'counts',
          'resident', 'recovery', 'read_model', 'inflight', 'accounting', 'unresolved', 'unresolved_count', 'resolved_count',
          'last_indeterminate', 'respawns', 'dir', 'legacyPath']);
        assert.deepEqual(Object.keys(report.owner), ['store', 'reason', 'epoch', 'seq_committed', 'seq_next', 'counts',
          'resident', 'recovery', 'unapplied', 'possibly_durable', 'legacy', 'segments', 'frames_since_checkpoint',
          'checkpoint', 'cold_index_bytes', 'io', 'durability', 'live_sids', 'dir', 'lockPath']);
        assert.deepEqual([report.owner.store, report.owner.live_sids, report.client.healthy, report.client.unresolved_count],
          ['available', 0, true, 0]);
      }
      assert.equal(await command(daemon, capture, 'w2c/ledger/txn-required', ['ledger', 'status', '--txn'], 1,
        '❌ Usage: telepty ledger status [--txn <id>] | export-v3 --out <file> | unlock --confirm\n'), '');

      const sid = 'txn-mailbox';
      await register(daemon, sid, { delivery_type: 'mailbox' });
      const delivery = await enqueue(daemon, sid, 'commit transaction control', { from: 'orchestrator' });
      assert(typeof delivery.inject_id === 'string' && uuid.test(delivery.inject_id), 'delivery inject id shape');
      const directory = path.join(daemon.home, '.config', 'aigentry-telepty', 'tracked-injections.json', 'segments');
      const matches = [];
      for (const name of fs.readdirSync(directory)) {
        assert.match(name, /^\d+-\d+\.jsonl$/);
        const bytes = fs.readFileSync(path.join(directory, name), 'utf8');
        for (const row of bytes.slice(0, bytes.lastIndexOf('\n') + 1).trimEnd().split('\n').filter(Boolean)) {
          const [json, hash] = row.split('\t');
          assert.equal(hash, sha256(json).slice(0, 16));
          const frame = parseJson(json);
          if (frame.t === 'begin' && frame.id === delivery.inject_id) matches.push(frame);
        }
      }
      assert.equal(matches.length, 1);
      const [{ txn, epoch, seq, id }] = matches;
      assert.equal(typeof txn, 'string');
      const output = await command(daemon, capture, 'w2c/ledger/txn-committed', ['ledger', 'status', '--txn', txn]);
      const report = parseJson(output);
      assert.equal(output, pretty(report));
      assert.deepEqual(report.txn, { txn, outcome: 'committed', pos: { epoch, seq }, kind: 'begin', id });
    });
  },

  async 'CT-W2C-012'({ suite, capture }) {
    await using(suite, async daemon => {
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/handoff/${label}`, ['handoff', ...args], rc, err);
      assert.equal(await cli('list-empty', ['list']), 'No handoffs found.\n');
      const synthesis = { summary: 'platform=fixture', tasks: [{ task: 'read=only', files: ['sample.js'] }] };
      const drop = await cli('drop', ['drop', '--delib=control-thread', '--source=source-session', '--auto-execute',
        `--summary=${synthesis.summary}`, `--tasks=${JSON.stringify(synthesis.tasks)}`]);
      const id = drop.slice('Handoff created: '.length).trimEnd();
      assert.match(id, uuid);
      assert.equal(drop, `Handoff created: ${id}\n`);
      const route = `/api/handoff/${id}`;
      const pending = await daemon.request(route);
      capture('w2c/handoff/pending-http', pending);
      const { created_at, updated_at, ...created } = body(pending);
      assert.match(created_at, iso);
      assert.match(updated_at, iso);
      assert.deepEqual(created, { id, deliberation_id: 'control-thread', source_session_id: 'source-session',
        synthesis, status: 'pending', auto_execute: true, claimed_by: null, progress: [], result: null });
      const listing = `\n  Handoffs (1):\n\n  ⏳ ${id.slice(0, 8)}  ${'pending'.padEnd(10)}  tasks:1  control-thread  ${created_at}\n\n`;
      assert.equal(await cli('default-list', []), listing);
      assert.equal(await cli('list-pending', ['list', '--status=pending']), listing);
      assert.equal(await cli('list-claimed', ['list', '--status=claimed']), 'No handoffs found.\n');
      assert.equal(await cli('get', ['get', id]), pretty(synthesis));
      assert.equal(await cli('claim', ['claim', id, '--agent=claimant']), `Claimed handoff ${id}\n`);
      assert.equal(await cli('claim-twice', ['claim', id, '--agent=other'], 1, 'Failed: Handoff already claimed\n'), '');
      assert.equal(await cli('bad-transition', ['status', id, 'completed'], 1, 'Failed: Invalid transition: claimed -> completed\n'), '');
      assert.equal(await cli('status-write', ['status', id, 'executing', '--message=stage=one']), `Handoff ${id} -> executing\n`);
      const executing = await daemon.request(route);
      capture('w2c/handoff/executing-http', executing);
      const after = body(executing);
      assert.equal(after.status, 'executing');
      assert.equal(after.claimed_by, 'claimant');
      assert.equal(after.progress.length, 1);
      const progress = after.progress[0];
      assert.match(progress.timestamp, iso);
      assert.deepEqual(progress, { message: 'stage=one', timestamp: progress.timestamp });
      assert.equal(await cli('status-read', ['status', id]), `\n  Handoff: ${id}\n  Status: executing\n`
        + '  Deliberation: control-thread\n  Claimed by: claimant\n  Tasks: 1\n  Summary: platform=fixture\n'
        + `  Progress:\n    - ${progress.timestamp}: stage=one\n\n`);
      const stdin = await daemon.cliStart(['handoff', 'drop']);
      const pipe = { summary: 'piped', tasks: [] };
      stdin.child.stdin.end(jsonLine(pipe));
      const exit = await closed(stdin, 'piped handoff submission');
      capture('w2c/handoff/piped', { ...exit, stdout: stdin.stdout, stderr: stdin.stderr });
      assert.deepEqual(exit, { rc: 0, signal: null });
      assert.equal(text(stdin.stderr), '');
      const pipedId = text(stdin.stdout).slice('Handoff created: '.length).trimEnd();
      assert.match(pipedId, uuid);
      assert.equal(text(stdin.stdout), `Handoff created: ${pipedId}\n`);
      assert.equal(await cli('default-agent', ['claim', pipedId]), `Claimed handoff ${pipedId}\n`);
      const piped = body(await daemon.request(`/api/handoff/${pipedId}`));
      assert.deepEqual([piped.synthesis, piped.source_session_id, piped.claimed_by, piped.status, piped.auto_execute],
        [pipe, 'handoff-env-agent', 'handoff-env-agent', 'claimed', false]);
      await usingCliPty(suite, daemon, ['handoff', 'drop'], async terminal => {
        await until(() => terminal.exit && (windows
          ? windowsPtyText(terminal.stdout).endsWith('| telepty handoff drop\n')
          : terminal.stdout.endsWith('| telepty handoff drop\r\n')), 'complete interactive handoff usage');
        assert.equal(terminal.exit.exitCode, 1);
        assert(!terminal.exit.signal, 'Interactive handoff exited normally');
        const wire = terminal.stdout.replaceAll('\r\n', '\n');
        const stdout = windows ? windowsPtyText(wire) : wire;
        capture('w2c/handoff/tty', { stdout: terminal.stdout, stderr: '', rc: 1, signal: null });
        assert.equal(stdout, 'Usage: telepty handoff drop --summary="..." --tasks=\'[...]\'\n'
          + '  Or pipe JSON: echo \'{"summary":"...","tasks":[...]}\' | telepty handoff drop\n');
      });
    }, { prepare({ env }) { env.TELEPTY_SESSION_ID = 'handoff-env-agent'; } });
  },

  async 'CT-W2C-013'({ suite, capture }) {
    await using(suite, async daemon => {
      const noEnter = '❌ telepty inject always submits after text. Use `telepty enter <session_id>` to send Enter only.\n';
      assert.equal(await command(daemon, capture, 'w2c/guards/no-enter', ['inject', 'unused', 'text', '--no-enter'], 1, noEnter), '');
      for (const flag of ['--approval-file', '--approval-map']) {
        assert.equal(await command(daemon, capture, `w2c/guards/broadcast${flag}`, ['broadcast', flag, 'unused', 'text'], 1,
          jsonLine({ success: false, code: 'APPROVAL_FANOUT_UNSUPPORTED' })), '');
      }
    });
  },

  async 'CT-W2C-014'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'create-options';
      const args = ['allow-create-v1', '--id', sid, '--idle-ttl', '7m', '--', fixtureTool('/bin/sh'), '-c',
        'printf "argv=%s|%s\\n" "$1" "$2"; exec /bin/cat', '_', '--help', 'two words'];
      const run = await daemon.cliStart(args);
      const output = await until(async () => {
        assert.equal(run.child.exitCode, null, 'Create-only wrapper exited before publishing child output');
        const screen = await daemon.request(pathFor(sid, '/screen'));
        return screen.status === 200 && body(screen).screen.includes('argv=--help|two words') && screen;
      }, 'create-only child to publish argv');
      capture('w2c/create-options/screen', output);
      capture('w2c/create-options/cli', { stdout: run.stdout, stderr: run.stderr, rc: null, signal: null, running: true });
      const diagnostic = text(run.stderr);
      if (windows && diagnostic) assert.equal(diagnostic, windowsReadinessWarning, 'Create-only wrapper stderr');
      else assert.equal(diagnostic, '', 'Create-only wrapper stderr');
      assert.equal(body(output).screen, 'argv=--help|two words');
      assert(text(run.stdout).includes(`\x1b]0;⚡ telepty :: ${sid}\x07`), 'Create-only wrapper terminal title');
      const row = windows ? await observeReadyBridge(daemon, sid) : body(await daemon.request(pathFor(sid)));
      assert.deepEqual([row.id, row.type, row.idleTtl, row.idleTtlMs, row.effectiveIdleTtlMs], [sid, 'wrapped', '7m', 420000, 420000]);
    });
  },

  async 'CT-W2C-015'({ suite, capture }) {
    await using(suite, async peer => {
      const sid = 'reply-box';
      await register(peer, sid, { delivery_type: 'mailbox' });
      const denied = await peer.request(pathFor(sid, '/inject'), {
        method: 'POST', body: { prompt: 'ordinary peer payload', from: 'non-orchestrator' },
      });
      capture('w2c/reply-flags/peer-refused', denied);
      assert.deepEqual(body(denied, 403), { success: false, code: 'PEER_INJECT_BLOCKED',
        error: 'Peer-lane inject blocked: not a sanctioned ask-request/ask-reply envelope. Use bin/ask.sh.',
        reason: 'malformed-envelope', sanctioned_channel: 'bin/ask.sh' });
      assert.deepEqual(await mailbox(peer, sid), []);
      const bus = await peer.websocket('/api/bus');
      await waitForLedger(peer);
      await using(suite, async local => {
        local.usePeer('replypeer', peer);
        const out = await command(local, capture, 'w2c/reply-flags/inject', ['inject', `${sid}@replypeer`,
          '--', '--from', 'orchestrator', '--reply-to', 'return-here', '--reply-expected', '--help']);
        const injectId = out.split('\n')[1]?.slice('   inject_id: '.length);
        assert.match(injectId, uuid);
        assert.equal(out, `✅ Context injected successfully into '\x1b[36m${sid}\x1b[0m'.\n   inject_id: ${injectId}\n`);
        const mailbox = await peer.request(pathFor(sid, '/mailbox'));
        capture('w2c/reply-flags/mailbox', mailbox);
        assert.deepEqual(body(mailbox).pending.map(({ payload, from, state }) => ({ payload, from, state })),
          [{ payload: '--help', from: 'orchestrator', state: 'pending' }]);
        const event = await until(() => bus.frames.find(row => row.type === 'inject_queued' && row.inject_id === injectId),
          'queued event with reply expectations');
        const { from, reply_to, reply_expected, target_agent, content_length, content_sha256 } = event;
        assert.deepEqual({ from, reply_to, reply_expected, target_agent, content_length, content_sha256 },
          { from: 'orchestrator', reply_to: 'return-here', reply_expected: true, target_agent: sid,
            content_length: 6, content_sha256: sha256('--help') });
      }, { sharedToken: peer.token });
    });
  },

  async 'CT-W2C-016'({ suite, capture, submitOutcome }) {
    await using(suite, async peer => {
      const sid = 'immediate-submit';
      const wrap = await peer.cliStart(['allow-create-v1', '--id', sid, '--', fixtureTool('/bin/cat')]);
      await until(async () => {
        assert.equal(wrap.child.exitCode, null, 'Submit fixture owner exited');
        const reply = await peer.request(pathFor(sid));
        if (reply.status === 404) return false;
        const row = body(reply);
        return row.healthStatus === 'CONNECTED' && row.transport?.bootstrap?.ready && row.ready;
      }, 'create-only owner ready for immediate submit');
      await waitForLedger(peer);
      await using(suite, async local => {
        local.usePeer('submitpeer', peer);
        const stdout = await command(local, capture, 'w2c/submit/immediate', ['inject', '--submit', '--submit-force',
          '--from', 'orchestrator', `${sid}@submitpeer`, 'fixture submit']);
        const injectId = stdout.split('\n')[1]?.slice('   inject_id: '.length);
        assert.match(injectId, uuid);
        assert.equal(stdout, `✅ Context injected successfully into '\x1b[36m${sid}\x1b[0m'.\n   inject_id: ${injectId}\n`
          + '✅ Enter sent to the session bridge (stage: sent_to_bridge) [forced] — the PTY write is reported '
          + `by the bridge receipt for inject_id ${injectId}; consumption=unknown.\n`);
        if (submitOutcome) assert.equal(submitOutcome({ stdout, stderr: '', rc: 0 }), 'unknown');
      }, { sharedToken: peer.token });
    });
    await using(suite, async daemon => {
      const { readyOwner } = await import('./owner.mjs');
      const id = 'legacy-submit';
      const registration = await register(daemon, id);
      const owner = await readyOwner(daemon, id, registration, capture, 'w2c/submit/legacy');
      await waitForLedger(daemon);
      const stdout = await command(daemon, capture, 'w2c/submit/legacy-cli', ['inject', '--submit', '--submit-force',
        '--from', 'orchestrator', id, 'legacy body']);
      const injectId = stdout.split('\n')[1]?.slice('   inject_id: '.length);
      assert.match(injectId, uuid);
      assert.equal(stdout, `✅ Context injected successfully into '\x1b[36m${id}\x1b[0m'.\n   inject_id: ${injectId}\n`
        + '✅ Submitted via pty_cr [forced] (handed to the session transport; PTY write and consumption unconfirmed by this response).\n');
      assert.equal((await owner.receive('inject')).data, 'legacy body');
      assert.equal((await owner.receive('inject')).data, '\r');
      if (submitOutcome) assert.equal(submitOutcome({ stdout, stderr: '', rc: 0 }), 'unknown');
    });
  },

  async 'CT-W2C-017'({ suite, capture }) {
    await using(suite, async daemon => {
      for (const verb of ['allow', 'enable', 'wrap']) {
        const sid = `alias-${verb}`;
        const run = await daemon.cliStart([verb, '--id', sid, '--idle-ttl', 'off', '--', fixtureTool('/bin/sh'), '-c',
          'printf "argv=%s|%s\\n" "$1" "$2"; exec /bin/cat', '_', '--help', 'two words']);
        const screen = await until(async () => {
          const result = await daemon.request(pathFor(sid, '/screen'));
          return result.status === 200 && body(result).screen.includes('argv=--help|two words') && result;
        }, `${verb} child argv`);
        captureRunning(capture, `w2c/alias/${verb}`, run);
        const diagnostic = text(run.stderr);
        if (windows && diagnostic) assert.equal(diagnostic, windowsReadinessWarning, `${verb} wrapper stderr`);
        else assert.equal(diagnostic, '', `${verb} wrapper stderr`);
        capture(`w2c/alias/${verb}-screen`, screen);
        assert(text(run.stdout).includes(`\x1b]0;⚡ telepty :: ${sid}\x07`), `${verb} owner title`);
        assert.equal(body(screen).screen, 'argv=--help|two words');
        const row = windows ? await observeReadyBridge(daemon, sid) : body(await daemon.request(pathFor(sid)));
        assert.deepEqual([row.id, row.type, row.command, row.idleTtl, row.idleTtlMs, row.effectiveIdleTtlMs],
          [sid, 'wrapped', fixtureTool('/bin/sh'), 'off', null, null]);
      }
    });
  },

  async 'CT-W2C-018'({ suite, capture }) {
    await using(suite, async owner => {
      const sid = 'attach-control';
      await wrapped(owner, capture, 'w2c/attach/owner', 'allow', sid);
      await using(suite, async viewer => {
        viewer.usePeer('attachpeer', owner);
        for (const [label, daemon, ref, suffix] of [
          ['local', owner, sid, ''], ['http-peer', viewer, `${sid}@attachpeer`, ` @ 127.0.0.1:${owner.port}`],
        ]) {
          let replay = '';
          if (windows) {
            // src/transport/websocket.js:558–565 sends one output frame from the owner ring.
            const probe = await owner.websocket(pathFor(sid));
            try {
              const frame = await until(() => probe.frames.find(frame => frame?.type === 'output'), 'viewer replay frame');
              replay = frame.data;
              assert(windowsPtyTitles(replay).includes(fixtureTool('/bin/cat')), 'Replayed Windows child title');
              capture(`w2c/attach/${label}-viewer-replay`, { frame: Buffer.from(JSON.stringify(frame)) });
            } finally {
              probe.socket.terminate();
            }
          }
          const run = await daemon.cliStart(['attach', ref]);
          const banner = `\x1b]0;⚡ telepty :: ${sid}${suffix}\x07\x1b[32mEntered room '${sid}'`
            + `${suffix ? ` (127.0.0.1:${owner.port})` : ''}.\x1b[0m\n\n`;
          const expected = banner + replay;
          // The opening banner is written by the tag. Its replay and resize output come from the owner PTY.
          const hasReplay = output => {
            if (!output.startsWith(banner)) return false;
            const tail = output.slice(banner.length);
            return windowsPtyTitles(tail).includes(fixtureTool('/bin/cat')) &&
              windowsPtyText(tail).trim() === windowsPtyText(replay).trim();
          };
          await until(() => {
            assert.equal(run.child.exitCode, null, `${label} attach exited`);
            const output = text(run.stdout);
            return windows ? hasReplay(output) : output.length >= expected.length;
          }, `${label} attach handoff`);
          captureRunning(capture, `w2c/attach/${label}`, run);
          if (windows) assert(hasReplay(text(run.stdout)), `${label} room banner, replay text and child title`);
          else assert.equal(text(run.stdout), expected);
          assert.equal(text(run.stderr), '');
        }
      }, { sharedToken: owner.token });
      await usingCliPty(suite, owner, ['attach'], async terminal => {
        const prompt = windows ? '\nSelect a session number to attach:' : 'Select a session number to attach: ';
        try {
          await until(() => (windows ? windowsPtyText(terminal.stdout) : terminal.stdout).includes(prompt), 'attach picker prompt');
        } finally {
          if (windows) capture('case-diagnostics/CT-W2C-018/windows-picker-prompt', {
            stdout: terminal.stdout, stderr: '', rc: terminal.exit?.exitCode ?? null, running: !terminal.exit,
          });
        }
        const row = windows
          ? `  [1] ${sid} (Local) - ${fixtureTool('/bin/cat')}\n`
          : `  [1] \x1b[36m${sid}\x1b[0m (\x1b[33mLocal\x1b[0m) - ${fixtureTool('/bin/cat')}`;
        assert((windows ? windowsPtyText(terminal.stdout) : terminal.stdout).includes(row), 'Picker row');
        terminal.pty.write('1\r');
        const title = `\x1b]0;⚡ telepty :: ${sid}\x07\x1b[32mEntered room '${sid}'.\x1b[0m\r\n\r\n`;
        try {
          await until(() => windows
            ? windowsPtyTitles(terminal.stdout).includes(`⚡ telepty :: ${sid}`) &&
              windowsPtyText(terminal.stdout).includes(`Entered room '${sid}'.`)
            : terminal.stdout.includes(title), 'picker selected viewer');
        } finally {
          if (windows) capture('case-diagnostics/CT-W2C-018/windows-selection', {
            stdout: terminal.stdout, stderr: '', rc: terminal.exit?.exitCode ?? null, running: !terminal.exit,
          });
        }
        capture('w2c/attach/picker', { stdout: terminal.stdout, stderr: '', rc: null, signal: null, running: true });
      });
      assert.equal(body(await owner.request(pathFor(sid))).type, 'wrapped');
    });
    await using(suite, async daemon => {
      const { scriptedOwner } = await import('./owner.mjs');
      const id = 'attach-carrier';
      const registration = await register(daemon, id);
      const old = await scriptedOwner(daemon, id, registration, capture, 'w2c/attach/query', { carrier: 'query' });
      const current = await scriptedOwner(daemon, id, registration, capture, 'w2c/attach/header');
      assert.equal(old.binding.input_generation, 1);
      assert.equal(current.binding.input_generation, 2);
      assert(current.binding.owner_generation !== old.binding.owner_generation, 'Owner generation changed');
      assert.deepEqual(await old.closed(), { code: 4001, reason: 'Owner replaced' });
      const stale = await daemon.request(pathFor(id, `?owner_token=${encodeURIComponent(old.token)}`), { method: 'DELETE' });
      capture('w2c/attach/query-stale-delete', stale);
      assert.deepEqual(body(stale), { success: true, status: 'stale-detached' });
      current.send({ type: 'output', data: 'current owner survived stale DELETE' });
      await until(async () => body(await daemon.request(pathFor(id, '/screen'))).screen.includes('current owner survived stale DELETE'),
        'current owner output after stale DELETE');
      const removed = await daemon.request(pathFor(id), { method: 'DELETE', headers: { 'x-telepty-owner-token': current.token } });
      capture('w2c/attach/header-current-delete', removed);
      assert.deepEqual(body(removed), { success: true, status: 'closing' });
      assert.deepEqual(await current.closed(), { code: 1000, reason: 'Session destroyed' });
      await missingSession(daemon, capture, 'w2c/attach/after-delete', id);
    });
    if (!windows) await using(suite, async daemon => {
      const id = 'attach-carrier';
      for (const [arm, args] of [['local', ['attach', id]], ['http-peer', ['attach', `${id}@attachpeer`]], ['picker', ['attach']]]) {
        const label = `w2c/attach/carrier-${arm}`;
        let viewer;
        const responder = await useResponder(suite, daemon, { onAttach(socket, request, token) {
          const url = new URL(request.url, 'http://127.0.0.1');
          const values = url.searchParams.getAll('token');
          const hasExpectedToken = values.length === 1 && values[0] === token;
          const carrier = { method: request.method, route: url.pathname, queryKeys: [...url.searchParams.keys()],
            hasExpectedToken, hostHeaderToken: Object.hasOwn(request.headers, 'x-telepty-token'),
            ownerHeaderToken: Object.hasOwn(request.headers, 'x-telepty-session-token') };
          capture(`${label}/upgrade`, { bytes: Buffer.from(JSON.stringify(carrier)), transport: 'json' });
          assert.deepEqual(carrier, { method: 'GET', route: pathFor(id), queryKeys: ['token'],
            hasExpectedToken: true, hostHeaderToken: false, ownerHeaderToken: false });
          assert.equal(viewer, undefined);
          viewer = socket;
        } });
        const opened = output => until(() => viewer && output().includes(`Entered room '${id}'`), `${arm} attach carrier`);
        try {
          if (arm === 'picker') await responder.attachPicker(async terminal => {
            await until(() => terminal.stdout.includes('Select a session number to attach: '), 'carrier picker prompt');
            assert(terminal.stdout.includes(`  [1] \x1b[36m${id}\x1b[0m (\x1b[33mLocal\x1b[0m) - fixture`));
            terminal.selectFirst();
            await opened(() => terminal.stdout);
            viewer.close(1000);
            const exit = await until(() => terminal.exit, 'carrier picker close');
            capture(`${label}/cli`, { transport: 'pty', bytes: Buffer.from(terminal.stdout) });
            assert.equal(exit.exitCode, 0);
          });
          else {
            const run = responder.cliStart(args);
            await opened(() => text(run.stdout));
            viewer.close(1000);
            let result;
            let failure;
            run.done.then(value => { result = value; }, error => { failure = error; });
            await until(() => { if (failure) throw failure; return result; }, 'carrier viewer close');
            capture(`${label}/cli`, result);
            assert.deepEqual([result.rc, result.signal, text(result.stderr)], [0, null, '']);
          }
        } finally { await responder.close(); }
      }
    });
    if (windows) await using(suite, async daemon => {
      const id = 'attach-carrier';
      for (const [arm, args] of [['local', ['attach', id]], ['http-peer', ['attach', `${id}@attachpeer`]], ['picker', ['attach']]]) {
        const label = `w2c/attach/windows-carrier-${arm}`;
        let viewer;
        const responder = await useResponder(suite, daemon, { onAttach(socket, request, token) {
          const url = new URL(request.url, 'http://127.0.0.1');
          const values = url.searchParams.getAll('token');
          const carrier = { method: request.method, route: url.pathname, queryKeys: [...url.searchParams.keys()],
            hasExpectedToken: values.length === 1 && values[0] === token,
            hostHeaderToken: Object.hasOwn(request.headers, 'x-telepty-token'),
            ownerHeaderToken: Object.hasOwn(request.headers, 'x-telepty-session-token') };
          capture(`${label}/upgrade`, { bytes: Buffer.from(JSON.stringify(carrier)), transport: 'json' });
          assert.deepEqual(carrier, { method: 'GET', route: pathFor(id), queryKeys: ['token'],
            hasExpectedToken: true, hostHeaderToken: false, ownerHeaderToken: false });
          assert.equal(viewer, undefined);
          viewer = socket;
        } });
        const opened = output => until(() => viewer && output().includes(`Entered room '${id}'`), `${arm} Windows attach carrier`);
        try {
          if (arm === 'picker') {
            await responder.attachPicker(async terminal => {
              await until(() => windowsPtyText(terminal.stdout).includes('\nSelect a session number to attach:'), 'Windows carrier picker prompt');
              assert(windowsPtyText(terminal.stdout).includes(`  [1] ${id} (Local) - fixture\n`));
              terminal.selectFirst();
              await opened(() => windowsPtyText(terminal.stdout));
              viewer.close(1000);
              const exit = await until(() => terminal.exit, 'Windows carrier picker close');
              capture(`${label}/cli`, { transport: 'pty', bytes: Buffer.from(terminal.stdout) });
              assert.equal(exit.exitCode, 0);
            });
          } else {
            const run = responder.cliStart(args);
            await opened(() => text(run.stdout));
            viewer.close(1000);
            let result;
            let failure;
            run.done.then(value => { result = value; }, error => { failure = error; });
            await until(() => { if (failure) throw failure; return result; }, 'Windows carrier viewer close');
            capture(`${label}/cli`, result);
            assert.deepEqual([result.rc, result.signal, text(result.stderr)], [0, null, '']);
          }
        } finally { await responder.close(); }
      }
    });
  },

  async 'CT-W2C-019'({ suite, capture }) {
    await using(suite, async daemon => {
      await register(daemon, 'enter-box', { delivery_type: 'mailbox' });
      assert.equal(await command(daemon, capture, 'w2c/enter/send', ['enter', 'enter-box']),
        "✅ Enter sent successfully into '\x1b[36menter-box\x1b[0m'.\n");
      const readback = await daemon.request(pathFor('enter-box', '/mailbox'));
      capture('w2c/enter/mailbox', readback);
      assert.deepEqual(body(readback).pending.map(({ to, payload, state }) => ({ to, payload, state })),
        [{ to: 'enter-box', payload: '', state: 'pending' }]);
      const tty = 'enter-terminal';
      await wrapped(daemon, capture, 'w2c/enter/wrapper', 'allow', tty,
        [fixtureTool('/bin/sh'), '-c', 'IFS= read -r line; printf "enter=<%s>\\n" "$line"; exec /bin/cat']);
      assert.equal(await command(daemon, capture, 'w2c/enter/pty', ['enter', tty]),
        `✅ Enter sent successfully into '\x1b[36m${tty}\x1b[0m'.\n`);
      const screen = await until(async () => {
        const result = await daemon.request(pathFor(tty, '/screen'));
        return body(result).screen.includes('enter=') && result;
      }, 'wrapped child to receive an empty line');
      capture('w2c/enter/pty-screen', screen);
      assert.equal(body(screen).screen, 'enter=<>');
      assert.equal(await command(daemon, capture, 'w2c/enter/missing', ['enter', 'missing-enter'], 1,
        "❌ Session 'missing-enter' was not found on any discovered host.\n"), '');
      // A registered SSH target is resolved before discovery. Its deliberately invalid address
      // lets the accepted tier reach SSH validation without starting ssh or opening a socket.
      fs.writeFileSync(path.join(daemon.state, 'peers.json'), jsonLine({ peers: { licensepeer: { transport: 'ssh', target: '-invalid' } } }));
      const directory = path.join(daemon.home, '.aigentry');
      fs.mkdirSync(directory, { recursive: true });
      const denial = '⚠️  Requires Pro tier\n   Upgrade: https://aigentry.dev/upgrade\n';
      const enter = (label, rc, err) => command(daemon, capture, `w2c/enter/license-${label}`,
        ['enter', 'unused@licensepeer'], rc, err);
      assert.equal(await enter('absent', 1, denial), '');
      for (const [label, bytes, rc, err] of [
        ['malformed', '{', 1, denial], ['expired', jsonLine({ tier: 'pro', expires_at: '2000-01-01T00:00:00.000Z' }), 1, denial],
        ['ignored-signature', jsonLine({ tier: 'pro', signature: 'fixture-invalid' }), 0, '❌ Invalid SSH target.\n'],
      ]) {
        fs.writeFileSync(path.join(directory, 'license.json'), bytes, { mode: 0o600 });
        assert.equal(await enter(label, rc, err), '');
      }
    });
  },

  async 'CT-W2C-020'({ suite, capture }) {
    await using(suite, async daemon => {
      assert.equal(await command(daemon, capture, 'w2c/reply/no-sender', ['reply', 'answer'], 1,
        '❌ TELEPTY_SESSION_ID env var is required for reply command\n'), '');
    });
    await using(suite, async daemon => {
      const options = { delivery_type: 'mailbox' };
      await register(daemon, 'reply-self', options);
      await register(daemon, 'orchestrator', options);
      assert.equal(await command(daemon, capture, 'w2c/reply/no-return', ['reply', 'answer'], 1,
        "❌ No pending reply-to found for session 'reply-self'\n"), '');
      await enqueue(daemon, 'reply-self', 'question', { from: 'orchestrator', reply_to: 'orchestrator' });
      assert.equal(await command(daemon, capture, 'w2c/reply/send', ['reply', 'two', 'words']),
        "✅ Reply sent to claimed return locator '\x1b[36morchestrator\x1b[0m' (unverified).\n");
      const answer = await daemon.request(pathFor('orchestrator', '/mailbox'));
      capture('w2c/reply/mailbox', answer);
      assert.deepEqual(body(answer).pending.map(({ from, payload, state }) => ({ from, payload, state })),
        [{ from: 'reply-self', payload: 'two words', state: 'pending' }]);
      assert.equal(body(await daemon.request(pathFor('orchestrator'))).lastInjectReplyTo, 'reply-self');
      for (const [label, locator, message] of [
        ['ambiguous', 'foreign', 'REPLY_AMBIGUOUS_SENDER: cross-host return has no host-qualified locator. Supply an explicit registered peer return locator.'],
        ['unknown-peer', 'worker@reply-fixture.invalid', 'REPLY_UNKNOWN_CLAIMED_PEER: the unverified return locator does not name a registered peer.'],
      ]) {
        await enqueue(daemon, 'reply-self', 'foreign question', { from: 'orchestrator', reply_to: locator, claimed_cross_host: true });
        assert.equal(await command(daemon, capture, `w2c/reply/${label}`, ['reply', 'answer'], 1, `❌ ${message}\n`), '');
      }
    }, { prepare({ env }) { env.TELEPTY_SESSION_ID = 'reply-self'; } });
  },

  async 'CT-W2C-021'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'report-box';
      await register(daemon, sid, { delivery_type: 'mailbox' });
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/report/${label}`, ['status-report', ...args], rc, err);
      for (const [label, taskFlag, opts, expected] of [
        ['explicit', '--task', ['--id', sid, '--phase', 'working', '--blocker', 'waiting', '--thread-id', 'thread',
          '--source', 'fixture', '--seq', '7', '--needs-input'],
        { phase: 'working', current_task: 'write contract', blocker: 'waiting', thread_id: 'thread', source: 'fixture', seq: 7, needs_input: true }],
        ['env', '--current-task', ['--phase', 'done'],
          { phase: 'done', current_task: 'write contract', blocker: null, thread_id: null, source: 'self_report', seq: 8, needs_input: false }],
      ]) {
        assert.equal(await cli(label, [...opts, taskFlag, 'write contract']),
          `✅ Session state reported for '\x1b[36m${sid}\x1b[0m' (${expected.phase}).\n`);
        const state = await daemon.request(pathFor(sid, '/state'));
        capture(`w2c/report/${label}-state`, state);
        assert.deepEqual(body(state).self_report, expected);
        assert.equal(body(state).completion.completion_fact, null);
        const status = await command(daemon, capture, `w2c/report/${label}-status`, ['status', ...(label === 'explicit' ? [sid] : [])]);
        assert(status.startsWith(`\n  Session: \x1b[36m${sid}\x1b[0m\n  Activity observation: `), 'Status session and observation header');
        const afterObservation = status.slice(status.indexOf('  Completion fact:'));
        assert.equal(afterObservation, '  Completion fact: none observed\n  Outcome protocol: unavailable (Stage B deferred: #816, #817)\n'
          + `\n  Self-report:\n    Phase: ${expected.phase}\n    Task: write contract\n`
          + (expected.needs_input ? '    Blocker: \x1b[31mwaiting\x1b[0m\n    Needs input: \x1b[35myes\x1b[0m\n' : '') + '\n');
      }
      assert.equal(await cli('invalid-seq', ['--phase', 'working', '--seq', '-1'], 1, '❌ --seq must be a non-negative integer.\n'), '');
      assert.equal(await cli('missing-task-value', ['--phase', 'working', '--task'], 1, '❌ --task requires a value.\n'), '');
      // An HTTP peer is intentionally NOT remote under isRemoteSession(). The synthetic SSH
      // entry makes the CLI take the refusal before any SSH command or network request.
      const peerFile = path.join(daemon.state, 'peers.json');
      fs.writeFileSync(peerFile, jsonLine({ peers: { statuspeer: { transport: 'ssh', target: '-invalid' } } }),
        { flag: 'wx', mode: 0o600 });
      try {
        assert.equal(await cli('remote-refused', ['--id', 'remote@statuspeer', '--phase', 'working'], 1,
          '❌ telepty status-report currently supports local daemon sessions only.\n'), '');
      } finally {
        fs.unlinkSync(peerFile);
      }

      const { scriptedOwner } = await import('./owner.mjs');
      const liveId = 'activity-owner';
      const registration = await register(daemon, liveId, { command: 'claude' });
      const owner = await scriptedOwner(daemon, liveId, registration, capture, 'w2c/report/activity');
      const idleBudget = 'precondition: idle timeout (5000 ms) elapsed before reading output_observed';
      const observed = kind => until(async () => {
        const result = await daemon.request(pathFor(liveId, '/state'));
        const observation = body(result).activity_observation;
        if (kind === 'output_observed' && observation.kind === 'pty_quiet' && observation.cause === 'silence_timeout'
            && observation.last_output_preview === 'fixture plain output') {
          capture('w2c/report/output-observed-after-idle', result);
          assert(false, idleBudget);
        }
        return observation.kind === kind && result;
      }, `${kind} activity evidence`);
      const render = async (kind, cause, color, emoji) => {
        const result = await observed(kind);
        capture(`w2c/report/${kind}-state`, result);
        const status = await command(daemon, capture, `w2c/report/${kind}-status`, ['status', liveId]);
        if (kind === 'output_observed') {
          assert(!status.includes('  Activity observation: \x1b[90m· pty_quiet\x1b[0m\n  Cause: silence_timeout\n'), idleBudget);
        }
        assert(status.includes(`  Activity observation: ${color}${emoji} ${kind}\x1b[0m\n  Cause: ${cause}\n`));
        return status;
      };
      owner.send({ type: 'output', data: 'fixture plain output' });
      assert((await render('output_observed', 'output_received', '\x1b[36m', '🔨'))
        .includes('  Last output: "fixture plain output"\n'));
      assert.match(await render('pty_quiet', 'silence_timeout', '\x1b[90m', '·'), /  Silence: \d+\.\ds\n/);
      owner.send({ type: 'output', data: 'Error: fixture fault\r\n'.repeat(3) });
      assert((await render('repeated_error_pattern_observed', 'repeated_error_pattern', '\x1b[31m', '🔴'))
        .includes('  Error repeats: 3\n'));
    }, { prepare({ env }) { env.TELEPTY_SESSION_ID = 'report-box'; } });
  },

  async 'CT-W2C-022'({ suite, capture }) {
    await using(suite, async daemon => {
      for (const sid of ['multi-a', 'multi-b', 'multi-spare']) await register(daemon, sid, { delivery_type: 'mailbox' });
      for (const flag of ['--approval-file', '--approval-map']) {
        assert.equal(await command(daemon, capture, `w2c/multicast/${flag}`, ['multicast', 'multi-a', flag, 'unused', 'text'], 1,
          jsonLine({ success: false, code: 'APPROVAL_FANOUT_UNSUPPORTED' })), '');
      }
      assert.equal(await command(daemon, capture, 'w2c/multicast/help', ['multicast', '--help']),
        'Usage: telepty multicast <id1,id2,...> "<prompt text>"\n\n'
        + 'Inject prompt text into multiple sessions. Use `--` before the prompt to send\n'
        + 'a payload that starts with a hyphen: telepty multicast id1,id2 -- --help\n');
      assert.equal(await command(daemon, capture, 'w2c/multicast/send', ['multicast', 'multi-a, multi-b', '--', '--help']),
        '✅ Context multicasted successfully to 2 session(s).\n');
      for (const sid of ['multi-a', 'multi-b', 'multi-spare']) {
        const result = await daemon.request(pathFor(sid, '/mailbox'));
        capture(`w2c/multicast/${sid}`, result);
        assert.deepEqual(body(result).pending.map(row => row.payload), sid === 'multi-spare' ? [] : ['--help']);
      }
      await using(suite, async peer => {
        await register(peer, 'multi-remote', { delivery_type: 'mailbox' });
        await register(peer, 'multi-offline');
        daemon.usePeer('multipeer', peer);
        const failure = `⚠️ Failed to inject into 1 session(s): multi-offline@127.0.0.1:${peer.port}`
          + ' [DISCONNECTED] Session owner is disconnected.\n';
        assert.equal(await command(daemon, capture, 'w2c/multicast/grouped',
          ['multicast', 'multi-a,multi-remote@multipeer,multi-offline@multipeer', 'grouped'], 0, failure),
        '✅ Context multicasted successfully to 2 session(s).\n');
        assert.deepEqual((await mailbox(daemon, 'multi-a')).map(row => row.payload), ['--help', 'grouped']);
        assert.deepEqual((await mailbox(peer, 'multi-remote')).map(row => row.payload), ['grouped']);
      }, { sharedToken: daemon.token });
    });
  },

  async 'CT-W2C-023'({ suite, capture }) {
    await using(suite, async daemon => {
      const cli = (label, args, stderr) => command(daemon, capture, `w2c/broadcast/${label}`, ['broadcast', ...args], 0, stderr);
      assert.equal(await cli('empty', ['empty'], '⚠️ No session received this broadcast — nothing was sent.\n'), '');
      await register(daemon, 'broadcast-box', { delivery_type: 'mailbox' });
      await register(daemon, 'broadcast-disconnected');
      const failed = '⚠️ Failed to inject into 1 session(s): broadcast-disconnected@127.0.0.1 [DISCONNECTED] Session owner is disconnected.\n';
      const success = '✅ Context broadcasted successfully to 1 active session(s).';
      assert.equal(await cli('literal', ['--', '--help'], failed), `${success}\n`);
      const file = path.join(daemon.home, 'broadcast-fixture.md');
      fs.writeFileSync(file, 'reference from file\n');
      const expected = ['--help'];
      for (const [label, args, bytes, suffix] of [
        ['inline', ['--ref', 'inline reference'], 'inline reference', ''],
        ['file', ['--ref', file, 'follow the referral'], 'reference from file\n', ' follow the referral'],
      ]) {
        const name = `${sha256(bytes)}.md`;
        const ref = `~/.telepty/shared/${name}`;
        assert.equal(await cli(label, args, failed), `${success} (ref: ${ref})\n`);
        assert.equal(fs.readFileSync(path.join(daemon.state, 'shared', name), 'utf8'), bytes);
        expected.push(`[context-ref] Read ${ref} and use it as the source of truth for this task.${suffix}`);
      }
      const output = await daemon.request(pathFor('broadcast-box', '/mailbox'));
      capture('w2c/broadcast/receiver', output);
      assert.deepEqual(body(output).pending.map(row => row.payload), expected);
      await using(suite, async peer => {
        await register(peer, 'broadcast-peer-box', { delivery_type: 'mailbox' });
        daemon.usePeer('broadcastpeer', peer);
        const bytes = 'reference staged on both fixtures';
        const name = `${sha256(bytes)}.md`;
        const ref = `~/.telepty/shared/${name}`;
        assert.equal(await cli('peer-ref', ['--ref', bytes], failed),
          `✅ Context broadcasted successfully to 2 active session(s). (ref: ${ref})\n`);
        assert.equal(fs.readFileSync(path.join(peer.state, 'shared', name), 'utf8'), bytes);
        assert.deepEqual((await mailbox(peer, 'broadcast-peer-box')).map(row => row.payload),
          [`[context-ref] Read ${ref} and use it as the source of truth for this task.`]);
      }, { sharedToken: daemon.token });
    });
  },

  async 'CT-W2C-024'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'delete-owner';
      const owner = await wrapped(daemon, capture, 'w2c/delete/owner', 'allow', sid);
      const row = body(await daemon.request(pathFor(sid)));
      assert.equal(row.ownerPid, owner.child.pid, 'Delete target owner is the fixture child');
      assert.equal(owner.child.kill(0), true, 'Wrapped delete owner is live');
      assert.equal(await command(daemon, capture, 'w2c/delete/command', ['delete', sid]),
        `✅ Session '\x1b[36m${sid}\x1b[0m' deleted.\n`);
      await missingSession(daemon, capture, 'w2c/delete/removed', sid);
      const exit = await closed(owner, 'wrapped owner to exit after DELETE');
      capture('w2c/delete/owner-exit', { ...exit, stdout: owner.stdout, stderr: owner.stderr });
      assert.deepEqual(exit, { rc: 0, signal: null });
      assert.match(text(owner.stderr).split('\n').at(-2),
        /^\[allow\] Session teardown not confirmed \((?:HTTP 404|timed out)\)\.$/, 'Wrapped owner teardown diagnostic');
      assert.equal(await command(daemon, capture, 'w2c/delete/absent', ['delete', sid], 1,
        `❌ Session '${sid}' not found.\n`), '');
      const spawned = 'delete-native';
      const marker = path.join(daemon.home, 'delete-native-exit');
      const script = 'process.on("SIGHUP", () => { require("node:fs").writeFileSync(process.argv[1], "SIGHUP\\n"); '
        + 'process.exit(0); }); setInterval(() => {}, 1000); console.log("delete-native-ready");';
      assert.equal(await command(daemon, capture, 'w2c/delete/native-spawn', ['spawn', '--id', spawned, '--background', '--',
        process.execPath, '-e', script, marker]), `✅ Session '${spawned}' spawned in background.\n`);
      await until(async () => body(await daemon.request(pathFor(spawned, '/screen'))).screen === 'delete-native-ready',
        'daemon-spawned child installed its signal handler');
      assert.equal(body(await daemon.request(pathFor(spawned))).type, 'spawned');
      assert.equal(await command(daemon, capture, 'w2c/delete/native-command', ['delete', spawned]),
        `✅ Session '\x1b[36m${spawned}\x1b[0m' deleted.\n`);
      await missingSession(daemon, capture, 'w2c/delete/native-removed', spawned);
      const observedSignal = await until(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === 'SIGHUP\n',
        'native PTY SIGHUP marker');
      assert.equal(observedSignal, true);
    });
  },

  async 'CT-W2C-025'({ suite, capture }) {
    for (const [label, args, signal] of [['graceful', ['--timeout', '5'], 'SIGTERM'], ['force', ['--force'], 'SIGKILL'],
      ['escalated', ['--timeout', '1'], 'SIGKILL']]) {
      await usingSignalChild(suite, async (daemon, target) => {
        const sid = `kill-${label}`;
        await register(daemon, sid, { owner_pid: target.pid });
        const row = body(await daemon.request(pathFor(sid)));
        assert.deepEqual([row.type, row.ownerPid, row.ptyPid], ['wrapped', target.pid, null]);
        const bus = await daemon.websocket('/api/bus');
        if (label === 'graceful') {
          assert.equal(await command(daemon, capture, 'w2c/kill/invalid-timeout', ['kill', sid, '--timeout', '-1'], 1,
            '❌ --timeout must be a non-negative number of seconds.\n'), '');
          assert.equal(await command(daemon, capture, 'w2c/kill/owned-refusal', ['kill', sid, '--owned'], 1,
            '❌ Error: Kill requires the current session credential.\n'), '');
          assert.equal(await command(daemon, capture, 'w2c/kill/missing', ['kill', 'never-registered'], 1,
            "❌ Session 'never-registered' not found.\n"), '');
          assert.equal(body(await daemon.request(pathFor(sid))).ownerPid, target.pid);
        }
        target.alive();
        const escalated = !windows && label === 'escalated';
        assert.equal(await command(daemon, capture, `w2c/kill/${label}`, ['kill', sid, ...args]),
          `✅ Session '\x1b[36m${sid}\x1b[0m' killed${escalated ? ' (escalated)' : ''}.\n`);
        await target.exited(signal, result => capture(`w2c/kill/${label}-windows-exit`, {
          bytes: Buffer.from(JSON.stringify(result)),
        }));
        await missingSession(daemon, capture, `w2c/kill/${label}-removed`, sid);
        const event = await until(() => bus.frames.find(frame => frame.type === 'session_closed' && frame.session_id === sid),
          `${label} kill lifecycle event`);
        assert.deepEqual([event.reason, event.force, event.pid, event.signal, event.escalated, event.source],
          ['manual', label === 'force', target.pid, label === 'force' ? 'SIGKILL' : 'SIGTERM', escalated, 'cli']);
      }, { ignoreTerm: label === 'escalated' });
    }
    await usingSignalChild(suite, async (daemon, target) => {
      const sid = 'kill-owned';
      const registration = await register(daemon, sid, { owner_pid: target.pid });
      await using(suite, async caller => {
        caller.usePeer('ownedpeer', daemon);
        assert.equal(body(await daemon.request(pathFor(sid))).ownerPid, target.pid);
        target.alive();
        assert.equal(await command(caller, capture, 'w2c/kill/owned', ['kill', `${sid}@ownedpeer`, '--owned', '--force']),
          `✅ Session '\x1b[36m${sid}\x1b[0m' killed.\n`);
        await target.exited('SIGKILL');
        await missingSession(daemon, capture, 'w2c/kill/owned-removed', sid);
      }, { sharedToken: daemon.token, prepare({ env }) {
        env.TELEPTY_SESSION_TOKEN = registration.session_token;
        env.TELEPTY_SESSION_ORIGIN = `http://127.0.0.1:${daemon.port}`;
      } });
    });
  },

  async 'CT-W2C-026'({ suite, capture }) {
    const old = new Date(Date.now() - 90 * 60000).toISOString();
    const oldMs = Date.parse(old);
    const dry = '✅ Dry run: no ghost sessions found.\n';
    await using(suite, async daemon => {
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/clean/${label}`, ['clean', ...args], rc, err);
      assert.equal(await cli('empty', []), 'No sessions found.\n');
      await register(daemon, 'clean-created', { delivery_type: 'mailbox', created_at: old });
      await register(daemon, 'clean-idle', { delivery_type: 'mailbox', last_activity_at: old });
      assert.equal(await cli('no-ghosts', ['--dry-run']), dry);
      for (const [label, flags, sid, field] of [
        ['created', [], 'clean-created', 'createdAt'], ['idle', ['--idle'], 'clean-idle', 'lastActivityAt'],
      ]) {
        const before = Date.now();
        const out = await cli(label, ['--dry-run', '--older-than', '1h', ...flags]);
        const after = Date.now();
        const render = age => `  Would remove: \x1b[36m${sid}\x1b[0m (${field}, ${age}m old)\n`
          + '✅ Dry run: 1 session(s) would be removed.\n';
        const age = Number(out.match(/, (\d+)m old\)/)?.[1]);
        assert(out === render(age), `${label} dry run exact target and age format`);
        assertStampInWindow('clean-' + label, age * 60000, before - oldMs, after - oldMs, 0,
          `${label} dry run exact age`, { resolutionMs: 60000, endpointsOnly: true });
        assert.deepEqual(body(await daemon.request('/api/sessions')).map(row => row.id).sort(), ['clean-created', 'clean-idle']);
      }
      await register(daemon, 'clean-ghost');
      assert.equal(await cli('ghost-dry', ['--idle', '--dry-run']),
        '  Would remove ghost: \x1b[36mclean-ghost\x1b[0m (DISCONNECTED)\n✅ Dry run: 1 ghost session(s) would be removed.\n');
      assert.equal(body(await daemon.request(pathFor('clean-ghost'))).healthStatus, 'DISCONNECTED');
      assert.equal(await cli('ghost-mutate', []), '  🗑  Removed ghost: \x1b[36mclean-ghost\x1b[0m (DISCONNECTED)\n✅ Cleaned 1 ghost session(s).\n');
      await missingSession(daemon, capture, 'w2c/clean/ghost-removed', 'clean-ghost');
      assert.equal(await cli('invalid-age', ['--older-than', 'off'], 1,
        '❌ --older-than must be a duration like 30m, 1h, or 2d.\n'), '');
    });
    await using(suite, async daemon => {
      await register(daemon, 'clean-protected', { created_at: old, require_owner_proof: true });
      const denial = `❌ Local telepty daemon (port ${daemon.port}) REFUSED this CLI's credentials on kill clean-protected (HTTP 403). `
        + 'The daemon is running — this is a credential mismatch, not an absence.\n  '
        + 'The local daemon is running and REFUSED this token. It freezes the token at start, by design, '
        + 'so a rotated ~/.telepty/config.json needs a daemon restart to take effect.\n';
      assert.equal(await command(daemon, capture, 'w2c/clean/protected', ['clean', '--older-than', '1h'], 1, denial),
        '⚠️ Cleaned 0 — the daemon refused 1 removal(s).\n');
      assert.equal(body(await daemon.request(pathFor('clean-protected'))).id, 'clean-protected');
    });
    for (const [label, field, registration, flags, reason] of [
      ['idle', 'lastActivityAt', { last_activity_at: old }, ['--idle'], 'CLEAN_IDLE_OLDER_THAN'],
      ['created', 'createdAt', { created_at: old }, [], 'CLEAN_OLDER_THAN'],
    ]) {
      await usingSignalChild(suite, async (daemon, target) => {
        const sid = 'clean-aged-owner';
        const bus = await daemon.websocket('/api/bus');
        await register(daemon, sid, { ...registration, owner_pid: target.pid });
        await register(daemon, 'clean-keep', { delivery_type: 'mailbox' });
        const row = body(await daemon.request(pathFor(sid)));
        assert.deepEqual([row.type, row.ownerPid, row.ptyPid, row[field]], ['wrapped', target.pid, null, old]);
        target.alive();
        assert.equal(await command(daemon, capture, `w2c/clean/mutate-aged-${label}`, ['clean', ...flags, '--older-than', '1h']),
          `  🗑  Removed session: \x1b[36m${sid}\x1b[0m (${field})\n✅ Cleaned 1 session(s).\n`);
        await target.exited('SIGTERM', result => capture(`w2c/clean/${label}-windows-exit`, {
          bytes: Buffer.from(JSON.stringify(result)),
        }));
        await missingSession(daemon, capture, `w2c/clean/aged-removed-${label}`, sid);
        assert.deepEqual(body(await daemon.request('/api/sessions')).map(row => row.id), ['clean-keep']);
        const event = await until(() => bus.frames.find(frame => frame.type === 'session_closed' && frame.session_id === sid), 'clean kill event');
        assert.deepEqual([event.reason, event.force, event.pid, event.signal, event.escalated, event.source],
          [reason, false, target.pid, 'SIGTERM', false, 'clean']);
        assert.equal(await command(daemon, capture, `w2c/clean/aged-none-${label}`, ['clean', ...flags, '--older-than', '1h']),
          `✅ No ${flags.length ? 'idle ' : ''}sessions older than 1h found.\n`);
      });
    }
  },

  async 'CT-W2C-027'({ suite, capture }) {
    await using(suite, async daemon => {
      const original = await register(daemon, 'before-rename');
      await register(daemon, 'occupied');
      assert.equal(await command(daemon, capture, 'w2c/rename/collision', ['rename', 'before-rename', 'occupied'], 0,
        "❌ Error: Session ID 'occupied' is already in use.\n"), '');
      const refused = await daemon.request(pathFor('before-rename'), { method: 'PATCH', body: { new_id: 'occupied' } });
      capture('w2c/rename/collision-http', refused);
      assert.deepEqual(body(refused, 409), { error: "Session ID 'occupied' is already in use." });
      assert.equal(body(await daemon.request(pathFor('before-rename'))).session_epoch, original.session_epoch);
      assert.equal(await command(daemon, capture, 'w2c/rename/success', ['rename', 'before-rename', 'after-rename']),
        "✅ Session renamed: '\x1b[36mbefore-rename\x1b[0m' → '\x1b[36mafter-rename\x1b[0m'\n");
      await missingSession(daemon, capture, 'w2c/rename/old-id', 'before-rename');
      const result = await daemon.request(pathFor('after-rename'));
      capture('w2c/rename/new-id', result);
      const row = body(result);
      assert.deepEqual([row.id, row.session_epoch, row.type, row.command], ['after-rename', original.session_epoch, 'wrapped', 'fixture']);
    });
  },

  async 'CT-W2C-028'({ suite, capture }) {
    await using(suite, async daemon => {
      const sid = 'thread-member';
      for (const id of [sid, 'thread-spare']) await register(daemon, id, { delivery_type: 'mailbox' });
      const cli = (label, args, rc, err) => command(daemon, capture, `w2c/deliberate/${label}`, ['deliberate', ...args], rc, err);
      const help = await cli('help', ['--help']);
      assert.equal(help, globalHelp, 'Exact deliberate global help');
      assert.equal(await cli('empty', ['status']), 'No deliberation threads found.\n');
      assert.equal(await cli('missing-session', ['--topic', 'Missing participant', '--sessions', 'unknown'], 1,
        'Warning: Sessions not found: unknown\nNo target sessions found.\n'), '');
      const file = path.join(daemon.home, 'thread-context.md');
      assert.equal(await cli('missing-context', ['--topic', 'No context', '--sessions', sid, '--context', file], 1,
        `Failed to read context file: ENOENT: no such file or directory, open '${file}'\n`), '');
      fs.writeFileSync(file, 'Fixture context goes here.\n');
      const out = await cli('open', ['--topic', 'Contract review', '--sessions', sid, '--context', file]);
      const id = out.split('\n').find(line => line.startsWith('Thread ID: '))?.slice('Thread ID: '.length);
      assert.match(id, uuid);
      assert.equal(out, `\nStarting deliberation thread ${id.slice(0, 8)}...\nTopic: Contract review\nParticipants: 1\n\n`
        + `  ✅ Injected to ${sid}\n\nDeliberation started: 1 injected, 0 failed\nThread ID: ${id}\n`
        + `Monitor: telepty deliberate status ${id}\nEnd: telepty deliberate end ${id}\n`);
      const thread = await daemon.request(`/api/threads/${id}`);
      capture('w2c/deliberate/thread-wire', thread);
      const { created_at, updated_at, ...state } = body(thread);
      assert.match(created_at, iso);
      assert.match(updated_at, iso);
      assert.deepEqual(state, { id, topic: 'Contract review', orchestrator_session_id: null, participant_session_ids: [sid],
        context: 'Fixture context goes here.\n', status: 'active', message_count: 0, closed_at: null });
      const [message] = await mailbox(daemon, sid);
      assert.equal((await mailbox(daemon, sid)).length, 1);
      assert(message.payload.includes(`**Thread ID:** ${id}\n**Topic:** Contract review\n`), 'Participant prompt identifies the thread');
      assert(message.payload.includes('### Context\nFixture context goes here.\n\n'), 'Participant prompt contains supplied context');
      assert.deepEqual(await mailbox(daemon, 'thread-spare'), []);
      assert.equal(await cli('list', ['status']), `\n  Deliberation Threads (1):\n\n  🟢 ${id.slice(0, 8)}  active    msgs:0  participants:1  "Contract review"\n\n`);
      const detail = `\n  Thread: ${id}\n  Topic: Contract review\n  Status: active\n  Orchestrator: (none)\n`
        + `  Participants: ${sid}\n  Messages: 0\n  Created: ${created_at}\n`;
      assert.equal(await cli('status', ['status', id]), `${detail}\n`);
      assert.equal(await cli('end', ['end', id]), `Deliberation thread ${id} closed.\n`);
      const closed = body(await daemon.request(`/api/threads/${id}`));
      assert.equal(closed.status, 'closed');
      assert.match(closed.closed_at, iso);
      assert.equal(closed.closed_at, closed.updated_at);
      assert.equal(await cli('closed', ['status', id]), `${detail.replace('Status: active', 'Status: closed')}  Closed: ${closed.closed_at}\n\n`);
      assert.equal(await cli('end-absent', ['end', 'missing'], 1, 'Error: Thread not found\n'), '');
      const defaults = await cli('default-participants', ['--topic', 'Default participants']);
      const defaultId = defaults.split('\n').find(line => line.startsWith('Thread ID: '))?.slice('Thread ID: '.length);
      assert.match(defaultId, uuid);
      assert(defaults.includes('Participants: 2\n') && defaults.includes('Deliberation started: 2 injected, 0 failed\n'),
        'Default participant count and delivery');
      const implicit = body(await daemon.request(`/api/threads/${defaultId}`));
      assert.deepEqual([implicit.topic, implicit.context, implicit.participant_session_ids], ['Default participants', null, [sid, 'thread-spare']]);
      assert.equal((await mailbox(daemon, 'thread-spare')).length, 1, 'Default discovery delivered to spare');
    });
  },

  async 'CT-W2C-029'({ suite, capture }) {
    const banner = '\x1b[36m👂 Listening to the telepty event bus...\x1b[0m\n';
    for (const [label, args, prefix] of [['default', [], banner], ['json', ['--json'], '']]) {
      await using(suite, async daemon => {
        const connections = text(daemon.stdout).split('[BUS] New agent connected to event bus\n').length;
        const run = await daemon.cliStart(['listen', ...args]);
        await until(() => text(daemon.stdout).split('[BUS] New agent connected to event bus\n').length > connections, `${label} listener to connect`);
        const sid = `listen-${label}`;
        await register(daemon, sid);
        const event = await until(() => text(run.stdout).slice(prefix.length).split('\n').slice(0, -1)
          .map(line => parseJson(line)).find(row => row.type === 'session_register' && row.session_id === sid), `${label} register event`);
        captureRunning(capture, `w2c/listen/${label}`, run);
        assert.equal(text(run.stderr), '');
        assert.match(event.timestamp, iso);
        const expected = { host: '127.0.0.1', type: 'session_register', sender: 'daemon', session_id: sid,
          command: 'fixture', cwd: daemon.cwd, timestamp: event.timestamp };
        assert.deepEqual(event, expected);
        const complete = text(run.stdout).split('\n').slice(0, -1);
        assert.equal(complete[0], prefix ? prefix.trimEnd() : JSON.stringify(expected), `${label} first output line`);
        assert(complete.includes(JSON.stringify(expected)), `${label} exact emitted line`);
      });
    }
  },
};
