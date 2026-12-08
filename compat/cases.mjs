import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertStampInWindow } from './case-scope.mjs';
import { assertWindowsBootRefusal, observeReadyBridge, register, sha256, until, useResponder, using, version, wrap } from './isolation.mjs';
import { assertBridgeCommand, fixtureTool, native, windows, windowsPtyText, windowsPtyTitles } from './platform.mjs';
import { classifySubmit } from './consumer.mjs';

const api = '/api/sessions';
const session = (id, suffix = '') => `${api}/${id}${suffix}`;
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const text = (bytes) => bytes.toString('utf8');
const clean = (bytes) => text(bytes).replace(/\x1b\[[0-9;]*m/g, '');
const echo = ['--', fixtureTool('/bin/cat')];
const deniedCredential = { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' };

export async function assertWrappedTitles(wrapped, id, layout, observe) {
  const title = `⚡ telepty :: ${id}`;
  const titles = [title];
  // First Windows run and cli.js:3821–3826: ConPTY emits a child title that the wrapper prefixes.
  try {
    if (windows) {
      const childTitle = `⚡ ${id} | ${fixtureTool('/bin/cat')}`;
      titles.push(childTitle);
      await until(() => windowsPtyTitles(text(wrapped.stdout)).includes(childTitle), 'Windows wrapped child title');
    }
  } finally {
    observe?.();
  }
  if (windows) {
    const output = text(wrapped.stdout);
    // cli.js:3781 writes the first title directly to the bridge's stdout pipe.
    const first = /\x1b\][02];[^\x1b\x07\r\n]*(?:\x07|\x1b\\)/.exec(output);
    const firstFrame = `\x1b]0;${title}\x07`;
    assert.equal(first?.[0], firstFrame);
    const childTitles = windowsPtyTitles(output.slice(first.index + firstFrame.length));
    assert(childTitles.length > 0 && childTitles.every(value => value === titles[1]), 'Prefixed child titles');
  } else {
    const frames = text(wrapped.stdout).match(/\x1b\]0;[^\x07]*\x07/g);
    assert.deepEqual(frames, titles.map(value => `\x1b]0;${value}\x07`));
  }
  if (layout) {
    const expected = id === 'foo-codex' ? {} : { 'foo-claude': 1 };
    for (const value of titles) assert.deepEqual(layout('title', value), expected);
  }
}

function check(result, status = 0) {
  assert.equal(result.rc, status, text(result.stderr));
  assert.equal(result.signal, null);
  return text(result.stdout);
}

function response(result, status = 200) {
  assert.equal(result.status, status, text(result.bytes));
  return result.json();
}

function supervision(sid) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const identity = { principal_id: 'compat-operator', key_id: 'compat-key' };
  const audience = 'compat-fixture';
  function write(state, name, data) {
    const file = path.join(state, name);
    fs.writeFileSync(file, data, { mode: 0o600 });
    return file;
  }
  return {
    prepare({ env, state, registerSecret }) {
      env.TELEPTY_SUPERVISION_TRUST_FILE = write(state, 'supervision.json', JSON.stringify({
        schema: 'telepty.principals/v1', audience, keys: [{
          ...identity, authority: 'operator', public_key_spki: registerSecret(publicKey.export({ type: 'spki', format: 'pem' })),
          grants: [{ action: 'session.register', targets: [sid] }],
        }],
      }));
    },
    prepareClient({ state, port, registerSecret }) {
      const key = write(state, 'operator.pem', registerSecret(privateKey.export({ type: 'pkcs8', format: 'pem' })));
      return write(state, 'operator.json', JSON.stringify({
        schema: 'telepty.principal-client/v1', daemon_url: 'http://127.0.0.1:' + port,
        ...identity, audience, private_key_path: key,
      }));
    },
  };
}

async function screenContains(daemon, id, marker) {
  return until(async () => {
    const result = await daemon.cli(['read-screen', id, '--lines', '30']);
    return check(result).includes(marker) && result;
  }, id + ' receiver output for ' + marker);
}

