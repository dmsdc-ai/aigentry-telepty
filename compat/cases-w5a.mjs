import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertStampInWindow } from './case-scope.mjs';
import { assertBrokerListener, register, until, using, wrap } from './isolation.mjs';
import { credentialWitness, interactionWitness, wrongHubSchema } from './strict-cli.mjs';

const machine = 'compat-fixture';
const target = 'w5a-target';
const profileSchema = 'telepty.client-profiles/v1';
const profileCapability = 'client-profile-scope-v1';
const profileUsage = 'usage: telepty client-profile mint --profile <name> --generation <n> --token-file <abs>\n'
  + '       telepty client-profile check [--file <abs>]\n';
const line = value => JSON.stringify(value) + '\n';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const origin = port => 'http://127.0.0.1:' + port;

function write(directory, name, value) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : line(value), { mode: 0o600 });
  return file;
}

function constructed(capture, label, value, daemon, brokerPort) {
  const stdout = JSON.stringify(value, (_key, field) => {
    if (!daemon || typeof field !== 'string') return field;
    if (field.startsWith(daemon.state + '/')) return '<state>/' + path.relative(daemon.state, field);
    if (field === origin(daemon.port)) return '<fixture-daemon>';
    if (brokerPort && field === origin(brokerPort)) return '<fixture-broker>';
    return field;
  }) + '\n';
  capture('w5a/' + label, { stdout, stderr: '', rc: null }, 'constructed');
}

async function cli(daemon, capture, label, args, rc = 0, stderr = '') {
  const result = await daemon.cli(args);
  capture('w5a/' + label, result);
  assert.equal(result.rc, rc, label + ' exit status');
  assert.equal(result.signal, null, label + ' signal');
  assert.equal(String(result.stderr), stderr, label + ' stderr');
  return String(result.stdout);
}

async function refused(daemon, capture, label, args, error, rc = 1) {
  assert.equal(await cli(daemon, capture, label, args, rc, error + '\n'), '', label + ' stdout');
}

function http(capture, label, result, status, expected, project) {
  assert.equal(result.status, status, label + ' HTTP status');
  const body = result.json();
  if (expected !== undefined) assert.deepEqual(body, expected, label + ' HTTP body');
  capture('w5a/' + label, project ? { status, bytes: Buffer.from(line(project(body))) } : result);
  return body;
}

function authority(suite, id = 'w5a-operator', key = 'w5a-key') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = suite.registerSecret(publicKey.export({ type: 'spki', format: 'pem' }));
  const privateKeyPem = suite.registerSecret(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const identity = { principal_id: id, key_id: key };
  return {
    identity, publicKeyPem, privateKeyPem, privateKey,
    trustEntry(grants) {
      return { ...identity, public_key_spki: publicKeyPem, authority: 'operator', grants };
    },
    client(state, port) {
      return { schema: 'telepty.principal-client/v1', daemon_url: origin(port), ...identity,
        audience: machine, private_key_path: write(state, 'principal.pem', privateKeyPem) };
    },
  };
}

function trustDocument(suite, keys, audience) {
  const document = { schema: 'telepty.principals/v1', ...(audience === undefined ? {} : { audience }), keys };
  suite.registerSecret(JSON.stringify(document));
  suite.registerSecret(line(document));
  return document;
}

function proof(suite, authority, challenge, route, action, body) {
  const now = Math.floor(Date.now() / 1000);
  const document = { v: 1, ...authority.identity, audience: machine, challenge, method: body === undefined ? 'GET' : 'POST',
    target: route, action, transport: 'http', body_sha256: sha256(body === undefined ? '' : JSON.stringify(body)),
    nonce: suite.registerSecret(randomBytes(24).toString('base64url')), issued_at: now, expires_at: now + 60 };
  const encoded = JSON.stringify(Object.fromEntries(Object.entries(document).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0)));
  const signature = suite.registerSecret(sign(null, Buffer.from('telepty.principal-assertion/v1\n' + encoded),
    authority.privateKey).toString('base64url'));
  return suite.registerSecret('v1.' + Buffer.from(encoded).toString('base64url') + '.' + signature);
}

function challenge(capture, daemonSecret, label, result, audience) {
  const body = result.json();
  const value = daemonSecret(body.challenge);
  http(capture, label, result, 200, { schema: 'telepty.principal-challenge/v1', audience, challenge: value,
    max_lifetime_seconds: 60, transport: 'http', identity_source: 'configured-ed25519-key' },
  document => ({ ...document, challenge: '<registered challenge>' }));
  assert.match(value, /^[A-Za-z0-9_-]{43}$/, label + ' challenge shape');
  assert.equal(result.headers.get('cache-control'), 'no-store', label + ' cache header');
  return value;
}

async function strictFixture(suite, capture, setup, action, replayCapacity) {
  const key = authority(suite);
  let observedChallenge;
  await using(suite, {
    ...(replayCapacity === undefined ? {} : { replayCapacity }),
    preparePrincipal({ state }) {
      const entries = [key.trustEntry([{ action: 'daemon.inspect', targets: ['daemon'] }]), ...setup];
      return {
        trustFile: write(state, 'strict-trust.json', trustDocument(suite, entries)),
        observeChallenge(result) {
          observedChallenge = challenge(capture, suite.registerSecret, 'strict/challenge', result, machine);
        },
        signMeta: value => proof(suite, key, value, '/api/meta', 'daemon.inspect'),
      };
    },
  }, daemon => action(daemon, key, observedChallenge));
}

const brokerFailure = 'BROKER_REQUEST_FAILED: query the same idempotency key before considering another send';
const brokerStartFailure = 'BROKER_START_OR_CHANNEL_FAILED';
const brokerRouting = [
  ['broker-broadcast-v1', ['--request'], '--request <private-file>'],
  ['broker-broadcast-receipt-v1', ['fixture-key'], '<key-or-receipt-id>'],
  ['broker-reply-context-v1', ['fixture-receipt'], '<key-or-receipt-id>'],
  ['broker-reply-v1', ['fixture-receipt', '--request'], '<receipt-id> --request <private-file>'],
];
const brokerPoint = [
  ['broker-inject-v1', ['fixture-node', target, 'fixture-epoch', 'fixture-key-0001', 'fixture prompt'],
    '<node> <sid> <epoch> <idempotency-key> <prompt>', brokerFailure],
  ['broker-receipt-v1', ['fixture-key-0001'], '<idempotency-key>', brokerFailure],
  ['broker-discover-v1', ['fixture-node'], '<exact-node>', 'BROKER_DISCOVERY_UNAVAILABLE'],
];

async function startBroker(daemon, capture, label, config) {
  const file = write(daemon.state, 'hub-config.json', config);
  const run = await daemon.cliStart(['broker-v1', '--config', file]);
  const port = await until(() => {
    assert.equal(run.child.exitCode, null, 'broker hub did not exit at startup');
    assert.equal(run.child.signalCode, null, 'broker hub did not receive a startup signal');
    const match = /^Broker v1 listening on http:\/\/127\.0\.0\.1:(\d+)$/m.exec(String(run.stdout));
    return match && Number(match[1]);
  }, 'owned broker listening announcement');
  assertBrokerListener(run, port);
  assert.notEqual(port, daemon.port, 'broker and daemon have distinct ports');
  assert.equal(String(run.stdout), 'Broker v1 listening on ' + origin(port) + '\n', 'broker announcement');
  assert.equal(String(run.stderr), '', 'broker startup stderr');
  capture('w5a/' + label, { stdout: 'Broker v1 listening on <fixture-broker>\n', stderr: '', rc: null, running: true });
  return { run, port };
}

