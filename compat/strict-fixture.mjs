import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { assertStampInWindow, checkCaseActive, ownCaseResource, requestSignal } from './case-scope.mjs';
import { canonical } from './strict-cli.mjs';
import { assertBrokerListener, until, usingStrict } from './isolation.mjs';

const session = 'w5a-target';
const sessionRoute = '/api/sessions/' + session;
const node = 'fixture-node';
const line = value => JSON.stringify(value) + '\n';
const hash = value => createHash('sha256').update(value).digest('hex');
const grants = (...actions) => actions.map(action => ({ action, targets: [session] }));
const originFor = port => 'http://127.0.0.1:' + port;

function sourceFile(daemon, name, value) {
  const file = path.join(daemon.state, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : line(value), { flag: 'wx', mode: 0o600 });
  return file;
}

function data(capture, label, value, kind = 'captured') {
  capture(label, { bytes: Buffer.from(line(value)), transport: 'data' }, kind);
}

async function registerMailbox(daemon, operator, capture, prefix) {
  const body = { session_id: session, delivery_type: 'mailbox' };
  data(capture, prefix + '/registration-input', body, 'constructed');
  const before = Date.now();
  const response = await operator.request('/api/sessions/register', 'session.register', { body });
  const after = Date.now();
  assert.equal(response.status, 201);
  const { session_epoch: epoch, lease_expires_at: expiry } = response.json();
  daemon.registerSecret(epoch);
  assert.match(epoch, /^[A-Za-z0-9_-]{22}$/);
  assertStampInWindow(prefix + '/registration-lease', expiry, before, after, 300000, 'Registration lease expires after 300 s');
  assert(expiry > after);
  capture(prefix + '/registration', { ...response, bytes: Buffer.from(line({ ...response.json(), lease_expires_at: '<expiry>' })) });
  return epoch;
}

function checkedOutput(result, rc = 0) {
  assert.equal(result.rc, rc);
  assert.equal(result.signal, null);
  assert.equal(String(result.stderr), '');
  const body = JSON.parse(String(result.stdout));
  assert.equal(String(result.stdout), line(body));
  return body;
}