function injected(result, id) {
  const out = check(result);
  assert.match(clean(result.stdout), new RegExp(`^✅ Context injected successfully into '${id}'\\.`, 'm'));
  const lines = out.split('\n').filter(line => line.includes('inject_id:'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^[ \\t]*inject_id:[ \\t]+${uuid}[ \\t]*$`, 'i'));
  assert(!text(result.stderr).includes('inject_id:'), `${id}: inject_id escaped onto stderr`);
  assert(out.indexOf('✅ Context injected') < out.indexOf(lines[0]), `${id}: inject_id preceded the success line`);
  return lines[0].trim().slice('inject_id:'.length).trim();
}

const boot = { schema: 'telepty-boot-capabilities-v1',
  verbs: ['allow-create-v1', 'inject-bound-v1', 'clear-strand-v1'], viewer_detach: 'nondeleting-v1' };

const rowSchema = {
  id: 'string', session_epoch: 'string', lastInjectReturn: 'object|null', locator: 'object',
  type: 'string', command: 'string', cwd: 'string', backend: 'string', terminal: 'string|null',
  termProgram: 'string|null', term: 'string|null', cmuxWorkspaceId: 'string|null', cmuxSurfaceId: 'string|null',
  createdAt: 'string', lastActivityAt: 'string|null', lastConnectedAt: 'string|null',
  lastDisconnectedAt: 'string|null', idleSeconds: 'number|null', active_clients: 'number',
  ready: 'boolean', handshake: 'object', delivery: 'object|null', deliveryEndpoint: 'string|null',
  healthStatus: 'string', healthReason: 'string', disconnectedSeconds: 'number|null',
  lastStateReportAt: 'string|null', idleTtl: 'string|number|null', idleTtlMs: 'number|null',
  effectiveIdleTtlMs: 'number|null', ownerPid: 'number|null', ptyPid: 'number|null', transport: 'object',
  semantic: 'object|null', activityObservation: 'object|null', completion: 'object', mailbox: 'object',
};
const enrichment = { host: 'string', idle_seconds: 'number|null', owner_alive: 'boolean|null', pty_alive: 'boolean|null' };

function fields(object, schema) {
  for (const [key, types] of Object.entries(schema)) {
    assert(Object.hasOwn(object, key), `Missing ${key}`);
    const kind = object[key] === null ? 'null' : Array.isArray(object[key]) ? 'array' : typeof object[key];
    assert(types.split('|').includes(kind), `${key}: expected ${types}, got ${kind}`);
  }
}

function listRows(rows, ids, cli, daemon) {
  assert(Array.isArray(rows), `${cli ? 'CLI' : 'HTTP'} session list must be an array`);
  assert.deepEqual(rows.map(row => row.id).sort(), [...ids].sort());
  for (const row of rows) {
    fields(row, rowSchema);
    fields(row.locator, { machine_id: 'string', session_id: 'string', project_id: 'string' });
    assert.equal(row.locator.session_id, row.id);
    // Derived from the first Windows run and src/routes/session-inspection.js:18.
    assert.equal(row.locator.project_id, windows ? row.cwd.split('/').pop() : path.basename(row.cwd));
    assert.equal(Object.hasOwn(row, 'lease_expires_at'), row.type === 'mailbox');
    if (row.type === 'mailbox') assert.equal(typeof row.lease_expires_at, 'number');
    if (cli) {
      fields(row, enrichment);
      assert.equal(row.idle_seconds, row.idleSeconds);
      if (row.host !== '127.0.0.1' || row.ownerPid === null) assert.equal(row.owner_alive, null);
      if (row.host !== '127.0.0.1' || row.ptyPid === null) assert.equal(row.pty_alive, null);
    } else {
      for (const key of Object.keys(enrichment)) assert(!Object.hasOwn(row, key), `HTTP leaked ${key}`);
      assert.equal(row.locator.machine_id, daemon.identity.machine_id);
    }
  }
}

const capabilities = ['ssh-child-write-receipts-v1', 'bridge-stage-receipts-v1', 'sessions', 'wrapped-sessions',
  'skill-installer', 'singleton-daemon', 'handoff-inbox', 'deliberation-threads', 'cross-machine', 'mailbox',
  'inject-exact-target', 'register-create-only', 'delete-owned-session', 'daemon-graceful-stop-v1'];

function metaFields(body, daemon, extra = []) {
  fields(body, { name: 'string', version: 'string', pid: 'number', instance_id: 'string', host: 'string',
    port: 'number', machine_id: 'string', event_loop: 'object', audit_writer: 'object', terminal: 'string|null',
    capabilities: 'array' });
  assert.equal(body.name, '@dmsdc-ai/aigentry-telepty');
  assert.equal(body.version, version);
  assert.equal(body.pid, daemon.identity.pid);
  assert.equal(body.host, '127.0.0.1');
  assert.equal(body.port, daemon.port);
  assert.equal(body.instance_id, daemon.identity.instance_id);
  assert.equal(body.machine_id, 'compat-fixture');
  assert.deepEqual([...body.capabilities].sort(), [...capabilities, ...extra].sort());
}

export const cases = {
  async 'CT-FIX-01'({ suite, capture, observeSend }) {
    await using(suite, { cliFileToken: true }, async daemon => {
      await wrap(daemon, 'ready');
      const sent = await daemon.cli(['inject', '--from', 'orchestrator', 'ready', 'compat-ready']);
      capture('WX-5/ready', sent);
      injected(sent, 'ready');
      observeSend('ready', sent, 'handed_over');
      const missing = await daemon.cli(['inject', '--from', 'orchestrator', 'missing', 'compat-missing']);
      capture('WX-5/missing', missing);
      assert.equal(check(missing, 1), '');
      assert.equal(text(missing.stderr), "❌ Session 'missing' was not found on any discovered host.\n");
      observeSend('missing', missing, 'refused_definite');
      // Only the file-backed local credential takes the pre-discovery PEER_NOT_REGISTERED branch.
      const peerMissing = await daemon.cli(['inject', '--from', 'orchestrator', 'missing@fixture-invalid', 'compat-missing-peer']);
      capture('WX-5/unregistered-peer-file-token', peerMissing);
      assert.equal(check(peerMissing, 1), '');
      assert.match(text(peerMissing.stderr), /^❌ No peer registered with machine id or address 'fixture-invalid'; known: /);
      observeSend('unregistered-peer-file-token', peerMissing, 'refused_definite');

      await register(daemon, 'parked', { command: 'claude' });
      const parked = await daemon.request(session('parked', '/inject'), { method: 'POST',
        body: { prompt: 'compat-direct-park', from: 'orchestrator', no_enter: true } });
      capture('WX-5/parked-http', parked);
      const body = response(parked);
      assert.equal(body.strategy, 'bootstrap_queue');
      assert.equal(body.bootstrap_queued, true);
      const queued = await daemon.cli(['inject', '--from', 'orchestrator', 'parked', 'compat-cli-park']);
      capture('WX-5/parked-cli', queued);
      const id = injected(queued, 'parked');
      observeSend('parked', queued, 'handed_over');
      const observation = response(await daemon.request(`/api/inject-observations/${id}`));
      assert.equal(observation.schema_version, 2);
      assert.equal(observation.tracking_state, 'tracked');
      assert.equal(observation.observation.kind, 'inject_parked');
      assert.equal(observation.observation.trigger, 'bootstrap_queue');
      const noEnter = await daemon.cli(['inject', '--no-enter', 'ready', 'compat-forbidden-flag']);
      capture('WX-5/no-enter-refusal', noEnter);
      assert.equal(check(noEnter, 1), '');
      assert.match(text(noEnter.stderr), /^❌ telepty inject always submits after text\./);

      await register(daemon, 'codex-target', { command: 'codex' });
      const refusal = await daemon.cli(['inject', '--from', 'claude-sender',
        'codex-target', 'compat-invalid-peer-envelope']);
      capture('WX-5/PEER_INJECT_BLOCKED', refusal);
      assert.equal(check(refusal, 1), '');
      assert.match(text(refusal.stderr), /^❌ \[PEER_INJECT_BLOCKED\] /);
      assert(!text(refusal.stderr).includes('inject_id:'), 'Peer-lane refusal printed an inject_id');
      observeSend('PEER_INJECT_BLOCKED', refusal, 'refused_definite');
    });
    await using(suite, {}, async daemon => {
      // Explicitly qualify the verified loopback endpoint without registering a peer.
      const result = await daemon.cli(['inject', '--from', 'orchestrator',
        'missing@127.0.0.1:' + daemon.port, 'compat-unregistered-env-token']);
      capture('WX-5/unregistered-loopback-env-token', result);
      assert.equal(check(result, 1), '');
      assert.equal(text(result.stderr), '❌ [SESSION_NOT_FOUND] Session not found\n');
      assert(!text(result.stderr).includes('inject_id:'));
      observeSend('unregistered-loopback-env-token', result, 'refused_definite');
    });
    for (const [label, code, message] of [
      ['locked', 'TRACKING_CAPACITY', 'Observation tracking capacity is not available; no task bytes were delivered.'],
      ['unwritable', 'TRACKING_PERSISTENCE_FAILED', 'Observation tracking could not be persisted; no task bytes were delivered.'],
    ]) {
      await using(suite, { prepare({ env, state, registerSecret }) {
        if (label === 'locked') {
          env.TELEPTY_TRACKED_INJECTIONS_PATH = path.join(state, 'ledger');
          fs.writeFileSync(path.join(state, 'tracked-injections.lock'), registerSecret('pre-existing fixture lock') + '\n');
        } else {
          const blocker = path.join(state, 'blocked-directory');
          fs.writeFileSync(blocker, 'file obstructing fixture directory\n');
          env.TELEPTY_TRACKED_INJECTIONS_PATH = path.join(blocker, 'ledger');
        }
      } }, async daemon => {
        // Let the Windows PTY child release its cwd before the fixture stops its wrapper.
        const marker = path.join(daemon.cwd, 'release-tracking-witness');
        const witness = ['--', process.execPath, '-e',
          'const fs = require("node:fs"); process.stdin.on("data", bytes => process.stdout.write(bytes)); ' +
          'process.stdout.write("compat-tracking-ready\\n"); ' +
          'const timer = setInterval(() => { if (fs.existsSync(process.argv[1])) process.exit(0); }, 50); ' +
          'setTimeout(() => { clearInterval(timer); process.exit(1); }, 60000).unref();',
          marker];
        const wrapped = windows ? await wrap(daemon, 'tracking-refusal', 'allow', witness) : await wrap(daemon, 'tracking-refusal');
        try {
          if (windows) await screenContains(daemon, 'tracking-refusal', 'compat-tracking-ready');
          const result = await daemon.cli(['inject', '--from', 'orchestrator', 'tracking-refusal', 'compat-must-not-arrive']);
          capture('WX-5/' + code, result);
          assert.equal(check(result, 1), '');
          assert.equal(text(result.stderr), '❌ [' + code + '] ' + message + '\n');
          const screen = await daemon.cli(['read-screen', 'tracking-refusal', '--lines', '30']);
          capture('consumer/no-receiver-output-' + label, screen);
          assert(!check(screen).includes('compat-must-not-arrive'), 'Tracking refusal still delivered text');
          observeSend('tracking-' + label, result, 'refused_definite');
        } finally {
          if (windows) {
            fs.writeFileSync(marker, '', { flag: 'wx' });
            await until(() => wrapped.closed, 'Windows tracking witness and wrapper to close');
            assert.deepEqual(await wrapped.done, { rc: 0, signal: null });
          }
        }
      });
    }
    await using(suite, { prepare({ env }) { env.TELEPTY_SUBMIT_QUEUE_TIMEOUT_MS = '1'; } }, async daemon => {
      const { readyOwner } = await import('./owner.mjs');
      const sid = 'wx5-queue-owner';
      const options = { command: 'ssh', ssh_remote: { target: 'fixture.invalid', port: 22, agent: null, remote_cwd: null,
        uri: 'ssh://fixture.invalid', persistent: false, resume_requested: false, identity: 'operator_declared',
        version_status: 'unsupported', remote_shell: 'posix' } };
      capture('WX-5/queue-registration', { stdout: JSON.stringify(options), stderr: '', rc: null }, 'constructed');
      const registration = await register(daemon, sid, options);
      const owner = await readyOwner(daemon, sid, registration, capture, 'WX-5/queue');
      const dispatch = body => daemon.request(session(sid, '/inject'), { method: 'POST', body });
      const invalid = await dispatch({ prompt: 17 });
      capture('WX-5/invalid-prompt', invalid);
      assert.deepEqual(response(invalid, 400), { success: false, code: 'INVALID_REQUEST', error: 'prompt is required' });
      owner.send({ type: 'ssh_state', generation: 1, phase: 'ready', reason: 'fixture' });
      await until(async () => response(await daemon.request(session(sid))).ssh?.phase === 'ready', 'scripted SSH owner ready');
      const first = { prompt: 'barrier holder', no_enter: false, exact_target: true };
      const second = { prompt: 'barrier waiter', no_enter: true, exact_target: true };
      capture('WX-5/queue-input', { stdout: JSON.stringify([first, second]), stderr: '', rc: null }, 'constructed');
      const receiptBudget = 'precondition: receipt window (3000 ms) elapsed before the scripted owner acknowledged a write';
      let holderReply;
      const pending = dispatch(first);
      pending.then(result => { holderReply = result; }, () => {});
      const checkReceiptWindow = () => {
        if (holderReply?.status === 504 && holderReply.json().code === 'SSH_WRITE_UNCONFIRMED') {
          capture('WX-5/queue-holder-receipt-expired', holderReply);
          assert.fail(receiptBudget);
        }
      };
      const received = await owner.receive('ssh_inject');
      assert.equal(received.data, first.prompt);
      // The socket frame proves the holder is waiting for its 3000 ms receipt deadline. We send
      // no receipt until both 1 ms waiters answer. The tag rechecks the queue deadline at admission
      // even if a stalled loop runs the holder's overdue receipt timer first.
      const [refused, cli] = await Promise.all([dispatch(second), daemon.cli(['inject', sid, 'barrier CLI waiter'])]);
      capture('WX-5/queue-timeout', refused);
      capture('WX-5/queue-timeout-cli', cli);
      checkReceiptWindow();
      assert.equal(owner.frames.filter(frame => frame.type === 'ssh_inject').length, 1, receiptBudget);
      const error = 'Earlier submits on this session did not clear within 1 ms; nothing was written. Retry.';
      assert.equal(check(cli, 1), '');
      assert.equal(text(cli.stderr), `❌ [QUEUE_TIMEOUT] ${error}\n`);
      const refusal = response(refused, 503);
      assert.match(refusal.inject_id, new RegExp(`^${uuid}$`));
      // session-delivery.js:631–640 subtracts two millisecond timestamps.
      assert(Number.isSafeInteger(refusal.queue_wait_ms) && refusal.queue_wait_ms >= 0);
      assert.deepEqual(refusal, { success: false, code: 'QUEUE_TIMEOUT', error, inject_id: refusal.inject_id,
        tracking_state: 'unavailable', queue_wait_ms: refusal.queue_wait_ms, text_written: false, text_bytes_written: null,
        bytes_written: null, retry_safe: false });
      const acknowledge = frame => owner.send({ type: 'ssh_write_receipt', request_id: frame.request_id,
        generation: frame.generation, stage: 'written' });
      owner.send({ type: 'ssh_state', generation: 1, phase: 'awaiting_submit', reason: 'fixture' });
      acknowledge(received);
      await until(() => {
        checkReceiptWindow();
        return owner.frames.filter(frame => frame.type === 'ssh_inject').length >= 2;
      }, 'queued owner submit frame');
      const enter = await owner.receive('ssh_inject');
      assert.equal(enter.data, '\r');
      assert.equal(enter.generation, received.generation);
      assert.notEqual(enter.request_id, received.request_id);
      acknowledge(enter);
      const accepted = await pending;
      checkReceiptWindow();
      capture('WX-5/queue-holder', accepted);
      const success = response(accepted);
      assert.match(success.inject_id, new RegExp(`^${uuid}$`));
      assert.deepEqual(success, { success: true, inject_id: success.inject_id, strategy: 'ssh_bridge', submit: 'written',
        exact_target: true, session_id: sid });
      assert.deepEqual(owner.frames.filter(frame => frame.type === 'ssh_inject'), [received, enter]);
      assert.equal((await daemon.verify()).instance_id, daemon.identity.instance_id);
    });
  },

  async 'CT-FIX-02'({ suite, capture }) {
    await using(suite, { offline: true }, async daemon => {
      const result = await daemon.cli(['boot-capabilities']);
      capture('boot/exact', result);
      assert.equal(check(result), JSON.stringify(boot) + '\n');
      assert.equal(text(result.stderr), '');
      for (const argv of [['--help'], ['--'], ['extra'], ['extra', '--help']]) {
        const bad = await daemon.cli(['boot-capabilities', ...argv]);
        assert.equal(check(bad, 2), '');
        assert.equal(text(bad.stderr), 'Usage: telepty boot-capabilities\n');
      }
      assert(!fs.existsSync(path.join(daemon.state, 'daemon-state.json')), 'Boot probe created a daemon claim');
    });
  },

  async 'CT-FIX-03'({ suite, capture }) {
    await using(suite, { cliFileToken: true }, async local => {
      async function listing(label, ids, localIds, refused = false) {
        for (const args of [['list', '--json'], ['list']]) {
          const result = await local.cli(args);
          capture(`WX-1/${label}-${args.length === 2 ? 'json' : 'text'}`, result);
          const out = check(result, refused ? 1 : 0);
          if (args.length === 2) {
            const rows = JSON.parse(out);
            listRows(rows, ids, true, local);
            const remote = rows.find(row => row.id === 'remote');
            if (remote) {
              assert.match(remote.host, /^127\.0\.0\.1:[1-9]\d*$/);
              assert.equal(remote.owner_alive, null);
            }
          }
          if (refused) assert.match(clean(result.stderr), /⚠️ .*HTTP 401.*The session list is INCOMPLETE\./);
        }
        const http = await local.request(api);
        capture(`WX-2/${label}`, http);
        listRows(response(http), localIds, false, local);
      }
      await listing('empty', [], []);
      await wrap(local, 'wrapped');
      await listing('wrapped', ['wrapped'], ['wrapped']);
      await register(local, 'poll', { delivery_type: 'mailbox', lease_seconds: 300 });
      await listing('poll', ['wrapped', 'poll'], ['wrapped', 'poll']);
      const idle = await local.request(`${api}?idle_gt=1000000`);
      capture('WX-2/idle', idle);
      assert.deepEqual(response(idle), []);
      await using(suite, {}, async peer => {
        await register(peer, 'remote');
        local.usePeer('fixturepeer', peer);
        await listing('peer', ['wrapped', 'poll', 'remote'], ['wrapped', 'poll']);

        // Keep the verified peer and its row unchanged. Only the stored credential changes.
        local.usePeer('fixturepeer', peer, 'invalid-fixture-peer-token');
        await listing('peer-refusal-stored-token', ['wrapped', 'poll'], ['wrapped', 'poll'], true);
      });
    });
    await using(suite, {}, async daemon => {
      const cwd = 'C:\\fixture\\worktree';
      await register(daemon, 'path-shape', { cwd });
      const http = await daemon.request(api);
      const cli = await daemon.cli(['list', '--json']);
      capture('WX-2/registered-windows-path-string', http);
      capture('WX-1/registered-windows-path-string', cli);
      for (const rows of [response(http), JSON.parse(check(cli))]) {
        assert.equal(rows[0].id, 'path-shape');
        assert.equal(rows[0].cwd, cwd);
        assert.equal(rows[0].locator.project_id, cwd);
      }
    });
  },

  async 'CT-FIX-04'({ suite, capture, layout }) {
    const wrappedLayout = windows && layout
      ? (mode, output) => layout(mode, output, 0, 'CT-FIX-04-wrapped-title-layout')
      : undefined;
    await using(suite, {}, async local => {
      const titles = [];
      for (const id of ['foo-claude', 'foo-claude-extra', 'foo-codex']) {
        const wrapped = await wrap(local, id);
        const title = `⚡ telepty :: ${id}`;
        await assertWrappedTitles(wrapped, id, wrappedLayout);
        capture(`titles/${id}`, { stdout: wrapped.stdout, stderr: wrapped.stderr, rc: null, signal: null, running: true });
        titles.push(title);
      }
      await using(suite, { sharedToken: local.token }, async peer => {
        await register(peer, 'foo-claude');
        local.usePeer('fixturepeer', peer);
        const attached = await local.cliStart(['attach', 'foo-claude@fixturepeer']);
        const title = `⚡ telepty :: foo-claude @ 127.0.0.1:${peer.port}`;
        await until(() => text(attached.stdout).includes(`\x1b]0;${title}\x07`), 'remote attach title');
        assert.deepEqual(text(attached.stdout).match(/\x1b\]0;[^\x07]*\x07/g), [`\x1b]0;${title}\x07`]);
        capture('titles/attach', { stdout: attached.stdout, stderr: attached.stderr, rc: null, signal: null, running: true });
        titles.push(title);
      });
      if (layout) for (const [index, title] of titles.entries()) {
        assert.deepEqual(layout('title', title, 0, 'CT-FIX-04-final-title-layout'),
          index === 2 ? {} : { 'foo-claude': 1 });
      }
    });
  },

  async 'CT-FIX-05'({ suite, capture }) {
    await using(suite, {}, async local => {
      for (const id of ['w1', 'w2']) await wrap(local, id);
      const poll = await register(local, 'p1', { delivery_type: 'mailbox', lease_seconds: 300 });
      async function pending() {
        return response(await local.request(session('p1', '/mailbox'), {
          auth: false, headers: { 'x-telepty-session-token': poll.session_token },
        })).pending;
      }
      const bus = await local.websocket('/api/bus');
      const httpText = `http-${randomUUID()}`;
      const result = await local.request(`${api}/broadcast/inject`, { method: 'POST', body: { prompt: httpText } });
      capture('broadcast/http', result);
      const { results, success } = response(result);
      assert.equal(success, true);
      assert.deepEqual(results.failed, []);
      assert.deepEqual(results.successful.map(row => row.id).sort(), ['p1', 'w1', 'w2']);
      const { queued, delivered, msg_id } = results.successful.find(row => row.id === 'p1');
      assert.equal(queued, true);
      assert.equal(delivered, false);
      assert.equal(typeof msg_id, 'string');
      assert((await pending()).some(row => row.msg_id === msg_id && row.payload === httpText),
        'Poll mailbox did not contain the HTTP broadcast payload and its returned msg_id');
      const event = await until(() => bus.frames.find(frame => frame.type === 'injection' && frame.content === httpText), 'broadcast bus event');
      assert.deepEqual(event.session_ids.map(row => row.id).sort(), ['p1', 'w1', 'w2']);
      await using(suite, { sharedToken: local.token }, async peer => {
        await wrap(peer, 'r1');
        local.usePeer('fixturepeer', peer);
        const cliText = `cli-${randomUUID()}`;
        const output = await local.cli(['broadcast', cliText]);
        capture('broadcast/cli', output);
        assert.equal(check(output), '✅ Context broadcasted successfully to 4 active session(s).\n');
        for (const [daemon, ids] of [[local, ['w1', 'w2']], [peer, ['r1']]]) {
          const remaining = response(await daemon.request(api)).map(row => row.id).sort();
          assert.deepEqual(remaining, daemon === local ? ['p1', 'w1', 'w2'] : ['r1']);
          for (const id of ids) await until(async () => {
            const screen = await daemon.cli(['read-screen', id, '--lines', '30']);
            return check(screen).includes(cliText);
          }, `broadcast text on ${id}`);
        }
        assert.equal((await pending()).filter(row => row.payload === cliText).length, 1);
      });
    });
  },

  async 'CT-FIX-06'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      async function page(label, flags = {}, httpOnly = false) {
        const command = ['injects', '--json'];
        for (const [key, value] of Object.entries(flags)) command.push(`--${key}`, ...(value === '1' && key === 'spoof' ? [] : [value]));
        const cli = httpOnly ? null : await daemon.cli(command);
        const http = await daemon.request('/api/injects?' + new URLSearchParams(flags));
        if (cli) capture(`WX-3/${label}-cli`, cli);
        capture(`WX-3/${label}-http`, http);
        const body = response(http);
        if (cli) assert.deepEqual(JSON.parse(check(cli)), body);
        assert.deepEqual(Object.keys(body).sort(), ['injects', 'next_cursor']);
        fields(body, { injects: 'array', next_cursor: 'number|null' });
        return body;
      }
      assert.deepEqual(await page('empty'), { injects: [], next_cursor: null });
      const a = await register(daemon, 'poll-a', { delivery_type: 'mailbox', lease_seconds: 300 });
      await register(daemon, 'poll-b', { delivery_type: 'mailbox', lease_seconds: 300 });
      const first = response(await daemon.request(session('poll-a', '/inject'), { method: 'POST',
        body: { prompt: 'audit-alpha', from: 'orchestrator', reply_to: 'orchestrator' } }));
      const second = response(await daemon.request(session('poll-b', '/inject'), { method: 'POST',
        headers: { 'x-telepty-session-token': a.session_token },
        body: { prompt: 'audit-beta', from: 'orchestrator', claimed_cross_host: true } }));
      const ids = [second.inject_id, first.inject_id];
      await until(async () => {
        const snapshot = response(await daemon.request('/api/injects'));
        return ids.every(id => snapshot.injects.some(row => row.inject_id === id));
      }, 'both audit records to flush');
      const all = await page('last');
      assert.equal(all.next_cursor, null);
      assert.deepEqual(all.injects.map(row => row.inject_id), ids);
      for (const [index, row] of all.injects.entries()) {
        const prompt = index === 0 ? 'audit-beta' : 'audit-alpha';
        assert.deepEqual(Object.fromEntries(Object.keys({
          to_alias: null, origin: '', origin_host: '', ref_path: null, payload_sha256: '', payload_bytes: 0,
          payload_preview: null, delivery_result: '', claimed_return_locator: '', return_locator_verification: '',
          claimed_cross_host: false,
        }).map(key => [key, row[key]])), {
          to_alias: null, origin: 'trusted-local', origin_host: daemon.identity.machine_id, ref_path: null,
          payload_sha256: sha256(prompt), payload_bytes: Buffer.byteLength(prompt), payload_preview: null,
          delivery_result: 'queued', claimed_return_locator: 'orchestrator', return_locator_verification: 'unverified',
          claimed_cross_host: index === 0,
        });
      }
      const firstPage = await page('numeric-cursor', { limit: '1' });
      assert.deepEqual(firstPage, { injects: [all.injects[0]], next_cursor: 1 });
      assert.deepEqual(await page('cursor', { limit: '1', cursor: String(firstPage.next_cursor) }, true),
        { injects: [all.injects[1]], next_cursor: null });
      for (const [key, value, expected] of [
        ['to', 'poll-a', [ids[1]]], ['from', 'orchestrator', ids], ['spoof', '1', [ids[0]]],
        ['since', '2099-01-01T00:00:00Z', []], ['until', '2000-01-01T00:00:00Z', []],
      ]) assert.deepEqual((await page(key, { [key]: value }, key === 'until')).injects.map(row => row.inject_id), expected);
    });
  },

  async 'CT-FIX-07'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const http = await daemon.request('/api/meta');
      capture('WX-6/default', http);
      const body = response(http);
      metaFields(body, daemon);
      assert(!Object.hasOwn(body, 'caller'), 'Unconfigured daemon exposed a profile caller view');
      const denied = await daemon.request('/api/meta', { auth: false });
      capture('WX-6/default-no-credential', denied);
      assert.equal(denied.status, 401);
    });
    const token = suite.registerSecret('tpc1.1.' + randomBytes(32).toString('base64url'));
    const prepare = ({ env, state }) => {
      const file = path.join(state, 'profiles.json');
      fs.writeFileSync(file, JSON.stringify({ schema: 'telepty.client-profiles/v1', profiles: [{
        profile: 'compat', inbox_prefix: 'compat', targets: ['visible'], generation: 1,
        token_verifier: 'sha256:' + sha256(token), not_before: '2020-01-01T00:00:00Z',
      }] }), { mode: 0o600 });
      env.TELEPTY_CLIENT_PROFILES_FILE = file;
    };
    if (windows) {
      await assertWindowsBootRefusal(suite, capture, 'WX-6/windows-profile-boot', 'windows-client-profiles', { prepare });
      return;
    }
    await using(suite, { prepare }, async daemon => {
      const profileRequest = { auth: false, headers: { 'x-telepty-client-token': token } };
      const host = await daemon.request('/api/meta');
      const profile = await daemon.request('/api/meta', profileRequest);
      capture('WX-6/profile-host', host);
      capture('WX-6/profile-client', profile);
      metaFields(response(profile), daemon, ['client-profile-scope-v1']);
      assert.deepEqual(response(host).caller, { kind: 'shared-control', enforcement: 'none', shared_token: true });
      assert.deepEqual(response(profile).caller, { kind: 'client-profile', profile: 'compat', generation: 1,
        inbox_prefix: 'compat', targets: ['visible'], enforcement: 'server', shared_token: false });
      await register(daemon, 'visible');
      await register(daemon, 'hidden');
      const listing = await daemon.request(api, profileRequest);
      capture('WX-2/profile', listing);
      assert.deepEqual(response(listing), [{ id: 'visible' }]);
    });
  },
};

Object.assign(cases, {
  async 'CT-I2-1'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'listing-claude', { command: 'claude' });
      const listing = await daemon.cli(['list', '--json']);
      capture('consumer/list-json', listing);
      const rows = JSON.parse(check(listing));
      assert.equal(rows.find(row => row.id === 'listing-claude')?.command, 'claude');
      assert.equal(rows.find(row => row.id === 'missing'), undefined);
    });
  },

  async 'CT-I2-2'({ suite, layout, capture }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'layout-claude', { command: 'claude' });
      const result = await daemon.cli(['list']);
      capture('consumer/list-text', result);
      assert.deepEqual(layout('list', check(result)), ['layout-claude']);
      assert.deepEqual(layout('list', clean(result.stdout)), ['layout-claude']);
      assert.equal(layout('list', '', 1), 1);
    });
  },

  async 'CT-I2-3'({ suite, capture, probeKind }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'worker-001', { command: 'codex' });
      for (const [id, label] of [['worker-001', 'exact'], ['worker', 'prefix']]) {
        const result = await daemon.cli(['session', 'info', id, '--json']);
        capture(`WX-4/${label}-cli`, result);
        const row = JSON.parse(check(result));
        assert.equal(row.id, 'worker-001');
        assert.equal(row.host, '127.0.0.1');
        assert.equal(row.command, 'codex');
        assert.equal(row.alias, null);
        if (probeKind) assert.deepEqual(probeKind(result), { kind: 'codex' });
      }
      const unknown = await daemon.cli(['session', 'info', 'missing', '--json']);
      capture('WX-4/missing-cli', unknown);
      assert.equal(check(unknown, 1), '');
      assert.match(text(unknown.stderr), /Session 'missing' was not found on any discovered host\./);
      if (probeKind) {
        assert.deepEqual(probeKind(unknown), { error: 'current-screen command failed' });
        for (const [label, stdout, error] of [
          ['empty', '', 'current-screen response is not JSON'],
          ['array', '[]\n', 'current-screen response is not an object'],
        ]) {
          const constructed = { stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), rc: 0 };
          capture('consumer/session-info-' + label, constructed, 'constructed');
          assert.deepEqual(probeKind(constructed), { error });
        }
      }
    });
  },

  async 'CT-I2-4'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'screen', 'allow', ['--', fixtureTool('/bin/sh'), '-c',
        "printf 'compat-first\\ncompat-second\\ncompat-third\\n'; exec /bin/cat"]);
      const result = await until(async () => {
        const out = await daemon.cli(['read-screen', 'screen', '--lines', '2']);
        return check(out).includes('compat-third') && out;
      }, 'visible child output');
      capture('consumer/read-screen', result);
      const lines = clean(result.stdout).trimEnd().split(/\r?\n/);
      assert(lines.length <= 2, 'read-screen --lines 2 returned more than two lines');
      assert(!lines.includes('compat-first'), 'read-screen returned the first line outside the requested window');
    });
  },

  async 'CT-I2-6'({ suite, capture }) {
    await using(suite, { offline: true }, async daemon => {
      const missing = await daemon.cli(['allow-check', '--input-policy', 'user-supervised']);
      capture('consumer/allow-check-refused', missing);
      assert.deepEqual(JSON.parse(check(missing, 1)), {
        schema: 'telepty.allow-admission/v1', ok: false, code: 'ALLOW_CHECK_SUPERVISION_CLIENT_REQUIRED',
      });
      const usage = await daemon.cli(['allow-check', '--help']);
      assert.equal(check(usage, 2), '');
      assert.equal(text(usage.stderr), 'Usage: telepty allow-check --input-policy user-supervised\n');
    });
    const { prepareClient } = supervision('unused');
    await using(suite, { offline: true, prepareClient }, async daemon => {
      const accepted = await daemon.cli(['allow-check', '--input-policy', 'user-supervised']);
      capture('consumer/allow-check-supervision-loaded', accepted);
      if (process.platform === 'win32') {
        assert.equal(check(accepted, 1), JSON.stringify({
          schema: 'telepty.allow-admission/v1', ok: false, code: 'SUPERVISION_CLIENT_INVALID',
        }) + '\n');
        assert.equal(text(accepted.stderr), '');
        return;
      }
      assert.equal(check(accepted), JSON.stringify({
        schema: 'telepty.allow-admission/v1', ok: true, telepty_version: version,
        input_policy: 'user-supervised', supervision_client: 'loaded', daemon_origin: 'http://127.0.0.1:' + daemon.port,
      }) + '\n');
      assert.equal(text(accepted.stderr), '');
    });
  },

  async 'CT-I2-7'({ suite, capture }) {
    await using(suite, { offline: true, cliFileToken: true }, async daemon => {
      const result = await daemon.cli(['allow-create-v1', '--id', 'absent', '--auto-restart',
        '--', fixtureTool('/bin/sh'), '-c', 'touch launched']);
      capture('consumer/create-no-daemon', result);
      assert.equal(check(result, 1), '');
      assert.equal(text(result.stderr), 'allow-create-v1 requires a running local daemon advertising wrapped-sessions and register-create-only (unreachable or unreadable). It was not started, restarted or repaired; no registration or application was started.\n');
      assert(!fs.existsSync(path.join(daemon.cwd, 'launched')), 'Create-only command started its child without a daemon');
      assert(!fs.existsSync(path.join(daemon.state, 'daemon-state.json')), 'Create-only command started a daemon');
    });
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'create', 'allow-create-v1', ['--auto-restart', ...echo]);
      const before = response(await daemon.request(session('create')));
      const duplicate = await daemon.cli(['allow-create-v1', '--id', 'create', ...echo]);
      capture('consumer/create-duplicate', duplicate);
      assert.equal(check(duplicate, 1), '');
      assert.match(text(duplicate.stderr), /Session 'create' already exists; allow-create-v1 refused it unchanged\./);
      const after = response(await daemon.request(session('create')));
      assert.equal(after.session_epoch, before.session_epoch);
      assert.equal(after.ownerPid, before.ownerPid);
    });
    const supervised = supervision('supervised');
    if (windows) {
      await assertWindowsBootRefusal(suite, capture, 'consumer/windows-supervision-boot', 'windows-supervision-authority',
        { prepare: supervised.prepare });
      return;
    }
    await using(suite, supervised, async daemon => {
      const unsigned = await daemon.request(api + '/register', { method: 'POST',
        body: { session_id: 'unsigned-control', cwd: daemon.cwd, command: 'fixture', input_policy: 'user-supervised' } });
      assert.equal(response(unsigned, 201).input_policy_refused, 'INPUT_POLICY_OPERATOR_REQUIRED');
      const unsignedView = await daemon.request(session('unsigned-control'));
      capture('consumer/create-supervised-unsigned', unsignedView);
      assert.equal(response(unsignedView).transport.input_policy, 'guarded');
      assert.equal(response(unsignedView).transport.input_policy_source, null);
      await wrap(daemon, 'supervised', 'allow-create-v1', ['--auto-restart', '--input-policy', 'user-supervised', ...echo]);
      const inspection = await daemon.request(session('supervised'));
      capture('consumer/create-supervised', inspection);
      const { transport } = response(inspection);
      assert.equal(transport.input_policy, 'user-supervised');
      assert.equal(transport.input_policy_source, 'operator_principal_registration');
    });
  },

  async 'CT-I2-8'({ suite, capture, w0 }) {
    function captureOwner(label, row, pid) {
      const projected = { id: row.id, type: row.type, ownerMatchesBridge: row.ownerPid === pid };
      capture(label, { bytes: Buffer.from(JSON.stringify(projected) + '\n'), transport: 'listing-projection' });
    }
    await using(suite, {}, async daemon => {
      const executable = daemon.linkPackedBin();
      const ordinary = await daemon.captureBridgeCommand(executable, 'allow', 'ordinary', {
        async observe({ pid }) {
          const result = await daemon.cli(['list', '--json']);
          const rows = JSON.parse(check(result)).filter(row => row.id === 'ordinary');
          assert.equal(rows.length, 1, 'Expected one ordinary bridge in the public listing');
          assert.equal(rows[0].type, 'wrapped');
          assert(rows[0].ownerPid === pid, 'Listed owner must be the ordinary bridge');
          captureOwner('I2-8/ordinary-list', rows[0], pid);
        },
      });
      const { firstOwnership, afterRestart } = await daemon.captureBridgeCommand(executable, 'allow', 'restart-child', {
        mode: 'auto-restart',
        command: ['--auto-restart', '--', fixtureTool('/bin/sh'), '-c',
          'if ! test -f restarted; then touch restarted; exit 17; fi; printf "compat-child-restarted\\n"; exec /bin/cat'],
        async observe({ pid }, listing) {
          captureOwner('I2-8/restarted-list', response(listing).find(row => row.id === 'restart-child'), pid);
          const marker = 'compat-child-restarted';
          const screen = check(await screenContains(daemon, 'restart-child', marker));
          const line = clean(screen).split(/\r?\n/).find(value => value === marker);
          assert.equal(line, marker);
          capture('consumer/allow-restarted-child-screen', {
            bytes: Buffer.from(line + '\n'), transport: 'screen-projection',
          });
        },
      });
      assert(afterRestart.pid === firstOwnership.pid, 'Owner PID changed across snapshots');
      assert.deepEqual(afterRestart.bytes, firstOwnership.bytes);
      const processRow = ({ bytes, argv }, replayPid) => {
        const words = assertBridgeCommand(bytes, [executable, ...argv]);
        return `${replayPid} ${words.join(' ')}\n`;
      };
      for (const [label, observed, id] of [
        ['ordinary', ordinary, 'ordinary'], ['first-ownership', firstOwnership, 'restart-child'],
        ['restart-after', afterRestart, 'restart-child'],
      ]) {
        capture(`I2-8/${label}-argv`, { bytes: observed.bytes, transport: native ? 'process-table' : 'process-argv' });
        const isOrdinary = id === 'ordinary';
        const decoy = isOrdinary ? firstOwnership : ordinary;
        const [expectedPid, decoyPid] = isOrdinary ? [4242, 4243] : [4243, 4242];
        const snapshot = 'PID COMMAND\n' + processRow(decoy, decoyPid) + processRow(observed, expectedPid);
        capture(`I2-8/${label}-matcher-input`, { bytes: Buffer.from(snapshot), transport: 'process-table' }, 'constructed');
        assert.equal(w0.platformPid(snapshot, id), String(expectedPid));
        assert.equal(w0.platformPid(snapshot, id + '-suffix'), '');
      }
    });
  },

  async 'CT-I2-9'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const result = await daemon.cli(['spawn', '--id', 'argv', '--background', '--', fixtureTool('/bin/sh'), '-c',
        "printf 'argc=%s first=<%s> second=<%s>\\n' \"$#\" \"$1\" \"$2\"; exec /bin/cat",
        '_', 'two words', '--literal']);
      capture('consumer/spawn', result);
      check(result);
      await until(async () => check(await daemon.cli(['read-screen', 'argv', '--lines', '10']))
        .includes('argc=2 first=<two words> second=<--literal>'), 'child argument boundaries');
    });
  },

  async 'CT-I2-13'({ suite, capture }) {
    const argv = (id, epoch, generation) => ['inject-bound-v1', '--from', 'orchestrator',
      '--expected-epoch', epoch, '--expected-owner-generation', generation, '--', id, 'compat-bound-body'];
    function envelope(result, rc) {
      const out = check(result, rc);
      assert.match(out, /^[^\n]+\n$/);
      return JSON.parse(out);
    }
    await using(suite, {}, async daemon => {
      const bad = await daemon.cli(['inject-bound-v1']);
      capture('consumer/bound-usage', bad);
      assert.equal(JSON.parse(check(bad, 2)).transport, 'refused_locally');
      const missing = await daemon.cli(['inject-bound-v1', '--from', 'orchestrator',
        '--expected-epoch', 'fixture-epoch', '--expected-owner-generation', 'fixture-generation', '--',
        'bound-missing', 'compat']);
      capture('consumer/bound-missing', missing);
      const out = check(missing, 1);
      assert.match(out, /^[^\n]+\n$/);
      const body = JSON.parse(out);
      assert.equal(body.transport, 'refused');
      assert.equal(body.http_status, 404);
      assert.equal(body.result.stage, 'refused');
      assert.equal(body.result.reason, 'session_not_found');

      await wrap(daemon, 'bound-live');
      const row = response(await daemon.request(session('bound-live')));
      const epoch = row.session_epoch;
      const generation = row.transport.owner_generation;
      assert.equal(typeof epoch, 'string');
      assert.equal(typeof generation, 'string');
      for (const [expectedEpoch, expectedGeneration, reason] of [
        ['fixture-stale-epoch', generation, 'epoch_mismatch'],
        [epoch, 'fixture-stale-owner', 'owner_generation_mismatch'],
      ]) {
        const rejected = await daemon.cli(argv('bound-live', expectedEpoch, expectedGeneration));
        capture('consumer/bound-' + reason, rejected);
        assert.deepEqual(envelope(rejected, 1), {
          transport: 'refused', reason, http_status: 409, result: {
            schema: 'telepty.bound-inject-result/v1', stage: 'refused', reason, session_id: 'bound-live',
            session_epoch: epoch, owner_generation: generation, inject_id: null,
            body_stage: 'not_sent', submit_stage: 'not_sent', bytes_written: 0, consumption: 'unknown',
          },
        });
      }
      const before = await daemon.cli(['read-screen', 'bound-live', '--lines', '30']);
      capture('consumer/bound-after-refusals', before);
      assert(!check(before).includes('compat-bound-body'), 'A refused bound input reached the receiver');
      const accepted = await daemon.cli(argv('bound-live', epoch, generation));
      capture('consumer/bound-accepted', accepted);
      const answer = envelope(accepted, 0);
      assert.match(answer.result.inject_id, new RegExp('^' + uuid + '$'));
      assert.deepEqual(answer, {
        transport: 'accepted', reason: null, http_status: 200, result: {
          schema: 'telepty.bound-inject-result/v1', stage: 'accepted', reason: null, session_id: 'bound-live',
          session_epoch: epoch, owner_generation: generation, inject_id: answer.result.inject_id,
          body_stage: 'sent_to_bridge', submit_stage: 'sent_to_bridge', bytes_written: null, consumption: 'unknown',
        },
      });
      capture('consumer/bound-receiver', await screenContains(daemon, 'bound-live', 'compat-bound-body'));

      const { useResponder } = await import('./isolation.mjs');
      let sample;
      let requests = 0;
      const responder = await useResponder(suite, daemon, { async onBoundRequest(request, reply) {
        requests++;
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        assert.deepEqual(JSON.parse(String(Buffer.concat(chunks))), {
          schema: 'telepty.bound-inject/v1', prompt: 'compat-bound-body', from: 'orchestrator',
          expected_epoch: 'fixture-epoch', expected_owner_generation: 'fixture-owner',
          require: ['immediate-submit-v1', 'busy-input-v1'],
        });
        reply.writeHead(sample.status, { 'content-type': 'application/json' });
        reply.end(sample.body);
      } });
      try {
        for (const [label, status, wire, rc, transport, reason] of [
          ['unsupported', 404, '{"error":"route not found"}', 1, 'unsupported', 'route_unsupported'],
          ['malformed', 200, '{"truncated":', 3, 'outcome_unknown', 'response_unparseable'],
        ]) {
          sample = { status, body: wire };
          requests = 0;
          capture('consumer/bound-responder-' + label, { status, bytes: Buffer.from(wire) }, 'constructed');
          const result = await responder.cli(argv('fixture-bound-response', 'fixture-epoch', 'fixture-owner'));
          capture('consumer/bound-' + label, result);
          assert.equal(requests, 1, label + ' request count');
          assert.equal(check(result, rc), JSON.stringify({ transport, reason, http_status: status, result: null }) + '\n');
          assert.equal(text(result.stderr), '');
        }
      } finally {
        await responder.close();
      }
    });
    await using(suite, { offline: true }, async daemon => {
      const lost = await daemon.cli(argv('no-listener', 'fixture-epoch', 'fixture-owner'));
      capture('consumer/bound-response-unavailable', lost);
      assert.equal(check(lost, 3), '{"transport":"outcome_unknown","reason":"response_unavailable","result":null}\n');
      assert.equal(text(lost.stderr), '');
    });
  },

  async 'CT-I2-14'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'keyboard', 'allow', ['--', process.execPath, '-e',
        "process.stdin.setRawMode(true); process.stdout.write('compat-key-ready\\n'); process.stdin.on('data', bytes => { if (bytes.equals(Buffer.from([13]))) process.stdout.write('compat-key-cr\\n'); });"]);
      await screenContains(daemon, 'keyboard', 'compat-key-ready');
      const result = await daemon.cli(['send-key', 'keyboard', 'enter']);
      capture('consumer/send-key', result);
      check(result);
      assert.equal(text(result.stdout), "✅ Key 'enter' sent to '\x1b[36mkeyboard\x1b[0m'. (strategy: pty_cr)\n");
      assert.equal(text(result.stderr), '');
      capture('consumer/send-key-receiver', await screenContains(daemon, 'keyboard', 'compat-key-cr'));
    });
  },

  async 'CT-I2-16'({ suite, capture, bridgeListen }) {
    await using(suite, {}, async daemon => {
      const listener = await daemon.cliStart(['listen']);
      await until(() => {
        assert.equal(listener.child.exitCode, null, text(listener.stderr));
        return text(daemon.stdout).includes('[BUS] New agent connected to event bus\n');
      }, 'CLI listener to connect to the fixture bus');

      const sid = `listen-${randomUUID()}`;
      await register(daemon, sid);
      const event = await until(() => {
        assert.equal(listener.child.exitCode, null, text(listener.stderr));
        // The last split item is the unterminated suffix, even when the final chunk is empty.
        return text(listener.stdout).split('\n').slice(0, -1).filter(line => line.startsWith('{')).map(line => JSON.parse(line))
          .find(row => row.type === 'session_register' && row.session_id === sid);
      }, `CLI bus event for ${sid}`);
      assert.equal(event.host, '127.0.0.1');
      capture('consumer/listen', { stdout: listener.stdout, stderr: listener.stderr, rc: null, signal: null, running: true });
      if (bridgeListen) {
        const timestamp = '2026-01-01T00:00:00.000Z';
        const projections = [
          ['surface_orphaned', 'surface-orphaned.jsonl', {
            sid, backend: 'cmux', cmuxWorkspaceId: 'fixture-workspace', surfaceGoneSeconds: 60, livenessVerdict: 'alive', timestamp,
          }],
          ['surface_mismatched', 'surface-mismatched.jsonl', {
            sid, backend: 'cmux', cmuxWorkspaceId: 'fixture-workspace', expectedPtyPid: 123,
            observedSurface: 'fixture-surface', mismatchSeconds: 60, timestamp,
          }],
        ];
        assert.deepEqual(await bridgeListen(text(listener.stdout)), []);
        const lines = projections.map(([type, , fields]) =>
          JSON.stringify({ host: event.host, type, ...fields, extra: 'discarded' }));
        const stdout = 'unparseable\n{broken\n' + lines.join('\n') + '\n';
        capture('consumer/listen-projection-input', { stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), rc: 0 }, 'constructed');
        assert.deepEqual(await bridgeListen(stdout), projections.map(([, file, fields]) =>
          ({ file, payload: JSON.stringify(fields) })));
      }
      await daemon.stopDaemon();
      const disconnected = await until(() => listener.child.exitCode !== null && listener.done, 'listen disconnect');
      const result = { ...disconnected, stdout: listener.stdout, stderr: listener.stderr };
      capture('consumer/listen-disconnect', result);
      check(result, 1);
      const lines = text(listener.stderr).split('\n');
      assert.equal(lines.pop(), '');
      assert.equal(lines.pop(), '\x1b[31m❌ Disconnected from event bus.\x1b[0m');
      assert(lines.length <= 1);
      for (const line of lines) assert.match(line, /^\x1b\[31m❌ WebSocket error \(Local\):\x1b\[0m .+$/);
    });
    {
      await using(suite, {}, async daemon => {
        const frames = ['compat non-json', '{"type":"compat_barrier"}'];
        const output = '{"host":"127.0.0.1","raw":"compat non-json"}\n'
          + '{"host":"127.0.0.1","type":"compat_barrier"}\n';
        let bus;
        const responder = await useResponder(suite, daemon, { onBus(socket) {
          bus = socket;
          for (const [index, frame] of frames.entries()) {
            capture(`consumer/raw-bus/input-${index}`, { frame: Buffer.from(frame) }, 'constructed');
            socket.send(frame);
          }
        } });
        try {
          const listener = responder.cliStart(['listen', '--json']);
          let result;
          let failure;
          listener.done.then(value => { result = value; }, error => { failure = error; });
          await until(() => bus && text(listener.stdout).split('\n').length >= 3, 'two complete raw-bus lines');
          bus.close(1000);
          await until(() => { if (failure) throw failure; return result; }, 'raw bus listener disconnect');
          capture('consumer/raw-bus/listen', result);
          check(result, 1);
          assert.equal(text(result.stdout), output);
          assert.equal(text(result.stderr), '\x1b[31m❌ Disconnected from event bus.\x1b[0m\n');
          if (bridgeListen) assert.deepEqual(await bridgeListen(text(result.stdout)), []);
        } finally { await responder.close(); }
      });
    }

    if (!windows) {
      const id = 'compat-surface';
      const workspaceId = 'e44f3490-c8a1-4b40-8143-a74595a606cd';
      const list = ['--id-format', 'uuids', 'list-workspaces'];
      const tree = ['tree', '--json', '--all'];
      const answer = (argv, stdout) => ({ argv, stdout, stderr: '', rc: 0 });
      for (const orphan of [false, true]) {
        const kind = orphan ? 'surface_orphaned' : 'surface_mismatched';
        const label = `consumer/${kind}`;
        const workspaces = orphan ? [] : [{ type: 'workspace', workspaceId,
          selectedSurface: { type: 'surface', surfaceRef: 'surface:2', title: 'unrelated fixture' } }];
        const cmux = [answer(['ping'], ''), answer(list, (orphan ? '00000000-0000-4000-8000-000000000001' : workspaceId) + '\n'),
          answer(tree, JSON.stringify({ workspaces }))];
        await using(suite, { standIns: { cmux } }, async daemon => {
          assert.equal(daemon.standIns.cmux.workspaceId, workspaceId);
          daemon.standIns.cmux.captureAnswers(capture, `${label}/answers`);
          const listener = await daemon.cliStart(['listen', '--json']);
          await until(() => text(daemon.stdout).includes('[BUS] New agent connected to event bus\n'), 'surface listener connected');
          const before = Date.now();
          await wrap(daemon, id);
          const row = response(await daemon.request(session(id)));
          const events = () => text(listener.stdout).split('\n').slice(0, -1).map(line => JSON.parse(line));
          const event = await until(() => {
            assert.equal(listener.child.exitCode, null);
            return events().find(frame => frame.type === kind);
          }, `precondition: ${kind} debounce and sweep`, 65000);
          const observedAt = Date.now();
          assertStampInWindow(kind, Date.parse(event.timestamp), before, observedAt, 0, 'surface event timestamp');
          assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
          const identity = { sid: id, backend: 'cmux', cmuxWorkspaceId: workspaceId };
          assert.deepEqual([event.host, event.type, event.event_type, event.sender, event.session_id,
            event.sid, event.backend, event.cmuxWorkspaceId], ['127.0.0.1', kind, kind, 'daemon', id, id, 'cmux', workspaceId]);
          const seconds = orphan ? event.surfaceGoneSeconds : event.mismatchSeconds;
          assert(Number.isSafeInteger(seconds) && seconds >= (orphan ? 30 : 10));
          if (orphan) {
            assert.deepEqual([event.livenessVerdict, event.ownerSocketOpen, event.reclaimed], ['gone', true, false]);
            assert.equal(response(await daemon.request(session(id))).healthStatus, 'CONNECTED');
          } else {
            assert(Number.isSafeInteger(row.ptyPid) && row.ptyPid > 0);
            assert.equal(event.expectedPtyPid, row.ptyPid);
            assert.equal(event.observedSurface, 'surface:2 "unrelated fixture"');
          }
          const calls = daemon.standIns.cmux.readCalls();
          assert(calls.some(argv => JSON.stringify(argv) === JSON.stringify(list)));
          assert(calls.some(argv => JSON.stringify(argv) === JSON.stringify(tree)));
          assert(calls.every(argv => cmux.some(entry => JSON.stringify(entry.argv) === JSON.stringify(argv))));
          assert.deepEqual(events().filter(frame => ['surface_mismatched', 'surface_orphaned'].includes(frame.type)), [event]);
          capture(`${label}/invocations`, { bytes: Buffer.from(JSON.stringify(calls)), transport: 'json' });
          capture(`${label}/listen`, { stdout: listener.stdout, stderr: listener.stderr, rc: null, signal: null, running: true });
          assert.equal(text(listener.stderr), '');
          if (bridgeListen) {
            const fields = orphan ? { ...identity, surfaceGoneSeconds: seconds, livenessVerdict: 'gone' }
              : { ...identity, expectedPtyPid: row.ptyPid, observedSurface: event.observedSurface, mismatchSeconds: seconds };
            assert.deepEqual(await bridgeListen(text(listener.stdout)), [{ file: kind.replace('_', '-') + '.jsonl',
              payload: JSON.stringify({ ...fields, timestamp: event.timestamp }) }]);
          }
        });
      }
    }
    if (windows) {
      const { scriptedOwner } = await import('./owner.mjs');
      const id = 'compat-surface';
      const workspaceId = 'e44f3490-c8a1-4b40-8143-a74595a606cd';
      const surfaceId = 'd23fb5de-40c0-49da-9a71-5fa9593bd385';
      const list = ['--id-format', 'uuids', 'list-workspaces'];
      const tree = ['tree', '--json', '--all'];
      const answer = (argv, stdout) => ({ argv, stdout, stderr: '', rc: 0 });
      for (const orphan of [false, true]) {
        const kind = orphan ? 'surface_orphaned' : 'surface_mismatched';
        const label = `consumer/windows-${kind}`;
        const workspaces = orphan ? [] : [{ type: 'workspace', workspaceId,
          selectedSurface: { type: 'surface', surfaceRef: 'surface:2', title: 'unrelated fixture' } }];
        const cmux = [answer(['ping'], ''), answer(list, (orphan ? '00000000-0000-4000-8000-000000000001' : workspaceId) + '\n'),
          answer(tree, JSON.stringify({ workspaces }))];
        await using(suite, { standIns: { cmux } }, async daemon => {
          assert.deepEqual([daemon.standIns.cmux.workspaceId, daemon.standIns.cmux.surfaceId], [workspaceId, surfaceId]);
          daemon.standIns.cmux.captureAnswers(capture, `${label}/answers`);
          const listener = await daemon.cliStart(['listen', '--json']);
          await until(() => text(daemon.stdout).includes('[BUS] New agent connected to event bus\n'), 'Windows surface listener connected');
          assert.equal(listener.child.exitCode, null);
          assert.equal(listener.child.signalCode, null);
          const pid = listener.child.pid;
          assert(Number.isSafeInteger(pid) && pid > 0, 'Expected an owned live process for the modeled PTY PID');
          const registration = { backend: 'cmux', cmux_workspace_id: workspaceId, cmux_surface_id: surfaceId, pty_pid: pid };
          capture(`${label}/registration`, { bytes: Buffer.from(JSON.stringify({ ...registration, pty_pid: '<owned-child>' })) }, 'constructed');
          const before = Date.now();
          await scriptedOwner(daemon, id, await register(daemon, id, registration), capture, label);
          const row = response(await daemon.request(session(id)));
          assert.equal(row.ptyPid, pid);
          const events = () => text(listener.stdout).split('\n').slice(0, -1).map(line => JSON.parse(line));
          const event = await until(() => {
            assert.equal(listener.child.exitCode, null);
            assert.equal(listener.child.signalCode, null);
            return events().find(frame => frame.type === kind);
          }, `precondition: Windows ${kind} debounce and sweep`, 65000);
          assertStampInWindow(kind, Date.parse(event.timestamp), before, Date.now(), 0, 'Windows surface event timestamp');
          assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
          const identity = { sid: id, backend: 'cmux', cmuxWorkspaceId: workspaceId };
          assert.deepEqual([event.host, event.type, event.event_type, event.sender, event.session_id,
            event.sid, event.backend, event.cmuxWorkspaceId], ['127.0.0.1', kind, kind, 'daemon', id, id, 'cmux', workspaceId]);
          const seconds = orphan ? event.surfaceGoneSeconds : event.mismatchSeconds;
          assert(Number.isSafeInteger(seconds) && seconds >= (orphan ? 30 : 10));
          const fields = orphan ? { ...identity, surfaceGoneSeconds: seconds, livenessVerdict: 'gone' }
            : { ...identity, expectedPtyPid: pid, observedSurface: 'surface:2 "unrelated fixture"', mismatchSeconds: seconds };
          for (const [key, value] of Object.entries(fields)) assert(event[key] === value, `Unexpected Windows surface event field ${key}`);
          if (orphan) {
            assert.deepEqual([event.ownerSocketOpen, event.reclaimed], [true, false]);
            assert.equal(response(await daemon.request(session(id))).healthStatus, 'CONNECTED');
          }
          const calls = daemon.standIns.cmux.readCalls();
          const ps = ['-o', 'tty=', '-p', String(pid)];
          const keys = calls.map(args => JSON.stringify(args));
          for (const args of [list, tree, ps]) assert(keys.includes(JSON.stringify(args)), 'Expected native terminal witness invocation');
          const admitted = [...cmux.map(entry => entry.argv), ps].map(args => JSON.stringify(args));
          assert(keys.every(key => admitted.includes(key)), 'Unexpected native terminal witness invocation');
          const surfaces = events().filter(frame => ['surface_mismatched', 'surface_orphaned'].includes(frame.type));
          assert(surfaces.length === 1 && surfaces[0].type === kind, 'Expected exactly one matching Windows surface event');
          capture(`${label}/invocations`, { bytes: Buffer.from(JSON.stringify(calls.map(args => args[0] === '-o'
            ? [...args.slice(0, 3), '<owned-child>'] : args))), transport: 'json' });
          capture(`${label}/listen`, { stdout: listener.stdout, stderr: listener.stderr, rc: null, signal: null, running: true });
          assert.equal(text(listener.stderr), '');
          if (bridgeListen) assert.deepEqual(await bridgeListen(text(listener.stdout)), [{ file: kind.replace('_', '-') + '.jsonl',
            payload: JSON.stringify({ ...fields, timestamp: event.timestamp }) }]);
        });
      }
    }
  },

  async 'CT-I2-19'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'worker-001');
      for (const [id, alias] of [['worker-001', null], ['worker', 'worker']]) {
        const result = await daemon.request(session(id));
        capture(`WX-4/${id}-http`, result);
        const body = response(result);
        assert.equal(body.id, 'worker-001');
        assert.equal(body.alias, alias);
      }
      const unknown = await daemon.request(session('missing'));
      capture('WX-4/missing-http', unknown);
      assert.deepEqual(response(unknown, 404), { error: 'Session not found' });
    });
  },

  async 'CT-I2-20'({ suite, capture, cleanupDelete }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'delete');
      const removed = await daemon.request(session('delete'), { method: 'DELETE' });
      capture('consumer/delete', removed);
      response(removed);
      const again = await daemon.request(session('delete'), { method: 'DELETE' });
      capture('consumer/delete-already-absent', again);
      assert.deepEqual(response(again, 404), { error: 'Session not found', requested: 'delete' });
      const owner = await register(daemon, 'owned-001', { require_owner_proof: true });
      const own = { 'x-telepty-session-token': owner.session_token };
      for (const [label, id, options, status] of [
        ['no-host-token', 'owned-001', { auth: false }, 401],
        ['no-session-bearer', 'owned-001', {}, 403],
        ['alias', 'owned', { headers: own }, 404],
      ]) {
        const refusal = await daemon.request(session(id, '?owned=true'), { method: 'DELETE', ...options });
        capture('consumer/delete-owned-' + label, refusal);
        const body = response(refusal, status);
        if (status === 401) assert.deepEqual(body, deniedCredential);
        if (status === 403) assert.equal(body.code, 'OWNED_DELETE_FORBIDDEN');
        if (status === 404) assert.deepEqual(body, { error: 'Session not found', requested: id });
        if (cleanupDelete && (status === 401 || status === 403)) {
          const { logs, errors } = cleanupDelete(id, daemon.port, refusal.status);
          assert.deepEqual(logs, []);
          assert.equal(errors.length, 1);
          assert(errors[0].includes(status + ' (daemon refused the credential — the entry STAYS'));
        }
        assert.equal(response(await daemon.request(session('owned-001'))).session_epoch, owner.session_epoch);
      }
      const mixed = await daemon.request(session('owned-001', '?owned=true&owner_token=fixture-query'), {
        method: 'DELETE', headers: { ...own, 'x-telepty-owner-token': 'fixture-header' },
      });
      capture('consumer/delete-owned-mixed-carriers', mixed);
      assert.equal(response(mixed, 400).code, 'OWNER_TOKEN_HEADER_INVALID');
      if (cleanupDelete) {
        for (const [id, reply, suffix] of [
          ['delete', removed, '200 (removed from registry)'],
          ['delete', again, '404 (already gone — parent kill propagated)'],
          ['owned-001', mixed, '400 (unexpected; manual verify)'],
        ]) {
          assert.deepEqual(cleanupDelete(id, daemon.port, reply.status),
            { logs: ['DELETE /api/sessions/' + id + ' → ' + suffix], errors: [] });
        }
        const unavailable = { rc: 7, stdout: Buffer.from('000'), stderr: Buffer.alloc(0) };
        capture('consumer/delete-no-answer', unavailable, 'constructed');
        const { logs, errors } = cleanupDelete('delete', daemon.port, text(unavailable.stdout));
        assert.deepEqual(logs, []);
        assert.equal(errors.length, 1);
        assert(errors[0].startsWith('DELETE /api/sessions/delete → no answer from the daemon'));
      }
      assert.equal(response(await daemon.request(session('owned-001'))).session_epoch, owner.session_epoch);
      const deleted = await daemon.request(session('owned-001', '?owned=true'), { method: 'DELETE', headers: own });
      capture('consumer/delete-owned-exact', deleted);
      assert.equal(response(deleted).success, true);
      assert.equal((await daemon.request(session('owned-001'))).status, 404);

      const active = await register(daemon, 'owned-active', { require_owner_proof: true });
      const bearer = { 'x-telepty-session-token': active.session_token };
      const socket = await daemon.websocket(session('owned-active', '?owner=1'), bearer);
      const claim = await until(() => socket.frames.find(frame => frame.type === 'owner_token'), 'active owner claim');
      assert.equal(typeof claim.token, 'string');
      const detached = await daemon.request(session('owned-active', '?owned=true'), {
        method: 'DELETE', headers: { ...bearer, 'x-telepty-owner-token': 'stale-fixture-owner' },
      });
      capture('consumer/delete-stale-owner', detached);
      assert.deepEqual(response(detached), { success: true, status: 'stale-detached' });
      assert.equal(response(await daemon.request(session('owned-active'))).session_epoch, active.session_epoch);
      const closed = await daemon.request(session('owned-active', '?owned=true&owner_token=' + encodeURIComponent(claim.token)), {
        method: 'DELETE', headers: bearer,
      });
      capture('consumer/delete-current-owner-query', closed);
      assert.deepEqual(response(closed), { success: true, status: 'closing' });
      assert.equal((await daemon.request(session('owned-active'))).status, 404);
    });
  },

  async 'CT-I2-23'({ suite }) {
    await using(suite, { cliFileToken: true }, async daemon => {
      assert.equal(JSON.parse(fs.readFileSync(path.join(daemon.state, 'config.json'), 'utf8')).authToken, daemon.token);
      assert.deepEqual(JSON.parse(check(await daemon.cli(['list', '--json']))), []);
    });
  },

  async 'CT-I2-26'({ suite }) {
    await using(suite, { offline: true }, async daemon => {
      assert.equal(check(await daemon.cli(['--version'])), '0.11.4\n');
      assert.equal(check(await daemon.cli(['boot-capabilities'])), JSON.stringify(boot) + '\n');
    });
  },

  async 'CT-I2-36'({ suite, capture, matchRef }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'ref');
      const file = path.join(daemon.cwd, 'reference.md');
      const bytes = Buffer.from('compat reference bytes\n');
      fs.writeFileSync(file, bytes);
      const hash = sha256(bytes);
      const shared = path.join(daemon.state, 'shared');
      for (const [label, extra] of [['bare', []], ['suffix', ['compat-suffix']]]) {
        const result = await daemon.cli(['inject', '--ref', file, '--from', 'orchestrator', 'ref', ...extra]);
        capture('WX-5/ref-' + label, result);
        injected(result, 'ref');
        assert.deepEqual(fs.readFileSync(path.join(shared, hash + '.md')), bytes);
        const expected = `[context-ref] Read ~/.telepty/shared/${hash}.md and use it as the source of truth for this task.` +
          (extra.length ? ' ' + extra[0] : '');
        const screen = await until(async () => {
          const observed = await daemon.request(session('ref', '/screen?raw=true&lines=30'));
          const raw = response(observed).screen;
          return (windows ? windowsPtyText(raw) : raw).includes(expected) && observed;
        }, 'tag-produced reference prompt ' + label);
        capture('consumer/reference-screen-' + label, screen);
        const raw = response(screen).screen;
        const actual = (windows ? windowsPtyText(raw) : raw).match(/\[context-ref\] Read ~\/\.telepty\/shared\/[^\r\n]+/g)
          ?.find(line => line === expected);
        assert.equal(actual, expected);
        if (matchRef) assert.equal(matchRef(actual, shared), null);
      }
    });
  },
});

Object.assign(cases, {
  async 'CT-I2-10'({ suite, capture, observeSend, submitOutcome, parseInjectId }) {
    await using(suite, {}, async daemon => {
      const sends = [];
      for (const [label, options] of [
        ['force', ['--submit', '--submit-force', '--from', 'orchestrator']],
        ['dispatch', ['--submit', '--no-submit-force', '--submit-retry', '0', '--from', 'orchestrator']],
        ['report', ['--submit', '--no-submit-force', '--submit-retry', '2', '--from', 'orchestrator']],
        ['unnamed', ['--submit']],
        ['self', ['--submit', '--from', 'orchestrator']],
      ]) {
        const target = { self: 'orchestrator', force: 'controller-force' }[label] ?? 'controller';
        if (['force', 'dispatch', 'self'].includes(label)) await wrap(daemon, target);
        const logOffset = daemon.stdout.length;
        const result = await daemon.cli(['inject', ...options, target, `compat-${label}`]);
        capture(`WX-5/submit-${label}`, result);
        const id = injected(result, target);
        observeSend(label, result, 'handed_over');
        sends.push({ label, target, id, result, log: text(daemon.stdout.subarray(logOffset)) });
      }
      // The classifiers consume the validated wire above. The remaining checks belong to CT-I2-10.
      for (const { label, target, id, result, log } of sends) {
        if (parseInjectId && label === 'dispatch') {
          assert.equal(parseInjectId(text(result.stdout)), id);
          const marker = '   inject_id: ' + id + '\n';
          for (const [shape, stdout, expected] of [
            ['duplicate', marker.repeat(2), id],
            ['different', marker + '   inject_id: ' + randomUUID() + '\n', ''],
            ['absent', 'no transport id\n', ''],
          ]) {
            capture('consumer/dispatch-id-' + shape, { stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), rc: 0 }, 'constructed');
            assert.equal(parseInjectId(stdout), expected);
          }
        }
        if (label === 'dispatch' || label === 'report') {
          const lines = log.split('\n');
          const submit = lines.filter(line => line.startsWith('[SUBMIT] Session controller ('));
          assert.equal(submit.length, 1, 'An immediate submit must make one submit request');
          if (label === 'report') assert.match(submit[0], /, retries: 2, pre_delay: 0ms$/);
          else assert(!submit[0].includes('retries:'), 'Dispatch with retry budget 0 reported retries');
          capture('consumer/submit-receiver-' + label, await screenContains(daemon, target, 'compat-' + label));
        }
        if (label === 'force') {
          assert.match(text(result.stdout),
            /^✅ Enter sent to the session bridge \(stage: sent_to_bridge\) \[forced\].*consumption=unknown\.$/m);
          if (submitOutcome) assert.equal(submitOutcome({
            rc: result.rc, stdout: text(result.stdout), stderr: text(result.stderr),
          }), 'unknown', 'Forced immediate submit does not establish consumption');
        }
      }
      const unavailable = await daemon.request(session('controller', '/submit'), { method: 'POST',
        body: { force: true, inject_id: '043d3bf5-8591-4290-b645-e7285bedc045' } });
      capture('consumer/submit-immediate-no-pair', unavailable);
      const body = response(unavailable, 503);
      assert.equal(body.submit_stage, 'not_written');
      assert.equal(body.reason, 'submit_pair_unavailable');
      assert.equal(body.immediate_submit, true);
      const sid = 'legacy-owner-absent';
      await register(daemon, sid);
      const failed = await daemon.request(session(sid, '/submit'), { method: 'POST', body: { force: true } });
      capture('consumer/submit-legacy-strategy-failed', failed);
      assert.deepEqual(response(failed, 503), {
        error: 'Submit failed via all strategies (kitty/cmux/pty)', strategy: 'none',
        attempts: 0, gated: false, forced: true,
      });
      await daemon.verify();
    });
    await using(suite, { prepare({ env }) { env.TELEPTY_SUBMIT_GATE = 'off'; } }, async daemon => {
      const record = await register(daemon, 'legacy-submit');
      const owner = await daemon.websocket(session('legacy-submit', '?owner=1'), {
        'x-telepty-session-token': record.session_token,
      });
      await until(() => owner.frames.some(frame => frame.type === 'owner_token'), 'legacy submit owner');
      for (const [retries, total] of [['0', 1], ['2', 3]]) {
        const offset = owner.frames.length;
        const result = await daemon.cli(['inject', '--submit', '--no-submit-force', '--submit-retry', retries,
          '--from', 'orchestrator', 'legacy-submit', 'compat-legacy-retry-' + retries]);
        capture('WX-5/submit-legacy-retry-' + retries, result);
        const id = injected(result, 'legacy-submit');
        const attempts = total === 1 ? '' : ' (3 attempts)';
        assert.equal(text(result.stdout).replace('   inject_id: ' + id + '\n', ''),
          "✅ Context injected successfully into '\x1b[36mlegacy-submit\x1b[0m'.\n" +
          '✅ Submitted via pty_cr' + attempts +
          ' (handed to the session transport; PTY write and consumption unconfirmed by this response).\n');
        const frames = await until(() => {
          const writes = owner.frames.slice(offset).filter(frame => frame.type === 'inject' && frame.data === '\r');
          return writes.length >= total && writes;
        }, 'legacy receiver Enter frames for retry budget ' + retries);
        assert.equal(frames.length, total);
        for (const [index, frame] of frames.entries()) {
          const wireIndex = owner.frames.indexOf(frame);
          capture('consumer/submit-legacy-cr-' + retries + '-' + index, { frame: owner.wire[wireIndex] });
        }
      }
    });
    for (const remedy of ['park', 'reject']) {
      await using(suite, { prepare({ env }) { env.TELEPTY_MODAL_REMEDY = remedy; } }, async daemon => {
        // A protocol owner publishes a modal marker. The daemon decides whether to forward Enter.
        const record = await register(daemon, 'submit-modal', { command: 'codex' });
        const owner = await daemon.websocket(session('submit-modal', '?owner=1'), {
          'x-telepty-session-token': record.session_token,
          'x-telepty-bridge-capabilities': 'immediate-submit-v1',
        });
        await until(() => owner.frames.find(frame => frame.type === 'owner_token'), 'fixture modal owner claim');
        owner.socket.send(JSON.stringify({ type: 'ready' }));
        owner.socket.send(JSON.stringify({ type: 'output', data: 'Press enter to continue\r\n' }));
        capture('consumer/submit-modal-screen-' + remedy, await screenContains(daemon, 'submit-modal', 'Press enter to continue'));
        const submitted = await daemon.request(session('submit-modal', '/submit'), {
          method: 'POST', body: { force: true },
        });
        capture('consumer/submit-modal-' + remedy, submitted);
        const body = response(submitted, remedy === 'park' ? 200 : 409);
        assert.equal(body.reason, 'codex_modal_ui');
        assert.equal(body.forced, true);
        assert(!('immediate_submit' in body) && !('submit_stage' in body));
        assert(!owner.frames.some(frame => frame.data === '\r'), 'Modal owner received an Enter frame');
      });
    }
  },

  async 'CT-I2-35'({ suite, matchRef, bindPrompt, stageWorkerRef, capture }) {
    await using(suite, {}, async daemon => {
      const shared = path.join(daemon.state, 'shared');
      const request = 'a2175da6-ef29-43e0-b2f1-000000000035';
      const challenge = daemon.registerSecret('A'.repeat(43));
      const bytes = Buffer.from('staged fixture\n<!-- aigentry-report v1 -->\nREPORT_ENVELOPE request_id=' + request +
        ' challenge=' + challenge + ' dispatch_task=1324 sid=staged attempt=1 dir=$AIGENTRY_REPORT_OUTBOX/' + request + '\n');
      const input = path.join(daemon.cwd, 'source.md');
      const manifest = path.join(daemon.cwd, 'manifest.json');
      const receipt = path.join(daemon.cwd, 'receipt.json');
      const manifestBytes = JSON.stringify({ sid: 'staged', task: '1324', attempt: '1', receipt, env: { HOME: daemon.home } });
      const manifestHash = sha256(manifestBytes);
      fs.writeFileSync(input, bytes);
      fs.writeFileSync(manifest, manifestBytes);
      fs.writeFileSync(receipt, JSON.stringify({
        hash: manifestHash, attempt: '1', state: 'running', supervisorPid: process.pid, childPid: process.pid,
      }));
      fs.writeFileSync(path.join(daemon.cwd, 'sandbox-current.json'), JSON.stringify({ manifest, hash: manifestHash }));
      const stage = () => stageWorkerRef(daemon.cwd, 'staged', '1324', input);
      const hash = sha256(bytes);
      const file = stage();
      assert.equal(file, path.join(shared, hash + '.md'));
      assert.equal(stage(), file);
      const makePrompt = (entry) => `[context-ref] Read ${entry} and use it as the source of truth for this task.`;
      assert.equal(matchRef(makePrompt(file), shared), file);
      assert.equal(matchRef(makePrompt(file.replace(hash, hash.toUpperCase())), shared), null);
      assert.equal(matchRef(makePrompt(path.join(daemon.cwd, hash + '.md')), shared), null);
      assert.equal(matchRef(makePrompt(file) + ' extra', shared), null);
      await wrap(daemon, 'staged');
      const sent = await daemon.cli(['inject', '--from', 'orchestrator', 'staged', makePrompt(file)]);
      capture('consumer/staged-ref-send', sent);
      injected(sent, 'staged');
      const screen = await until(async () => {
        const reply = await daemon.request(session('staged', '/screen?raw=true&lines=30'));
        return response(reply).screen.includes(makePrompt(file)) && reply;
      }, 'inline staged reference on the fixture receiver');
      capture('consumer/staged-ref-screen', screen);
      const rawScreen = response(screen).screen;
      const screenText = windows ? rawScreen.replace(/\x1b\]0;[^\x07]*\x07|\x1b\[[0-?]*[ -/]*[@-~]/g, '') : rawScreen;
      const observed = screenText.split(/[\r\n]+/).find(line => line === makePrompt(file));
      assert.equal(observed, makePrompt(file));
      assert.deepEqual(fs.readFileSync(file), bytes);
      const args = { sharedDir: shared, outbox: path.join(daemon.cwd, 'outbox'), sid: 'staged', attempt: '1' };
      const bound = bindPrompt(args, observed);
      assert.deepEqual(JSON.parse(JSON.stringify(bound)), { r: request, c: challenge, before: [] });
      capture('consumer/staged-ref-binding', { bytes: Buffer.from(JSON.stringify(bound)) }, 'constructed');
      fs.appendFileSync(file, 'changed after staging\n');
      assert.throws(stage, /SANDBOX_REF_CHANGED/);
      assert.equal(bindPrompt(args, makePrompt(file)), null);
    });
  },

  async 'CT-I2-30'({ suite, submitOutcome, sends, capture }) {
    classifySubmit({ submitOutcome, capture });
    const force = sends.find(entry => entry.label === 'force').result;
    const decision = (result) => submitOutcome({ rc: result.rc, stdout: text(result.stdout), stderr: text(result.stderr) });
    assert.equal(decision(force), 'unknown');
    await using(suite, {}, async daemon => {
      await register(daemon, 'submit-timeout', { command: 'claude' });
      const timeout = await daemon.cli(['inject', '--submit', '--submit-retry', '0',
        '--from', 'orchestrator', 'submit-timeout', 'compat-submit-timeout']);
      capture('WX-5/submit-live-bootstrap-timeout', timeout);
      injected(timeout, 'submit-timeout');
      assert.match(text(timeout.stdout),
        /^⚠️  Submit gated-timeout \(bootstrap_not_ready, last_state=[^)]+\)\. Try /m);
      assert.equal(text(timeout.stderr), '');
      assert.equal(decision(timeout), 'gate_timeout');

      await register(daemon, 'submit-poll', { delivery_type: 'mailbox', lease_seconds: 300 });
      const refused = await daemon.cli(['inject', '--submit', '--submit-force',
        '--from', 'orchestrator', 'submit-poll', 'compat-submit-poll']);
      const idLines = check(refused, 1).split('\n').filter(line => line.includes('inject_id:'));
      assert.equal(idLines.length, 1);
      assert.match(idLines[0], new RegExp('^   inject_id: ' + uuid + '$'));
      const prefix = '⚠️  Submit failed: ';
      assert(text(refused.stderr).startsWith(prefix));
      const outcome = decision(refused);
      assert.equal(outcome, 'failed');
      const failedSubmit = await daemon.request(session('submit-poll', '/submit'), {
        method: 'POST', body: { force: true },
      });
      assert.equal(failedSubmit.status, 500);
      const meta = await daemon.verify();
      assert.equal(meta.instance_id, daemon.identity.instance_id);
      // The tag's error body and the CLI's parse diagnostic contain runtime-dependent detail.
      capture('WX-5/submit-live-poll-500-summary', { status: failedSubmit.status, bytes: Buffer.from(JSON.stringify({
        http_status: failedSubmit.status, exit: refused.rc, stderr_prefix: prefix,
        decision: outcome, same_instance: true,
      })) }, 'captured-summary');
    });
    await using(suite, {}, async daemon => {
      await register(daemon, 'submit-connection', { command: 'claude' });
      const child = await daemon.cliStart(['inject', '--submit', '--submit-retry', '0',
        '--from', 'orchestrator', 'submit-connection', 'compat-submit-connection']);
      await until(() => text(daemon.stdout).includes('[SUBMIT] Session submit-connection (claude)\n'),
        'parked submit request to reach the owned daemon');
      await daemon.stopDaemon();
      const ended = await until(() => child.child.exitCode !== null && child.done, 'submit after the owned listener exits');
      const result = { ...ended, stdout: child.stdout, stderr: child.stderr };
      capture('WX-5/submit-live-connection-lost', result);
      assert.match(check(result, 1), /^   inject_id: /m);
      assert.match(text(result.stderr), /^⚠️  Submit failed: Could not reach http:\/\/127\.0\.0\.1:\d+ — [^\n]+\n$/);
      assert.equal(decision(result), 'failed');
    });
    await using(suite, {}, async daemon => {
      const { readyOwner } = await import('./owner.mjs');
      for (const [label, prompt, expected] of [
        ['queued', 'fixture body waiting in the composer', 'queued'],
        ['consumed', 'fixture body beginning a new turn', 'consumed'],
        ['unobservable', 'short body', 'unknown'],
      ]) {
        const id = `submit-${label}`;
        const registration = await register(daemon, id, { command: 'claude' });
        const owner = await readyOwner(daemon, id, registration, capture, `WX-5/${id}`);
        const busy = label !== 'consumed';
        owner.send({ type: 'output', data: busy ? 'Thinking\n' : '\x1b]133;A\x07' });
        await until(async () => {
          const state = response(await daemon.request(session(id, '/state'))).activity_observation;
          return busy ? state.kind === 'busy_indicator_pattern_observed' && state.duration_ms >= 250
            : state.kind === 'osc_133_a_or_b_observed';
        }, `initial ${label} composer state`);
        const pending = daemon.cli(['inject', '--submit', '--submit-retry', '0', '--from', 'orchestrator', id, prompt]);
        const first = await owner.receive('inject');
        assert.equal(first.data, '\x1b[200~' + prompt + '\x1b[201~');
        assert.equal((await owner.receive('inject')).data, '\r');
        owner.send({ type: 'output', data: label === 'queued' ? `${prompt}\nThinking\n`
          : label === 'consumed' ? 'fixture new output\n' : 'Thinking\n' });
        const result = await pending;
        capture(`WX-5/${id}-cli`, result);
        const injectId = injected(result, id);
        assert.equal(first.inject_id, injectId);
        assert.equal(text(result.stderr), '');
        const prefix = `✅ Context injected successfully into '\x1b[36m${id}\x1b[0m'.\n   inject_id: ${injectId}\n`;
        const stdout = text(result.stdout);
        assert(stdout.startsWith(prefix));
        const submit = stdout.slice(prefix.length).replace(/ \[gate [1-9]\d*ms\]/, '');
        const tail = busy ? ' (dispatched-after-gate-timeout)' : '';
        const expectedLine = label === 'queued'
          ? `⚠️  Submitted via pty_cr${tail}, but recipient is BUSY — text QUEUED, NOT consumed as a new turn. It will be processed after the current turn ends; if a reply is expected, fall back to pulling the recipient's state.\n`
          : label === 'consumed' ? '✅ Submitted via pty_cr — consumed as a new turn.\n'
            : `✅ Submitted via pty_cr${tail} (consumption=unknown — delivered to PTY; turn-consumption not observable).\n`;
        assert.equal(submit, expectedLine);
        assert.equal(decision(result), expected);
      }
      const { publicKey } = generateKeyPairSync('ed25519');
      const public_key_spki = daemon.registerSecret(publicKey.export({ type: 'spki', format: 'pem' }));
      await register(daemon, 'submit-protected', { external_approval_policy: { public_key_spki } });
      const result = await daemon.request(session('submit-protected', '/submit'), { method: 'POST', body: { force: true } });
      capture('WX-5/submit-live-protected-refusal', result);
      assert.deepEqual(response(result, 403), { success: false, httpStatus: 403, code: 'EXTERNAL_APPROVAL_REQUIRED', bytes_written: 0,
        error: 'This protected session requires an external signature through the supported inject ingress.' });
    });
  },
});

