import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { checkCaseActive, ownCaseResource } from './case-scope.mjs';
import { register, until, using } from './isolation.mjs';
import { assertTagFileMode, defaultPort, fixtureSocketAddress, ownsListener, windows } from './platform.mjs';

const peerName = 'fixturepeer';
const sid = 'w4-worker';
const endpoint = daemon => '127.0.0.1:' + daemon.port;
const peerFile = daemon => path.join(daemon.state, 'peers.json');
const readPeers = daemon => JSON.parse(fs.readFileSync(peerFile(daemon), 'utf8'));
const digest = text => createHash('sha256').update(text).digest('hex');

function cliResult(result, rc, stderr = '') {
  assert.equal(result.rc, rc);
  assert.equal(result.signal, null);
  assert.equal(result.stderr.toString('utf8'), stderr);
  return result.stdout.toString('utf8');
}

function httpJson(result, status) {
  assert.equal(result.status, status);
  assert.match(result.headers.get('content-type') ?? '', /^application\/json\b/);
  return result.json();
}

function isoDate(value) {
  assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(new Date(value).toISOString(), value);
}

async function routingRefusal(daemon, capture, args, code, error) {
  const result = await daemon.cli(args);
  capture('w4/routing-' + code, result);
  assert.equal(cliResult(result, 1, '❌ ' + error + '\n'),
    JSON.stringify({ success: false, code, error }) + '\n');
}

const grant = {
  enabled: true,
  operations: ['inject'],
  sessions: [sid],
  hop_limit: 1,
  max_payload_bytes: 64,
  max_requests: 1,
  window_ms: 86400000,
  timeout_ms: 10000,
};

// HTTP-only forwarding arms vary the grant after enrolling the fixture peer.
function setForwardGrant(local, forwarding) {
  const config = readPeers(local);
  config.peers[peerName].forwarding = forwarding;
  fs.writeFileSync(peerFile(local), JSON.stringify(config), { mode: 0o600 });
}

function forwardBody(local, epoch, prompt = 'compat forward') {
  return { prompt, no_enter: true, expected_epoch: epoch,
    idempotency_key: local.registerSecret(randomUUID()) };
}

async function postForward(local, capture, label, body, peer = peerName) {
  const route = '/api/peers/' + peer + '/sessions/' + sid + '/inject';
  capture('w4/' + label + '-input', { bytes: Buffer.from(JSON.stringify(body)) }, 'constructed');
  const result = await local.request(route, { method: 'POST', body });
  capture('w4/' + label, result);
  return result;
}

function expectedReceipt(result, peer, request, state, fields) {
  const { prompt, no_enter, expected_epoch, idempotency_key } = request;
  const { created_at, remote_inject_id } = result;
  assert(Number.isSafeInteger(created_at) && created_at > 0);
  if (state === 'accepted') assert.match(remote_inject_id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return {
    receipt_id: digest('outbound:' + idempotency_key),
    fingerprint: digest(JSON.stringify({ peer: peerName, endpoint: 'http://' + endpoint(peer), sid,
      body: { prompt, no_enter, expected_epoch } })),
    created_at,
    direction: 'outbound',
    peer: peerName,
    session: sid,
    expected_epoch,
    state,
    success: state === 'accepted',
    verified_foreign_identity: false,
    ...fields,
    ...(state === 'accepted' ? { remote_inject_id, inject_id: remote_inject_id } : {}),
    routing_receipt: { peer: peerName, session: sid,
      remote_inject_id: state === 'accepted' ? remote_inject_id : null, verified_foreign_identity: false },
  };
}

async function epochOf(daemon) {
  const row = httpJson(await daemon.request('/api/sessions/' + sid), 200);
  assert.equal(row.id, sid);
  assert.equal(typeof row.session_epoch, 'string');
  assert(row.session_epoch.length > 0);
  return row.session_epoch;
}

// The fixture owns both the socket path and every accepted connection. Hold
// the delivery response open so an outbound replay can observe a live reservation.
async function withHeldDelivery(peer, action) {
  const address = fixtureSocketAddress(peer.state, 'w4.sock');
  const sockets = new Set();
  const inputs = [];
  const server = createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let input = '';
    socket.setEncoding('utf8');
    socket.on('data', part => { input += part; });
    socket.on('end', () => {
      if (input.includes('"action":"MailboxWake"')) socket.end();
      else inputs.push({ input, socket });
    });
  });
  const close = ownCaseResource(async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) {
      const closed = once(server, 'close', { signal: AbortSignal.timeout(2000) });
      server.close();
      await closed;
    }
  });
  checkCaseActive();
  server.listen(address);
  try {
    await once(server, 'listening', { signal: AbortSignal.timeout(2000) });
    await action(address, inputs);
  } finally {
    await close();
  }
}