function storedReceipt(daemon, capture, label, id, expected) {
  assert.match(id, /^[a-f0-9]{64}$/);
  const file = path.join(daemon.state, 'forward-receipts', id + '.json');
  const bytes = fs.readFileSync(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const row = JSON.parse(bytes);
  assert(Number.isSafeInteger(row.created_at) && row.created_at > 0);
  assert.match(row.fingerprint, /^[a-f0-9]{64}$/);
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(row[key], value, label + ' ' + key);
  data(capture, label, { ...row, created_at: '<time>', fingerprint: '<fingerprint>' });
}

async function mailboxPayloads(operator) {
  const response = await operator.request(sessionRoute + '/mailbox', 'mailbox.read');
  assert.equal(response.status, 200);
  return response.json().pending.map(row => row.payload);
}

export async function measureStrictEffects(suite, capture, prefix, observations = false) {
  await usingStrict(suite, grants('session.register', 'session.bus', 'session.input_stream', 'session.inject',
    'mailbox.read', 'session.inspect', 'session.observe'), async (daemon, operator) => {
    const epoch = await registerMailbox(daemon, operator, capture, prefix);
    const flags = ['--config', operator.client, '--session', session, '--epoch', epoch];
    const key = 'fixture-strict-effect-0001';
    const prompts = [];
    for (const family of ['input', 'bus']) {
      const bus = family === 'bus';
      const extra = bus ? { effect: 'routed_turn' } : {};
      const prompt = 'fixture strict ' + family;
      prompts.push(prompt);
      const request = { ...extra, idempotency_key: key,
        body: { prompt, expected_epoch: epoch, exact_target: true, no_enter: true } };
      data(capture, prefix + '/' + family + '/input', request, 'constructed');
      const file = sourceFile(daemon, family + '-effect.json', request);
      const send = ['principal-' + family + '-v1', ...flags, '--request', file];
      const lookup = ['principal-' + family + '-receipt-v1', ...flags,
        ...(bus ? ['--effect', 'routed_turn'] : []), '--key', key];
      const result = await daemon.cli(send);
      const receipt = checkedOutput(result);
      assert.deepEqual([receipt.schema, receipt.session_id, receipt.session_epoch, receipt.state, receipt.success,
        receipt.queued, receipt.delivered, receipt.consumption, receipt.reply, receipt.retryable, receipt.effect],
      ['telepty.' + (bus ? 'bus-effect' : 'input') + '-receipt/v1', session, epoch, 'accepted', true,
        true, false, 'unknown', 'unknown', false, extra.effect]);
      assert.match(receipt.inject_id, /^[a-f0-9-]{36}$/);
      daemon.registerSecret(receipt.inject_id);
      daemon.registerSecret(receipt.receipt_id);
      capture(prefix + '/' + family + '/send', result);
      for (const [label, argv] of [['lookup', lookup], ['replay', send]]) {
        const observed = await daemon.cli(argv);
        assert.deepEqual(checkedOutput(observed), receipt);
        capture(prefix + '/' + family + '/' + label, observed);
      }
      storedReceipt(daemon, capture, prefix + '/' + family + '/disk', receipt.receipt_id, {
        receipt_id: receipt.receipt_id, direction: 'strict-' + family, state: 'accepted',
        session, expected_epoch: epoch, remote_status: 200,
        actor: { id: operator.localPrincipal.principal_id, key_id: operator.localPrincipal.key_id,
          audience: operator.localPrincipal.audience, source: 'ed25519' },
      });
    }
    assert.deepEqual(await mailboxPayloads(operator), prompts);
    if (observations) {
      const readiness = await daemon.cli(['principal-readiness-v1', ...flags]);
      const { sampled_at: sampledAt, ...snapshot } = checkedOutput(readiness);
      assert.equal(new Date(sampledAt).toISOString(), sampledAt);
      daemon.registerSecret(sampledAt);
      assert.deepEqual(snapshot, { schema: 'telepty.readiness/v1', session_id: session, session_epoch: epoch,
        ready: false, status: 'unsupported', reason: 'qualified_composer_unavailable', observed_at: null,
        completion_fact: null, terminal: false, consumption: 'unknown', reply: 'unknown',
        authentication_observation: 'signed_request_http_2xx', authenticated_registration: 'unverified' });
      capture(prefix + '/readiness', readiness);

      const before = Date.now();
      const observer = await daemon.cliStart(['principal-observe-v1', ...flags]);
      const bytes = await until(() => {
        assert.equal(observer.child.exitCode, null, String(observer.stderr));
        return observer.stdout.includes(10) && observer.stdout;
      }, 'signed read-only observer identity');
      const receivedAt = Date.now();
      const { expires_at: expiresAt, ...frame } = JSON.parse(String(bytes));
      // The proof issuer floors the clock to seconds and its 60 s expiry caps the observer greeting.
      assertStampInWindow('observer-expiry', expiresAt, before, receivedAt, 60000, 'Observer proof expires after 60 s',
        { resolutionMs: 1000 });
      assert(expiresAt > receivedAt);
      assert.deepEqual(frame, { type: 'observer', schema: 'telepty.read-only-observer/v1', session_id: session,
        session_epoch: epoch, read_only: true });
      assert.equal(String(observer.stderr), '');
      capture(prefix + '/observer', { stdout: Buffer.from(line({ ...frame, expires_at: '<deadline>' })),
        stderr: observer.stderr, rc: null, running: true });
    }
  }, { windowsRefusal: { capture, label: prefix + '/windows-strict-boot' } });
}

export async function measureHandoff(suite, capture, prefix, settle = false) {
  const blocker = 'w5a-blocker';
  const deliveryTimeoutMs = settle ? 10000 : undefined;
  const authority = grants('session.register', 'session.owner', 'session.inspect', 'session.takeover',
    'session.destroy', 'session.inject');
  if (settle) for (const action of ['session.register', 'session.inject']) authority.push({ action, targets: [blocker] });
  await usingStrict(suite, authority, async (daemon, operator) => {
    const route = sessionRoute + '/handoff';
    const witness = path.join(daemon.home, 'handoff-witness');
    const incumbent = await daemon.startStrictHandoff(operator.client);
    const bearer = await until(() => {
      assert.equal(incumbent.child.exitCode, null, String(incumbent.stderr));
      return fs.existsSync(witness) && daemon.registerSecret(fs.readFileSync(witness, 'utf8'));
    }, 'strict incumbent child credential');
    assert.match(bearer, /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    const epoch = daemon.registerSecret(bearer.split('.')[0]);
    const before = await until(async () => {
      const status = await operator.request(route, 'session.takeover', { epoch });
      assert.equal(status.status, 200);
      const row = status.json();
      return row.owner_generation && row.pending_transport === 'available' && status;
    }, 'strict incumbent owner');
    const generation = daemon.registerSecret(before.json().owner_generation);
    assert.deepEqual([before.json().state, before.json().session_epoch, before.json().credential_generation],
      ['absent', epoch, 1]);
    capture(prefix + '/incumbent', before);
    const readiness = sessionRoute + '/diagnostics?machine_id=compat-fixture&inject_id=00000000-0000-4000-8000-000000000001';
    await until(async () => {
      const result = await operator.request(readiness, 'session.inspect', { epoch });
      if (result.status === 503) {
        assert.deepEqual(result.json(), { code: 'OBSERVATION_LEDGER_UNAVAILABLE' });
        return false;
      }
      assert.equal(result.status, 404);
      assert.deepEqual(result.json(), { code: 'INJECT_NOT_OBSERVED' });
      return true;
    }, 'handoff observation ledger to finish recovery');
    const intent = daemon.registerSecret(randomUUID());
    const body = { intent_id: intent, expected_epoch: epoch, credential_generation: 1, owner_generation: generation,
      ...(settle ? { pending_policy: 'never-attempted' } : {}) };
    data(capture, prefix + '/request', body, 'constructed');
    const commit = () => operator.request(route, 'session.takeover', { body, bearer, epoch });
    const payload = 'pending handoff 中😀';
    let retained;
    async function commitWithPending() {
      const sockets = new Set();
      let held, blocking, holdStartedAt, completed = false, released = false;
      const holdPrecondition = 'precondition: held delivery tick must remain open until the case releases it';
      function assertHeld(reserveMs = 0) {
        // The tag half-closes its write side after sending the request.
        assert(!completed && !held?.destroyed && !held?.writableEnded &&
          performance.now() - holdStartedAt + reserveMs < deliveryTimeoutMs, holdPrecondition);
      }
      const server = createServer({ allowHalfOpen: true }, socket => {
        sockets.add(socket);
        // Both writers half-close. Read the complete frame before distinguishing the
        // notification from the Inject connection that requires a positive receipt.
        let frame = '';
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
          frame += chunk;
          if (frame.length > 4096) socket.destroy();
        });
        socket.once('end', () => {
          let message;
          try { message = JSON.parse(frame); } catch { socket.destroy(); return; }
          if (!held && message?.action === 'Inject' && message.workspace === blocker && typeof message.text === 'string') {
            held = socket;
          } else {
            socket.end();
          }
        });
        socket.on('error', () => {});
        socket.once('close', () => sockets.delete(socket));
      });
      const address = path.join(daemon.home, 'hold.sock');
      assert.equal(fs.realpathSync(path.dirname(address)), daemon.home);
      assert(!fs.existsSync(address));
      const close = ownCaseResource(async () => {
        for (const socket of sockets) socket.destroy();
        if (server.listening) {
          const closed = once(server, 'close', { signal: AbortSignal.timeout(2000) });
          server.close();
          await closed;
        }
      });
      try {
        checkCaseActive();
        server.listen(address);
        await once(server, 'listening', { signal: requestSignal(2000) });
        assert.equal(server.address(), address);
        assert(fs.lstatSync(address).isSocket());
        const registration = await operator.request('/api/sessions/register', 'session.register', { body: {
          session_id: blocker, command: 'fixture',
          delivery_type: 'aterm', delivery: { transport: 'unix_socket', address },
        } });
        assert.equal(registration.status, 201);
        const blockerEpoch = daemon.registerSecret(registration.json().session_epoch);
        holdStartedAt = performance.now();
        blocking = operator.request('/api/sessions/' + blocker + '/inject', 'session.inject', { epoch: blockerEpoch, body: {
          prompt: 'hold fixture delivery tick', no_enter: true, exact_target: true, expected_epoch: blockerEpoch,
        } }).finally(() => { completed = true; });
        void blocking.catch(() => {});
        await until(() => {
          assertHeld();
          return held;
        }, holdPrecondition, deliveryTimeoutMs);
        const request = { prompt: payload, exact_target: true, expected_epoch: epoch, no_enter: true,
          allow_cooperative_handoff: true };
        data(capture, prefix + '/pending-input', request, 'constructed');
        const queued = await operator.request(sessionRoute + '/inject', 'session.inject', { body: request, epoch });
        assertHeld();
        assert.equal(queued.status, 200);
        const injectId = daemon.registerSecret(queued.json().inject_id);
        assert.match(injectId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(queued.json(), { success: true, inject_id: injectId, strategy: 'mailbox', submit: 'skipped',
          exact_target: true, session_id: session });
        capture(prefix + '/pending-queued', queued);
        const box = path.join(daemon.home, '.aigentry', 'mailbox', session);
        const inbox = fs.readFileSync(path.join(box, 'inbox.jsonl'), 'utf8');
        const rows = inbox.trimEnd().split('\n').map(JSON.parse);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].payload, payload);
        retained = rows[0];
        // The tag permits 4000 ms for the ACK. Reserve that plus 500 ms for the exchange.
        assertHeld(4500);
        const result = await commit();
        assertHeld();
        assert.equal(fs.readFileSync(path.join(box, 'inbox.jsonl'), 'utf8'), inbox);
        assertHeld(250);
        released = true;
        held.end('{"success":true}\n');
        const unblocked = await blocking.catch(error => {
          throw new Error(holdPrecondition, { cause: error });
        });
        assert.equal(unblocked.status, 200, holdPrecondition);
        return result;
      } catch (error) {
        if (blocking && !released) assertHeld();
        throw error;
      } finally {
        await close();
        await blocking?.catch(() => {});
      }
    }
    const result = settle ? await commitWithPending() : await commit();
    assert.equal(result.status, 200);
    const committed = result.json();
    const next = daemon.registerSecret(committed.session_epoch);
    assert.match(next, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(next, epoch);
    assert.deepEqual(committed, { schema: 'telepty.cooperative-handoff/v1', session_id: session,
      intent_id: intent, state: 'committed', session_epoch: next, credential_generation: 2, owner_generation: null,
      pending_policy: settle ? 'never-attempted' : 'empty', pending_count: settle ? 1 : 0,
      pending_digest: hash(canonical(settle ? [retained] : [])), pending_transport: 'unavailable',
      child_exit: 'incumbent_report_only', process_tree: 'unknown', retryable: false, success: true,
      session_token: committed.session_token, session_nonce: committed.session_nonce, previous_epoch: epoch });
    assert(committed.session_token.startsWith(next + '.'));
    if (settle) daemon.registerSecret(committed.pending_digest);
    capture(prefix + '/committed', result);
    await until(() => incumbent.closed, 'released incumbent wrapper exit');
    const credential = { schema: 'telepty.handoff-credential/v1', session_id: session, origin: operator.origin,
      session_epoch: next, session_token: committed.session_token, session_nonce: committed.session_nonce,
      credential_generation: 2 };
    data(capture, prefix + '/credential', { ...credential, origin: '<fixture-daemon>' }, 'constructed');
    const file = sourceFile(daemon, 'strict-handoff.json', credential);
    const successor = await daemon.startStrictHandoff(operator.client, file);
    await until(() => {
      assert.equal(successor.child.exitCode, null, String(successor.stderr));
      return fs.readFileSync(witness, 'utf8') === credential.session_token;
    }, 'successor child to inherit rotated bearer');
    const adopted = await until(async () => {
      const status = await operator.request(route, 'session.takeover', { epoch: next });
      assert.equal(status.status, 200);
      const row = status.json();
      return row.owner_generation && row.pending_transport === 'available' && status;
    }, 'successor strict owner');
    const adoptedStatus = adopted.json();
    daemon.registerSecret(adoptedStatus.owner_generation);
    assert.notEqual(adoptedStatus.owner_generation, generation);
    assert.deepEqual([adoptedStatus.state, adoptedStatus.session_epoch, adoptedStatus.credential_generation,
      adoptedStatus.intent_id], ['committed', next, 2, intent]);
    capture(prefix + '/adopted', adopted);
    if (settle) {
      const box = path.join(daemon.home, '.aigentry', 'mailbox', session);
      const file = path.join(box, 'handoff-settlements.jsonl');
      const journal = () => fs.readFileSync(path.join(box, 'state.jsonl'), 'utf8').trimEnd().split('\n')
        .map(bytes => JSON.parse(bytes)).filter(entry => entry.msg_id === retained.msg_id);
      const checkSuccessorInput = async () => {
        await until(() => fs.existsSync(witness + '.input') && fs.readFileSync(witness + '.input').length >= Buffer.byteLength(payload),
          'successor child to record pending UTF-8 input');
        assert.equal(fs.readFileSync(witness + '.input', 'utf8'), payload);
      };
      if (process.platform === 'darwin') {
        // The tag's settlement storage only supports Linux. After writing to the successor
        // the daemon preserves the failed durability outcome in the mailbox journal.
        const history = await until(() => {
          const entries = journal();
          return entries.at(-1)?.state === 'dead_letter' && entries;
        }, 'macOS handoff settlement refusal in the journal');
        const [ack, refusal] = history.slice(-2);
        assert.equal(ack?.state, 'acked');
        assert.deepEqual([refusal.state, refusal.delivery_uncertain, refusal.outcome, refusal.retryable],
          ['dead_letter', true, 'unknown', false]);
        assert.equal(fs.lstatSync(file, { throwIfNoEntry: false }), undefined);
        await checkSuccessorInput();
        data(capture, prefix + '/settlement-refused', {
          states: [ack.state, refusal.state], delivery_uncertain: refusal.delivery_uncertain,
          outcome: refusal.outcome, retryable: refusal.retryable, settlement_present: false, successor_input: payload,
        });
        return;
      }
      const bytes = await until(() => {
        if (!fs.existsSync(file)) return false;
        const bytes = fs.readFileSync(file, 'utf8');
        return bytes.endsWith('\n') && bytes;
      }, 'durable handoff settlement');
      const row = JSON.parse(bytes);
      assert.equal(mode(file), 0o600);
      assert(Number.isSafeInteger(row.ack_at) && row.ack_at > 0);
      assert.deepEqual(row, { schema: 'telepty.pending-transport-ack/v1', session_id: session, session_epoch: next,
        origin_epoch: epoch, origin_owner_generation: generation, intent_id: intent,
        pending_digest: committed.pending_digest, msg_id: retained.msg_id, message_digest: hash(canonical(retained)),
        measurement: 'bridge_child_write_invoked', mailbox_state: 'acked', consumption: 'unknown',
        reply: 'unknown', ack_at: row.ack_at });
      await checkSuccessorInput();
      await until(() => journal().some(entry => entry.state === 'acked'), 'transferred message ACK in the journal');
      data(capture, prefix + '/settlement', { ...row, msg_id: '<message>',
        message_digest: '<message digest>', ack_at: '<ack time>' });
    }
  }, { deliveryTimeoutMs, windowsRefusal: { capture, label: prefix + '/windows-strict-boot' } });
}