Object.assign(cases, {
  async 'CT-I2-32'({ suite, capture, listTrust, registryList }) {
    await using(suite, {}, async local => {
      const empty = await local.cli(['list', '--json']);
      const http = await local.request(api);
      const denied = await local.request(api, { auth: false });
      capture('consumer/trust-empty', empty);
      capture('consumer/trust-empty-http-auth-refused', denied);
      assert.equal(listTrust('worker', empty, http.status), 1);
      assert.equal(denied.status, 401);
      assert.equal(listTrust('worker', empty, denied.status), 2);
      assert.equal(listTrust('worker', empty, '000'), 2);
      const replay = (result, status, expected, diagnostic) => {
        for (const reader of ['cleanup', 'reconciler']) {
          const { listing, diagnostics } = registryList(reader, result, status);
          if (windows && listing !== expected) {
            capture('consumer/windows-listing-' + reader, {
              bytes: Buffer.from(JSON.stringify({ status, listing: listing === null ? 'refused' : 'returned',
                diagnostics: diagnostics.map(String).join('\n').slice(0, 2048) })),
            });
          }
          if (windows) assert(listing === expected, reader + ' replay listing differed');
          else assert.equal(listing, expected, reader);
          if (diagnostic) assert(diagnostics.some(line => line.includes(diagnostic)), reader);
          else assert.deepEqual(diagnostics, []);
        }
      };
      replay(empty, http.status, '[]');
      replay(empty, denied.status, null, 'unauthorized');
      const unreachable = { rc: 7, stdout: Buffer.from('000'), stderr: Buffer.alloc(0) };
      capture('consumer/trust-unreachable-http', unreachable, 'constructed');
      replay(empty, text(unreachable.stdout), null, 'unreachable');
      await register(local, 'worker', {}, { diagnoseFailure: true });
      const found = await local.cli(['list', '--json']);
      capture('consumer/trust-found', found);
      assert.equal(listTrust('worker', found, '000'), 0);
      replay(found, '000', text(found.stdout).trimEnd());
      await using(suite, {}, async peer => {
        local.usePeer('fixturepeer', peer);
        const incomplete = await local.cli(['list', '--json']);
        capture('consumer/trust-incomplete', incomplete);
        assert.equal(incomplete.rc, 1);
        assert.equal(listTrust('worker', incomplete, http.status), 2);
        replay(incomplete, http.status, null, 'non-zero');
      });
      const malformed = { stdout: Buffer.from('invalid JSON'), stderr: Buffer.alloc(0), rc: 0 };
      capture('consumer/trust-malformed', malformed, 'constructed');
      assert.equal(listTrust('worker', malformed, 200), 2);
      replay(malformed, 200, null, 'non-JSON');
    });
  },

  async 'CT-I2-34'({ suite, capture, bindScreen, readViewport }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'binding');
      const read = async (label) => {
        const result = await daemon.cli(['session', 'info', 'binding', '--json']);
        capture('consumer/screen-binding-' + label, result);
        return JSON.parse(check(result));
      };
      const first = await read('before');
      const ready = windows ? await observeReadyBridge(daemon, 'binding') : undefined;
      const second = await read('after');
      const tuple = bindScreen(first, 'binding');
      if (windows) {
        // security-actions.js:862–928: the registration and the output-triggered announcement have different timing.
        assert(Number.isSafeInteger(second.ownerPid) && second.ownerPid > 1);
        assert.equal(first.ownerPid, second.ownerPid);
        assert.equal(first.session_epoch, second.session_epoch);
        assert.equal(second.transport.readiness.owner_generation, ready.transport.readiness.owner_generation);
        assert.equal(second.ptyPid, ready.ptyPid);
        if (second.ptyPid === null) {
          assert.equal(first.ptyPid, null);
          assert.equal(tuple, null);
          assert.equal(bindScreen(second, 'binding'), null);
          assert.equal(readViewport(second, 'binding'), 'session process identity unavailable');
          return;
        }
        assert.equal(second.ptyPid, ready.transport.readiness.process_started.pid);
        if (first.ptyPid === null) {
          assert.equal(tuple, null);
          assert.equal(readViewport(first, 'binding'), 'session process identity unavailable');
        }
      }
      const stable = windows && first.ptyPid === null ? second : first;
      const binding = bindScreen(stable, 'binding');
      assert(Array.isArray(binding), 'Live session-info row did not produce a screen binding');
      assert.deepEqual(bindScreen(second, 'binding'), binding);
      assert.equal(readViewport(stable, 'binding'), 'current-screen adapter unsupported');
      const noBootstrap = { ...stable, transport: { ...stable.transport, bootstrap: null } };
      assert(Array.isArray(bindScreen(noBootstrap, 'binding')), 'Null bootstrap must preserve the screen binding');
      for (const row of [
        { ...stable, host: 'peer' }, { ...stable, ownerPid: null },
        { ...stable, transport: { ...stable.transport, bootstrap: { ready: false } } },
      ]) assert.equal(bindScreen(row, 'binding'), null);
      assert.notDeepEqual(bindScreen({ ...stable, lastConnectedAt: '2020-01-01T00:00:00.000Z' }, 'binding'), binding);
    });
  },

  async 'CT-I2-42'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      // Exercise the tag's credential check for constructed JSON requests.
      const message = { message: 'fixture message' };
      const event = { type: 'compat.fixture', data: message };
      for (const [label, route, body] of [
        ['publish', '/api/bus/publish', event],
        ['events', '/api/events', message],
        ['broadcast', api + '/broadcast/inject', message],
      ]) {
        const reply = await daemon.request(route, { method: 'POST', body, auth: false });
        capture('consumer/dustcraw-' + label, reply, 'constructed');
        assert.deepEqual(response(reply, 401), deniedCredential);
      }
      const subscriber = await daemon.websocket('/api/bus');
      const publication = await daemon.request('/api/bus/publish', { method: 'POST', body: event });
      capture('consumer/dustcraw-publish-with-fixture-auth', publication, 'constructed');
      assert.deepEqual(response(publication), { success: true, delivered: 1 });
      const frame = await until(() => subscriber.wire[0], 'publication on the fixture bus');
      capture('consumer/dustcraw-bus-frame', { frame }, 'constructed');
      assert.equal(text(frame), JSON.stringify(event));
      const missingPrompt = await daemon.request(api + '/broadcast/inject', { method: 'POST', body: message });
      capture('consumer/dustcraw-broadcast-with-fixture-auth', missingPrompt, 'constructed');
      assert.deepEqual(response(missingPrompt, 400), { success: false, code: 'INVALID_REQUEST', error: 'prompt is required' });
    });
  },
});