export const casesW4 = {
  async 'CT-W4-001'({ suite, capture }) {
    await using(suite, {}, async local => {
      const usage = await local.cli(['connect-http']);
      capture('w4/connect-http-usage', usage);
      assert.equal(cliResult(usage, 1,
        '❌ Usage: telepty connect-http <host>[:port] [--name <name>] [--token <token>]\n'), '');
      assert.equal(fs.existsSync(peerFile(local)), false);
    });
    for (const mode of ['explicit', 'refused-meta', 'shared-token']) {
      await using(suite, {}, async local => {
        const shared = mode === 'shared-token';
        const explicit = mode === 'explicit';
        await using(suite, shared ? { sharedToken: local.token } : {}, async peer => {
          const target = endpoint(peer);
          await peer.verify();
          const name = explicit ? peerName : '127';
          const machine = explicit || shared ? peer.identity.machine_id : name;
          const args = ['connect-http', target];
          if (explicit) args.push('--name', peerName, '--token', peer.token);
          const result = await local.cli(args);
          capture('w4/connect-http-' + mode, result);
          assert.equal(cliResult(result, 0),
            '\x1b[36m🔗 Connecting to ' + target + ' via HTTP...\x1b[0m\n' +
            '\x1b[32m✅ Connected to ' + name + '\x1b[0m\n' +
            '   Host: ' + target + '\n   Machine ID: ' + machine + '\n\nSessions on ' +
            name + ' are now discoverable via \x1b[36mtelepty list\x1b[0m\n');
          const saved = readPeers(local);
          const { lastConnected } = saved.peers[name];
          isoDate(lastConnected);
          assert.deepEqual(saved, { peers: { [name]: { transport: 'http', host: '127.0.0.1',
            port: peer.port, target, machineId: machine, lastConnected,
            ...(explicit ? { token: peer.token } : {}) } } });
          if (windows) {
            assertTagFileMode(peerFile(local));
          } else {
            assert.equal(process.umask(), 0o077, 'compat/container.sh sets fixture umask 077');
            assert.equal(fs.statSync(peerFile(local)).mode & 0o777, 0o600,
              'Fresh peers.json is mode 0600 under fixture umask 077');
          }
        });
      });
    }
  },

  async 'CT-W4-002'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, {}, async peer => {
      const usage = await local.cli(['disconnect']);
      capture('w4/disconnect-usage', usage);
      assert.equal(cliResult(usage, 1, '❌ Usage: telepty disconnect <name> | --all\n'), '');
      assert.equal(fs.existsSync(peerFile(local)), false);

      await register(peer, sid, { delivery_type: 'mailbox', lease_seconds: 300 });
      local.usePeer(peerName, peer, peer.token, { forwarding: grant });
      const original = readPeers(local);
      const prefix = '\x1b[1mConnected Peers (SSH ControlMaster):\x1b[0m\n  (none)\n';
      const list = await local.cli(['peers']);
      capture('w4/peers', list);
      assert.equal(cliResult(list, 0), prefix + '\n\x1b[1mHTTP Peers (no SSH):\x1b[0m\n' +
        '  \x1b[36m◆\x1b[0m ' + peerName + ' (' + endpoint(peer) + ') [' + peerName + '] [token]\n');
      const named = await local.cli(['disconnect', peerName]);
      capture('w4/disconnect-named', named);
      assert.equal(cliResult(named, 0, '\x1b[31m❌ Not connected to ' + peerName + '\x1b[0m\n'), '');
      assert.deepEqual(readPeers(local), original);
      const body = forwardBody(local, await epochOf(peer));
      const sent = httpJson(await postForward(local, capture, 'forward-after-disconnect', body), 200);
      assert.deepEqual(sent, expectedReceipt(sent, peer, body, 'accepted', { remote_status: 200, remote_queued: true }));
      const all = await local.cli(['disconnect', '--all']);
      capture('w4/disconnect-all', all);
      assert.equal(cliResult(all, 0), '\x1b[32m✅ Disconnected from 0 peer(s)\x1b[0m\n');
      assert.deepEqual(readPeers(local), original);
      const remove = await local.cli(['peers', '--remove', peerName]);
      capture('w4/peers-remove', remove);
      assert.equal(cliResult(remove, 0), '\x1b[32m✅ Removed peer ' + peerName + '\x1b[0m\n');
      assert.deepEqual(readPeers(local), { peers: {} });
      const listing = await local.request('/api/peers');
      capture('w4/peers-after-remove', listing);
      assert.deepEqual(httpJson(listing, 200), { active: [], known: {} });
      await peer.verify();
    }));
    await using(suite, {}, async local => {
      const saved = JSON.stringify({ peers: {
        sshfixture: { transport: 'ssh', target: '-invalid', lastConnected: '2020-01-01T00:00:00.000Z' },
      } }) + '\n';
      fs.writeFileSync(peerFile(local), saved, { mode: 0o600 });
      capture('w4/saved-ssh-record', { bytes: Buffer.from(saved) }, 'constructed');
      for (const [args, stdout, stderr] of [
        [['peers'], '\x1b[1mConnected Peers (SSH ControlMaster):\x1b[0m\n  (none)\n' +
          '\n\x1b[1mKnown Peers (disconnected):\x1b[0m\n  \x1b[90m○\x1b[0m sshfixture (-invalid) — last: 2020-01-01T00:00:00.000Z\n', ''],
        [['disconnect', 'sshfixture'], '', '\x1b[31m❌ Not connected to sshfixture\x1b[0m\n'],
        [['disconnect', '--all'], '\x1b[32m✅ Disconnected from 0 peer(s)\x1b[0m\n', ''],
        [['peers', '--remove', 'sshfixture'], '\x1b[32m✅ Removed peer sshfixture\x1b[0m\n', ''],
      ]) {
        const result = await local.cli(args);
        capture('w4/saved-ssh-' + args.join('-'), result);
        assert.equal(cliResult(result, 0, stderr), stdout);
        if (args[1] === '--remove') assert.deepEqual(readPeers(local), { peers: {} });
        else assert.equal(fs.readFileSync(peerFile(local), 'utf8'), saved);
      }
    });
  },

  async 'CT-W4-003'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      function installProvider(sample) {
        const input = daemon.configureDiscoveryProvider(sample);
        capture('w4/discovery-provider-' + sample, { bytes: Buffer.from(JSON.stringify(input)) }, 'constructed');
      }
      installProvider('first');
      const human = await daemon.cli(['discover']);
      capture('w4/discovery-text', human);
      assert.equal(cliResult(human, 0), '100.64.0.2:3848 first [credential_required; not authenticated]\n');
      installProvider('refreshed');
      for (const refresh of [false, true]) {
        const json = await daemon.cli(refresh ? ['discover', '--refresh', '--json'] : ['discover', '--json']);
        capture(refresh ? 'w4/discovery-refresh-json' : 'w4/discovery-json', json);
        const actual = JSON.parse(cliResult(json, 0));
        const { sampled_at } = actual;
        isoDate(sampled_at);
        assert.deepEqual(actual, { status: 'ok', authorization: 'unchanged', source: 'local_tailscale_status',
          sampled_at, truncated: false, candidates: [{
            address: '100.64.0.2', port: 3848, machine_id: 'refreshed', dns_name: 'refreshed.fixture.invalid',
            online_observed: true, authenticated: false, registered: false, enrollment: 'credential_required',
            source: 'local_tailscale_status', sampled_at,
          }] });
      }
      daemon.configureDiscoveryProvider('failure');
      const error = await daemon.cli(['discover', '--json']);
      capture('w4/discovery-unavailable', error);
      assert.equal(cliResult(error, 1), '{"status":"unavailable","reason":"provider_failed","candidates":[],"authorization":"unchanged"}\n');
      assert.equal(fs.existsSync(peerFile(daemon)), false);
    });
  },

  async 'CT-W4-004'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, { sharedToken: local.token }, async peer => {
      await register(local, 'twin', { command: 'local-fixture' });
      await register(peer, 'twin', { command: 'peer-fixture' });
      local.usePeer(peerName, peer, peer.token, {
        dnsName: 'w4-dns.fixture.invalid', magicDnsName: 'w4-magic.fixture.invalid',
      });
      for (const [label, suffix] of [['name', peerName], ['endpoint', endpoint(peer)],
        ['dns', 'w4-dns.fixture.invalid'], ['magic-dns', 'w4-magic.fixture.invalid']]) {
        const result = await local.cli(['session', 'info', 'twin@' + suffix, '--json']);
        capture('w4/qualified-' + label, result);
        const row = JSON.parse(cliResult(result, 0));
        assert.deepEqual({ id: row.id, host: row.host, command: row.command },
          { id: 'twin', host: endpoint(peer), command: 'peer-fixture' });
      }
      // The surrounding spaces preserve the parsed id but skip the tag's exact-local shortcut.
      await routingRefusal(local, capture, ['session', 'info', ' twin ', '--json'], 'AMBIGUOUS_SESSION',
        "Session 'twin' exists on multiple hosts: 127.0.0.1, " + endpoint(peer) +
        '. Use <session_id>@<host> or set TELEPTY_HOST.');
      local.usePeer(peerName, peer, peer.token, { dnsName: 'w4-shared.fixture.invalid' });
      local.usePeer('fixtureother', peer, peer.token, { dnsName: 'w4-shared.fixture.invalid', append: true });
      await routingRefusal(local, capture, ['session', 'info', 'twin@w4-shared.fixture.invalid', '--json'],
        'AMBIGUOUS_PEER', "Peer 'w4-shared.fixture.invalid' is ambiguous: fixtureother, fixturepeer. Use a registered address:port.");
    }));
    await using(suite, { cliFileToken: true }, async local => {
      await routingRefusal(local, capture, ['read-screen', 'missing@fixture-invalid', '--json'], 'PEER_NOT_REGISTERED',
        "No peer registered with machine id or address 'fixture-invalid'; known: (none). Use telepty connect-http or telepty connect to register it.");
    });
  },

  async 'CT-W4-005'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, {}, async peer => {
      await register(local, 'visible-local');
      await register(peer, 'refused-peer-row');
      local.usePeer(peerName, peer);
      const upstream = await peer.request('/api/sessions', { headers: { 'x-telepty-token': local.token } });
      capture('w4/list-upstream-refusal', upstream);
      assert.deepEqual(httpJson(upstream, 401),
        { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' });
      const expected = httpJson(await local.request('/api/sessions'), 200);
      assert.deepEqual(expected.map(row => row.id), ['visible-local']);
      const result = await local.cli(['list', '--json']);
      capture('w4/list-incomplete', result);
      const error = "Peer '" + peerName + "' (" + endpoint(peer) +
        ") REFUSED this node's credential (HTTP 401) — its sessions are UNKNOWN, not absent.";
      const rows = JSON.parse(cliResult(result, 1, '\x1b[31m⚠️ ' + error +
        ' The session list is INCOMPLETE.\x1b[0m\n'));
      assert.deepEqual(rows.map(row => ({ id: row.id, command: row.command, host: row.host })),
        [{ id: 'visible-local', command: 'fixture', host: '127.0.0.1' }]);
    }));
    await using(suite, {}, async local => using(suite, { sharedToken: local.token }, async peer => {
      await register(peer, 'visible-peer');
      local.usePeer(peerName, peer, local.registerSecret(randomUUID()));
      const result = await local.cli(['list', '--json']);
      capture('w4/list-env-token-admitted', result);
      const rows = JSON.parse(cliResult(result, 0));
      assert.deepEqual(rows.map(row => ({ id: row.id, host: row.host, peerName: row.peerName })),
        [{ id: 'visible-peer', host: endpoint(peer), peerName }]);
    }));
    await using(suite, { cliFileToken: true }, async local => {
      const invalid = local.registerSecret(randomUUID());
      fs.writeFileSync(path.join(local.state, 'config.json'), JSON.stringify({ authToken: invalid }), { mode: 0o600 });
      const result = await local.cli(['list', '--json']);
      capture('w4/list-discovery-error', result);
      assert.equal(cliResult(result, 1,
        '❌ Local telepty daemon (port ' + local.port + ") REFUSED this CLI's credentials on /api/meta (HTTP 401). " +
        'The daemon is running — this is a credential mismatch, not an absence.\n  ' +
        'The local daemon is running and REFUSED this token. It freezes the token at start, by design, ' +
        'so a rotated ~/.telepty/config.json needs a daemon restart to take effect.\n'), '');
      await local.verify();
    });
  },

  async 'CT-W4-006'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, {}, async peer => {
      await peer.verify();
      local.usePeer(peerName, peer);
      const body = forwardBody(local, 'unused-fixture-epoch');
      const missing = await postForward(local, capture, 'unknown-peer', body, 'missing');
      assert.deepEqual(httpJson(missing, 404), { success: false, code: 'PEER_UNKNOWN' });
      let denied = await postForward(local, capture, 'grant-absent', body);
      assert.deepEqual(httpJson(denied, 403), { success: false, code: 'FORWARD_DENIED' });
      const malformed = [
        ['enabled', [false, 1]], ['operations', [[], 'inject']], ['sessions', [['different'], sid]],
        ['hop_limit', [0, 2, '1']], ['max_payload_bytes', [0, 65537, 1.5, 1]],
        ['max_requests', [0, 101, 1.5]], ['window_ms', [999, 86400001, 1000.5]],
        ['timeout_ms', [99, 10001, 100.5]],
      ];
      for (const [leaf, values] of malformed) {
        const incomplete = { ...grant };
        delete incomplete[leaf];
        setForwardGrant(local, incomplete);
        denied = await postForward(local, capture, 'grant-without-' + leaf, body);
        assert.deepEqual(httpJson(denied, 403), { success: false, code: 'FORWARD_DENIED' });
        for (const [index, value] of values.entries()) {
          setForwardGrant(local, { ...grant, [leaf]: value });
          denied = await postForward(local, capture, 'grant-invalid-' + leaf + '-' + index, body);
          assert.deepEqual(httpJson(denied, 403), { success: false, code: 'FORWARD_DENIED' });
        }
      }
      setForwardGrant(local, { ...grant, max_payload_bytes: 2 });
      denied = await postForward(local, capture, 'grant-utf8-byte-limit', { ...body, prompt: 'éx' });
      assert.deepEqual(httpJson(denied, 403), { success: false, code: 'FORWARD_DENIED' });

      const minimum = { ...grant, max_payload_bytes: 1, window_ms: 1000 };
      setForwardGrant(local, minimum);
      const oneByte = { ...body, prompt: 'x' };
      const result = await postForward(local, capture, 'grant-inclusive-minimum', oneByte);
      const receipt = httpJson(result, 404);
      assert.deepEqual(receipt, expectedReceipt(receipt, peer, oneByte, 'failed',
        { remote_status: 404, code: 'SESSION_NOT_FOUND' }));
      // Replay still validates the grant but does not race a 100 ms network deadline.
      setForwardGrant(local, { ...minimum, timeout_ms: 100 });
      const replay = await postForward(local, capture, 'grant-inclusive-minimum-timeout', oneByte);
      assert.deepEqual(httpJson(replay, 404), receipt);
    }));
  },

  async 'CT-W4-007'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, {}, async peer => {
      const owner = await register(peer, sid, { delivery_type: 'mailbox', lease_seconds: 300 });
      local.usePeer(peerName, peer);
      setForwardGrant(local, grant);
      const body = forwardBody(local, await epochOf(peer), 'é'.repeat(32));
      const sent = httpJson(await postForward(local, capture, 'forward-accepted', body), 200);
      assert.deepEqual(sent, expectedReceipt(sent, peer, body, 'accepted',
        { remote_status: 200, remote_queued: true }));
      const replay = await postForward(local, capture, 'forward-accepted-replay', body);
      assert.deepEqual(httpJson(replay, 200), sent);
      const conflict = await postForward(local, capture, 'forward-conflict', { ...body, prompt: 'different' });
      assert.deepEqual(httpJson(conflict, 409), { success: false, code: 'IDEMPOTENCY_CONFLICT' });
      const budget = await postForward(local, capture, 'forward-budget', forwardBody(local, body.expected_epoch));
      assert.deepEqual(httpJson(budget, 429), { success: false, code: 'FORWARD_BUDGET_EXCEEDED' });
      const mailbox = await peer.request('/api/sessions/' + sid + '/mailbox', {
        auth: false, headers: { 'x-telepty-session-token': owner.session_token },
      });
      capture('w4/forward-receiver-mailbox', mailbox);
      const { session_id, pending, dead_letter } = httpJson(mailbox, 200);
      assert.equal(session_id, sid);
      assert.deepEqual(pending.map(row => ({ from: row.from, to: row.to, payload: row.payload })),
        [{ from: 'inject', to: sid, payload: body.prompt }]);
      assert.deepEqual(dead_letter, []);
    }));
  },

  async 'CT-W4-008'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, {}, async peer => {
      local.usePeer(peerName, peer);
      setForwardGrant(local, { ...grant, max_requests: 100, max_payload_bytes: 65536 });
      for (const [label, status, code] of [
        ['missing-target', 404, 'SESSION_NOT_FOUND'],
        ['epoch-mismatch', 409, 'TARGET_EPOCH_MISMATCH'],
        ['rejected-token', 401, 'PEER_AUTH_REFUSED'],
      ]) {
        if (status === 409) await register(peer, sid, { delivery_type: 'mailbox', lease_seconds: 300 });
        if (status === 401) {
          local.usePeer(peerName, peer, local.registerSecret(randomUUID()));
          setForwardGrant(local, { ...grant, max_requests: 100, max_payload_bytes: 65536 });
        }
        const body = forwardBody(local, 'stale-fixture-epoch', status === 404 ? 'x'.repeat(65536) : undefined);
        const answer = httpJson(await postForward(local, capture, label, body), status);
        assert.deepEqual(answer, expectedReceipt(answer, peer, body, 'failed', { remote_status: status, code }));
        assert.deepEqual(httpJson(await postForward(local, capture, label + '-replay', body), status), answer);
      }
    }));
  },

  async 'CT-W4-009'({ suite, capture }) {
    await using(suite, {}, async local => using(suite, { prepare({ env }) {
      env.TELEPTY_DELIVERY_TIMEOUT_MS = '15000';
    } }, async peer => withHeldDelivery(peer, async (address, inputs) => {
      await register(peer, sid, { delivery_type: 'aterm', delivery: { transport: 'unix_socket', address } });
      local.usePeer(peerName, peer);
      setForwardGrant(local, grant);
      const body = forwardBody(local, await epochOf(peer));
      const first = postForward(local, capture, 'forward-uncertain-delivery', body);
      first.catch(() => {});
      try {
        const held = await until(() => inputs[0], 'receiver holds first delivery reply', 3000);
        assert.deepEqual(JSON.parse(held.input), { action: 'Inject', workspace: sid, text: body.prompt });
        if (windows) capture('w4/windows-held-pipe', { bytes: Buffer.from(JSON.stringify({
          destroyed: held.socket.destroyed, readableEnded: held.socket.readableEnded, writableEnded: held.socket.writableEnded,
        })) });
        let pending;
        if (!windows) {
          pending = httpJson(await postForward(local, capture, 'forward-pending-replay', body), 202);
          assert.deepEqual(pending, expectedReceipt(pending, peer, body, 'pending', {}));
          // Close with a negative receipt after the replay has observed the live reservation.
          held.socket.end('{"success":false}\n');
        }
        const unknown = httpJson(await first, 202);
        const terminal = { remote_status: 502, code: 'REMOTE_REFUSED' };
        assert.deepEqual(unknown, windows ? expectedReceipt(unknown, peer, body, 'outcome_unknown', terminal)
          : { ...pending, state: 'outcome_unknown', ...terminal });
        assert.deepEqual(httpJson(await postForward(local, capture, 'forward-unknown-replay', body), 202), unknown);
        assert.equal(inputs.length, 1);
      } finally {
        for (const { socket } of inputs) socket.destroy();
        await first;
      }

      // Keep the transport-timeout arm independent of the pending replay.
      setForwardGrant(local, { ...grant, max_requests: 2, timeout_ms: 3000 });
      const timed = forwardBody(local, body.expected_epoch, 'compat timeout');
      const timeout = httpJson(await postForward(local, capture, 'forward-timeout', timed), 202);
      assert.deepEqual(timeout, expectedReceipt(timeout, peer, timed, 'outcome_unknown',
        windows ? { remote_status: 502, code: 'REMOTE_REFUSED' } : { code: 'PEER_OUTCOME_UNKNOWN' }));
      assert.deepEqual(httpJson(await postForward(local, capture, 'forward-timeout-replay', timed), 202), timeout);
      if (windows) {
        const timedDelivery = await until(() => inputs[1], 'receiver observes the Windows timeout-arm delivery', 3000);
        assert.deepEqual(JSON.parse(timedDelivery.input), { action: 'Inject', workspace: sid, text: timed.prompt });
        // Replay the same admitted inbound reservation to observe the receiver code hidden by REMOTE_REFUSED.
        const replay = await peer.request('/api/forwarded/sessions/' + sid + '/inject', {
          method: 'POST', body: { prompt: timed.prompt, no_enter: timed.no_enter, expected_epoch: timed.expected_epoch,
            exact_target: true, claimed_cross_host: true,
            forwarding: { hop: 1, key: digest('outbound:' + timed.idempotency_key) } },
        });
        capture('case-diagnostics/CT-W4-009/windows-timeout-ingress-replay', replay);
        const { inject_id: injectId, ...failure } = httpJson(replay, 502);
        assert.match(injectId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(failure, {
          success: false, code: 'DELIVERY_UNCERTAIN', delivery_uncertain: true, bytes_written: null,
          retryable: false, submit: 'skipped',
        });
        assert.equal(inputs.length, 2, 'An inbound receipt replay does not deliver a second time');
      }
    })));
    if (windows) await using(suite, {}, async local => using(suite, { prepare({ env }) {
      env.TELEPTY_DELIVERY_TIMEOUT_MS = '15000';
    } }, async peer => {
      const requests = [];
      const server = createHttpServer((request, reply) => {
        const delivery = { method: request.method, route: request.url, reply, body: '', complete: false };
        requests.push(delivery);
        request.setEncoding('utf8');
        request.on('data', chunk => {
          if (delivery.body.length + chunk.length > 1024) request.destroy();
          else delivery.body += chunk;
        });
        request.on('end', () => { delivery.complete = true; });
        request.on('error', () => reply.destroy());
      });
      const bind = new AbortController();
      const close = ownCaseResource(async () => {
        if (server.listening) {
          const closed = once(server, 'close', { signal: AbortSignal.timeout(2000) });
          server.close();
          server.closeAllConnections();
          await closed;
        }
        bind.abort();
      });
      checkCaseActive();
      try {
        server.listen({ host: '127.0.0.1', port: 0, signal: bind.signal });
        await once(server, 'listening', { signal: AbortSignal.timeout(2000) });
        const { address, port } = server.address();
        assert(address === '127.0.0.1' && port > 0 && ![defaultPort, local.port, peer.port].includes(port) &&
          ownsListener(process.pid, port), 'Expected a runner-owned Windows delivery listener on loopback');
        await register(peer, sid, { delivery_type: 'aterm', delivery_endpoint: `http://127.0.0.1:${port}/delivery` });
        local.usePeer(peerName, peer);
        setForwardGrant(local, grant);
        const body = forwardBody(local, await epochOf(peer));
        const first = postForward(local, capture, 'windows-forward-http-delivery', body);
        first.catch(() => {});
        try {
          const held = await until(() => requests[0]?.complete && requests[0], 'Windows HTTP receiver holds first reply', 5000);
          assert.deepEqual([held.method, held.route, JSON.parse(held.body)],
            ['POST', '/delivery', { text: body.prompt, session_id: sid }]);
          capture('w4/windows-held-http-delivery', { bytes: Buffer.from(held.body), transport: 'json' });
          const pending = httpJson(await postForward(local, capture, 'windows-forward-pending-replay', body), 202);
          assert.deepEqual(pending, expectedReceipt(pending, peer, body, 'pending', {}));
          assert.equal(requests.length, 1);
          assert.equal(held.reply.destroyed, false, 'HTTP delivery closed before the fixture released it');
          capture('w4/windows-http-delivery-refusal-input', { status: 502, bytes: Buffer.alloc(0) }, 'constructed');
          held.reply.writeHead(502).end();
          const terminal = httpJson(await first, 202);
          assert.deepEqual(terminal, { ...pending, state: 'outcome_unknown', remote_status: 502, code: 'REMOTE_REFUSED' });
          assert.deepEqual(httpJson(await postForward(local, capture, 'windows-forward-http-terminal-replay', body), 202), terminal);
          assert.equal(requests.length, 1);
        } finally {
          await close();
          await first;
        }
      } finally { await close(); }
    }));
  },

  async 'CT-W4-010'({ suite, capture }) {
    await using(suite, {}, async local => {
      const token = local.registerSecret(randomUUID());
      const node = 'w4directory';
      const row = { id: 'w4-directory-only', host: node, remote: true, command: 'fixture',
        healthStatus: 'CONNECTED', cwd: '/fixture', active_clients: 0,
        idleSeconds: 0, createdAt: '2020-01-01T00:00:00.000Z' };
      capture('w4/rm3-directory-response', { bytes: Buffer.from(JSON.stringify({ sessions: [row] })) }, 'constructed');
      const directory = await local.registerDirectory(token, [row]);
      const file = path.join(local.state, 'broker.json');
      const config = JSON.stringify({ url: directory.url, node, jwt: token, pin: null, accept_from: null });
      fs.writeFileSync(file, config, { mode: 0o600 });

      const empty = await local.cli(['list', '--json']);
      capture('w4/rm3-unenrolled-list', empty);
      assert.equal(cliResult(empty, 0), '[]\n');
      const humanEmpty = await local.cli(['list']);
      capture('w4/rm3-unenrolled-human', humanEmpty);
      assert.equal(cliResult(humanEmpty, 0), 'No active sessions found.\n');
      const absent = await local.cli(['session', 'info', row.id, '--json']);
      capture('w4/rm3-unenrolled-lookup', absent);
      assert.equal(cliResult(absent, 1, "❌ Session 'w4-directory-only' was not found on any discovered host.\n"), '');
      assert.deepEqual(directory.requests, []);

      const peers = directory.peerSnapshot;
      fs.writeFileSync(peerFile(local), peers, { mode: 0o600 });
      const list = await local.cli(['list', '--json']);
      capture('w4/rm3-enrolled-list', list);
      const resolved = { ...row, peerName: node };
      assert.equal(cliResult(list, 0),
        JSON.stringify([{ ...resolved, idle_seconds: 0, owner_alive: null, pty_alive: null }], null, 2) + '\n');

      const human = await local.cli(['list']);
      capture('w4/rm3-enrolled-human', human);
      assert.equal(cliResult(human, 0), '\x1b[1mActive Sessions:\x1b[0m\n' +
        '  - ID: \x1b[36mw4-directory-only\x1b[0m\n    Host: w4directory\n    Command: fixture\n' +
        '    Status: CONNECTED\n    Activity observation: \x1b[90mno activity observation\x1b[0m\n' +
        '    Terminal: unknown\n    CWD: /fixture\n    Clients: 0\n    Started: ' +
        new Date(row.createdAt).toLocaleString('en-US', { timeZone: 'UTC' }) + '\n\n');
      for (const [label, ref] of [['exact', row.id], ['prefix', 'w4-directory']]) {
        const found = await local.cli(['session', 'info', ref, '--json']);
        capture('w4/rm3-enrolled-' + label, found);
        assert.equal(cliResult(found, 0), JSON.stringify(resolved, null, 2) + '\n');
      }
      const expectedQuery = { method: 'GET', path: '/broker/sessions', authorized: true };
      assert.deepEqual(directory.requests, Array.from({ length: 4 }, () => expectedQuery));
      capture('w4/rm3-receiver-checks', { transport: 'http', bytes: Buffer.from(JSON.stringify(directory.requests)) });
      const http = await local.request('/api/sessions');
      capture('w4/rm3-local-http-list', http);
      assert.deepEqual(httpJson(http, 200), []);
      assert.equal(digest(fs.readFileSync(file)), digest(config));
      assert.equal(fs.readFileSync(peerFile(local), 'utf8'), peers);
    });
  },
};
