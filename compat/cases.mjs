import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, sha256, until, version } from './isolation.mjs';

const api = '/api/sessions';
const session = (id, suffix = '') => `${api}/${id}${suffix}`;
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const text = (bytes) => bytes.toString('utf8');
const clean = (bytes) => text(bytes).replace(/\x1b\[[0-9;]*m/g, '');
const echo = ['--', '/bin/cat'];

function check(result, status = 0) {
  assert.equal(result.rc, status, text(result.stderr));
  assert.equal(result.signal, null);
  return text(result.stdout);
}

function response(result, status = 200) {
  assert.equal(result.status, status, text(result.bytes));
  return result.json();
}

async function using(suite, options, action) {
  const daemon = await fixture(suite, options);
  try { await action(daemon); } finally { await daemon.close(); }
}

async function register(daemon, id, options = {}) {
  const result = await daemon.request(`${api}/register`, { method: 'POST',
    body: { session_id: id, cwd: daemon.cwd, command: 'fixture', ...options } });
  assert.equal(result.status, 201, 'Fixture session registration');
  return result.json();
}

async function wrap(daemon, id, verb = 'allow', command = echo) {
  const commandRun = await daemon.cliStart([verb, '--id', id, ...command]);
  await until(() => {
    assert.equal(commandRun.child.exitCode, null, text(commandRun.stderr));
    return text(commandRun.stdout).includes(`\x1b]0;⚡ telepty :: ${id}\x07`);
  }, `${verb} terminal title for ${id}`);
  await until(async () => {
    const row = response(await daemon.request(session(id)));
    return row.healthStatus === 'CONNECTED' && row.transport?.bootstrap?.ready && row.ready;
  }, `ready wrapped session ${id}`);
  return commandRun;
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
    assert.equal(row.locator.project_id, path.basename(row.cwd));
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
  },

  async 'CT-FIX-04'({ suite, capture, layout }) {
    await using(suite, {}, async local => {
      const titles = [];
      for (const id of ['foo-claude', 'foo-claude-extra', 'foo-codex']) {
        const wrapped = await wrap(local, id);
        const title = `⚡ telepty :: ${id}`;
        assert.deepEqual(text(wrapped.stdout).match(/\x1b\]0;[^\x07]*\x07/g), [`\x1b]0;${title}\x07`]);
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
        assert.deepEqual(layout('title', title), index === 2 ? {} : { 'foo-claude': 1 });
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
    const token = 'tpc1.1.' + randomBytes(32).toString('base64url');
    const prepare = ({ env, state }) => {
      const file = path.join(state, 'profiles.json');
      fs.writeFileSync(file, JSON.stringify({ schema: 'telepty.client-profiles/v1', profiles: [{
        profile: 'compat', inbox_prefix: 'compat', targets: ['visible'], generation: 1,
        token_verifier: 'sha256:' + sha256(token), not_before: '2020-01-01T00:00:00Z',
      }] }), { mode: 0o600 });
      env.TELEPTY_CLIENT_PROFILES_FILE = file;
    };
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

  async 'CT-I2-3'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'worker-001', { command: 'fixture' });
      for (const [id, label] of [['worker-001', 'exact'], ['worker', 'prefix']]) {
        const result = await daemon.cli(['session', 'info', id, '--json']);
        capture(`WX-4/${label}-cli`, result);
        const row = JSON.parse(check(result));
        assert.equal(row.id, 'worker-001');
        assert.equal(row.host, '127.0.0.1');
        assert.equal(row.command, 'fixture');
        assert.equal(row.alias, null);
      }
      const unknown = await daemon.cli(['session', 'info', 'missing', '--json']);
      capture('WX-4/missing-cli', unknown);
      assert.equal(check(unknown, 1), '');
      assert.match(text(unknown.stderr), /Session 'missing' was not found on any discovered host\./);
    });
  },

  async 'CT-I2-4'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'screen', 'allow', ['--', '/bin/sh', '-c',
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
  },

  async 'CT-I2-7'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'create', 'allow-create-v1');
      const before = response(await daemon.request(session('create')));
      const duplicate = await daemon.cli(['allow-create-v1', '--id', 'create', ...echo]);
      capture('consumer/create-duplicate', duplicate);
      assert.equal(check(duplicate, 1), '');
      assert.match(text(duplicate.stderr), /Session 'create' already exists; allow-create-v1 refused it unchanged\./);
      const after = response(await daemon.request(session('create')));
      assert.equal(after.session_epoch, before.session_epoch);
      assert.equal(after.ownerPid, before.ownerPid);
    });
  },

  async 'CT-I2-8'({ suite }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'ordinary');
      const rows = JSON.parse(check(await daemon.cli(['list', '--json'])));
      assert.equal(rows.find(row => row.id === 'ordinary')?.type, 'wrapped');
    });
  },

  async 'CT-I2-9'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const result = await daemon.cli(['spawn', '--id', 'argv', '--background', '--', '/bin/sh', '-c',
        "printf 'argc=%s first=<%s> second=<%s>\\n' \"$#\" \"$1\" \"$2\"; exec /bin/cat",
        '_', 'two words', '--literal']);
      capture('consumer/spawn', result);
      check(result);
      await until(async () => check(await daemon.cli(['read-screen', 'argv', '--lines', '10']))
        .includes('argc=2 first=<two words> second=<--literal>'), 'child argument boundaries');
    });
  },

  async 'CT-I2-13'({ suite, capture }) {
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
    });
  },

  async 'CT-I2-14'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'keyboard');
      const result = await daemon.cli(['send-key', 'keyboard', 'enter']);
      capture('consumer/send-key', result);
      check(result);
      assert.match(clean(result.stdout), /^✅ Key 'enter' sent to 'keyboard'\. \(strategy: [^)]+\)$/m);
    });
  },

  async 'CT-I2-16'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const listener = await daemon.cliStart(['listen', '--json']);
      await until(() => {
        assert.equal(listener.child.exitCode, null, text(listener.stderr));
        return text(daemon.stdout).includes('[BUS] New agent connected to event bus\n');
      }, 'CLI listener to connect to the fixture bus');

      const sid = `listen-${randomUUID()}`;
      await register(daemon, sid);
      const event = await until(() => {
        assert.equal(listener.child.exitCode, null, text(listener.stderr));
        // The last split item is the unterminated suffix, even when the final chunk is empty.
        return text(listener.stdout).split('\n').slice(0, -1).map(line => JSON.parse(line))
          .find(row => row.type === 'session_register' && row.session_id === sid);
      }, `CLI bus event for ${sid}`);
      assert.equal(event.host, '127.0.0.1');
      capture('consumer/listen', { stdout: listener.stdout, stderr: listener.stderr, rc: null, signal: null, running: true });
    });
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

  async 'CT-I2-20'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await register(daemon, 'delete');
      const removed = await daemon.request(session('delete'), { method: 'DELETE' });
      capture('consumer/delete', removed);
      response(removed);
      const again = await daemon.request(session('delete'), { method: 'DELETE' });
      assert.equal(again.status, 404);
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
      const result = await daemon.cli(['inject', '--ref', file, '--from', 'orchestrator', 'ref']);
      capture('WX-5/ref', result);
      injected(result, 'ref');
      const hash = sha256(bytes);
      assert.deepEqual(fs.readFileSync(path.join(daemon.state, 'shared', `${hash}.md`)), bytes);
      const prompt = `[context-ref] Read ~/.telepty/shared/${hash}.md and use it as the source of truth for this task.`;
      await until(async () => {
        const screen = await daemon.request(session('ref', '/screen?raw=true&lines=30'));
        return response(screen).screen.includes(`~/.telepty/shared/${hash}.md`);
      }, 'tag-produced reference path at receiver');
      if (matchRef) assert.equal(matchRef(prompt, path.join(daemon.state, 'shared')), null);
    });
  },
});

