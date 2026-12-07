import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import fs from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertStampInWindow, ownCaseResource, requestSignal, trackCaseSocket } from './case-scope.mjs';
import { assertBrokerListener, assertWindowsBootRefusal, sha256, until, using, register } from './isolation.mjs';
import { windows } from './platform.mjs';

const audience = 'compat-fixture';
const sid = 'wire-session';
const session = '/api/sessions/' + sid;
const ownerOutput = 'fixture owner output\n';
const challengeRoute = '/api/auth/challenge';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const proofInvalid = 'PRINCIPAL_PROOF_INVALID';
const principalDenied = code => ({ error: 'Principal request refused', code });
const failure = code => ({ success: false, code });

function captureJson(capture, label, value, kind = 'captured') {
  capture(label, { bytes: Buffer.from(JSON.stringify(value)) }, kind);
}

function responseJson(reply, status, label) {
  assert.equal(reply.status, status, `${label}: HTTP ${reply.status}, expected ${status}`);
  assert(/^application\/json(?:;|$)/.test(reply.headers?.get('content-type') ?? ''),
    `${label}: HTTP ${status} without JSON content type`);
  try {
    return reply.json();
  } catch {
    throw new Error(`${label}: HTTP ${status} with invalid JSON`);
  }
}

function check(capture, label, reply, status, expected) {
  const body = responseJson(reply, status, label);
  capture(label, reply);
  if (expected !== undefined) {
    assert(isDeepStrictEqual(body, expected), `${label}: HTTP ${status} JSON differs from the expected response`);
  }
  return body;
}

function received(suite, object, ...fields) {
  for (const field of fields) {
    if (typeof object?.[field] === 'string') suite.registerSecret(object[field]);
  }
  return object;
}