cases['CT-I2-22'] = async ({ suite, teleptyChildEnv, sendChildEnv, trackerCaller, bootTarget, bootInputPolicy, capture }) => {
  await using(suite, {}, async daemon => {
    const base = {
      TELEPTY_PORT: String(daemon.port), TELEPTY_HOST: '127.0.0.1',
      TELEPTY_SESSION_ID: 'inherited-sender', TELEPTY_SESSION_TOKEN: 'fixture-token',
      TELEPTY_SESSION_NONCE: 'fixture-nonce', TELEPTY_SUBMIT_FORCE_DEFAULT: '1',
      telepty_session_other: 'fixture-other', TELEPTY_SESSION_ORIGIN: 'fixture-origin',
    };
    const endpoint = { TELEPTY_PORT: base.TELEPTY_PORT, TELEPTY_HOST: base.TELEPTY_HOST };
    assert.deepEqual({ ...teleptyChildEnv(base) },
      { ...endpoint, telepty_session_other: 'fixture-other', TELEPTY_SESSION_ORIGIN: 'fixture-origin' });
    assert.deepEqual({ ...sendChildEnv(base) }, endpoint);
    assert.deepEqual(bootTarget({}), { port: '3848' });
    assert.deepEqual(bootTarget(endpoint), { port: String(daemon.port) });
    assert.equal(bootTarget({ ...endpoint, TELEPTY_HOST: 'localhost' }).verdict, 'TARGET_REFUSED');
    assert.equal(bootTarget({ ...endpoint, TELEPTY_PORT: '65536' }).verdict, 'TARGET_REFUSED');
    assert.equal(trackerCaller(base), 'inherited-sender');
    assert.equal(trackerCaller(sendChildEnv(base)), null);
    assert.equal(trackerCaller({ TELEPTY_SESSION_ID: 'invalid sid' }), null);
    await wrap(daemon, 'env-child', 'allow', ['--', fixtureTool('/bin/sh'), '-c',
      'printf "compat-env:%s:%s:%s\n" "$TELEPTY_SESSION_ID" "$TELEPTY_AVAILABLE" "$TELEPTY_PORT"; exec /bin/cat']);
    const result = await until(async () => {
      const screen = await daemon.cli(['read-screen', 'env-child', '--lines', '10']);
      return check(screen).includes(`compat-env:env-child:true:${daemon.port}`) && screen;
    }, 'wrapped child environment');
    capture('consumer/wrapped-env', result);
    const childSid = check(result).match(/compat-env:([^:]+):true:/)?.[1];
    assert.equal(trackerCaller({ TELEPTY_SESSION_ID: childSid }), 'env-child');
    const sent = await daemon.cli(['inject', 'env-child', 'compat-unattributed']);
    capture('consumer/host-launch-send', sent);
    const id = injected(sent, 'env-child');
    const audit = await until(async () => {
      const reply = await daemon.request('/api/injects?to=env-child');
      return response(reply).injects.some(row => row.inject_id === id) && reply;
    }, 'host launch audit row');
    capture('consumer/host-launch-audit', audit);
    const row = response(audit).injects.find(entry => entry.inject_id === id);
    assert.equal(row.claimed_from, null);
    assert.equal(row.verified_sender_sid, null);
  });
  assert.equal(bootInputPolicy({}), undefined);
  const { prepareClient } = supervision('unused');
  let clientFile;
  await using(suite, { offline: true, prepareClient(fixture) {
    clientFile = prepareClient(fixture);
    return clientFile;
  } }, async daemon => {
    const admitted = await daemon.cli(['allow-check', '--input-policy', 'user-supervised']);
    capture('consumer/boot-supervised-admission', admitted);
    if (process.platform === 'win32') {
      assert.equal(check(admitted, 1), JSON.stringify({
        schema: 'telepty.allow-admission/v1', ok: false, code: 'SUPERVISION_CLIENT_INVALID',
      }) + '\n');
      assert.equal(text(admitted.stderr), '');
      assert.throws(() => bootInputPolicy({ TELEPTY_SUPERVISION_CLIENT_FILE: clientFile }, admitted),
        /Unexpected boot refusal on fd/);
      return;
    }
    assert.equal(bootInputPolicy({ TELEPTY_SUPERVISION_CLIENT_FILE: clientFile }, admitted), 'user-supervised');
  });
};