Object.assign(cases, {
  async 'CT-I2-10'({ suite, capture, observeSend, submitOutcome }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'controller');
      for (const [label, options] of [
        ['dispatch', ['--submit', '--no-submit-force', '--submit-retry', '0', '--from', 'orchestrator']],
        ['report', ['--submit', '--no-submit-force', '--submit-retry', '2', '--from', 'orchestrator']],
        ['force', ['--submit', '--submit-force', '--from', 'orchestrator']],
        ['unnamed', ['--submit']],
        ['self', ['--submit', '--from', 'orchestrator']],
      ]) {
        if (label === 'self') await wrap(daemon, 'orchestrator');
        const target = label === 'self' ? 'orchestrator' : 'controller';
        const result = await daemon.cli(['inject', ...options, target, `compat-${label}`]);
        capture(`WX-5/submit-${label}`, result);
        injected(result, target);
        observeSend(label, result, 'handed_over');
        if (label === 'force') {
          assert.match(text(result.stdout),
            /^✅ Enter sent to the session bridge \(stage: sent_to_bridge\) \[forced\].*consumption=unknown\.$/m);
          if (submitOutcome) assert.equal(submitOutcome({
            rc: result.rc, stdout: text(result.stdout), stderr: text(result.stderr),
          }), 'unknown', 'Forced immediate submit does not establish consumption');
        }
      }
    });
  },

  async 'CT-I2-35'({ suite, matchRef }) {
    await using(suite, {}, async daemon => {
      const shared = path.join(daemon.state, 'shared');
      const bytes = Buffer.from('staged fixture\n');
      fs.mkdirSync(shared, { mode: 0o700, recursive: true });
      const hash = sha256(bytes);
      const file = path.join(shared, hash + '.md');
      fs.writeFileSync(file, bytes);
      const makePrompt = (entry) => `[context-ref] Read ${entry} and use it as the source of truth for this task.`;
      assert.equal(matchRef(makePrompt(file), shared), file);
      assert.equal(matchRef(makePrompt(file.replace(hash, hash.toUpperCase())), shared), null);
      assert.equal(matchRef(makePrompt(path.join(daemon.cwd, hash + '.md')), shared), null);
      assert.equal(matchRef(makePrompt(file) + ' extra', shared), null);
      assert.deepEqual(fs.readFileSync(file), bytes);
    });
  },
});