async function stopBrokerProcess(run) {
  run.signal('SIGTERM');
  await until(() => run.closed, 'owned broker process exit');
  assert.deepEqual(await run.done, { rc: 0, signal: null }, 'broker graceful exit');
}

async function brokerConfigRefusal(daemon, capture, verb, label, config, port) {
  const file = write(daemon.state, 'broker-config.json', config);
  constructed(capture, 'broker-config/' + label + '/input', config, daemon, port);
  const run = await daemon.cliStart([verb, '--config', file]);
  await until(() => {
    assert.equal(String(run.stdout), '', label + ' must never announce startup');
    return run.closed;
  }, label + ' configuration refusal');
  const result = { ...await run.done, stdout: run.stdout, stderr: run.stderr };
  capture('w5a/broker-config/' + label, result);
  assert.equal(result.rc, 1, label + ' exit status');
  assert.equal(result.signal, null, label + ' signal');
  assert.equal(String(result.stderr), brokerStartFailure + '\n', label + ' stderr');
}

async function credentialChannel(suite, capture, label, value, tempVariable) {
  const enabled = value === '1';
  const prepare = ({ env }) => {
    if (value !== undefined) env.TELEPTY_SESSION_CREDENTIAL_REFRESH = value;
  };
  await using(suite, { prepare, ...(tempVariable === undefined ? {} : { tempVariable }) }, async daemon => {
    if (enabled) {
      assert.equal(await cli(daemon, capture, 'credential/' + label + '/allow-check',
        ['allow-check', '--input-policy', 'user-supervised'], 1),
      line({ schema: 'telepty.allow-admission/v1', ok: false, code: 'ALLOW_CHECK_CREDENTIAL_REFRESH_UNSUPPORTED' }),
      'allow-check refuses credential refresh');
      if (process.platform !== 'linux') {
        await refused(daemon, capture, 'credential/' + label + '/unsupported',
          ['allow', '--id', target, '--', process.execPath, '-e', credentialWitness(tempVariable)],
          '❌ Credential refresh refused (UNSUPPORTED).');
        assert.deepEqual(fs.readdirSync(path.join(daemon.root, 'tmp'))
          .filter(name => name.startsWith('telepty-credential-')), [], 'No credential directory after platform refusal');
        const absent = await daemon.request('/api/sessions/' + target);
        capture('w5a/credential/' + label + '/unregistered', absent);
        assert.equal(absent.status, 404, 'No wrapped session after platform refusal');
        await daemon.verify();
        return;
      }
    }
    const tmp = path.join(daemon.root, 'tmp');
    const child = credentialWitness(tempVariable);
    constructed(capture, 'credential/' + label + '/child', child);
    const run = await wrap(daemon, target, 'allow', ['--', process.execPath, '-e', child]);
    const witness = await until(() => {
      assert.equal(run.child.exitCode, null, 'credential wrapper running');
      return /W5A-CREDENTIAL (\{[^\r\n]+\})/.exec(String(run.stdout))?.[1];
    }, 'wrapped child credential witness');
    assert.deepEqual(JSON.parse(witness), enabled
      ? { enabled: true, instanceMatches: true, pathMatches: true, ambientMatches: true, pidMatches: true, higherTempVariablesAbsent: true }
      : { enabled: false }, 'child environment and credential binding');
    capture('w5a/credential/' + label + '/child-output',
      { stdout: line(JSON.parse(witness)), stderr: '', rc: null, running: true });
    const directories = fs.readdirSync(tmp).filter(name => name.startsWith('telepty-credential-'));
    assert.equal(directories.length, Number(enabled), 'credential directory count');
    if (enabled) {
      const [directory] = directories;
      const dir = path.join(tmp, directory);
      const file = path.join(dir, 'credential.json');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      daemon.registerSecret(record.session_token);
      daemon.registerSecret(record.wrapper_instance);
      assert.deepEqual(fs.readdirSync(dir), ['credential.json'], 'credential directory entries');
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'credential directory mode');
      const stat = fs.lstatSync(file);
      assert(stat.isFile(), 'credential regular file');
      assert.equal(stat.nlink, 1, 'credential single link');
      assert.equal(stat.mode & 0o777, 0o600, 'credential file mode');
      const row = await daemon.request('/api/sessions/' + target);
      assert.equal(row.status, 200, 'wrapped credential session');
      const epoch = daemon.registerSecret(row.json().session_epoch);
      assert.match(epoch, /^[A-Za-z0-9_-]{22}$/, 'credential epoch shape');
      assert.equal(record.session_token.slice(0, epoch.length + 1), epoch + '.', 'issued credential binding');
      assert.match(record.session_token.slice(epoch.length + 1), /^[A-Za-z0-9_-]{43}$/, 'issued credential binding');
      assert.match(record.wrapper_birth.boot_id, /^[a-f0-9-]{36}$/, 'credential boot identity');
      assert.match(record.wrapper_birth.start_ticks, /^\d+$/, 'credential start identity');
      assert.match(record.wrapper_instance, /^[a-f0-9]{32}$/, 'wrapper instance shape');
      assert.deepEqual(record, { schema: 'telepty.session-credential/v1', session_id: target, session_epoch: epoch,
        credential_generation: 1, wrapper_pid: run.child.pid, wrapper_birth: record.wrapper_birth,
        wrapper_instance: directory.slice('telepty-credential-'.length), sequence: 1, session_token: record.session_token },
      'credential record fields');
      run.signal('SIGTERM');
      let exit;
      run.done.then(result => { exit = result; });
      const stopped = await until(() => exit, 'owned credential wrapper exit');
      assert.equal(stopped.rc, 143, 'wrapper handled SIGTERM');
      assert(!fs.existsSync(dir), 'wrapper removed its credential directory at exit');
    }
    await daemon.verify();
  });
}