function mode(file) {
  return fs.statSync(file).mode & 0o777;
}

export async function measureBroker(suite, capture, prefix, arm) {
  await usingStrict(suite, grants('session.register', 'session.inspect', 'session.forwarded_inject',
    'mailbox.read'), async (daemon, operator) => {
    const epoch = await registerMailbox(daemon, operator, capture, prefix);
    const hubAudience = 'strict-broker-hub';
    const nodeAudience = 'strict-broker-node';
    function brokerKey(id, actions) {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const identity = { principal_id: id, key_id: id + '-key' };
      const private_key_path = sourceFile(daemon, id + '.pem',
        daemon.registerSecret(privateKey.export({ type: 'pkcs8', format: 'pem' })));
      const entry = { ...identity, public_key_spki: daemon.registerSecret(publicKey.export({ type: 'spki', format: 'pem' })),
        authority: 'operator', grants: actions.map(([action, target]) => ({ action, targets: [target] })) };
      return { entry, config: { ...identity, private_key_path } };
    }
    const destination = node + '/' + session;
    const relay = brokerKey(node, [
      ...['stream', 'result', 'advertise', 'discover', 'receipt', 'broadcast', 'reply_context']
        .map(action => ['broker.' + action, node]),
      ['broker.inject', destination], ['broker.reply', destination],
    ]);
    const hub = brokerKey('fixture-hub', [['broker.envelope', destination]]);
    const trust = (audience, entry) => ({ schema: 'telepty.principals/v1', audience, keys: [entry] });
    const reconnect = arm === 'reconnect';
    const drop = arm === 'dropped-stream';
    const streamMs = reconnect ? 15000 : 60000;
    const reconnectBackoffMs = 500;
    const streamMarginMs = 2000;
    const hubFile = sourceFile(daemon, 'live-hub.json', {
      ...hub.config, schema: 'telepty.broker-hub/v1', audience: hubAudience, trust: trust(hubAudience, relay.entry),
      nodes: { [node]: { audience: nodeAudience } },
      limits: { [node]: { max_payload_bytes: 256, max_requests: 100, window_ms: 60000, timeout_ms: 3000, max_pending: 8 } },
      stream_ms: streamMs, listen: { host: '127.0.0.1', port: 0 },
    });
    const broker = await daemon.cliStart(['broker-v1', '--config', hubFile]);
    const port = await until(() => {
      assert.equal(broker.child.exitCode, null, String(broker.stderr));
      const match = /^Broker v1 listening on http:\/\/127\.0\.0\.1:(\d+)\n$/.exec(String(broker.stdout));
      return match && Number(match[1]);
    }, 'signed broker listener');
    assertBrokerListener(broker, port);
    const hubUrl = originFor(port);
    const transport = drop ? await daemon.openBrokerRelay(broker, port) : null;
    const relayFile = sourceFile(daemon, 'live-relay.json', {
      ...relay.config, schema: 'telepty.broker-node/v1', audience: nodeAudience,
      hub_url: transport?.origin ?? hubUrl, hub_audience: hubAudience, hub_principal_id: hub.config.principal_id,
      hub_trust: trust(nodeAudience, hub.entry), local_daemon_url: operator.origin, local_timeout_ms: 2000,
      local_principal: operator.localPrincipal,
      reconnect: { max_attempts: 10, initial_backoff_ms: reconnectBackoffMs, max_backoff_ms: reconnectBackoffMs },
      discovery: { sessions: [session], interval_ms: 120000, ttl_ms: 120000 },
    });
    // The launch precedes acceptance. A later announcement or advertisement cannot extend the budget.
    const relayLaunchAt = performance.now();
    let streamEarliestStart = relayLaunchAt;
    function requireStreamTime(label) {
      assert(performance.now() - streamEarliestStart < streamMs - streamMarginMs,
        'precondition: stream lifetime for ' + label);
    }
    const connected = await daemon.cliStart(['relay-node-v1', '--config', relayFile]);
    const announcement = 'Broker v1 node connected (foreign session identity unverified)\n';
    await until(() => {
      requireStreamTime('initial relay announcement');
      assert.equal(connected.child.exitCode, null, String(connected.stderr));
      return String(connected.stdout) === announcement;
    }, 'signed relay stream');
    const announcementAt = performance.now();
    assert.equal(String(connected.stderr), '');
    capture(prefix + '/relay', { stdout: connected.stdout, stderr: connected.stderr, rc: null, running: true });
    const source = sourceFile(daemon, 'live-source.json', { ...relay.config,
      schema: 'telepty.broker-source/v1', hub_url: hubUrl, hub_audience: hubAudience });
    async function runOnStream(label, verb, ...args) {
      requireStreamTime(label);
      let result;
      try {
        result = await daemon.cli([verb, '--config', source, ...args]);
      } finally {
        requireStreamTime(label);
      }
      if (!result.stdout.length) return result;
      const body = JSON.parse(String(result.stdout));
      assert.notEqual(body.code, 'BROKER_STREAM_LOST', 'precondition: stream lifetime for ' + label);
      if (Array.isArray(body.children)) {
        assert(body.children.every(child => child.code !== 'BROKER_STREAM_LOST'),
          'precondition: stream lifetime for ' + label);
      }
      return result;
    }
    async function discovery(label, previous) {
      const { result, snapshot, observedAt } = await until(async () => {
        const result = await runOnStream(label, 'broker-discover-v1', node);
        const observedAt = performance.now();
        const snapshot = checkedOutput(result, result.rc);
        if (snapshot.status === 'unavailable') {
          assert.equal(result.rc, 1);
          assert(['node_disconnected', 'no_current_snapshot'].includes(snapshot.reason));
          return false;
        }
        assert.equal(result.rc, 0);
        return snapshot.received_at !== previous && { result, snapshot, observedAt };
      }, 'precondition: stream lifetime while waiting for ' + label, 25000);
      assert.deepEqual(snapshot, { node, status: 'observed', observation_scope: 'node-reported',
        sessions: [{ session_id: session, session_epoch: epoch }], complete: true, configured_count: 1,
        age_ms: snapshot.age_ms, received_at: snapshot.received_at, ttl_ms: 120000,
        foreign_session_identity_verified: false });
      assert(Number.isSafeInteger(snapshot.age_ms) && snapshot.age_ms >= 0 && snapshot.age_ms < snapshot.ttl_ms);
      assert.equal(new Date(snapshot.received_at).toISOString(), snapshot.received_at);
      capture(prefix + '/' + label, { ...result,
        stdout: Buffer.from(line({ ...snapshot, age_ms: '<age>', received_at: '<date>' })) });
      return { receivedAt: snapshot.received_at, observedAt };
    }
    const firstAdvertisement = await discovery('advertisement');
    const messages = [];
    function assertAccepted(receipt, receiptId, extra = {}) {
      assert.match(receipt.remote_inject_id, /^[a-f0-9-]{36}$/);
      daemon.registerSecret(receipt.remote_inject_id);
      assert.deepEqual(receipt, { receipt_id: receiptId, source_node: node, target_node: node,
        session, expected_epoch: epoch, state: 'accepted', code: null, remote_inject_id: receipt.remote_inject_id,
        remote_queued: true, foreign_session_identity_verified: false, ...extra });
    }
    async function point(label, key, prompt, sendArgs, extra) {
      messages.push(prompt);
      data(capture, prefix + '/' + label + '/message', { prompt, expected_epoch: epoch, idempotency_key: key }, 'constructed');
      const receiptId = hash('broker:' + node + ':' + key);
      const initial = await runOnStream(label, ...sendArgs);
      const pending = checkedOutput(initial);
      assert.equal(pending.receipt_id, receiptId);
      assert.equal(pending.state, 'pending');
      capture(prefix + '/' + label + '/submitted', initial);
      const result = await until(async () => {
        const poll = await runOnStream(label, 'broker-receipt-v1', key);
        const receipt = checkedOutput(poll);
        assert(['pending', 'accepted'].includes(receipt.state), line(receipt));
        return receipt.state === 'accepted' && poll;
      }, 'terminal broker receipt');
      const receipt = checkedOutput(result);
      assertAccepted(receipt, receiptId, extra);
      capture(prefix + '/' + label + '/receipt', result);
      if (arm === 'storage') storedReceipt(daemon, capture, prefix + '/' + label + '/disk', receiptId, {
        receipt_id: receiptId, direction: 'broker', state: 'accepted', source_node: node, target_node: node,
        session, expected_epoch: epoch, remote_inject_id: receipt.remote_inject_id, remote_queued: true,
      });
      return receiptId;
    }
    const key = 'fixture-broker-point-0001';
    const prompt = 'fixture broker point';
    const original = await point('point', key, prompt, ['broker-inject-v1', node, session, epoch, key, prompt]);
    if (transport) {
      requireStreamTime('before reset');
      assert.equal(transport.streamCount, 1, 'precondition: first broker stream is still current');
      const before = Date.now();
      streamEarliestStart = performance.now() + reconnectBackoffMs;
      data(capture, prefix + '/transport-input', { action: 'reset', stream: 'fixture-node', after: 'accepted receipt' }, 'constructed');
      transport.drop();
      await until(() => {
        assert.equal(connected.child.exitCode, null, String(connected.stderr));
        return transport.streamCount === 2;
      }, 'broker stream reconnect after TCP reset');
      const fresh = await discovery('advertisement-after-reset', firstAdvertisement.receivedAt);
      assertStampInWindow(prefix + '/advertisement-after-reset', Date.parse(fresh.receivedAt), before, Date.now(), 0,
        'fresh advertisement after stream reset');
      const key = 'fixture-broker-after-drop';
      const prompt = 'fixture broker after stream reset';
      await point('after-reset', key, prompt, ['broker-inject-v1', node, session, epoch, key, prompt]);
      assert.equal(transport.streamCount, 2);
      assert.equal(connected.child.exitCode, null);
      assert.equal(String(connected.stderr), '');
    }
    if (reconnect) {
      // The advertisement interval outlasts both streams. A new snapshot can only be from a new stream.
      streamEarliestStart = relayLaunchAt + streamMs + reconnectBackoffMs;
      const fresh = await discovery('advertisement-after-reconnect', firstAdvertisement.receivedAt);
      assert(fresh.observedAt >= streamEarliestStart && fresh.observedAt > firstAdvertisement.observedAt &&
        fresh.observedAt > announcementAt, 'precondition: stream lifetime at reconnect advertisement');
      assert.equal(connected.child.exitCode, null);
      const key = 'fixture-broker-after-0002';
      const prompt = 'fixture broker after reconnect';
      await point('after-reconnect', key, prompt, ['broker-inject-v1', node, session, epoch, key, prompt]);
    }
    if (arm === 'routing') {
      const context = await runOnStream('reply context', 'broker-reply-context-v1', original);
      assert.deepEqual(checkedOutput(context), { receipt_id: original, source_node: node, target_node: node,
        session, expected_epoch: epoch, state: 'accepted', foreign_session_identity_verified: false });
      capture(prefix + '/reply-context', context);

      const replyKey = 'fixture-broker-reply-0002';
      const replyPrompt = 'fixture broker reply';
      const replyBody = { target_node: node, return_session: session, expected_epoch: epoch,
        idempotency_key: replyKey, prompt: replyPrompt, no_enter: true };
      data(capture, prefix + '/reply/input', replyBody, 'constructed');
      const replyFile = sourceFile(daemon, 'live-reply.json', replyBody);
      await point('reply', replyKey, replyPrompt, ['broker-reply-v1', original, '--request', replyFile],
        { in_reply_to: original });

      const groupKey = 'fixture-broker-group-0003';
      const groupId = hash('broker-broadcast:' + node + ':' + groupKey);
      const broadcast = { idempotency_key: groupKey, prompt: 'fixture broker broadcast', no_enter: true,
        targets: [{ node, session, expected_epoch: epoch }] };
      messages.push(broadcast.prompt);
      data(capture, prefix + '/broadcast/input', broadcast, 'constructed');
      const broadcastFile = sourceFile(daemon, 'live-broadcast.json', broadcast);
      const submitted = await runOnStream('broadcast', 'broker-broadcast-v1', '--request', broadcastFile);
      const pending = checkedOutput(submitted);
      assert.deepEqual([pending.receipt_id, pending.state, pending.children.length], [groupId, 'pending', 1]);
      capture(prefix + '/broadcast/submitted', submitted);
      const result = await until(async () => {
        const result = await runOnStream('broadcast', 'broker-broadcast-receipt-v1', groupKey);
        const group = checkedOutput(result);
        assert(['pending', 'accepted'].includes(group.state), line(group));
        return group.state === 'accepted' && result;
      }, 'terminal broker broadcast receipt');
      const group = checkedOutput(result);
      assert.deepEqual(group, { receipt_id: groupId, source_node: node, state: 'accepted',
        children: [group.children[0]], foreign_session_identity_verified: false });
      assertAccepted(group.children[0], hash('broker-broadcast-child:' + groupId + ':0'));
      capture(prefix + '/broadcast/receipt', result);
    }
    assert.deepEqual(await mailboxPayloads(operator), messages);
  }, { windowsRefusal: { capture, label: prefix + '/windows-strict-boot' } });
}