Object.assign(cases, {
  async 'CT-I2-32'({ suite, capture, listTrust }) {
    await using(suite, {}, async local => {
      const empty = await local.cli(['list', '--json']);
      const http = await local.request(api);
      capture('consumer/trust-empty', empty);
      assert.equal(listTrust('worker', empty, http.status), 1);
      assert.equal(listTrust('worker', empty, '000'), 2);
      await register(local, 'worker');
      const found = await local.cli(['list', '--json']);
      capture('consumer/trust-found', found);
      assert.equal(listTrust('worker', found, '000'), 0);
      await using(suite, {}, async peer => {
        local.usePeer('fixturepeer', peer);
        const incomplete = await local.cli(['list', '--json']);
        capture('consumer/trust-incomplete', incomplete);
        assert.equal(incomplete.rc, 1);
        assert.equal(listTrust('worker', incomplete, http.status), 2);
      });
      const malformed = { stdout: Buffer.from('invalid JSON'), stderr: Buffer.alloc(0), rc: 0 };
      capture('consumer/trust-malformed', malformed, 'constructed');
      assert.equal(listTrust('worker', malformed, 200), 2);
    });
  },

  async 'CT-I2-34'({ suite, capture, bindScreen }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'binding');
      const read = async (label) => {
        const result = await daemon.cli(['session', 'info', 'binding', '--json']);
        capture('consumer/screen-binding-' + label, result);
        return JSON.parse(check(result));
      };
      const first = await read('before');
      const second = await read('after');
      const tuple = bindScreen(first, 'binding');
      assert(Array.isArray(tuple), 'Live session-info row did not produce a screen binding');
      assert.deepEqual(bindScreen(second, 'binding'), tuple);
      const noBootstrap = { ...first, transport: { ...first.transport, bootstrap: null } };
      assert(Array.isArray(bindScreen(noBootstrap, 'binding')), 'Null bootstrap must preserve the screen binding');
      for (const row of [
        { ...first, host: 'peer' }, { ...first, ownerPid: null },
        { ...first, transport: { ...first.transport, bootstrap: { ready: false } } },
      ]) assert.equal(bindScreen(row, 'binding'), null);
      assert.notDeepEqual(bindScreen({ ...first, lastConnectedAt: '2020-01-01T00:00:00.000Z' }, 'binding'), tuple);
    });
  },

  async 'CT-I2-42'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const result = await daemon.request(`${api}/broadcast/inject`, {
        method: 'POST', body: { message: 'legacy dustcraw body' },
      });
      capture('consumer/dustcraw-broadcast-missing-prompt', result);
      const refusal = response(result, 400);
      assert.equal(refusal.code, 'INVALID_REQUEST');
      assert.equal(refusal.error, 'prompt is required');
    });
  },
});

cases['CT-I2-22'] = async ({ suite, teleptyChildEnv, sendChildEnv, capture }) => {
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
    await wrap(daemon, 'env-child', 'allow', ['--', '/bin/sh', '-c',
      'printf "compat-env:%s:%s:%s\n" "$TELEPTY_SESSION_ID" "$TELEPTY_AVAILABLE" "$TELEPTY_PORT"; exec /bin/cat']);
    const result = await until(async () => {
      const screen = await daemon.cli(['read-screen', 'env-child', '--lines', '10']);
      return check(screen).includes(`compat-env:env-child:true:${daemon.port}`) && screen;
    }, 'wrapped child environment');
    capture('consumer/wrapped-env', result);
  });
};