export const casesW5A = {
  async 'CT-W5A-001'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const file = path.join(daemon.state, 'minted-token');
      const args = ['client-profile', 'mint', '--profile', 'worker', '--generation', '2', '--token-file', file];
      constructed(capture, 'profile/mint-input', args, daemon);
      // Register the token and its verifier before capturing this command's output.
      const result = await daemon.cli(args);
      assert.equal(result.rc, 0, 'profile mint exit');
      assert.equal(result.signal, null, 'profile mint signal');
      const token = daemon.registerSecret(fs.readFileSync(file, 'utf8'));
      const verifier = daemon.registerSecret('sha256:' + sha256(token));
      assert.equal(String(result.stderr), '', 'profile mint stderr');
      assert.match(token, /^tpc1\.2\.[A-Za-z0-9_-]{43}$/, 'profile token bytes');
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'profile token mode');
      const output = String(result.stdout);
      const { not_before: notBefore } = JSON.parse(output);
      assert.equal(new Date(notBefore).toISOString(), notBefore, 'profile mint instant');
      assert.equal(output, line({ profile: 'worker', generation: 2, token_verifier: verifier, not_before: notBefore }),
        'profile mint JSON line');
      capture('w5a/profile/mint', { ...result, stdout: output.replace(notBefore, '<ISO instant>') });
      await refused(daemon, capture, 'profile/mint-existing', args,
        JSON.stringify({ success: false, code: 'CLIENT_PROFILE_TOKEN_FILE_UNSAFE', reason: 'exists' }));
      assert.equal(fs.readFileSync(file, 'utf8'), token, 'no replacement of minted bytes');
      await refused(daemon, capture, 'profile/mint-bad-generation',
        ['client-profile', 'mint', '--profile', 'worker', '--generation', '0', '--token-file', file],
        line({ success: false, code: 'CLIENT_PROFILE_USAGE', reason: 'generation' }) + profileUsage.trimEnd(), 2);
      assert.equal(await cli(daemon, capture, 'profile/check-absent', ['client-profile', 'check']),
        line({ configured: false }), 'absent profile file');
    });
  },

  async 'CT-W5A-002'({ suite, capture }) {
    for (const source of ['config', 'empty-env', 'env']) {
      let chosenFile, fallbackFile, token;
      const prepare = ({ env, state, registerSecret }) => {
        token = registerSecret('tpc1.3.' + randomBytes(32).toString('base64url'));
        const verifier = registerSecret('sha256:' + sha256(token));
        const entry = { profile: 'worker', inbox_prefix: 'inbox', targets: [target], generation: 3,
          token_verifier: verifier, not_before: '2000-01-01T00:00:00.000Z' };
        chosenFile = write(state, 'profiles.json', { schema: profileSchema, profiles: [entry] });
        fallbackFile = write(state, 'empty-profiles.json', { schema: profileSchema, profiles: [] });
        write(state, 'config.json', { clientProfilesFile: source === 'env' ? fallbackFile : chosenFile });
        if (source === 'env') env.TELEPTY_CLIENT_PROFILES_FILE = chosenFile;
        if (source === 'empty-env') env.TELEPTY_CLIENT_PROFILES_FILE = '';
      };
      await using(suite, { prepare }, async daemon => {
        const prefix = 'profile/' + source;
        const selected = { configured: true, schema: profileSchema, profiles: [{ profile: 'worker', inbox_prefix: 'inbox',
          targets: 1, generation: 3, not_before: '2000-01-01T00:00:00.000Z' }] };
        assert.equal(await cli(daemon, capture, prefix + '/check', ['client-profile', 'check']), line(selected),
          'selected profile summary');
        assert.equal(await cli(daemon, capture, prefix + '/explicit',
          ['client-profile', 'check', '--file', fallbackFile]),
        line({ configured: true, schema: profileSchema, profiles: [] }), 'explicit profile override');
        assert.equal(daemon.identity.capabilities.at(-1), profileCapability, 'profile capability');
        assert.deepEqual(daemon.identity.caller, { kind: 'shared-control', enforcement: 'none', shared_token: true },
          'shared-control meta caller');
        const readProfile = () => daemon.request('/api/meta', { auth: false, headers: { 'x-telepty-client-token': token } });
        const meta = http(capture, prefix + '/scoped-meta', await readProfile(), 200, undefined,
          body => ({ capabilities: body.capabilities, caller: body.caller }));
        assert.equal(meta.instance_id, daemon.identity.instance_id, 'profile request verified against same daemon');
        assert.deepEqual(meta.caller, { kind: 'client-profile', profile: 'worker', generation: 3, inbox_prefix: 'inbox',
          targets: [target], enforcement: 'server', shared_token: false }, 'scoped meta caller');
        const { profiles: [entry] } = JSON.parse(fs.readFileSync(chosenFile, 'utf8'));
        for (const [field, value] of [
          ['profile', 'UPPER'], ['inbox_prefix', 'a-b'], ['targets', []], ['generation', 0],
          ['token_verifier', 'invalid'], ['not_before', '2000-02-31T00:00:00Z'],
        ]) {
          const file = write(daemon.state, 'invalid-profile.json', { schema: profileSchema, profiles: [{ ...entry, [field]: value }] });
          await refused(daemon, capture, prefix + '/invalid-' + field, ['client-profile', 'check', '--file', file],
            JSON.stringify({ success: false, code: 'CLIENT_PROFILES_UNAVAILABLE', reason: field }));
        }
        write(daemon.state, path.basename(chosenFile), { schema: profileSchema, profiles: [] });
        http(capture, prefix + '/revoked', await readProfile(), 401,
          { error: 'Unknown, stale or revoked client-profile credential.', code: 'PROFILE_CREDENTIAL_INVALID' });
        await daemon.verify();
      });
    }
  },

  async 'CT-W5A-003'({ suite, capture }) {
    const key = authority(suite);
    for (const source of ['config', 'empty-env', 'env']) {
      const audience = source === 'env' ? 'env-audience' : 'config-audience';
      await using(suite, { prepare({ env, state }) {
        const entries = [key.trustEntry([{ action: 'session.register', targets: [target] }])];
        const fallback = write(state, 'supervision-config.json', trustDocument(suite, entries, 'config-audience'));
        write(state, 'config.json', { supervisionTrustFile: fallback });
        if (source === 'env') env.TELEPTY_SUPERVISION_TRUST_FILE =
          write(state, 'supervision-env.json', trustDocument(suite, entries, audience));
        if (source === 'empty-env') env.TELEPTY_SUPERVISION_TRUST_FILE = '';
      }, prepareClient({ state, port }) {
        return write(state, 'supervision-client.json', { ...key.client(state, port), audience });
      } }, async daemon => {
        challenge(capture, daemon.registerSecret, 'supervision/' + source + '/challenge',
          await daemon.request('/api/auth/challenge', { auth: false }), audience);
        http(capture, 'supervision/' + source + '/ordinary-auth', await daemon.request('/api/peers'), 200,
          { active: [], known: {} });
        await wrap(daemon, target, 'allow-create-v1', ['--input-policy', 'user-supervised', '--', '/bin/cat']);
        const inspection = http(capture, 'supervision/' + source + '/owner',
          await daemon.request('/api/sessions/' + target), 200, undefined,
          body => ({ id: body.id, input_policy: body.transport.input_policy, input_policy_source: body.transport.input_policy_source }));
        assert.equal(inspection.id, target, 'supervised owner session');
        assert.deepEqual([inspection.transport.input_policy, inspection.transport.input_policy_source],
          ['user-supervised', 'operator_principal_registration'], 'signed registration installed supervision policy');
        await daemon.verify();
      });
    }
  },

  async 'CT-W5A-004'({ suite, capture }) {
    const { observeNegativeBoot } = await import('./isolation.mjs');
    for (const scenario of ['invalid-mode', 'missing-trust']) {
      const { rc, signal, stdout, stderr } = await observeNegativeBoot(suite, scenario);
      assert.equal(rc, 1, scenario);
      assert.equal(signal, null, scenario);
      assert.equal(String(stdout), '', scenario);
      const diagnostics = String(stderr).split('\n');
      const errorLine = diagnostics.find(line => line.startsWith('Error:'));
      const codeLine = diagnostics.find(line => /^\s+code: /.test(line));
      assert.equal(errorLine, 'Error: Principal trust is unavailable or unsafe');
      assert.equal(codeLine?.trim(), "code: 'PRINCIPAL_TRUST_UNAVAILABLE'");
      capture('w5a/strict/' + scenario + '/boot', { rc, signal, stdout,
        stderr: errorLine + '\n' + codeLine.trim() + '\n' });
    }
    const defaultKey = authority(suite, 'w5a-default', 'w5a-default-key');
    const defaultEntry = defaultKey.trustEntry([{ action: 'session.register', targets: [target] }]);
    delete defaultEntry.authority;
    await strictFixture(suite, capture, [defaultEntry], async (daemon, key, observedChallenge) => {
      const request = (route, assertion) => daemon.request(route, { auth: false,
        headers: { 'x-telepty-principal': assertion } });
      http(capture, 'strict/host-token', await daemon.request('/api/meta'), 401,
        { error: 'Principal request refused', code: 'PRINCIPAL_PROOF_INVALID' });
      const signed = proof(suite, key, observedChallenge, '/api/meta', 'daemon.inspect');
      const meta = http(capture, 'strict/signed-meta', await request('/api/meta', signed), 200, undefined,
        body => ({ version: body.version, machine_id: body.machine_id }));
      assert.deepEqual([meta.version, meta.machine_id, meta.instance_id, meta.pid, meta.port],
        ['0.11.4', machine, daemon.identity.instance_id, daemon.identity.pid, daemon.port], 'signed daemon identity');
      http(capture, 'strict/replay', await request('/api/meta', signed), 409,
        { error: 'Principal request refused', code: 'PRINCIPAL_REPLAY' });
      const denied = proof(suite, key, observedChallenge, '/api/sessions', 'session.list');
      http(capture, 'strict/missing-grant', await request('/api/sessions', denied), 403,
        { error: 'Principal request refused', code: 'PRINCIPAL_GRANT_DENIED' });
      const body = { session_id: target };
      const registration = '/api/sessions/register';
      const defaultProof = proof(suite, defaultKey, observedChallenge, registration, 'session.register', body);
      http(capture, 'strict/default-authority', await daemon.request(registration, { method: 'POST', body, auth: false,
        headers: { 'x-telepty-principal': defaultProof } }), 403,
      { error: 'Principal request refused', code: 'PRINCIPAL_OPERATOR_REQUIRED' });
      await daemon.verify();
    });
    for (const [label, mode] of [['legacy', 'legacy'], ['empty-mode', '']]) {
      await using(suite, { prepare({ env }) { env.TELEPTY_PRINCIPAL_MODE = mode; } }, async daemon => {
        http(capture, 'strict/' + label + '/host-token', await daemon.request('/api/sessions'), 200, []);
        http(capture, 'strict/' + label + '/no-token', await daemon.request('/api/sessions', { auth: false }), 401,
          { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' });
        const missing = await daemon.request('/api/auth/challenge');
        assert.equal(missing.status, 404, 'legacy challenge route absent');
        assert.match(missing.headers.get('content-type'), /^text\/html\b/, 'legacy challenge content type');
        assert(String(missing.bytes).includes('<pre>Cannot GET /api/auth/challenge</pre>'), 'legacy challenge route marker');
        capture('w5a/strict/' + label + '/challenge', missing);
        await daemon.verify();
      });
    }
  },

  async 'CT-W5A-005'({ suite, capture }) {
    const key = authority(suite);
    const args = ['allow-check', '--input-policy', 'user-supervised'];
    for (const [label, values, expected, hasClient] of [
      ['cooperative-off', { TELEPTY_COOPERATIVE_HANDOFF: '0' }, 'ALLOW_CHECK_SUPERVISION_CLIENT_REQUIRED', false],
      ['cooperative-not-one', { TELEPTY_COOPERATIVE_HANDOFF: 'true' }, 'ALLOW_CHECK_SUPERVISION_CLIENT_REQUIRED', false],
      ['cooperative-needs-principal', { TELEPTY_COOPERATIVE_HANDOFF: '1' }, 'ALLOW_COOPERATIVE_REQUIRES_STRICT', false],
      ['unsafe-principal', {}, 'ALLOW_PRINCIPAL_CLIENT_INVALID', true],
      ['valid-principal', {}, 'ALLOW_CHECK_SUPERVISION_CLIENT_REQUIRED', true],
      ['handoff-without-opt-in', {}, 'ALLOW_HANDOFF_CREDENTIAL_INVALID', true],
      ['handoff-bad-generation', { TELEPTY_COOPERATIVE_HANDOFF: '1' }, 'ALLOW_HANDOFF_CREDENTIAL_INVALID', true],
      ...['schema', 'session_id', 'origin', 'session_epoch', 'session_token', 'session_nonce', 'extra']
        .map(field => ['handoff-bad-' + field, { TELEPTY_COOPERATIVE_HANDOFF: '1' }, 'ALLOW_HANDOFF_CREDENTIAL_INVALID', true]),
      ['handoff-shape-valid', { TELEPTY_COOPERATIVE_HANDOFF: '1' }, 'ALLOW_CHECK_SUPERVISION_CLIENT_REQUIRED', true],
    ]) {
      let configFile, handoffFile;
      await using(suite, { prepare({ env, state }) {
        Object.assign(env, values);
        if (hasClient) env.TELEPTY_PRINCIPAL_CLIENT_FILE = configFile = path.join(state, 'client.json');
        if (label.startsWith('handoff-')) env.TELEPTY_HANDOFF_CREDENTIAL_FILE =
          handoffFile = path.join(state, 'handoff.json');
      } }, async daemon => {
        if (hasClient) {
          const client = key.client(daemon.state, daemon.port);
          if (label === 'unsafe-principal') delete client.key_id;
          write(daemon.state, path.basename(configFile), client);
        }
        if (handoffFile) {
          const epoch = daemon.registerSecret(randomBytes(16).toString('base64url'));
          const bearer = daemon.registerSecret(epoch + '.' + randomBytes(32).toString('base64url'));
          const nonce = daemon.registerSecret(randomBytes(18).toString('base64url'));
          const handoff = { schema: 'telepty.handoff-credential/v1', session_id: 'telepty-allow-check',
            origin: origin(daemon.port), session_epoch: epoch, session_token: bearer, session_nonce: nonce,
            credential_generation: 2 };
          const field = label.startsWith('handoff-bad-') ? label.slice('handoff-bad-'.length) : '';
          const deviations = { schema: 'invalid', session_id: 'different-session', origin: 'http://127.0.0.1:0',
            session_epoch: 'short', session_token: daemon.registerSecret(randomBytes(32).toString('base64url')),
            session_nonce: daemon.registerSecret(randomBytes(16).toString('base64url')), extra: true };
          if (field === 'generation') handoff.credential_generation = 1;
          else if (field) handoff[field] = deviations[field];
          // Keep token-prefix validation satisfied when probing the independent epoch-length rule.
          if (field === 'session_epoch') {
            handoff.session_token = daemon.registerSecret(handoff.session_epoch + '.' + randomBytes(32).toString('base64url'));
          }
          constructed(capture, 'admission/' + label + '/input', handoff, daemon);
          write(daemon.state, path.basename(handoffFile), handoff);
        }
        assert.equal(await cli(daemon, capture, 'admission/' + label, args, 1),
          line({ schema: 'telepty.allow-admission/v1', ok: false, code: expected }), 'allow-check disposition');
        http(capture, 'admission/' + label + '/sessions', await daemon.request('/api/sessions'), 200, []);
      });
    }
    const { measureHandoff } = await import('./strict-fixture.mjs');
    await measureHandoff(suite, capture, 'w5a/handoff-live');
  },

  async 'CT-W5A-006'({ suite, capture }) {
    const key = authority(suite);
    await using(suite, {}, async daemon => {
      const client = key.client(daemon.state, daemon.port);
      const file = write(daemon.state, 'client.json', client);
      const effect = { idempotency_key: 'fixture-key-0001',
        body: { exact_target: true, expected_epoch: 'fixture-epoch', prompt: 'fixture prompt' } };
      const request = write(daemon.state, 'effect.json', effect);
      const busRequest = write(daemon.state, 'bus.json', { ...effect, effect: 'routed_turn' });
      const flags = ['--config', file, '--session', target, '--epoch', 'fixture-epoch'];
      for (const [verb, suffix, usage, legacy] of [
        ['principal-bus-v1', ['--request', busRequest], 'PRINCIPAL_BUS_USAGE', 'PRINCIPAL_CHALLENGE_REFUSED'],
        ['principal-bus-receipt-v1', ['--effect', 'routed_turn', '--key', 'fixture-key-0001'], 'PRINCIPAL_BUS_USAGE', 'PRINCIPAL_CHALLENGE_REFUSED'],
        ['principal-input-v1', ['--request', request], 'PRINCIPAL_INPUT_USAGE', 'PRINCIPAL_CHALLENGE_REFUSED'],
        ['principal-input-receipt-v1', ['--key', 'fixture-key-0001'], 'PRINCIPAL_INPUT_USAGE', 'PRINCIPAL_CHALLENGE_REFUSED'],
        ['principal-readiness-v1', [], 'PRINCIPAL_READINESS_USAGE', 'PRINCIPAL_READINESS_REQUEST_FAILED'],
        ['principal-observe-v1', [], 'PRINCIPAL_OBSERVER_USAGE', 'PRINCIPAL_CHALLENGE_REFUSED'],
      ]) {
        const args = [verb, ...flags, ...suffix];
        constructed(capture, 'principal-cli/' + verb + '/argv', args, daemon);
        await refused(daemon, capture, 'principal-cli/' + verb + '/usage', args.slice(0, -1), usage);
        await refused(daemon, capture, 'principal-cli/' + verb + '/legacy', args, legacy);
      }
      const badClient = write(daemon.state, 'bad-client.json', { ...client, schema: 'wrong' });
      await refused(daemon, capture, 'principal-cli/invalid-config',
        ['principal-observe-v1', '--config', badClient, ...flags.slice(2)], 'PRINCIPAL_CLIENT_CONFIG_INVALID');
      await daemon.verify();
    });
    const { measureStrictEffects } = await import('./strict-fixture.mjs');
    await measureStrictEffects(suite, capture, 'w5a/principal-live', true);
  },

  async 'CT-W5A-007'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const secret = value => daemon.registerSecret(value);
      const publicKey = authority(suite).publicKeyPem;
      const registration = await register(daemon, target, { external_approval_policy: { public_key_spki: publicKey } });
      secret(registration.session_token);
      secret(registration.session_nonce);
      secret(registration.session_epoch);
      for (const [label, flags, payload, noEnter] of [
        ['literal', [], ['--no-enter', 'fixture'], false],
        ['option', ['--no-enter', '--json'], ['--json', 'fixture'], true],
      ]) {
        const args = ['approval-challenge', ...flags, target, '--', ...payload];
        constructed(capture, 'approval/' + label + '/argv', args);
        const before = Date.now();
        const result = await daemon.cli(args);
        const after = Date.now();
        assert.equal(result.rc, 0, 'approval challenge exit');
        assert.equal(result.signal, null, 'approval challenge signal');
        assert.equal(String(result.stderr), '', 'approval challenge stderr');
        const body = JSON.parse(String(result.stdout));
        const nonce = secret(body.nonce);
        const daemonChallenge = secret(body.daemon_challenge);
        secret(JSON.stringify(body));
        assert.match(nonce, /^[A-Za-z0-9_-]{32}$/, 'approval nonce');
        assert.match(daemonChallenge, /^[A-Za-z0-9_-]{43}$/, 'approval daemon challenge');
        assertStampInWindow('approval-' + label, body.expires_at,
          before, after, 60000, 'approval expiration');
        const expected = { version: 1, sid: target, epoch: registration.session_epoch, owner_generation: null,
          operation: 'inject', no_enter: noEnter, payload_sha256: sha256(payload.join(' ')),
          nonce, expires_at: body.expires_at, daemon_challenge: daemonChallenge };
        assert.equal(String(result.stdout), JSON.stringify(expected, null, 2) + '\n', 'approval document and output format');
        capture('w5a/approval/' + label, { ...result,
          stdout: JSON.stringify({ ...body, expires_at: '<bounded future instant>' }, null, 2) + '\n' });
      }
      await register(daemon, 'w5a-unguarded');
      await refused(daemon, capture, 'approval/no-policy', ['approval-challenge', 'w5a-unguarded', '--', 'fixture'],
        JSON.stringify({ success: false, code: 'APPROVAL_POLICY_REQUIRED' }));
      const missing = await daemon.request('/api/sessions/w5a-missing/approval-challenge', { method: 'POST',
        body: { operation: 'inject', no_enter: false, payload_sha256: sha256('fixture') } });
      http(capture, 'approval/missing-target-http', missing, 404,
        { code: 'SESSION_NOT_FOUND', error: 'Exact live session not found.' });
      await refused(daemon, capture, 'approval/missing-target', ['approval-challenge', 'w5a-missing', '--', 'fixture'],
        JSON.stringify({ success: false, code: 'APPROVAL_REQUEST_FAILED' }));
      await refused(daemon, capture, 'approval/unsupported-option', ['approval-challenge', target, '--unknown', 'fixture'],
        JSON.stringify({ success: false, code: 'UNSUPPORTED_APPROVAL_OPTION' }));
      await daemon.verify();
    });
  },

  async 'CT-W5A-008'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const file = write(daemon.state, 'invalid-broker-config.json', {});
      const request = write(daemon.state, 'broker-request.json', {});
      for (const [verb, parameters, usage] of brokerRouting) {
        const args = parameters.includes('--request') ? [...parameters, request] : parameters;
        await refused(daemon, capture, 'broker-cli/' + verb + '/usage', [verb],
          'telepty ' + verb + ' --config <file> ' + usage);
        await refused(daemon, capture, 'broker-cli/' + verb + '/invalid-config', [verb, '--config', file, ...args], brokerFailure);
      }
      for (const [verb, args, usage, error] of brokerPoint) {
        await refused(daemon, capture, 'broker-cli/' + verb + '/usage', [verb],
          (verb === 'broker-discover-v1' ? 'Usage: ' : '') + 'telepty ' + verb + ' --config <file> ' + usage);
        await refused(daemon, capture, 'broker-cli/' + verb + '/invalid-config', [verb, '--config', file, ...args], error);
      }
      await daemon.verify();
    });
  },

  async 'CT-W5A-009'({ suite, capture }) {
    const key = authority(suite, 'fixture-node', 'fixture-node-key');
    const hubKey = authority(suite, 'fixture-hub', 'fixture-hub-key');
    await using(suite, { cliFileToken: true }, async daemon => {
      const node = key.identity.principal_id;
      const local = origin(daemon.port);
      const nodeKey = write(daemon.state, 'broker.pem', key.privateKeyPem);
      const hub = { ...hubKey.identity, schema: 'telepty.broker-hub/v1', audience: machine,
        private_key_path: write(daemon.state, 'hub.pem', hubKey.privateKeyPem),
        trust: trustDocument(suite, [key.trustEntry([{ action: 'broker.stream', targets: [node] },
          { action: 'broker.advertise', targets: [node] }, { action: 'broker.discover', targets: [node] }])]),
        nodes: { [node]: { audience: 'node-audience' } },
        limits: { [node]: { max_payload_bytes: 128, max_requests: 1, window_ms: 1000, timeout_ms: 100, max_pending: 1 } },
        stream_ms: 60000, listen: { host: '127.0.0.1', port: 0 } };
      const broker = await startBroker(daemon, capture, 'broker-config/hub-accepted', hub);
      for (const [label, config] of [
        ['invalid-key', { ...hub, private_key_path: write(daemon.state, 'invalid.pem', 'invalid fixture key') }],
      ['wrong-schema', { ...hub, schema: wrongHubSchema }],
        ['same-signing-key', { ...hub, private_key_path: nodeKey }],
        ['bad-limit', { ...hub, limits: { [node]: { ...hub.limits[node], max_requests: 0 } } }],
      ]) {
        await brokerConfigRefusal(daemon, capture, 'broker-v1', label, config);
      }
      const relay = { ...key.identity, private_key_path: nodeKey, schema: 'telepty.broker-node/v1', audience: 'node-audience',
        hub_url: origin(broker.port), hub_audience: machine, hub_principal_id: hubKey.identity.principal_id,
        hub_trust: trustDocument(suite, [hubKey.trustEntry([{ action: 'broker.envelope', targets: [node + '/' + target] }])]),
        local_daemon_url: local, local_timeout_ms: 100,
        reconnect: { max_attempts: 1, initial_backoff_ms: 10, max_backoff_ms: 10 },
        discovery: { sessions: [], interval_ms: 5000, ttl_ms: 5000 } };
      const relayFile = write(daemon.state, 'relay-accepted.json', relay);
      constructed(capture, 'broker-config/relay-accepted/input', relay, daemon, broker.port);
      assertBrokerListener(broker.run, broker.port);
      const relayRun = await daemon.cliStart(['relay-node-v1', '--config', relayFile]);
      const connected = 'Broker v1 node connected (foreign session identity unverified)\n';
      await until(() => {
        assert.equal(relayRun.child.exitCode, null, 'accepted relay must stay connected');
        assert.equal(relayRun.child.signalCode, null, 'accepted relay must stay unsignalled');
        return String(relayRun.stdout) === connected;
      }, 'accepted relay connection');
      assert.equal(String(relayRun.stderr), '', 'accepted relay stderr');
      capture('w5a/broker-config/relay-accepted', { stdout: relayRun.stdout, stderr: relayRun.stderr, rc: null, running: true });
      await stopBrokerProcess(relayRun);
      const sourceFile = write(daemon.state, 'relay-discovery-source.json', { ...key.identity,
        schema: 'telepty.broker-source/v1', private_key_path: nodeKey, hub_url: origin(broker.port), hub_audience: machine });
      const disconnected = { node, status: 'unavailable', reason: 'node_disconnected', sessions: null,
        foreign_session_identity_verified: false };
      const discovery = await until(async () => {
        assertBrokerListener(broker.run, broker.port);
        const result = await daemon.cli(['broker-discover-v1', '--config', sourceFile, node]);
        return JSON.parse(String(result.stdout)).reason === 'node_disconnected' && result;
      }, 'accepted relay stream to close at the hub');
      assert.equal(discovery.rc, 1, 'disconnected relay discovery exit');
      assert.equal(discovery.signal, null, 'disconnected relay discovery signal');
      assert.equal(String(discovery.stderr), '', 'disconnected relay discovery stderr');
      assert.equal(String(discovery.stdout), line(disconnected), 'disconnected relay discovery body');
      capture('w5a/broker-config/relay-disconnected', discovery);
      for (const [label, config] of [
        ['invalid-local-timeout', { ...relay, local_timeout_ms: 99 }],
        ['invalid-local-principal', { ...relay, local_principal: {} }],
        ['invalid-reconnect', { ...relay, reconnect: { ...relay.reconnect, max_attempts: 0 } }],
        ['invalid-discovery', { ...relay, discovery: { ...relay.discovery, ttl_ms: 4999 } }],
      ]) {
        assertBrokerListener(broker.run, broker.port);
        await daemon.verify();
        await brokerConfigRefusal(daemon, capture, 'relay-node-v1', label, config, broker.port);
      }
      for (const verb of ['broker-v1', 'relay-node-v1']) {
        await refused(daemon, capture, 'broker-config/' + verb + '/usage', [verb, '--config'],
          'Usage: telepty ' + verb + ' --config <explicit local config file>');
      }
      await stopBrokerProcess(broker.run);
      await daemon.verify();
    });
    const { measureBroker } = await import('./strict-fixture.mjs');
    await measureBroker(suite, capture, 'w5a/broker-reconnect', 'reconnect');
    await measureBroker(suite, capture, 'w5a/broker-drop', 'dropped-stream');
  },

  async 'CT-W5A-010'({ suite, capture }) {
    for (const [label, value] of [['default', undefined], ['not-one', 'true'], ['enabled', '1']]) {
      await credentialChannel(suite, capture, label, value);
    }
  },
  async 'CT-W5A-011'({ suite, capture }) {
    for (const [label, profile, version] of [
      ['unset', undefined], ['unknown', 'unknown'],
      ['claude', 'claude-2.1.220-captured-color-v1', '2.1.220'],
      ['codex', 'codex-0.144.1-captured-update-v1', '0.144.1'],
    ]) {
      await using(suite, { prepare({ env }) {
        // Match the piped bridge's spawn size when its initial resize reads the terminal fallback.
        env.COLUMNS = '80';
        env.LINES = '30';
        if (profile) env.TELEPTY_INTERACTION_PROFILE = profile;
      } }, async daemon => {
        const child = interactionWitness;
        constructed(capture, 'interaction/' + label + '/input', { profile, cols: 80, rows: 30, output: 'update available' });
        const bridge = await wrap(daemon, target, 'allow', ['--', process.execPath, '-e', child]);
        await until(() => String(bridge.stdout).includes('update available'), 'constructed PTY frame emitted');
        const route = '/api/sessions/' + target + '/interaction';
        const read = async () => {
          const response = await daemon.request(route);
          assert.equal(response.status, 200, 'interaction inspection status');
          return response;
        };
        const response = version
          ? await until(async () => {
            const current = await read();
            return current.json().available === true && current;
          }, 'selected interaction provider measures the constructed frame')
          : await read();
        const { identity, ...observation } = response.json();
        assert.equal(identity.sid, target, 'interaction owner session');
        const { available, mode, reason, provider, provider_version, provenance, native_behavior_verified,
          supported_operations, option_ids, routine, live_adapter, protocol_version, task_binding_available, retained_pending } = observation;
        const stable = { available, mode, reason, provider, provider_version, provenance, native_behavior_verified,
          supported_operations, option_ids, routine, live_adapter, protocol_version, task_binding_available, retained_pending };
        assert.deepEqual(JSON.parse(line(stable)), version
          ? { available: true, mode: 'permission_trust', reason: 'authority_required', provider: profile,
            provider_version: version, provenance: 'measured-provider', native_behavior_verified: false,
            supported_operations: [], option_ids: [], routine: false, live_adapter: true, protocol_version: 1,
            task_binding_available: false, retained_pending: [] }
          : { available: false, mode: 'unknown', reason: 'observation_unavailable',
            supported_operations: [], live_adapter: false, protocol_version: 1, task_binding_available: false, retained_pending: [] },
        'captured-selector policy and supported operations');
        capture('w5a/interaction/' + label, { status: response.status, bytes: Buffer.from(line({ sid: identity.sid, ...stable })) });
        await daemon.verify();
      });
    }
  },

  async 'CT-W5A-012'({ suite, capture }) {
    const source = authority(suite, 'fixture-node', 'fixture-node-key');
    const hub = authority(suite, 'fixture-hub', 'fixture-hub-key');
    const node = source.identity.principal_id;
    const audience = 'w5a-broker';
    const receipt = 'a'.repeat(64);
    const idempotencyKey = 'fixture-key-0001';
    const epoch = 'fixture-epoch';
    for (const unsafeRotation of [false, true]) await using(suite, {}, async daemon => {
      const logs = path.join(daemon.state, 'logs');
      fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
      const audit = write(logs, 'broker.jsonl', 'fixture rotation marker\n');
      const rotationSize = 50 * 1024 * 1024;
      fs.truncateSync(audit, rotationSize);
      const sentinel = 'untouched unsafe-rotation target\n';
      const protectedFile = unsafeRotation ? write(logs, 'rotation-sentinel', sentinel) : null;
      const originalDigest = unsafeRotation ? sha256(fs.readFileSync(audit)) : null;
      if (unsafeRotation) fs.symlinkSync('rotation-sentinel', audit + '.1');
      const grants = [
        ...['broker.broadcast', 'broker.receipt', 'broker.reply_context', 'broker.discover']
          .map(action => ({ action, targets: [node] })),
        ...['broker.inject', 'broker.reply'].map(action => ({ action, targets: [node + '/' + target] })),
      ];
      const prefix = unsafeRotation ? 'broker-live/unsafe-rotation' : 'broker-live';
      const { run, port } = await startBroker(daemon, capture, prefix + '/listening', {
        ...hub.identity, schema: 'telepty.broker-hub/v1', audience,
        private_key_path: write(daemon.state, 'hub-key.pem', hub.privateKeyPem),
        trust: trustDocument(suite, [source.trustEntry(grants)], audience),
        nodes: { [node]: { audience: 'w5a-node' } },
        limits: { [node]: { max_payload_bytes: 128, max_requests: 10, window_ms: 10000, timeout_ms: 500, max_pending: 8 } },
        stream_ms: 60000, listen: { host: '127.0.0.1', port: 0 } });

      const client = write(daemon.state, 'broker-source.json', { ...source.identity,
        schema: 'telepty.broker-source/v1', hub_url: origin(port), hub_audience: audience,
        private_key_path: write(daemon.state, 'source-key.pem', source.privateKeyPem) });
      const broadcast = write(daemon.state, 'broadcast.json', {});
      const reply = write(daemon.state, 'reply.json', { target_node: node, return_session: target, expected_epoch: epoch,
        idempotency_key: idempotencyKey, prompt: 'fixture reply', no_enter: true });
      const payload = 'fixture broker payload';
      const offline = { receipt_id: sha256('broker:' + node + ':' + idempotencyKey), source_node: node, target_node: node,
        session: target, expected_epoch: epoch, state: 'failed', code: 'BROKER_NODE_OFFLINE', remote_inject_id: null,
        remote_queued: false, foreign_session_identity_verified: false };
      const missing = { success: false, code: 'BROKER_RECEIPT_NOT_FOUND' };
      const noContext = { success: false, code: 'BROKER_REPLY_CONTEXT_NOT_FOUND' };
      const requests = [
        ['discovery', 'broker-discover-v1', [node],
          { node, status: 'unavailable', reason: 'node_disconnected', sessions: null, foreign_session_identity_verified: false }],
        ['broadcast', 'broker-broadcast-v1', ['--request', broadcast], { success: false, code: 'BROKER_BROADCAST_INVALID' }],
        ['broadcast-receipt', 'broker-broadcast-receipt-v1', [idempotencyKey], missing],
        ['reply-context', 'broker-reply-context-v1', [receipt], noContext],
        ['reply', 'broker-reply-v1', [receipt, '--request', reply], noContext],
        ['missing-receipt', 'broker-receipt-v1', [idempotencyKey], missing],
        ['offline-inject', 'broker-inject-v1', [node, target, epoch, idempotencyKey, payload], offline],
        ['failed-receipt', 'broker-receipt-v1', [idempotencyKey], offline],
      ];
      for (const [label, verb, args, response] of unsafeRotation ? requests.slice(0, 1) : requests) {
        assertBrokerListener(run, port);
        const argv = [verb, '--config', client, ...args];
        constructed(capture, prefix + '/' + label + '/input', argv, daemon, port);
        assert.equal(await cli(daemon, capture, prefix + '/' + label, argv, 1), line(response), 'broker JSON on ' + label);
      }

      await stopBrokerProcess(run);
      if (unsafeRotation) {
        assert.equal(fs.lstatSync(audit).size, rotationSize, 'unsafe rotation leaves active file size intact');
        assert.equal(sha256(fs.readFileSync(audit)), originalDigest, 'unsafe rotation leaves all active bytes intact');
        assert(fs.lstatSync(audit + '.1').isSymbolicLink(), 'unsafe rotation leaf not replaced');
        assert.equal(fs.readlinkSync(audit + '.1'), 'rotation-sentinel', 'unsafe rotation link unchanged');
        assert.equal(fs.readFileSync(protectedFile, 'utf8'), sentinel, 'unsafe rotation target untouched');
        assert.equal(fs.existsSync(audit + '.2'), false, 'no second rotation created');
        await daemon.verify();
        return;
      }
      const stat = fs.lstatSync(audit);
      assert(stat.isFile(), 'broker audit is regular');
      assert.equal(stat.nlink, 1, 'broker audit single link');
      assert.equal(stat.mode & 0o777, 0o600, 'broker audit private mode');
      const rotated = fs.lstatSync(audit + '.1');
      assert(rotated.isFile(), 'broker rotation is regular');
      assert.equal(rotated.size, rotationSize, 'broker rotates at the configured default bound');
      const fd = fs.openSync(audit + '.1', 'r');
      try {
        const marker = Buffer.alloc(Buffer.byteLength('fixture rotation marker\n'));
        assert.equal(fs.readSync(fd, marker, 0, marker.length, 0), marker.length, 'rotated marker length');
        assert.equal(String(marker), 'fixture rotation marker\n', 'broker rotation preserves old bytes');
      } finally { fs.closeSync(fd); }
      const content = fs.readFileSync(audit, 'utf8');
      assert(!content.includes(payload), 'broker audit excludes prompt bytes');
      const records = content.trim().split('\n').map(row => JSON.parse(row));
      const admitted = records.filter(row => row.broker_event === 'admitted').map(row => ({
        node: row.authenticated_node_id, key: row.authenticated_node_key_id, to: row.to, target: row.broker_target_node,
        state: row.broker_state, receipt: row.broker_receipt_id, bytes: row.payload_bytes, digest: row.payload_sha256,
      }));
      assert.deepEqual(admitted, [{ node, key: source.identity.key_id, to: target, target: node, state: 'pending',
        receipt: offline.receipt_id, bytes: Buffer.byteLength(payload), digest: sha256(payload) }], 'broker audit admission');
      const outcomes = records.filter(row => row.broker_event === 'receipt_outcome')
        .map(row => ({ receipt: row.broker_receipt_id, state: row.broker_state }));
      assert.deepEqual(outcomes, [{ receipt: offline.receipt_id, state: 'failed' }], 'broker audit outcome');
      capture('w5a/broker-live/audit', { stdout: line({ admitted, outcomes }), stderr: '', rc: null });
      await daemon.verify();
    });
    const { measureBroker } = await import('./strict-fixture.mjs');
    await measureBroker(suite, capture, 'w5a/broker-routing', 'routing');
  },
  async 'CT-W5A-013'({ suite, capture }) {
    const signer = authority(suite);
    await using(suite, {}, async daemon => {
      const row = await register(daemon, target, { external_approval_policy: { public_key_spki: signer.publicKeyPem } });
      for (const field of ['session_token', 'session_nonce', 'session_epoch']) daemon.registerSecret(row[field]);
      const payload = ['--no-enter', 'fixture'];
      const request = { operation: 'inject', no_enter: true, payload_sha256: sha256(payload.join(' ')) };
      const challengeRoute = '/api/sessions/' + target + '/approval-challenge';
      const response = await daemon.request(challengeRoute, { method: 'POST', body: request });
      assert.equal(response.status, 200, 'approval challenge issuance');
      const { approval: document } = response.json();
      daemon.registerSecret(document.nonce);
      daemon.registerSecret(document.daemon_challenge);
      daemon.registerSecret(JSON.stringify(document));
      assert.equal(document.epoch, row.session_epoch, 'approval issued for registered epoch');
      assert.equal(document.owner_generation, null, 'approval target has no owner');
      const signature = daemon.registerSecret(sign(null, Buffer.from(JSON.stringify(document)), signer.privateKey).toString('base64url'));
      const valid = { document, signature };
      const file = write(daemon.state, 'approval.json', valid);
      const command = ['inject', '--approval-file', file, '--no-enter', '--json', target, '--', ...payload];
      constructed(capture, 'approval-file/argv', command, daemon);
      const check = (label, code) => refused(daemon, capture, 'approval-file/' + label, command,
        JSON.stringify({ success: false, code }));
      await check('valid-proof-disconnected-owner', 'DISCONNECTED');
      const deviations = {
        version: 2, sid: 'different-session', epoch: '', owner_generation: false, operation: 'submit',
        no_enter: false, payload_sha256: sha256('other text'),
        nonce: 'short', expires_at: Date.now() + 120000, daemon_challenge: 'short', extra: true,
      };
      for (const [field, value] of Object.entries(deviations)) {
        write(daemon.state, 'approval.json', { ...valid, document: { ...document, [field]: value } });
        await check('invalid-' + field, 'INVALID_APPROVAL_DOCUMENT');
      }
      write(daemon.state, 'approval.json', { ...valid, document: { ...document, expires_at: Date.now() - 1000 } });
      await check('expired', 'APPROVAL_EXPIRED');
      write(daemon.state, 'approval.json', { document, signature: 'wrong-shape' });
      await check('signature-shape', 'INVALID_APPROVAL_FILE');
      write(daemon.state, 'approval.json', { document });
      await check('missing-signature', 'INVALID_APPROVAL_FILE');
      write(daemon.state, 'approval.json', '{ invalid JSON');
      await check('malformed-json', 'UNSAFE_APPROVAL_FILE');
      write(daemon.state, 'approval.json', valid);
      fs.chmodSync(file, 0o644);
      await check('public-mode', 'UNSAFE_APPROVAL_FILE');

      const { scriptedOwner } = await import('./owner.mjs');
      const owner = await scriptedOwner(daemon, target, row, capture, 'w5a/approval-file/live');
      assert.equal(owner.binding.input_generation, 1);
      owner.send({ type: 'ready' });
      await until(async () => {
        const detail = await daemon.request('/api/sessions/' + target);
        return detail.status === 200 && detail.json().ready === true;
      }, 'approved owner to clear its bootstrap gate');
      const live = await daemon.request(challengeRoute, { method: 'POST', body: request });
      assert.equal(live.status, 200);
      const approval = live.json().approval;
      daemon.registerSecret(approval.nonce);
      daemon.registerSecret(approval.daemon_challenge);
      assert.equal(approval.epoch, row.session_epoch);
      assert.equal(approval.owner_generation, owner.binding.owner_generation);
      capture('w5a/approval-file/live-challenge', live);
      const signedBytes = Buffer.from(JSON.stringify(approval));
      const otherSigner = authority(suite);
      const bad = daemon.registerSecret(sign(null, signedBytes, otherSigner.privateKey).toString('base64url'));
      const good = daemon.registerSecret(sign(null, signedBytes, signer.privateKey).toString('base64url'));
      fs.chmodSync(file, 0o600);
      write(daemon.state, 'approval.json', { document: approval, signature: bad });
      await check('wrong-signer', 'APPROVAL_DENIED');
      write(daemon.state, 'approval.json', { document: approval, signature: good });
      assert.equal(await cli(daemon, capture, 'approval-file/approved', command), line({ success: true,
        strategy: 'external_approved_owner_write', submit: 'skipped' }));
      const frame = await owner.receive('inject');
      assert.equal(frame.data, payload.join(' '));
      assert.equal(frame.part, 'body');
      await check('spent-proof', 'APPROVAL_DENIED');
      assert.deepEqual(owner.frames.filter(item => item.type === 'inject'), [frame]);
      await daemon.verify();
    });
  },

  async 'CT-W5A-014'({ suite, capture }) {
    await strictFixture(suite, capture, [], async (daemon, key, observedChallenge) => {
      const route = '/api/meta';
      const request = assertion => daemon.request(route, { auth: false, headers: { 'x-telepty-principal': assertion } });
      const first = proof(suite, key, observedChallenge, route, 'daemon.inspect');
      const accepted = http(capture, 'replay-capacity/second-slot', await request(first), 200, undefined,
        body => ({ version: body.version, machine_id: body.machine_id }));
      assert.equal(accepted.instance_id, daemon.identity.instance_id, 'signed meta answered by the verified daemon');
      http(capture, 'replay-capacity/duplicate', await request(first), 409,
        { error: 'Principal request refused', code: 'PRINCIPAL_REPLAY' });
      const next = proof(suite, key, observedChallenge, route, 'daemon.inspect');
      http(capture, 'replay-capacity/full', await request(next), 503,
        { error: 'Principal request refused', code: 'PRINCIPAL_REPLAY_CAPACITY' });
      http(capture, 'replay-capacity/health', await daemon.request('/api/health', { auth: false }), 200,
        { status: 'ok', version: '0.11.4' });
    }, 2);
  },

  async 'CT-W5A-015'({ suite, capture }) {
    for (const tempVariable of ['TMP', 'TEMP']) {
      await credentialChannel(suite, capture, tempVariable.toLowerCase(), '1', tempVariable);
    }
  },
};
