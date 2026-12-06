import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export const wrongHubSchema = 'compat.fixture-unknown-hub-schema';
export const interactionWitness = "process.stdout.write('update available'); process.stdin.resume();";
export function credentialWitness(tempVariable) {
  const absence = tempVariable === 'TEMP' ? '!process.env.TMPDIR && !process.env.TMP'
    : tempVariable === 'TMP' ? '!process.env.TMPDIR' : 'true';
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const os = require('node:os');",
    'const file = process.env.TELEPTY_SESSION_CREDENTIAL_PATH;',
    'const instance = process.env.TELEPTY_SESSION_CREDENTIAL_INSTANCE;',
    "if (!file && !instance) console.log('W5A-CREDENTIAL {\"enabled\":false}');",
    'else {',
    "  const record = JSON.parse(fs.readFileSync(file, 'utf8'));",
    "  console.log('W5A-CREDENTIAL ' + JSON.stringify({",
    '    enabled: true, instanceMatches: instance === record.wrapper_instance,',
    "    pathMatches: file === path.join(os.tmpdir(), 'telepty-credential-' + instance, 'credential.json'),",
    '    ambientMatches: process.env.TELEPTY_SESSION_TOKEN === record.session_token,',
    '    pidMatches: process.ppid === record.wrapper_pid,',
    '    higherTempVariablesAbsent: ' + absence,
    '  }));',
    '}',
    'setInterval(() => {}, 1000);',
  ].join('\n');
}

const principalSuffixes = {
  'principal-bus-v1': ['--request', null],
  'principal-input-v1': ['--request', null],
  'principal-bus-receipt-v1': ['--effect', 'routed_turn', '--key', null],
  'principal-input-receipt-v1': ['--key', null],
  'principal-readiness-v1': [],
  'principal-observe-v1': [],
};
const brokerSuffixes = {
  'broker-broadcast-v1': ['--request', null],
  'broker-reply-v1': [null, '--request', null],
  'broker-broadcast-receipt-v1': [null],
  'broker-reply-context-v1': [null],
  'broker-discover-v1': [null],
  'broker-inject-v1': [null, null, null, null, null],
  'broker-receipt-v1': [null],
};
export const strictCliCommands = ['client-profile', 'approval-challenge', 'broker-v1', 'relay-node-v1',
  ...Object.keys(principalSuffixes), ...Object.keys(brokerSuffixes)];
const bare = value => typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(value);
const exact = (args, shape) => args.length === shape.length &&
  shape.every((word, i) => word === null ? typeof args[i] === 'string' && args[i].length > 0 : args[i] === word);

export function checkedStateFile(state, file, { output = false } = {}) {
  assert(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file &&
    file.startsWith(state + path.sep), 'Expected an absolute fixture state file');
  assert.equal(fs.realpathSync(path.dirname(file)), path.dirname(file), 'Fixture file parent was redirected');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (output && !stat) return file;
  assert(stat?.isFile() && stat.nlink === 1 && fs.realpathSync(file) === file, 'Fixture file was redirected');
  return file;
}

// Mirrors the tag dispatcher (src/cli/external-approval.js:12–21).
export function requestsApprovalFile(args) {
  let positionals = 0;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === '--') return false;
    if (word === '--approval-file') return true;
    if (['--from', '--reply-to', '--submit-retry', '--ref'].includes(word)) i++;
    else if (!word.startsWith('-') && ++positionals > 1) return false;
  }
  return false;
}

// src/cli/external-approval.js:23–46,106–120. The tag validates proof bytes.
export function admitApproval(command, args, state) {
  if (command === 'approval-challenge' && exact(args, [null, '--unknown', 'fixture'])) {
    assert(bare(args[0]), 'Approval refusal requires a bare session ID');
    return;
  }
  let target, file;
  let literal = false;
  let payload = false;
  for (let i = 0; i < args.length && !payload; i++) {
    const word = args[i];
    if (!literal && word === '--') { literal = true; continue; }
    if (!literal && ['--no-enter', '--json'].includes(word)) continue;
    if (!literal && word === '--approval-file') {
      assert(command === 'inject' && file === undefined && args[i + 1] && !args[i + 1].startsWith('--'));
      file = args[++i];
      continue;
    }
    assert(literal || !word.startsWith('-'), 'Unsupported fixture approval option');
    if (target === undefined) target = word;
    else payload = true;
  }
  assert(bare(target) && payload, 'Approval requires a bare session ID and payload');
  if (command === 'inject') checkedStateFile(state, file);
}