function write(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function key(suite, id, grants, authority = 'operator') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  suite.registerSecret(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const pem = suite.registerSecret(publicKey.export({ type: 'spki', format: 'pem' }));
  return { id, privateKey, entry: { key_id: id, principal_id: id, authority, public_key_spki: pem,
    grants: Object.entries(grants).map(([action, targets]) => ({ action, targets })) } };
}

function trust(suite, keys, targetAudience = audience) {
  const document = { schema: 'telepty.principals/v1', audience: targetAudience, keys: keys.map(item => item.entry) };
  suite.registerSecret(JSON.stringify(document));
  suite.registerSecret(canonical(document));
  return document;
}

function proof(suite, signer, challenge, method, target, action, { body, epoch, transport = 'http', targetAudience = audience } = {}) {
  const at = Math.floor(Date.now() / 1000);
  const nonce = suite.registerSecret(randomBytes(24).toString('base64url'));
  const digest = sha256(body === undefined ? '' : canonical(body));
  const document = canonical({ v: 1, key_id: signer.id, principal_id: signer.id, audience: targetAudience,
    challenge, method, target, action, transport, body_sha256: digest, nonce, issued_at: at, expires_at: at + 60,
    ...(epoch === undefined ? {} : { session_epoch: epoch }) });
  const signature = suite.registerSecret(sign(null, Buffer.from('telepty.principal-assertion/v1\n' + document), signer.privateKey).toString('base64url'));
  return suite.registerSecret('v1.' + Buffer.from(document).toString('base64url') + '.' + signature);
}

function challengeDocument(suite, capture, label, reply) {
  const { challenge } = received(suite, responseJson(reply, 200, label), 'challenge');
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(reply.headers.get('cache-control'), 'no-store');
  check(capture, label, reply, 200, { schema: 'telepty.principal-challenge/v1', audience,
    challenge, max_lifetime_seconds: 60, transport: 'http', identity_source: 'configured-ed25519-key' });
  return challenge;
}

async function challengeParser(capture, daemon) {
  await daemon.verify();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const close = ownCaseResource(() => agent.destroy());
  function send(route, payload, contentType) {
    return new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: daemon.port, path: route, agent,
        headers: { origin: 'https://fixture.invalid', ...(payload === undefined ? {} : {
          'content-type': contentType, 'content-length': Buffer.byteLength(payload),
        }) }, signal: requestSignal(6000) }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: response.statusCode, headers: new Headers(response.headers), bytes, socket: request.socket,
            json: () => JSON.parse(bytes.toString()) });
        });
      });
      request.once('error', reject);
      request.end(payload);
    }).catch(error => {
      daemon.diagnoseRequest(error, 'http');
      throw error;
    });
  }
  try {
    for (const [label, payload, contentType, status, marker] of [
      ['malformed', '{"x":', 'application/json', 400, /^SyntaxError: /],
      ['oversized', JSON.stringify({ x: 'a'.repeat(110 * 1024) }), 'application/json', 413,
        /^PayloadTooLargeError: request entity too large$/],
      ['charset', '{}', 'application/json; charset=koi8-r', 415, /^UnsupportedMediaTypeError: unsupported charset (?:&quot;|")KOI8-R(?:&quot;|")$/],
    ]) {
      captureJson(capture, 'constructed/parser-' + label, { payload, contentType }, 'constructed');
      const reply = await send(challengeRoute, payload, contentType);
      capture('parser/' + label, reply);
      assert.equal(reply.status, status, `parser/${label}: HTTP ${reply.status}, expected ${status}`);
      assert.equal(reply.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(reply.headers.get('connection'), 'keep-alive');
      assert.equal(reply.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(reply.headers.get('content-security-policy'), "default-src 'none'");
      assert.equal(reply.headers.get('access-control-allow-origin'), '*');
      assert.equal(reply.headers.get('content-length'), String(reply.bytes.length));
      const html = reply.bytes.toString();
      assert(html.startsWith('<!DOCTYPE html>\n<html lang="en">'));
      assert.match(html.split('<pre>')[1].split('<br>')[0], marker);
      const health = await send('/api/health');
      check(capture, 'parser/' + label + '-health', health, 200, { status: 'ok', version: '0.11.4' });
      assert(health.socket === reply.socket, 'Parser refusal must keep its socket alive');
    }
  } finally {
    await close();
  }
}

async function strict(suite, capture, id, grants, action, prepare) {
  const signer = key(suite, 'wire-operator', { 'daemon.inspect': ['daemon'],
    'session.register': [id], 'session.inspect': [id], ...grants });
  let challenge;
  const options = { prepare, preparePrincipal({ state }) {
    return {
      trustFile: write(path.join(state, 'wire-trust.json'), trust(suite, [signer])),
      observeChallenge(reply) {
        challenge = challengeDocument(suite, capture, 'strict/challenge', reply);
      },
      signMeta(value) { return proof(suite, signer, value, 'GET', '/api/meta', 'daemon.inspect'); },
    };
  } };
  if (windows) {
    await assertWindowsBootRefusal(suite, capture, 'strict/windows-boot', 'windows-strict-authority', options);
    return;
  }
  await using(suite, options, async daemon => {
    let requestIndex = 0;
    const httpProof = (method, target, name, body, epoch) => proof(suite, signer, challenge, method, target, name, { body, epoch });
    const signed = (method, target, name, { body, epoch, headers = {}, recordInput = true } = {}) => {
      if (recordInput && body !== undefined) {
        captureJson(capture, 'constructed/http-' + ++requestIndex, { method, target, body }, 'constructed');
      }
      return daemon.request(target, { method, body, auth: false, headers: { ...headers,
        'x-telepty-principal': httpProof(method, target, name, body, epoch) } });
    };
    const socketProof = (target, name, epoch) => proof(suite, signer, challenge, 'GET', target, name,
      { body: {}, epoch, transport: 'websocket' });
    const create = async (options = {}) => {
      const reply = await signed('POST', '/api/sessions/register', 'session.register',
        { body: { session_id: id, cwd: daemon.cwd, command: 'fixture', ...options } });
      const issued = received(suite, responseJson(reply, 201, 'strict/registration'), 'session_token', 'session_nonce', 'session_epoch');
      check(capture, 'strict/registration', reply, 201);
      assert.equal(issued.session_id, id);
      assert.equal(issued.type, options.delivery_type ?? 'wrapped');
      assert.equal(issued.credential_generation, 1);
      assert.deepEqual(issued.owningPrincipal, { id: signer.id, source: 'ed25519', audience });
      assert.match(issued.session_epoch, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(issued.session_token.slice(0, issued.session_epoch.length + 1), issued.session_epoch + '.');
      assert.match(issued.session_token.slice(issued.session_epoch.length + 1), /^[A-Za-z0-9_-]{43}$/);
      return issued;
    };
    await action({ daemon, signed, socketProof, httpProof, create });
  });
}

// The fixture WebSocket helper returns only after a successful upgrade. These probes
// also retain the HTTP refusal and close information, without using another endpoint.
async function socketProbe(suite, daemon, route, headers, use) {
  await daemon.verify();
  assert.match(route, /^\/api\/(?:owner|bus|input|application-events|events|observe)\/sessions\/wire-session$/);
  const WebSocket = suite.dependency('ws');
  const socket = trackCaseSocket(new WebSocket('ws://127.0.0.1:' + daemon.port + route, {
    headers, handshakeTimeout: 5000, followRedirects: false,
  }));
  const frames = [];
  const closed = new Promise(resolve => socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  socket.on('error', () => {});
  socket.on('message', bytes => {
    suite.registerJson(bytes);
    if (route.startsWith('/api/owner/')) {
      let message;
      try { message = JSON.parse(bytes.toString()); } catch { /* The frame assertion reports invalid JSON. */ }
      received(suite, message, 'readiness_nonce');
    }
    frames.push(Buffer.from(bytes));
  });
  const deadline = setTimeout(() => socket.terminate(), 7000);
  try {
    const upgrade = await new Promise((resolve, reject) => {
      socket.once('open', () => resolve({ status: 101 }));
      socket.once('error', reject);
      socket.once('close', () => reject(new Error('WebSocket closed before the upgrade response')));
      socket.once('unexpected-response', (_req, res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.once('error', reject);
        res.once('end', () => {
          const bytes = Buffer.concat(chunks);
          suite.registerJson(bytes);
          resolve({ status: res.statusCode, headers: new Headers(res.headers), bytes,
            json: () => JSON.parse(bytes.toString()) });
        });
      });
    }).catch(error => {
      daemon.diagnoseRequest(error, 'websocket-upgrade');
      throw error;
    });
    clearTimeout(deadline);
    await use({ upgrade, socket, frames, closed });
  } finally {
    clearTimeout(deadline);
    socket.terminate();
    await until(() => socket.readyState === WebSocket.CLOSED, 'fixture WebSocket to close', 5000);
  }
}

function frame(capture, label, frames, index = 0) {
  return until(() => {
    const bytes = frames[index];
    if (!bytes) return false;
    capture(label, { frame: bytes });
    return JSON.parse(bytes.toString());
  }, label + ' frame', 5000);
}

const sockets = [
  ['bus', 'session.bus', 'Strict bus effects refused.'],
  ['input', 'session.input_stream', 'Strict input refused.'],
  ['application-events', 'session.app_events', 'Application event reader refused.'],
  ['events', 'session.events', 'Read-only session events refused.'],
  ['observe', 'session.observe', 'Read-only observer refused.'],
  ['owner', 'session.owner', 'Strict owner refused.'],
];

function wsRefusal(capture, label, upgrade, status, code, error) {
  check(capture, label, upgrade, status, { code, error });
  assert.equal(upgrade.headers.get('x-telepty-refusal'), code);
  assert.equal(upgrade.headers.get('connection'), 'close');
  assert.equal(upgrade.headers.get('content-length'), String(upgrade.bytes.length));
}

function checkGreetingExpiry(hello, carrier) {
  const receivedAt = Date.now();
  const [, claims] = carrier['x-telepty-principal'].split('.');
  const { expires_at: expiresAt } = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
  // The verifier accepts only an already issued proof (proof.js:105–124).
  // The transports cap their lifetime at that proof's expiry.
  assert.equal(hello.expires_at, expiresAt * 1000);
  assert(Number.isSafeInteger(hello.expires_at) && hello.expires_at > receivedAt);
}

function checkOwnerGreeting(suite, hello, epoch, carrier, cooperative = false) {
  received(suite, hello, 'token', 'readiness_nonce');
  assert.match(hello.token, uuid);
  assert.match(hello.connection_id, uuid);
  checkGreetingExpiry(hello, carrier);
  const generation = hello.interaction_binding?.owner_generation;
  assert.match(generation, uuid);
  assert.deepEqual(hello, { type: 'owner_token', token: hello.token, input_policy: 'guarded',
    ...(cooperative ? { cooperative_handoff: true } : {}),
    interaction_binding: { sid, session_epoch: epoch, credential_generation: 1,
      owner_generation: generation, input_generation: 1, geometry_generation: 0, surface_id: sid },
    connection_id: hello.connection_id, sequence: 1, expires_at: hello.expires_at });
}

function socketSend(capture, label, socket, value) {
  captureJson(capture, 'constructed/' + label, value, 'constructed');
  socket.send(JSON.stringify(value));
}

function effectReceiptId(namespace, effect, epoch, idempotencyKey) {
  return sha256(canonical([namespace, ...effect, audience, 'wire-operator', 'wire-operator', sid, epoch, idempotencyKey]));
}

const cases = {
  async 'CT-W5B-001'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      check(capture, 'challenge/default', await daemon.request(challengeRoute, { auth: false }), 401,
        { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' });
    });
    await strict(suite, capture, sid, {}, async ({ daemon }) => {
      challengeDocument(suite, capture, 'challenge/strict-foreign-origin', await daemon.request(challengeRoute,
        { auth: false, headers: { origin: 'https://fixture.invalid' } }));
    });
    const supervisor = key(suite, 'wire-supervisor', { 'session.register': [sid] });
    const options = { prepare({ env, state }) {
      env.TELEPTY_SUPERVISION_TRUST_FILE = write(path.join(state, 'wire-supervision.json'), trust(suite, [supervisor]));
    } };
    if (windows) {
      await assertWindowsBootRefusal(suite, capture, 'supervision/windows-boot', 'windows-supervision-authority', options);
      return;
    }
    await using(suite, options, async daemon => {
      challengeDocument(suite, capture, 'challenge/supervision-foreign-origin', await daemon.request(challengeRoute,
        { auth: false, headers: { origin: 'https://fixture.invalid' } }));
      await challengeParser(capture, daemon);
      for (const [method, suffix, body, expected] of [
        ['POST', 'events', {}, failure('APPLICATION_PUBLICATION_DENIED')],
        ['POST', 'takeover', {}, failure('TAKEOVER_PRINCIPAL_REQUIRED')],
        ['GET', 'handoff', undefined, { code: 'HANDOFF_OWNER_REQUIRED' }],
        ['POST', 'handoff', {}, { ...failure('HANDOFF_OWNER_REQUIRED'), retryable: false }],
      ]) {
        check(capture, 'supervision/' + method + '-' + suffix,
          await daemon.request(session + '/' + suffix, { method, body }), 403, expected);
      }
    });
  },

  async 'CT-W5B-002'({ suite, capture }) {
    const token = suite.registerSecret('tpc1.1.' + randomBytes(32).toString('base64url'));
    const options = { prepare({ env, state }) {
      env.TELEPTY_CLIENT_PROFILES_FILE = write(path.join(state, 'wire-profiles.json'), {
        schema: 'telepty.client-profiles/v1', profiles: [{ profile: 'wire', inbox_prefix: 'wire',
          targets: ['visible', 'missing'], generation: 1, token_verifier: suite.registerSecret('sha256:' + sha256(token)),
          not_before: '2020-01-01T00:00:00Z' }],
      });
    } };
    if (windows) {
      await assertWindowsBootRefusal(suite, capture, 'profile/windows-boot', 'windows-client-profiles', options);
      return;
    }
    await using(suite, options, async daemon => {
      await register(daemon, 'visible');
      await register(daemon, 'hidden');
      const headers = { 'x-telepty-client-token': token };
      const inbox = 'wire-i' + 'a'.repeat(32);
      const endpointKey = suite.registerSecret(randomBytes(32).toString('base64url'));
      const body = { session_id: inbox, delivery_type: 'aterm', create_only: true,
        delivery_endpoint: 'http://127.0.0.1:' + daemon.port + '/' + endpointKey };
      captureJson(capture, 'constructed/profile-inbox', body, 'constructed');
      const registration = await daemon.request('/api/sessions/register', { method: 'POST', auth: false, headers, body });
      const issued = received(suite, responseJson(registration, 201, 'profile/inbox-created'),
        'session_token', 'session_nonce', 'session_epoch');
      assert.match(issued.session_epoch, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(issued.session_token.slice(0, issued.session_epoch.length + 1), issued.session_epoch + '.');
      assert.match(issued.session_token.slice(issued.session_epoch.length + 1), /^[A-Za-z0-9_-]{43}$/);
      assert.match(issued.session_nonce, /^[A-Za-z0-9_-]{24}$/);
      check(capture, 'profile/inbox-created', registration, 201, {
        session_id: inbox, type: 'wrapped', command: 'wrapped', cwd: daemon.cwd, session_token: issued.session_token,
        session_epoch: issued.session_epoch, credential_generation: 1, session_nonce: issued.session_nonce, provenance_capable: false,
      });
      const stored = check(capture, 'profile/inbox-read-back', await daemon.request('/api/sessions/' + inbox), 200);
      assert.equal(stored.id, inbox);
      assert.equal(stored.type, 'aterm');
      assert.equal(stored.session_epoch, issued.session_epoch);
      assert.equal(stored.deliveryEndpoint, body.delivery_endpoint);
      assert(!Object.hasOwn(stored, 'owningPrincipal'));
      check(capture, 'profile/list', await daemon.request('/api/sessions', { auth: false, headers }), 200,
        [{ id: 'visible' }, { id: inbox }]);
      check(capture, 'profile/mixed', await daemon.request('/api/sessions', { headers }), 400,
        { error: 'A client-profile request must carry exactly one credential carrier.', code: 'CREDENTIAL_AMBIGUOUS' });
    });
  },

  async 'CT-W5B-003'({ suite, capture }) {
    await strict(suite, capture, sid, { 'session.takeover': [sid] }, async ({ daemon, create, signed }) => {
      const handoff = session + '/handoff';
      const takeover = session + '/takeover';
      for (const [method, target, body] of [['GET', handoff], ['POST', handoff, {}], ['POST', takeover, {}]]) {
        check(capture, 'strict/missing-' + method + '-' + target.split('/').at(-1),
          await daemon.request(target, { method, body }), 403, principalDenied('PRINCIPAL_SESSION_IDENTITY_UNAVAILABLE'));
      }
      const { session_epoch: epoch } = await create();
      check(capture, 'strict/handoff-host-token', await daemon.request(handoff), 401, principalDenied(proofInvalid));
      check(capture, 'strict/handoff-state', await signed('GET', handoff, 'session.takeover', { epoch }), 200, {
        schema: 'telepty.cooperative-handoff/v1', session_id: sid, state: 'absent', session_epoch: epoch,
        credential_generation: 1, owner_generation: null, pending_transport: 'unavailable',
        child_exit: 'incumbent_report_only', process_tree: 'unknown', retryable: false,
      });
      check(capture, 'strict/handoff-unsupported', await signed('POST', handoff, 'session.takeover', { epoch, body: {} }), 409,
        { ...failure('HANDOFF_UNSUPPORTED'), retryable: false });
      check(capture, 'strict/takeover-wrapped', await signed('POST', takeover, 'session.takeover', { epoch, body: {} }), 409,
        failure('TAKEOVER_TRANSPORT_UNSUPPORTED'));
    });
  },

  async 'CT-W5B-004'({ suite, capture }) {
    const id = 'wire-mailbox';
    const target = '/api/sessions/' + id + '/takeover';
    await strict(suite, capture, id, { 'session.takeover': [id] }, async ({ create, signed }) => {
      const old = await create({ delivery_type: 'mailbox', lease_seconds: 2 });
      const epoch = old.session_epoch;
      check(capture, 'takeover/wrong-epoch', await signed('POST', target, 'session.takeover',
        { epoch, body: { expected_epoch: 'other-epoch' } }), 409, failure('TAKEOVER_EPOCH_CHANGED'));
      await until(() => Date.now() >= old.lease_expires_at, 'issued mailbox lease to expire', 5000);
      const reply = await signed('POST', target, 'session.takeover',
        { epoch, body: { expected_epoch: epoch, lease_seconds: 300 } });
      const body = received(suite, responseJson(reply, 200, 'takeover/rotated'), 'session_token', 'session_nonce', 'session_epoch');
      assert.match(body.session_epoch, /^[A-Za-z0-9_-]{22}$/);
      assert.notEqual(body.session_epoch, epoch);
      assert(body.session_token.startsWith(body.session_epoch + '.'));
      assert(/^[A-Za-z0-9_-]{43}$/.test(body.session_token.slice(body.session_epoch.length + 1)), 'Invalid takeover bearer suffix');
      assert.match(body.session_nonce, /^[A-Za-z0-9_-]{24}$/);
      assert.equal(body.lease_expires_at, Date.parse(body.audit.at) + 300000);
      check(capture, 'takeover/rotated', reply, 200, {
        success: true, session_id: id, type: 'mailbox', session_epoch: body.session_epoch,
        credential_generation: 2, session_token: body.session_token, session_nonce: body.session_nonce,
        lease_expires_at: body.lease_expires_at, pending: 0, custody: 'preserved',
        audit: { schema: 'telepty.mailbox-takeover/v1', actor: { id: 'wire-operator', key_id: 'wire-operator',
          source: 'ed25519', audience }, at: body.audit.at, previous_epoch: epoch, next_epoch: body.session_epoch,
        previous_generation: 1, next_generation: 2, previous_owner_state: 'mailbox_lease_expired',
        previous_lease_expires_at: old.lease_expires_at, pending_count: 0, custody_digest: sha256('[]') },
      });
      check(capture, 'takeover/old-proof', await signed('POST', target, 'session.takeover',
        { epoch, body: { expected_epoch: epoch } }), 401, principalDenied(proofInvalid));
    });
  },

  async 'CT-W5B-005'({ suite, capture }) {
    const grants = Object.fromEntries(sockets.map(([, action]) => [action, [sid]]));
    grants['session.inject'] = [sid];
    grants['session.state'] = [sid];
    await strict(suite, capture, sid, grants, async ({ daemon, create, socketProof, httpProof }) => {
      const issued = await create();
      const epoch = issued.session_epoch;
      for (const [name, action, message] of sockets) {
        const route = '/api/' + name + '/sessions/' + sid;
        await socketProbe(suite, daemon, route, { 'x-telepty-token': daemon.token }, async ({ upgrade }) => {
          wsRefusal(capture, 'ws/' + name + '-host-token', upgrade, 401, proofInvalid, message);
        });
        const headers = () => ({ 'x-telepty-principal': socketProof(route, action, epoch) });
        if (name === 'owner') {
          await socketProbe(suite, daemon, route, headers(), async ({ upgrade }) => {
            wsRefusal(capture, 'ws/owner-no-bearer', upgrade, 401, 'OWNER_BEARER_REQUIRED', message);
          });
        }
        const carrier = headers();
        if (name === 'owner') carrier['x-telepty-session-token'] = issued.session_token;
        await socketProbe(suite, daemon, route, carrier, async ({ upgrade, frames, socket, closed }) => {
          assert.equal(upgrade.status, 101);
          const hello = await frame(capture, 'ws/' + name + '-hello', frames);
          if (name === 'owner') {
            checkOwnerGreeting(suite, hello, epoch, carrier);
            const route = '/api/observe/sessions/' + sid;
            await socketProbe(suite, daemon, route, { 'x-telepty-principal': socketProof(route, 'session.observe', epoch) },
              async ({ upgrade, frames }) => {
                assert.equal(upgrade.status, 101);
                const observer = await frame(capture, 'ws/observer-live-greeting', frames);
                assert.equal(observer.type, 'observer');
                socketSend(capture, 'ws/owner-output', socket, {
                  type: 'output', connection_id: hello.connection_id, sequence: 1, data: ownerOutput,
                });
                assert.deepEqual(await frame(capture, 'ws/observer-live-output', frames, 1), {
                  type: 'output', data: ownerOutput,
                });
              });
          } else if (name === 'bus' || name === 'input') {
            checkGreetingExpiry(hello, carrier);
            assert.match(hello.connection_id, uuid);
            assert.deepEqual(hello, {
              schema: name === 'bus' ? 'telepty.bus-effect-stream/v1' : 'telepty.input-stream/v1',
              connection_id: hello.connection_id, session_id: sid, session_epoch: epoch, expires_at: hello.expires_at,
              mode: name === 'bus' ? 'signed-http-session-effects' : 'signed-http-inject', max_frames: 64,
            });
            if (name === 'bus') {
              const route = '/api/events/sessions/' + sid;
              await socketProbe(suite, daemon, route, { 'x-telepty-principal': socketProof(route, 'session.events', epoch) },
                async ({ upgrade, frames: events }) => {
                  assert.equal(upgrade.status, 101);
                  const eventGreeting = await frame(capture, 'ws/session-event-live-greeting', events);
                  assert.equal(eventGreeting.type, 'session_events');
                  const body = { phase: 'working', seq: 7 };
                  const idempotency_key = 'wire-state-effect-01';
                  const assertion = httpProof('POST', session + '/state', 'session.state', body, epoch);
                  socketSend(capture, 'ws/bus-state', socket, { type: 'state_report', connection_id: hello.connection_id,
                    sequence: 1, idempotency_key, body, assertion });
                  const receipt = await frame(capture, 'ws/bus-state-receipt', frames, 1);
                  assert.deepEqual(receipt, { schema: 'telepty.bus-effect-receipt/v1', effect: 'state_report',
                    receipt_id: effectReceiptId('strict-bus/v1', ['state_report'], epoch, idempotency_key), state: 'accepted',
                    session_id: sid, session_epoch: epoch, success: true, retryable: false, seq: 7,
                    consumption: 'unknown', reply: 'unknown' });
                  const index = await until(() => {
                    const index = events.findIndex(bytes => JSON.parse(bytes.toString()).type === 'session_state_report');
                    return index >= 1 && index;
                  }, 'trusted state event after the session-events greeting', 5000);
                  const event = await frame(capture, 'ws/session-state-event', events, index);
                  assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
                  assert.deepEqual(event, { schema: 'telepty.session-event/v1', type: 'session_state_report', session_id: sid,
                    session_epoch: epoch, timestamp: event.timestamp, observation_only: true, foreign_session_identity_verified: false });
                });
            } else {
              const body = { prompt: 'fixture input', expected_epoch: epoch, exact_target: true, no_enter: true,
                external_approval: {} };
              const idempotency_key = 'wire-input-effect-01';
              const assertion = httpProof('POST', session + '/inject', 'session.inject', body, epoch);
              socketSend(capture, 'ws/input-inject', socket, { type: 'inject', connection_id: hello.connection_id,
                sequence: 1, idempotency_key, body, assertion });
              const receipt = await frame(capture, 'ws/input-receipt', frames, 1);
              assert.deepEqual(receipt, { schema: 'telepty.input-receipt/v1',
                receipt_id: effectReceiptId('strict-input/v1', [], epoch, idempotency_key), state: 'failed',
                session_id: sid, session_epoch: epoch, success: false, code: 'APPROVAL_POLICY_REQUIRED',
                retryable: false, consumption: 'unknown', reply: 'unknown' });
              socketSend(capture, 'ws/input-receipt-query', socket, { type: 'receipt', connection_id: hello.connection_id,
                sequence: 2, idempotency_key });
              assert.deepEqual(await frame(capture, 'ws/input-receipt-read-back', frames, 2), receipt);
            }
          } else {
            checkGreetingExpiry(hello, carrier);
            const type = { 'application-events': 'application_events', events: 'session_events', observe: 'observer' }[name];
            const schema = { 'application-events': 'application-events', events: 'session-events', observe: 'observer' }[name];
            assert.deepEqual(hello, { type, schema: 'telepty.read-only-' + schema + '/v1', session_id: sid,
              session_epoch: epoch, read_only: true, expires_at: hello.expires_at });
            captureJson(capture, 'constructed/ws/' + name + '-client-frame', {}, 'constructed');
            socket.send('{}');
            await until(() => socket.readyState === 3, name + ' read-only socket to close', 5000);
            const close = await closed;
            captureJson(capture, 'ws/' + name + '-closed', close);
            assert.deepEqual(close, { code: 1006, reason: '' });
          }
        });
      }
    });
  },

  async 'CT-W5B-006'({ suite, capture }) {
    await strict(suite, capture, sid, { 'session.publish': [sid], 'session.app_events': [sid] },
      async ({ daemon, create, signed, socketProof }) => {
        const { session_epoch: epoch } = await create();
        const target = session + '/events';
        const route = '/api/application-events/sessions/' + sid;
        const valid = { expected_epoch: epoch, topic: 'app/compat', data: { marker: 'fixture' } };
        check(capture, 'publish/invalid-topic', await signed('POST', target, 'session.publish',
          { epoch, body: { ...valid, topic: 'daemon/compat' } }), 400, failure('APPLICATION_EVENT_INVALID'));
        await socketProbe(suite, daemon, route, { 'x-telepty-principal': socketProof(route, 'session.app_events', epoch) },
          async ({ upgrade, frames }) => {
            assert.equal(upgrade.status, 101);
            await frame(capture, 'publish/subscribed', frames);
            const reply = await signed('POST', target, 'session.publish', { epoch, body: valid });
            const publication = responseJson(reply, 200, 'publish/accepted').publication_id;
            assert.match(publication, uuid);
            check(capture, 'publish/accepted', reply, 200,
              { success: true, session_id: sid, publication_id: publication, matched_socket_count: 1, delivery_ack: false });
            const event = await frame(capture, 'publish/event', frames, 1);
            assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
            assert.deepEqual(event, { schema: 'telepty.application-event/v1', type: 'application_event', session_id: sid,
              session_epoch: epoch, publication_id: publication, timestamp: event.timestamp, topic: valid.topic, data: valid.data,
              actor: { id: 'wire-operator', key_id: 'wire-operator', source: 'ed25519', audience },
              trusted_daemon_event: false, data_untrusted: true, foreign_session_identity_verified: false });
          });
      });
  },

  async 'CT-W5B-007'({ suite, capture }) {
    await broker(suite, capture, async hub => {
      const discovery = '/v1/nodes/source/discovery/target';
      const advertise = '/v1/nodes/target/advertise';
      const lookup = () => hub.call('source', 'GET', discovery, 'broker.discover');
      check(capture, 'discovery/disconnected', await lookup(), 200, unavailable('node_disconnected'));
      await hub.stream('target', async ({ streamChallenge }) => {
        check(capture, 'discovery/no-snapshot', await lookup(), 200, unavailable('no_current_snapshot'));
        const sessions = [{ session_id: sid, session_epoch: 'target-epoch' }];
        const body = { sessions, complete: true, configured_count: 1, ttl_ms: 120000, stream_challenge: streamChallenge };
        check(capture, 'discovery/invalid-count', await hub.call('target', 'POST', advertise, 'broker.advertise',
          { ...body, configured_count: 0 }), 400, failure('BROKER_DISCOVERY_INVALID'));
        const reply = await hub.call('target', 'POST', advertise, 'broker.advertise', body);
        const { received_at: receivedAt } = responseJson(reply, 200, 'discovery/advertised');
        assert.equal(new Date(receivedAt).toISOString(), receivedAt);
        check(capture, 'discovery/advertised', reply, 200,
          { success: true, node: 'target', received_at: receivedAt, foreign_session_identity_verified: false });
        const observed = await lookup();
        const age = responseJson(observed, 200, 'discovery/observed').age_ms;
        assert(Number.isSafeInteger(age) && age >= 0 && age < body.ttl_ms);
        check(capture, 'discovery/observed', observed, 200, { node: 'target', status: 'observed',
          observation_scope: 'node-reported', sessions, complete: true, configured_count: 1, age_ms: age,
          received_at: receivedAt, ttl_ms: 120000, foreign_session_identity_verified: false });
      });
      await until(async () => {
        const reply = await lookup();
        if (reply.status === 200 && responseJson(reply, 200, 'discovery/removed').status === 'observed') return false;
        check(capture, 'discovery/removed', reply, 200, unavailable('node_disconnected'));
        return true;
      }, 'hub to remove the closed stream snapshot', 5000);
    });
  },

  async 'CT-W5B-008'({ suite, capture }) {
    await broker(suite, capture, async hub => {
      const injectRoute = '/v1/nodes/source/to/target/sessions/' + sid + '/inject';
      const input = { prompt: 'wire inject', expected_epoch: 'target-epoch', no_enter: true,
        idempotency_key: 'wire-inject-key-01' };
      const receiptId = sha256('broker:source:' + input.idempotency_key);
      const receiptRoute = '/v1/nodes/source/receipts/' + input.idempotency_key;
      const resultRoute = '/v1/nodes/target/results/' + receiptId;
      const context = '/v1/nodes/target/reply-context/' + receiptId;
      const pending = receipt(receiptId, 'source', 'target', sid, input.expected_epoch);
      const accepted = { ...pending, state: 'accepted', remote_inject_id: 'fixture-inject', remote_queued: true };
      const inject = body => hub.call('source', 'POST', injectRoute, 'broker.inject', body, body.expected_epoch);
      const query = () => hub.call('source', 'GET', receiptRoute, 'broker.receipt');
      check(capture, 'inject/missing-receipt', await query(), 404, failure('BROKER_RECEIPT_NOT_FOUND'));
      check(capture, 'inject/unsigned', await hub.unsigned('POST', injectRoute, input), 401, failure(proofInvalid));
      await hub.stream('target', async target => {
        check(capture, 'inject/pending', await inject(input), 202, pending);
        await target.envelope('inject/envelope', pending, input);
        check(capture, 'inject/query-pending', await query(), 200, pending);
        check(capture, 'inject/conflict', await inject({ ...input, prompt: 'different' }), 409, failure('IDEMPOTENCY_CONFLICT'));
        const result = { state: 'accepted', inject_id: 'fixture-inject', queued: true };
        const finish = body => hub.call('target', 'POST', resultRoute, 'broker.result', body);
        check(capture, 'result/accepted', await finish(result), 200, accepted);
        check(capture, 'result/replay', await finish(result), 200, accepted);
        check(capture, 'result/conflict', await finish({ ...result, queued: false }), 409, failure('IDEMPOTENCY_CONFLICT'));
        check(capture, 'inject/query-accepted', await query(), 200, accepted);
        check(capture, 'inject/replay', await inject(input), 200, accepted);
        check(capture, 'reply/context', await hub.call('target', 'GET', context, 'broker.reply_context'), 200, {
          receipt_id: receiptId, source_node: 'source', target_node: 'target', session: sid,
          expected_epoch: input.expected_epoch, state: 'accepted', foreign_session_identity_verified: false,
        });

        const broadcast = '/v1/nodes/source/broadcast';
        const groupKey = 'wire-broadcast-01';
        const groupId = sha256('broker-broadcast:source:' + groupKey);
        const childId = sha256('broker-broadcast-child:' + groupId + ':0');
        const groupReceipt = '/v1/nodes/source/broadcast-receipts/' + groupKey;
        const fanout = { idempotency_key: groupKey, prompt: 'wire broadcast', no_enter: true,
          targets: [{ node: 'target', session: sid, expected_epoch: input.expected_epoch }] };
        const child = receipt(childId, 'source', 'target', sid, input.expected_epoch);
        const group = { receipt_id: groupId, source_node: 'source', state: 'pending', children: [child],
          foreign_session_identity_verified: false };
        const sendGroup = body => hub.call('source', 'POST', broadcast, 'broker.broadcast', body);
        check(capture, 'broadcast/ungranted', await sendGroup({ ...fanout,
          targets: [{ ...fanout.targets[0], session: 'other' }] }), 403, failure('BROKER_BROADCAST_TARGET_DENIED'));
        check(capture, 'broadcast/pending', await sendGroup(fanout), 202, group);
        await target.envelope('broadcast/envelope', child, { ...input, prompt: fanout.prompt });
        check(capture, 'broadcast/query', await hub.call('source', 'GET', groupReceipt, 'broker.receipt'), 200, group);
        const done = { ...child, state: 'failed', code: 'FIXTURE_REFUSED' };
        check(capture, 'broadcast/child-result', await hub.call('target', 'POST', '/v1/nodes/target/results/' + childId,
          'broker.result', { state: 'failed', code: 'FIXTURE_REFUSED' }), 200, done);
        check(capture, 'broadcast/replay', await sendGroup(fanout), 200, { ...group, state: 'failed', children: [done] });

        const replyRoute = '/v1/nodes/target/replies/' + receiptId;
        const reply = { target_node: 'source', return_session: 'return-session', expected_epoch: 'source-epoch',
          idempotency_key: 'wire-reply-key-001', prompt: 'wire reply', no_enter: true };
        const sendReply = () => hub.call('target', 'POST', replyRoute, 'broker.reply', reply, reply.expected_epoch);
        await hub.stream('source', async source => {
          const returnId = sha256('broker:target:' + reply.idempotency_key);
          const returned = { ...receipt(returnId, 'target', 'source', reply.return_session, reply.expected_epoch),
            in_reply_to: receiptId };
          check(capture, 'reply/pending', await sendReply(), 202, returned);
          await source.envelope('reply/envelope', returned, reply);
        });
        await until(async () => {
          const response = await sendReply();
          if (response.status === 200 && responseJson(response, 200, 'reply/stream-lost').state === 'pending') return false;
          check(capture, 'reply/stream-lost', response, 200, { ...receipt(sha256('broker:target:' + reply.idempotency_key),
            'target', 'source', reply.return_session, reply.expected_epoch), in_reply_to: receiptId,
          state: 'outcome_unknown', code: 'BROKER_STREAM_LOST' });
          return true;
        }, 'broker reply receipt to record stream loss', 5000);
      });
    });
  },

  async 'CT-W5B-009'({ suite, capture: captureCase }) {
    const handoff = session + '/handoff';
    const route = '/api/owner/sessions/' + sid;
    const grants = { 'session.takeover': [sid], 'session.owner': [sid] };
    const locked = (label, ...args) => captureCase('locked/' + label, ...args);
    const healthy = (label, ...args) => captureCase('healthy/' + label, ...args);
    // v0.11.4 src/session-store/ledger-lock.js:createExclusive writes pid, token, started_at and a newline.
    const staleLock = { pid: 4242, token: suite.registerSecret(randomBytes(16).toString('hex')),
      started_at: '2020-01-01T00:00:00.000Z' };
    const lockBytes = JSON.stringify(staleLock) + '\n';
    let lockFile;
    await strict(suite, locked, sid, grants, async ({ daemon, create, signed, socketProof }) => {
      assert.match(String(daemon.stderr), /\[LEDGER\] lock_present .*tracked-injections\.lock.*control plane continues/);
      const issued = await create({ cooperative_handoff: true });
      const epoch = issued.session_epoch;
      const bearer = { 'x-telepty-session-token': issued.session_token };
      const carrier = { ...bearer, 'x-telepty-principal': socketProof(route, 'session.owner', epoch) };
      await socketProbe(suite, daemon, route, carrier, async ({ upgrade, frames, socket }) => {
        assert.equal(upgrade.status, 101);
        const owner = await frame(locked, 'handoff/locked-owner', frames);
        checkOwnerGreeting(suite, owner, epoch, carrier, true);
        const generation = owner.interaction_binding.owner_generation;
        const body = { intent_id: '0a65874e-3fa4-4d82-9af9-cea564270b30', expected_epoch: epoch,
          credential_generation: 1, owner_generation: generation };
        check(locked, 'handoff/locked-refusal',
          await signed('POST', handoff, 'session.takeover', { epoch, body, headers: bearer }),
          409, { ...failure('HANDOFF_PENDING_OR_UNKNOWN'), retryable: false });
        check(locked, 'handoff/locked-read-back', await signed('GET', handoff, 'session.takeover', { epoch }), 200,
          { schema: 'telepty.cooperative-handoff/v1', session_id: sid, state: 'absent', session_epoch: epoch,
            credential_generation: 1, owner_generation: generation, pending_transport: 'unavailable',
            child_exit: 'incumbent_report_only', process_tree: 'unknown', retryable: false });
        assert(!frames.some(message => message.type === 'handoff_stop'));
        assert.equal(socket.readyState, 1);
        assert.equal(fs.readFileSync(lockFile, 'utf8'), lockBytes);
        await daemon.verify();
      });
    }, ({ home }) => {
      const directory = path.join(home, '.config', 'aigentry-telepty');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      lockFile = path.join(directory, 'tracked-injections.lock');
      fs.writeFileSync(lockFile, lockBytes, { mode: 0o600, flag: 'wx' });
      captureJson(locked, 'constructed/pre-existing-ledger-lock', staleLock, 'constructed');
    });
    await strict(suite, healthy, sid, grants,
      async ({ daemon, create, signed, socketProof }) => {
        const issued = await create({ cooperative_handoff: true });
        const epoch = issued.session_epoch;
        const bearer = { 'x-telepty-session-token': issued.session_token };
        check(healthy, 'handoff/no-bearer', await signed('POST', handoff, 'session.takeover', { epoch, body: {} }),
          403, { ...failure('HANDOFF_BEARER_REQUIRED'), retryable: false });
        const carrier = { ...bearer, 'x-telepty-principal': socketProof(route, 'session.owner', epoch) };
        await socketProbe(suite, daemon, route, carrier, async ({ upgrade, frames, socket, closed }) => {
          assert.equal(upgrade.status, 101);
          const owner = await frame(healthy, 'handoff/owner', frames);
          checkOwnerGreeting(suite, owner, epoch, carrier, true);
          const generation = owner.interaction_binding.owner_generation;
          // This is a protocol stand-in for an incumbent. It owns no process
          // and acknowledges only the stop intent delivered to this socket.
          const body = { intent_id: '0a65874e-3fa4-4d82-9af9-cea564270b30', expected_epoch: epoch,
            credential_generation: 1, owner_generation: generation };
          captureJson(healthy, 'constructed/handoff-attempt', { method: 'POST', target: handoff, body }, 'constructed');
          const intentReady = until(() => frames[1], 'cooperative stop intent', 7000).then(() => ({ intent: true }));
          const { pending, before } = await until(async () => {
            const before = Date.now();
            const pending = signed('POST', handoff, 'session.takeover', { epoch, body, headers: bearer, recordInput: false });
            const first = await Promise.race([
              pending.then(reply => ({ reply })),
              intentReady,
            ]);
            if (first.intent) return { pending, before };
            const early = responseJson(first.reply, first.reply.status, 'handoff/early-response');
            const code = /^[A-Z][A-Z0-9_]{0,95}$/.test(early?.code ?? '') ? early.code : 'no valid code';
            // Ledger recovery may still be in progress. Retry only the exact
            // refusal sent before an intent is written, and keep one evidence set.
            assert(first.reply.status === 409 && isDeepStrictEqual(early,
              { ...failure('HANDOFF_PENDING_OR_UNKNOWN'), retryable: false }),
            `Expected handoff stop intent, received HTTP ${first.reply.status} (${code})`);
            return false;
          }, 'cooperative handoff to reach incumbent', 7000);
          const intent = await frame(healthy, 'handoff/stop-intent', frames, 1);
          const after = Date.now();
          // src/principal/cooperative-handoff.js:51,130 uses the default 4 s stop window.
          assertStampInWindow('handoff-stop', intent.deadline, before, after, 4000, 'Handoff stop deadline is 4 s');
          assert(intent.deadline > after);
          assert.deepEqual(intent, { type: 'handoff_stop', intent_id: body.intent_id, session_epoch: epoch,
            credential_generation: 1, owner_generation: generation, deadline: intent.deadline,
            connection_id: owner.connection_id, sequence: 2, expires_at: owner.expires_at });
          const ack = { type: 'handoff_ack', intent_id: intent.intent_id, session_epoch: epoch, credential_generation: 1,
            owner_generation: generation, status: 'exited', exit_code: 0, exit_signal: null,
            connection_id: owner.connection_id, sequence: 1 };
          socketSend(healthy, 'handoff-ack', socket, ack);
          const response = await pending;
          const result = received(suite, responseJson(response, 200, 'handoff/committed'),
            'session_token', 'session_nonce', 'session_epoch');
          assert.match(result.session_epoch, /^[A-Za-z0-9_-]{22}$/);
          assert.notEqual(result.session_epoch, epoch);
          assert(result.session_token.startsWith(result.session_epoch + '.'));
          assert(/^[A-Za-z0-9_-]{43}$/.test(result.session_token.slice(result.session_epoch.length + 1)), 'Invalid handoff bearer suffix');
          assert.match(result.session_nonce, /^[A-Za-z0-9_-]{24}$/);
          const committed = { schema: 'telepty.cooperative-handoff/v1', session_id: sid, intent_id: body.intent_id,
            state: 'committed', session_epoch: result.session_epoch, credential_generation: 2, owner_generation: null,
            pending_policy: 'empty', pending_count: 0, pending_digest: sha256('[]'), pending_transport: 'unavailable',
            child_exit: 'incumbent_report_only', process_tree: 'unknown', retryable: false };
          check(healthy, 'handoff/committed', response, 200, { ...committed, success: true,
            session_token: result.session_token, session_nonce: result.session_nonce, previous_epoch: epoch });
          check(healthy, 'handoff/read-back', await signed('GET', handoff, 'session.takeover',
            { epoch: result.session_epoch }), 200, committed);
          await until(() => socket.readyState === 3, 'released incumbent socket to close', 5000);
          const close = await closed;
          captureJson(healthy, 'handoff/closed', close);
          assert.deepEqual(close, { code: 4004, reason: 'Cooperative release recorded' });
          await daemon.verify();
        });
      });
  },
};

export const casesW5B = Object.fromEntries(Object.entries(cases).map(([id, run]) => [id, ({ capture, ...context }) =>
  run({ ...context, capture: (label, result, kind) => capture(id + '/' + label, result, kind) })]));

function unavailable(reason) {
  return { node: 'target', status: 'unavailable', reason, sessions: null, foreign_session_identity_verified: false };
}

function receipt(id, source, target, sessionId, epoch) {
  return { receipt_id: id, source_node: source, target_node: target, session: sessionId, expected_epoch: epoch,
    state: 'pending', code: null, remote_inject_id: null, remote_queued: false, foreign_session_identity_verified: false };
}

async function broker(suite, capture, use) {
  const hubAudience = 'wire-hub';
  const hub = key(suite, 'hub', {});
  const source = key(suite, 'source', { 'broker.stream': ['source'], 'broker.discover': ['target'],
    'broker.inject': ['target/' + sid], 'broker.receipt': ['source'], 'broker.broadcast': ['source'] }, 'principal');
  const target = key(suite, 'target', { 'broker.stream': ['target'], 'broker.advertise': ['target'],
    'broker.result': ['target'], 'broker.reply_context': ['target'], 'broker.reply': ['source/return-session'] }, 'principal');
  const nodes = { source, target };
  await using(suite, {}, async daemon => {
    const privateFile = path.join(daemon.state, 'wire-hub.pem');
    fs.writeFileSync(privateFile, suite.registerSecret(hub.privateKey.export({ type: 'pkcs8', format: 'pem' })), { mode: 0o600 });
    const limit = { max_payload_bytes: 4096, max_requests: 50, window_ms: 60000, timeout_ms: 10000, max_pending: 8 };
    const config = write(path.join(daemon.state, 'wire-hub.json'), { schema: 'telepty.broker-hub/v1',
      principal_id: hub.id, key_id: hub.id, private_key_path: privateFile, listen: { host: '127.0.0.1', port: 0 },
      audience: hubAudience, nodes: { source: { audience: 'wire-source' }, target: { audience: 'wire-target' } },
      trust: trust(suite, [source, target], hubAudience), stream_ms: 60000, limits: { source: limit, target: limit },
    });
    const run = await daemon.cliStart(['broker-v1', '--config', config]);
    run.child.stdin.end();
    if (process.platform === 'win32') {
      await until(() => run.closed, 'Windows broker config refusal to exit', 5000);
      const result = { ...await run.done, stdout: run.stdout, stderr: run.stderr };
      capture('hub/windows-config-refusal', result);
      assert.equal(result.rc, 1);
      assert.equal(result.signal, null);
      assert.equal(String(result.stdout), '');
      assert.equal(String(result.stderr), 'BROKER_START_OR_CHANNEL_FAILED\n');
      await daemon.verify();
      return;
    }
    const port = await until(() => {
      assert(!run.closed && !run.overflow, 'Broker hub exited or exceeded the output limit');
      const match = /^Broker v1 listening on http:\/\/127\.0\.0\.1:(\d+)$/m.exec(run.stdout.toString());
      return match && Number(match[1]);
    }, 'broker hub to announce its loopback port', 5000);
    assert.notEqual(port, daemon.port);
    const open = (method, route, body, headers) => {
      assertBrokerListener(run, port);
      assert.match(route, /^\/v1\/[A-Za-z0-9/_-]+$/);
      return fetch('http://127.0.0.1:' + port + route, { method, headers, signal: AbortSignal.timeout(6000), redirect: 'error',
        body: body === undefined ? undefined : JSON.stringify(body) });
    };
    async function read(response) {
      const bytes = Buffer.from(await response.arrayBuffer());
      suite.registerJson(bytes);
      return { status: response.status, headers: response.headers, bytes, json: () => JSON.parse(bytes.toString()) };
    }
    const challengeReply = await read(await open('GET', '/v1/challenge'));
    const { challenge } = received(suite, responseJson(challengeReply, 200, 'hub/challenge'), 'challenge');
    assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(challengeReply.headers.get('cache-control'), 'no-store');
    check(capture, 'hub/challenge', challengeReply, 200,
      { schema: 'telepty.broker-challenge/v1', audience: hubAudience, challenge });
    let inputIndex = 0;
    function signedHeaders(node, method, route, action, body, epoch) {
      captureJson(capture, 'constructed/broker-' + ++inputIndex, { node, method, route, body }, 'constructed');
      const assertion = proof(suite, nodes[node], challenge, method, route, action,
        { body: method === 'GET' ? {} : body, epoch, targetAudience: hubAudience });
      return { 'x-telepty-assertion': assertion };
    }
    function signed(node, method, route, action, body, epoch) {
      return open(method, route, body, signedHeaders(node, method, route, action, body, epoch));
    }
    async function stream(node, action) {
      const streamChallenge = suite.registerSecret(randomBytes(24).toString('base64url'));
      const route = '/v1/nodes/' + node + '/stream';
      const body = { challenge: streamChallenge };
      const headers = signedHeaders(node, 'POST', route, 'broker.stream', body);
      assertBrokerListener(run, port);
      assert.match(route, /^\/v1\/nodes\/[A-Za-z0-9_-]+\/stream$/);
      const payload = JSON.stringify(body);
      let request, socket, socketClosed;
      const opened = new Promise((resolve, reject) => {
        request = httpRequest({ host: '127.0.0.1', port, path: route, method: 'POST', agent: false,
          signal: AbortSignal.timeout(30000),
          headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } });
        request.once('socket', connection => {
          socket = connection;
          socket.once('close', () => { socketClosed = true; });
        });
        request.once('error', reject);
        request.once('response', response => {
          response.on('error', () => {});
          resolve(response);
        });
      });
      try {
        request.end(payload);
        const response = await opened;
        assert.equal(response.statusCode, 200, 'Broker SSE open status');
        const streamHeaders = Object.fromEntries(['content-type', 'cache-control', 'x-accel-buffering'].map(name =>
          [name, response.headers[name]]));
        assert.deepEqual(streamHeaders, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        const reader = response[Symbol.asyncIterator]();
        const decoder = new TextDecoder();
        let pending = '';
        async function next() {
          while (!pending.includes('\n\n')) {
            const chunk = await reader.next();
            assert(!chunk.done, 'Broker SSE closed before the next record');
            pending += decoder.decode(chunk.value, { stream: true });
            assert(pending.length <= 256 * 1024, 'Broker SSE exceeded the fixture buffer');
          }
          const end = pending.indexOf('\n\n') + 2;
          const record = pending.slice(0, end);
          pending = pending.slice(end);
          return record;
        }
        const comment = await next();
        capture(node + '/sse-open', { status: response.statusCode, bytes: Buffer.from(comment) });
        assert.equal(comment, ': connected\n\n');
        check(capture, node + '/sse-duplicate', await read(await signed(node, 'POST', route, 'broker.stream', body)),
          409, failure('BROKER_NODE_ALREADY_CONNECTED'));
        await action({ streamChallenge, async envelope(label, expected, payload) {
          let record;
          do { record = await next(); } while (record.startsWith(':'));
          assert(record.startsWith('data: '));
          const packet = JSON.parse(record.slice(6));
          received(suite, packet, 'assertion');
          assert.match(packet.assertion, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/);
          const [, encoded, signature] = packet.assertion.split('.');
          suite.registerSecret(signature);
          const document = JSON.parse(Buffer.from(encoded, 'base64url').toString());
          received(suite, document, 'challenge', 'nonce');
          capture(label, { transport: 'sse', bytes: Buffer.from(record) });
          assert.deepEqual(packet.envelope, { schema: 'telepty.broker-envelope/v1', receipt_id: expected.receipt_id,
            source_node: expected.source_node, target_node: expected.target_node, session: expected.session,
            payload: { prompt: payload.prompt, no_enter: true, expected_epoch: payload.expected_epoch }, hop: 1,
            foreign_session_identity_verified: false, ...(expected.in_reply_to ? { in_reply_to: expected.in_reply_to } : {}) });
        } });
      } finally {
        // Close the one-shot TCP connection so the hub observes the SSE response close.
        request?.destroy();
        if (socket) await until(() => socketClosed, 'broker stream socket to close', 2000);
      }
    }
    await use({ call: async (...args) => read(await signed(...args)),
      unsigned: async (method, route, body) => {
        captureJson(capture, 'constructed/broker-' + ++inputIndex, { method, route, body }, 'constructed');
        return read(await open(method, route, body));
      }, stream });
    if (process.platform === 'darwin') {
      assertBrokerListener(run, port);
      run.signal('SIGTERM');
      await until(() => run.closed, 'broker to flush audit and close', 7000);
      const exit = await run.done;
      capture('hub/native-exit', { ...exit, stdout: run.stdout, stderr: run.stderr });
      assert.equal(exit.rc, 0, 'Clean broker shutdown after native controls');
      assert.equal(exit.signal, null);
      const exists = fs.lstatSync(path.join(daemon.state, 'logs', 'broker.jsonl'), { throwIfNoEntry: false }) !== undefined;
      captureJson(capture, 'hub/native-audit-file', { exists });
      assert.equal(exists, false, 'Darwin broker audit backend wrote no file');
    }
  });
}