export function admitStrictCli([command, ...args], { state, localOrigin, env, checkBroker, tempVariable, registerFields }) {
  const file = (value, options) => checkedStateFile(state, value, options);
  const read = value => {
    const config = JSON.parse(fs.readFileSync(file(value), 'utf8'));
    assert(config && typeof config === 'object' && !Array.isArray(config));
    registerFields(config);
    return config;
  };
  const checkPrincipal = config => {
    assert.equal(config.daemon_url, localOrigin, 'Principal client must target its fixture daemon');
    file(config.private_key_path);
  };

  if (command === 'client-profile') {
    // src/cli/client-profile.js:48–94 and src/principal/supervision-config.js:50–64.
    if (exact(args, ['mint', '--profile', null, '--generation', null, '--token-file', null])) {
      assert(bare(args[2]) && /^\d+$/.test(args[4]));
      file(args[6], { output: true });
    } else {
      assert(exact(args, ['check']) || exact(args, ['check', '--file', null]));
      if (args[2]) file(args[2]);
      if (env.TELEPTY_CLIENT_PROFILES_FILE) file(env.TELEPTY_CLIENT_PROFILES_FILE);
      const config = path.join(state, 'config.json');
      if (fs.lstatSync(config, { throwIfNoEntry: false })) {
        const profiles = read(config).clientProfilesFile;
        if (profiles !== undefined) file(profiles);
      }
    }
  }

  if (command === 'allow-check' || command === 'allow-create-v1' || command === 'allow') {
    // src/cli/allow-admission.js:36–76. The handoff origin is compared as data.
    for (const name of ['TELEPTY_PRINCIPAL_CLIENT_FILE', 'TELEPTY_SUPERVISION_CLIENT_FILE']) {
      if (env[name]) checkPrincipal(read(env[name]));
    }
    if (env.TELEPTY_HANDOFF_CREDENTIAL_FILE) file(env.TELEPTY_HANDOFF_CREDENTIAL_FILE);
    if (command === 'allow-check') {
      assert(exact(args, ['--input-policy', 'user-supervised']) || exact(args, ['--help']));
    } else if (args[args.indexOf('--id') + 1] === 'w5a-target') {
      const prefix = ['--id', 'w5a-target'];
      assert(command === 'allow-create-v1'
        ? exact(args, [...prefix, '--input-policy', 'user-supervised', '--', '/bin/cat'])
        : [interactionWitness, credentialWitness(tempVariable)].some(script =>
          exact(args, [...prefix, '--', process.execPath, '-e', script])), 'Unexpected W5 wrapper executable');
    }
  }

  if (command === 'approval-challenge') admitApproval(command, args, state);
  if (Object.hasOwn(principalSuffixes, command)) {
    const shape = ['--config', null, '--session', null, '--epoch', null, ...principalSuffixes[command]];
    const complete = exact(args, shape);
    assert(complete || exact(args, shape.slice(0, -1)));
    assert(bare(args[3]) && (!args[5] || bare(args[5])));
    checkPrincipal(read(args[1]));
    if (complete && args[6] === '--request') read(args[7]);
    if (complete && args.includes('--key')) assert(bare(args.at(-1)));
  }

  if (command === 'broker-v1' || command === 'relay-node-v1') {
    if (exact(args, ['--config'])) return;
    assert(exact(args, ['--config', null]));
    const config = read(args[1]);
    const key = fs.statSync(file(config.private_key_path));
    assert((key.mode & 0o077) === 0 && key.size <= 16384, 'Expected a private fixture broker key');
    assert(!Object.hasOwn(config.listen ?? {}, 'tls'), 'Fixture broker forbids listener TLS');
    if (command === 'broker-v1') {
      assert.deepEqual(config.listen, { host: '127.0.0.1', port: 0 });
      if (config.schema !== 'telepty.broker-hub/v1') admitWrongHubSchema(config);
    } else {
      assert.equal(config.schema, 'telepty.broker-node/v1');
      assert(!Object.hasOwn(config, 'listen'));
      assert.equal(config.local_daemon_url, localOrigin);
      checkBroker(config.hub_url);
      assert.equal(config.principal_id, 'fixture-node');
      assert.deepEqual(config.discovery.sessions, []);
      if (config.local_principal !== undefined) assert.deepEqual(config.local_principal, {});
    }
  }

  if (Object.hasOwn(brokerSuffixes, command) && args.length) {
    assert(exact(args, ['--config', null, ...brokerSuffixes[command]]));
    const config = read(args[1]);
    const tail = args.slice(2);
    if (tail.includes('--request')) {
      const request = read(tail.at(-1));
      if (command === 'broker-broadcast-v1') assert.deepEqual(request, {});
      else if (Object.keys(request).length !== 0) {
        assert.equal(request.target_node, 'fixture-node');
        assert.equal(request.return_session, 'w5a-target');
        assert.deepEqual(Object.keys(request).sort(),
          ['expected_epoch', 'idempotency_key', 'no_enter', 'prompt', 'return_session', 'target_node']);
      }
    }
    if (command !== 'broker-broadcast-v1') assert(bare(tail[0]));
    if (command === 'broker-discover-v1' || command === 'broker-inject-v1') assert.equal(tail[0], 'fixture-node');
    if (command === 'broker-inject-v1') {
      assert.equal(tail[1], 'w5a-target');
      assert(bare(tail[2]) && bare(tail[3]));
    }
    // The checked empty configuration refuses at the missing private_key_path.
    if (Object.keys(config).length === 0) return;
    assert.equal(config.schema, 'telepty.broker-source/v1');
    file(config.private_key_path);
    checkBroker(config.hub_url);
  }
}

function admitWrongHubSchema(config) {
  // cli.js:5788–5798 selects hub mode by command word. hub.js:19–24 rejects
  // this schema before server creation (150) and listen (154–156).
  assert.equal(config.schema, wrongHubSchema, 'Unreviewed broker hub schema');
}
