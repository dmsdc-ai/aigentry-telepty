import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { until, version } from './isolation.mjs';
import { nativeInstallCase, nativeOwnedHookCase } from './cases-ins-native.mjs';

const older = '0.11.3';
const newer = '0.11.5';
const post = '[telepty postinstall] ';
const hint = post + 'No OS service manages the telepty daemon according to service detection. A standalone daemon will not start after reboot/login by itself. To enable: telepty service install (boot without login also needs: loginctl enable-linger $USER)';
const missing = post + 'No running daemon detected in the state file — nothing to restart.';
const preflight = post + 'Supervision preflight refused (PRINCIPAL_TRUST_UNAVAILABLE); no daemon stop or restart was requested. Fix the supervisionTrustFile setting, then run: telepty daemon restart';
const absentCreate = reason => 'allow-create-v1 requires a running local daemon advertising wrapped-sessions and register-create-only (' + reason + '). It was not started, restarted or repaired; no registration or application was started.\n';

function evidence(capture, label, value, kind) {
  capture(label, { transport: 'json', bytes: Buffer.from(JSON.stringify(value)) }, kind);
}

function check(capture, label, result, { rc = 0, stdout, stderr } = {}) {
  capture(label, result);
  assert.equal(result.rc, rc, label + ' exit');
  assert.equal(result.signal, null);
  if (stdout !== undefined) assert.equal(String(result.stdout), stdout);
  if (stderr !== undefined) assert.equal(String(result.stderr), stderr);
  return result;
}

const lines = (...values) => values.join('\n') + '\n';

async function install(capture, work, label = 'install') {
  check(capture, label, await work.install('archive', { TELEPTY_SKIP_POSTINSTALL: '1' }));
}

function recordIdentity(capture, label, daemon, kind) {
  capture(label, daemon.result, kind);
  evidence(capture, label + '-start', { start_tick: daemon.tick }, kind);
}

async function unchanged(work, previous) {
  const now = await work.identify(previous.meta.version);
  assert.deepEqual([now.pid, now.tick, now.instance], [previous.pid, previous.tick, previous.instance]);
}

async function stopped(work, previous) {
  await until(() => work.noListener() && !work.alive(previous), 'case-owned daemon to exit');
}

async function replaced(work, previous) {
  const now = await work.identify();
  assert.notEqual(now.pid, previous.pid);
  assert.notEqual(now.instance, previous.instance);
  assert(BigInt(now.tick) >= BigInt(previous.tick));
  assert.equal(work.alive(previous), false);
  return now;
}

async function teardown(capture, work, label, daemon) {
  check(capture, label, await work.cli('daemon', 'stop'), {
    stdout: lines(`\x1b[32m✅ Stopped telepty daemon (pid ${daemon.pid}).\x1b[0m`), stderr: '',
  });
  await stopped(work, daemon);
}

async function hookReplacement(suite, capture, reportedVersion, downgrade, refuse, suffix = '') {
  const work = suite.fixture('hook' + suffix, 3849);
  await install(capture, work, 'setup' + suffix);
  const old = await work.constructed(reportedVersion);
  recordIdentity(capture, 'before' + suffix, old, 'constructed');
  evidence(capture, 'state' + suffix, work.state(), 'constructed');
  const changes = {
    ...(downgrade && { TELEPTY_ALLOW_DAEMON_DOWNGRADE: '1' }),
    ...(refuse && { TELEPTY_SUPERVISION_TRUST_FILE: path.join(work.home, 'missing-trust.json') }),
  };
  const run = await work.hook('postinstall', changes);
  if (refuse) {
    check(capture, 'hook' + suffix, run, { stdout: '', stderr: lines(preflight) });
    await unchanged(work, old);
    await teardown(capture, work, 'stop' + suffix, old);
    return;
  }
  check(capture, 'hook' + suffix, run, { stderr: '' });
  const now = await replaced(work, old);
  assert.equal(String(run.stdout), lines(post + 'spawned fresh daemon process; checking its version.',
    post + `Confirmed ${version} daemon (pid ${now.pid}).`, hint));
  recordIdentity(capture, 'replacement' + suffix, now);
  await teardown(capture, work, 'stop' + suffix, now);
}

async function reinstall(suite, capture, kind) {
  const work = suite.fixture('scenario');
  const first = check(capture, 'first-install', await work.installer(kind));
  const old = await work.identify();
  recordIdentity(capture, 'first-meta', old);
  const peer = suite.fixture('second-daemon', 3849);
  await install(capture, peer, 'second-daemon-package');
  const other = await peer.foreground();
  recordIdentity(capture, 'second-daemon-meta', other);
  const second = check(capture, 'reinstall', await work.installer(kind));
  const now = await replaced(work, old);
  await stopped(peer, other);
  assert.deepEqual(work.descriptors(), []);
  assert(suite.registry.requests.includes('@dmsdc-ai/aigentry-telepty'), 'Registry served install by name');
  evidence(capture, 'registry-requests', [...suite.registry.requests].sort());
  const fallback = kind === 'js' ? '⚠️ Skipping persistent systemd setup. Starting daemon for this session only...'
    : '⚠️ Skipping OS-level service setup (Termux or missing systemd). Starting in background...';
  for (const run of [first, second]) assert(String(run.stdout).split('\n').includes(fallback));
  if (kind === 'js') {
    assert(String(first.stdout).split('\n').includes('   Stopped 0 daemon(s).'));
    assert(String(second.stdout).split('\n').includes('   Stopped 2 daemon(s).'));
    assert(String(second.stdout).split('\n').includes('✅ Linux daemon started in background for the current session.'));
  } else {
    assert(String(second.stdout).split('\n').includes('✅ Daemon started in background. (Note: Will not auto-start on device reboot)'));
    assert.match(String(first.stderr), /sudo: command not found/);
  }
  recordIdentity(capture, 'replacement', now);
  await teardown(capture, work, 'stop', now);
}

function json(capture, label, response, status = 200) {
  capture(label, response);
  assert.equal(response.status, status, label);
  return JSON.parse(response.bytes);
}

async function waitForLedger(work) {
  await until(async () => {
    const ledger = await work.request('/api/ledger/status');
    return ledger.status === 200 && JSON.parse(ledger.bytes).healthy;
  }, 'tracked-inject ledger');
}

async function readUpgradeValues(capture, phase, { work, bridge, peers, peerRows, licence, seeds }) {
  const record = capture;
  capture = (label, ...args) => record(phase + '/' + label, ...args);
  const main = await work.identify();
  recordIdentity(capture, 'readback/meta', main);
  assert.equal(main.meta.machine_id, 'compat-upgrade');
  const sessions = json(capture, 'readback/token-request', await work.request('/api/sessions',
    { credential: seeds.token }));
  const p1 = sessions.find(row => row.id === 'p1');
  assert.deepEqual([p1?.type, p1?.lease_expires_at], ['mailbox', seeds.lease]);
  const saved = json(capture, 'readback/peers', await work.request('/api/peers'));
  assert.deepEqual(saved, { active: [], known: Object.fromEntries(peerRows.map(([name, entry]) =>
    [name, { host: entry.host, port: entry.port, machineId: entry.machineId, transport: 'http', has_token: true }])) });

  const peerFile = path.join(work.home, '.telepty', 'peers.json');
  assert.equal(fs.realpathSync(peerFile), peerFile);
  const stored = JSON.parse(fs.readFileSync(peerFile)).peers;
  assert.deepEqual(stored, Object.fromEntries(peerRows), 'Peer credentials and grants preserved');
  for (const [index, [name, entry]] of peerRows.entries()) {
    const peer = peers[index];
    await peer.identify();
    assert.deepEqual([entry.host, entry.port], ['127.0.0.1', peer.port]);
    const rows = json(capture, 'readback/peer-' + name, await peer.request('/api/sessions',
      { credential: stored[name].token }));
    assert.deepEqual(rows.map(row => row.id), index === 0 ? ['peer-box'] : []);
  }

  const mailbox = json(capture, 'readback/mailbox', await work.request('/api/sessions/p1/mailbox'));
  assert.equal(mailbox.session_id, 'p1');
  assert.deepEqual(mailbox.pending.map(row => [row.msg_id, row.payload]), seeds.messages);
  assert.deepEqual(mailbox.dead_letter, []);
  await waitForLedger(work);
  const audit = await until(async () => {
    const result = await work.cli('injects', '--json');
    assert.equal(result.rc, 0);
    const audit = JSON.parse(result.stdout).injects;
    return seeds.audit.every(id => audit.some(row => row.inject_id === id)) && result;
  }, 'the three seeded inject audit records');
  check(capture, 'readback/audit', audit);
  const records = JSON.parse(audit.stdout).injects;
  const preserved = records.filter(row => seeds.audit.includes(row.inject_id))
    .sort((a, b) => a.inject_id.localeCompare(b.inject_id));
  assert.deepEqual(preserved.map(row => row.inject_id), [...seeds.audit].sort());
  const tracked = json(capture, 'readback/tracked', await work.request('/api/inject-observations/' + seeds.tracked));
  assert.deepEqual([tracked.schema_version, tracked.inject_id, tracked.session_id, tracked.tracking_state,
    tracked.completion_fact, tracked.terminal], [2, seeds.tracked, 'p1', 'tracked', null, false]);
  const bytes = fs.readFileSync(licence);
  capture('readback/licence', { transport: 'file', bytes });
  assert.deepEqual(bytes, seeds.licence);

  const bridgeReply = await until(async () => {
    const response = await work.request('/api/sessions/s1');
    if (response.status !== 200) return false;
    const row = JSON.parse(response.bytes);
    return row.healthStatus === 'CONNECTED' && row.ready && row.transport?.bootstrap?.ready && response;
  }, 's1 owner bridge ready', 40000);
  capture('readback/bridge', bridgeReply);
  const previousLength = bridge.output().length;
  const bridgePrompt = 'readback bridge bytes ' + phase;
  const injected = json(capture, 'readback/bridge-inject', await work.request('/api/sessions/s1/inject', {
    method: 'POST', body: { prompt: bridgePrompt, no_enter: true },
  }));
  assert.equal(injected.success, true);
  const output = await until(() => {
    const recent = bridge.output().subarray(previousLength);
    return recent.includes(bridgePrompt) && recent;
  }, 'bridge PTY received the readback prompt');
  capture('readback/bridge-output', { transport: 'pty', bytes: output });

  const forwardBody = { prompt: 'readback forwarded bytes ' + phase, no_enter: true,
    expected_epoch: seeds.peerEpoch, idempotency_key: seeds.registerSecret(randomUUID()) };
  evidence(capture, 'readback/forward-input', forwardBody, 'constructed');
  const forward = json(capture, 'readback/forward', await work.request('/api/peers/first/sessions/peer-box/inject',
    { method: 'POST', body: forwardBody }));
  assert.deepEqual([forward.success, forward.state, forward.peer, forward.session, forward.remote_queued],
    [true, 'accepted', 'first', 'peer-box', true]);
  const receiver = json(capture, 'readback/forward-receiver', await peers[0].request('/api/sessions/peer-box/mailbox'));
  assert.equal(receiver.pending.filter(row => row.payload === forwardBody.prompt).length, 1);
  return { main, audit: preserved };
}

export const casesINS = {
  async 'CT-W5A-010-D'({ suite, capture }) {
    const work = suite.fixture('credential-replacement');
    await install(capture, work);
    const original = await work.foreground();
    recordIdentity(capture, 'credential-replacement/original-daemon', original);
    const bridge = await work.credentialBridge();
    const childPid = await until(() => {
      assert(bridge.live(), 'Credential wrapper exited before starting its child');
      return Number(/^G2-CHILD (\d+)\r?$/m.exec(String(bridge.output()))?.[1]);
    }, 'wrapped child startup witness');
    const childTick = bridge.childTick(childPid);
    capture('credential-replacement/child', { transport: 'pty', bytes: bridge.output() });

    const tmp = path.join(work.home, 'tmp');
    const originalDirs = fs.readdirSync(tmp).filter(name => /^telepty-credential-[a-f0-9]{32}$/.test(name));
    assert.equal(originalDirs.length, 1, 'Expected one credential directory');
    const wrapperInstance = suite.registerSecret(originalDirs[0].slice('telepty-credential-'.length));
    const directory = path.join(tmp, originalDirs[0]);
    const file = path.join(directory, 'credential.json');
    const read = () => {
      assert(bridge.live(), 'Credential wrapper exited before publication');
      const dir = fs.lstatSync(directory);
      assert(dir.isDirectory() && dir.uid === process.getuid() && (dir.mode & 0o777) === 0o700 &&
        fs.realpathSync(directory) === directory, 'Expected canonical private credential directory');
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return;
      assert(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 &&
        (stat.mode & 0o777) === 0o600 && stat.size <= 16384, 'Expected private credential file');
      let record;
      try { record = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch { throw new Error('Precondition: readable JSON credential record'); }
      assert(record && typeof record === 'object', 'Expected credential record object');
      for (const key of ['session_epoch', 'session_token', 'wrapper_instance']) {
        assert(typeof record[key] === 'string', 'Expected credential field ' + key);
        suite.registerSecret(record[key]);
      }
      assert(record.schema === 'telepty.session-credential/v1' && record.session_id === 's1' &&
        record.wrapper_pid === bridge.pid && record.wrapper_instance === wrapperInstance,
      'Expected credential for the owned wrapper');
      assert(/^[a-f0-9-]{36}$/.test(record.wrapper_birth?.boot_id) &&
        /^\d+$/.test(record.wrapper_birth?.start_ticks), 'Expected wrapper birth identity');
      assert(/^[A-Za-z0-9_-]{22}$/.test(record.session_epoch) &&
        record.session_token.slice(0, 23) === record.session_epoch + '.' &&
        /^[A-Za-z0-9_-]{43}$/.test(record.session_token.slice(23)), 'Expected epoch-bound session token');
      return record;
    };
    const before = await until(read, 'initial wrapped child credential');
    assert.equal(before.sequence, 1);
    assert.equal(before.credential_generation, 1);
    const oldSession = json(capture, 'credential-replacement/original-session', await work.request('/api/sessions/s1'));
    assert(oldSession.type === 'wrapped' && oldSession.session_epoch === before.session_epoch,
      'Initial session matches the published credential');

    const stopBody = { pid: original.pid, instance_id: original.instance };
    const stop = await work.request('/api/daemon/stop', { method: 'POST', body: stopBody });
    const accepted = json(capture, 'credential-replacement/accepted-stop', stop, 202);
    assert(accepted.accepted === true && accepted.pid === original.pid && accepted.instance_id === original.instance,
      'Tag accepted stop for the original daemon');
    await stopped(work, original);
    assert.equal(work.state(), null, 'Tag cleared the original daemon claim');
    const store = path.join(work.home, '.config/aigentry-telepty/sessions.json');
    assert(fs.lstatSync(store).isFile() && fs.realpathSync(store) === store, 'Expected canonical fixture session store');
    let saved;
    try { saved = JSON.parse(fs.readFileSync(store, 'utf8')); }
    catch { throw new Error('Precondition: readable JSON session store'); }
    assert(saved && Object.keys(saved).length === 1 && saved.s1?.sessionEpoch === before.session_epoch,
      'Expected only the original wrapped session in the persisted store');
    evidence(capture, 'credential-replacement/store-loss-input', { removed: 'sessions.json', retainedWrapper: true }, 'constructed');
    fs.unlinkSync(store);
    assert(!fs.existsSync(store), 'Session store absent before replacement');
    assert(bridge.childTick(childPid) === childTick, 'Wrapped child survived the daemon stop');

    const replacement = await work.foreground();
    assert(replacement.pid !== original.pid && replacement.instance !== original.instance &&
      BigInt(replacement.tick) >= BigInt(original.tick), 'Replacement daemon has a new identity');
    recordIdentity(capture, 'credential-replacement/replacement-daemon', replacement);
    const after = await until(() => {
      const next = read();
      return next?.sequence > before.sequence && next;
    }, 'credential publication after daemon replacement', 45000);
    assert(after.sequence === before.sequence + 1 && after.credential_generation === 1 &&
      after.session_epoch !== before.session_epoch && after.session_token !== before.session_token,
      'Tag published a fresh epoch and bearer exactly once');
    assert(after.wrapper_birth.boot_id === before.wrapper_birth.boot_id &&
      after.wrapper_birth.start_ticks === before.wrapper_birth.start_ticks && bridge.childTick(childPid) === childTick,
      'Credential rotation retained the original wrapper and PTY child');
    const newSession = json(capture, 'credential-replacement/re-registered-session', await work.request('/api/sessions/s1'));
    assert(newSession.type === 'wrapped' && newSession.session_epoch === after.session_epoch &&
      newSession.ownerPid === bridge.pid && newSession.ptyPid === childPid, 'Replacement daemon registered the original child');
    evidence(capture, 'credential-replacement/publications', [before, after].map(record =>
      ({ sequence: record.sequence, generation: record.credential_generation })));
    check(capture, 'credential-replacement/wrapper-exit', await bridge.close(), { rc: 143 });
    const childExit = await until(() => bridge.childExit(childPid, childTick), 'witnessed PTY child to exit', 5000);
    evidence(capture, 'credential-replacement/child-exit', { kind: childExit });
    await until(() => !fs.existsSync(directory), 'owned credential directory removed at exit');
    await teardown(capture, work, 'credential-replacement/stop', replacement);
  },
  async 'CT-INS-01'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    const state = work.state();
    const variants = [
      ['explicit', { TELEPTY_SKIP_POSTINSTALL: '1' }, false, 'TELEPTY_SKIP_POSTINSTALL=1'],
      ['nonglobal', { npm_config_global: 'false' }, false, 'non-global install'],
      ['not-top-level', {}, true, 'top-level global package could not be verified; daemon left alone'],
      ['other-npm-command', { npm_command: 'exec' }, false, 'outside npm install'],
    ];
    for (const [label, env, nested, reason] of variants) {
      check(capture, label, await work.hook('postinstall', env, nested), {
        stdout: lines(post + `Skipped (${reason}).`), stderr: '',
      });
      await unchanged(work, before);
    }
    for (const [label, claim] of [['absent', null], ['invalid-pid', { ...state, pid: 0 }]]) {
      work.record(claim);
      evidence(capture, label + '-record', claim, 'constructed');
      check(capture, label, await work.hook('postinstall'), { stdout: lines(missing, hint), stderr: '' });
      work.record(state);
      await unchanged(work, before);
    }
    check(capture, 'npm-command-unset', await work.hook('postinstall', { npm_command: undefined }), {
      stdout: lines(post + `Recorded daemon already at ${version} (pid ${before.pid}). Skipping restart.`, hint), stderr: '',
    });
    await unchanged(work, before);
    await teardown(capture, work, 'stop', before);
  },
  async 'CT-INS-02'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    const state = work.state();
    const malformed = { ...state, version: 'invalid-version' };
    for (const [label, changes] of [['default', {}], ['downgrade', { TELEPTY_ALLOW_DAEMON_DOWNGRADE: '1' }]]) {
      work.record(malformed);
      evidence(capture, label + '-state', malformed, 'constructed');
      check(capture, label, await work.hook('postinstall', changes), {
        stdout: lines(post + 'Daemon left alone because its version could not be compared. For a deliberate downgrade, verify the running version and run telepty daemon restart.'),
        stderr: '',
      });
      assert.deepEqual(work.state(), malformed);
      work.record(state);
      await unchanged(work, before);
    }
    await teardown(capture, work, 'stop', before);
  },
  async 'CT-INS-03'({ suite, capture }) {
    const work = suite.fixture('scenario');
    const before = await work.constructed(newer);
    recordIdentity(capture, 'before', before, 'constructed');
    const result = check(capture, 'global-install', await work.install());
    assert(String(result.stdout).split('\n').includes(post + `Newer daemon ${newer} in state file left alone. To downgrade deliberately, set TELEPTY_ALLOW_DAEMON_DOWNGRADE=1 and reinstall @dmsdc-ai/aigentry-telepty@${version} globally.`));
    await unchanged(work, before);
    await teardown(capture, work, 'stop', before);
  },
  async 'CT-INS-04'({ suite, capture }) {
    await hookReplacement(suite, capture, newer, true, true, '-refusal');
    await hookReplacement(suite, capture, newer, true, false, '-replacement');
  },
  async 'CT-INS-05'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    const state = work.state();
    check(capture, 'equal', await work.hook('postinstall'), {
      stdout: lines(post + `Recorded daemon already at ${version} (pid ${before.pid}). Skipping restart.`, hint), stderr: '',
    });
    const npm = check(capture, 'same-version-npm-reinstall', await work.install('reinstall'));
    assert(String(npm.stdout).split('\n').includes(post + `Recorded daemon already at ${version} (pid ${before.pid}). Skipping restart.`));
    await unchanged(work, before);
    assert.deepEqual(work.state(), state);
    await teardown(capture, work, 'stop', before);
  },
  async 'CT-INS-06a'({ suite, capture }) {
    await hookReplacement(suite, capture, older, false, true);
  },
  async 'CT-INS-06b'(context) { await nativeOwnedHookCase(context, false); },
  async 'CT-INS-06c'({ suite, capture }) {
    const work = suite.fixture('unknown-stop', 3849);
    await install(capture, work);
    const before = await work.constructed(older, { stop: 'drop' });
    recordIdentity(capture, 'before', before, 'constructed');
    evidence(capture, 'before-state', work.state(), 'constructed');
    check(capture, 'hook', await work.hook('postinstall'), {
      stdout: '', stderr: lines(post + 'The stop request returned no response. The daemon may already be stopping. Check telepty service status, then run TELEPTY_PORT=3849 telepty daemon restart.'),
    });
    if (work.noListener()) evidence(capture, 'after', { answering: false, state: work.state() });
    else {
      const observed = await work.identify(older);
      assert(BigInt(observed.tick) <= BigInt(before.tick), 'Hook launched a replacement');
      recordIdentity(capture, 'after', observed, 'constructed');
      evidence(capture, 'after-state', work.state());
      await teardown(capture, work, 'stop', observed);
    }
  },
  async 'CT-INS-06d'({ suite, capture }) {
    await hookReplacement(suite, capture, older, false, false);
  },
  async 'CT-INS-06e'(context) { await nativeOwnedHookCase(context, true); },
  async 'CT-INS-07a'(context) { await nativeInstallCase(context, 'js'); },
  async 'CT-INS-07b'({ suite, capture }) { await reinstall(suite, capture, 'js'); },
  async 'CT-INS-07d'({ suite, capture }) {
    if (suite.native) return nativeInstallCase({ suite, capture }, 'sh');
    await reinstall(suite, capture, 'sh');
    const heading = ['🚀 Installing @dmsdc-ai/aigentry-telepty...', '⚠️ Node.js/npm not found. Attempting to install Node.js...'];
    const rpm = 'curl <-fsSL> <https://rpm.nodesource.com/setup_20.x>';
    for (const [manager, calls] of [
      ['none', []],
      ['apt-get', ['curl <-fsSL> <https://deb.nodesource.com/setup_20.x>', 'sudo <-E> <bash> <->', 'sudo <apt-get> <install> <-y> <nodejs>']],
      ['yum', [rpm, 'sudo <bash> <->', 'sudo <yum> <install> <-y> <nodejs>']],
      ['dnf', [rpm, 'sudo <bash> <->', 'sudo <dnf> <install> <-y> <nodejs>']],
      ['pacman', ['sudo <pacman> <-Sy> <nodejs> <npm> <--noconfirm>']],
      ['pkg', ['pkg <install> <-y> <nodejs>']],
    ]) {
      const work = suite.fixture(`bootstrap-${manager}`);
      evidence(capture, `bootstrap-${manager}/input`, { lookup: manager, packageManagerExit: calls.length ? 79 : null }, 'constructed');
      const result = check(capture, `bootstrap-${manager}/installer`, await work.missingNpm(manager), {
        rc: calls.length ? 79 : 1,
        stdout: calls.length ? lines(...heading)
          : lines(...heading, '❌ Could not determine package manager. Please install Node.js manually: https://nodejs.org/'),
      });
      const diagnostics = String(result.stderr).split('\n');
      assert.equal(diagnostics.pop(), '');
      assert.deepEqual(diagnostics.sort(), calls.sort());
    }
  },
  async 'CT-INS-08'({ suite, capture }) {
    const work = suite.fixture('absent');
    await install(capture, work, 'absent-install');
    check(capture, 'absent', await work.cli('allow-create-v1'), { rc: 1, stdout: '',
      stderr: absentCreate('unreachable or unreadable') });
    assert(work.noListener() && !work.state());
    for (const [label, reported, capabilities] of [['older', older], ['equal', version], ['newer', newer],
      ['missing', version, ['wrapped-sessions']]]) {
      const arm = suite.fixture(label);
      await install(capture, arm, label + '-install');
      const before = await arm.constructed(reported, { capabilities });
      recordIdentity(capture, label + '-before', before, 'constructed');
      check(capture, label, await arm.cli('allow-create-v1'), { rc: 1, stdout: '',
        stderr: label === 'missing' ? absentCreate('missing register-create-only')
          : lines("Session 'lifecycle-case' already exists; allow-create-v1 refused it unchanged. No application was started.") });
      await unchanged(arm, before);
      await teardown(capture, arm, label + '-stop', before);
    }
  },
  async 'CT-INS-09'({ suite, capture }) {
    const arms = [
      ['older', older, ['wrapped-sessions'], true, false],
      ['equal', version, ['wrapped-sessions'], false, false],
      ['missing', version, [], true, false],
      ['newer', newer, ['wrapped-sessions'], false, false],
      ['unknown', 'not-semver', ['wrapped-sessions'], false, false],
      ['off', older, ['wrapped-sessions'], false, true],
    ];
    for (const [label, reported, capabilities, restart, off] of arms) {
      const work = suite.fixture(label);
      await install(capture, work, label + '-install');
      const before = await work.constructed(reported, { capabilities });
      recordIdentity(capture, label + '-before', before, 'constructed');
      const result = check(capture, label, await work.cli('allow', undefined, off ? { TELEPTY_CLIENT_RESTART: 'off' } : {}),
        { rc: restart ? 0 : 1 });
      const daemon = restart ? await replaced(work, before) : before;
      if (restart) {
        const banner = label === 'older' ? `⚙️ Daemon version mismatch (running v${older}, installed v${version}). Restarting...`
          : '⚙️ Found a local telepty daemon without the required features. Restarting it...';
        assert(String(result.stderr).split('\n').includes(`\x1b[33m${banner}\x1b[0m`));
        recordIdentity(capture, label + '-after', daemon);
      } else {
        await unchanged(work, before);
        assert(String(result.stderr).split('\n').includes('❌ Error: constructed duplicate'));
        if (off) assert(String(result.stderr).split('\n').includes(
          '\x1b[31m❌ Daemon on port 3848 needs a restart (version-daemon-older) but client-initiated restarts are disabled (TELEPTY_CLIENT_RESTART=off). Run: telepty daemon start\x1b[0m'));
      }
      await teardown(capture, work, label + '-stop', daemon);
    }
  },
  async 'CT-INS-10'({ suite, capture }) {
    const work = suite.fixture('upgrade');
    const peers = [suite.fixture('data-first', 3849), suite.fixture('data-second', 3850)];
    await install(capture, work);
    for (const [index, peer] of peers.entries()) await install(capture, peer, 'install-peer-' + index);
    await work.foreground();
    const peerDaemons = [];
    for (const peer of peers) peerDaemons.push(await peer.foreground());
    assert.notEqual(peers[0].token, peers[1].token);
    const registerPoll = (fixture, id) => fixture.request('/api/sessions/register', {
      method: 'POST', body: { session_id: id, command: 'fixture', cwd: fixture.home, delivery_type: 'mailbox', lease_seconds: 300 },
    });
    const registered = json(capture, 'seed/poll', await registerPoll(work, 'p1'), 201);
    const receiver = json(capture, 'seed/peer-poll', await registerPoll(peers[0], 'peer-box'), 201);
    assert(Number.isSafeInteger(registered.lease_expires_at));
    assert.equal(typeof receiver.session_epoch, 'string');
    const grant = { enabled: true, operations: ['inject'], sessions: ['peer-box'], hop_limit: 1,
      max_payload_bytes: 64, max_requests: 10, window_ms: 60000, timeout_ms: 5000 };
    const peerRows = peers.map((peer, index) => [index === 0 ? 'first' : 'second', {
      host: '127.0.0.1', port: peer.port, machineId: peerDaemons[index].meta.machine_id, transport: 'http', token: peer.token,
      ...(index === 0 && { forwarding: grant }),
    }]);
    const peerFile = path.join(work.home, '.telepty', 'peers.json');
    const peerConfig = { peers: Object.fromEntries(peerRows) };
    fs.writeFileSync(peerFile, JSON.stringify(peerConfig), { flag: 'wx', mode: 0o600 });
    evidence(capture, 'seed/peers', peerConfig, 'constructed');
    const licence = path.join(work.home, '.aigentry', 'license.json');
    fs.mkdirSync(path.dirname(licence), { recursive: true, mode: 0o700 });
    const licenceBytes = Buffer.from('{"tier":"team","fixture":"distinct-licence-bytes"}\n');
    fs.writeFileSync(licence, licenceBytes, { flag: 'wx', mode: 0o600 });
    capture('seed/licence', { transport: 'file', bytes: licenceBytes }, 'constructed');

    const bridge = await work.bridge();
    let daemon;
    try {
      await until(async () => {
        const response = await work.request('/api/sessions/s1');
        if (response.status !== 200) return false;
        const row = JSON.parse(response.bytes);
        return row.healthStatus === 'CONNECTED' && row.ready && row.transport?.bootstrap?.ready;
      }, 's1 bootstrap before seed');
      await waitForLedger(work);
      const messages = [], audit = [];
      for (const [index, prompt] of ['seed message one', 'seed message two', 'seed wrapped audit'].entries()) {
        const session = index < 2 ? 'p1' : 's1';
        const body = { prompt, no_enter: true, from: 'orchestrator' };
        evidence(capture, 'seed/inject-input-' + index, body, 'constructed');
        const sent = json(capture, 'seed/inject-' + index, await work.request('/api/sessions/' + session + '/inject',
          { method: 'POST', body }));
        assert.equal(sent.success, true);
        assert.match(sent.inject_id, /^[a-f0-9-]{36}$/);
        audit.push(sent.inject_id);
        if (session === 'p1') {
          assert.deepEqual([sent.strategy, sent.queued], ['mailbox', true]);
          assert.equal(typeof sent.msg_id, 'string');
          messages.push([sent.msg_id, prompt]);
        }
      }
      assert.equal(new Set(audit).size, 3);
      assert.notEqual(messages[0][0], messages[1][0]);
      const seeds = { token: work.token, lease: registered.lease_expires_at, messages, audit, tracked: audit[1],
        registerSecret: suite.registerSecret,
        licence: licenceBytes, peerEpoch: receiver.session_epoch };
      const context = { work, bridge, peers, peerRows, licence, seeds };
      const baseline = await readUpgradeValues(capture, 'before', context);

      const hook = check(capture, 'hook-reinstall', await work.install('reinstall'));
      assert(String(hook.stdout).split('\n').includes(post +
        `Recorded daemon already at ${version} (pid ${baseline.main.pid}). Skipping restart.`));
      await unchanged(work, baseline.main);
      const afterHook = await readUpgradeValues(capture, 'after-hook', context);
      assert.deepEqual(afterHook.audit, baseline.audit);

      const reinstall = check(capture, 'installer-reinstall', await work.installer('js', { runHook: true }));
      assert(String(reinstall.stdout).split('\n').includes('   Stopped 3 daemon(s).'));
      daemon = await replaced(work, afterHook.main);
      for (const [index, peer] of peers.entries()) {
        await stopped(peer, peerDaemons[index]);
        peerDaemons[index] = await peer.foreground();
      }
      const afterInstaller = await readUpgradeValues(capture, 'after-installer', context);
      assert.deepEqual(afterInstaller.audit, baseline.audit);
    } finally {
      await bridge.close();
    }
    await teardown(capture, work, 'stop-main', daemon);
    for (const [index, peer] of peers.entries()) await teardown(capture, peer, 'stop-peer-' + index, peerDaemons[index]);
  },
  async 'CT-INS-11'({ suite, capture }) {
    const work = suite.fixture('scenario');
    const result = check(capture, 'global-install', await work.install());
    assert(String(result.stdout).split('\n').includes(missing));
    const shims = ['telepty', 'telepty-mcp', 'telepty-install', 'aigentry-telepty'];
    evidence(capture, 'global-bins', Object.fromEntries(shims.map(name => [name, work.bin(name)])));
    const manifestPath = path.join(path.dirname(work.bin('telepty')), 'package.json');
    assert.equal(fs.realpathSync(manifestPath), manifestPath);
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    evidence(capture, 'installed-manifest', {
      name: manifest.name, version: manifest.version, bin: manifest.bin,
      main: manifest.main, engines: manifest.engines, scripts: manifest.scripts,
    });
    assert.deepEqual([manifest.name, manifest.version, manifest.main, manifest.engines.node,
      manifest.scripts.postinstall, manifest.scripts.preuninstall],
    ['@dmsdc-ai/aigentry-telepty', version, 'daemon.js', '>=20',
      'node scripts/postinstall.js', 'node scripts/preuninstall.js']);
    check(capture, 'version', await work.cli('--version'), {
      stdout: lines(version), stderr: '',
    });
    const daemon = await work.foreground();
    try {
      const { casesW2H } = await import('./cases-w2h.mjs');
      await casesW2H['CT-W2H-026']({ suite, capture, installedMcp: await work.mcpFixture() });
    } finally { await teardown(capture, work, 'stop', daemon); }
  },
  async 'CT-LC-1'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const start = check(capture, 'start', await work.cli('daemon', 'start'), { stderr: '' });
    const before = await work.identify();
    assert.equal(String(start.stdout), lines(`\x1b[32m✅ Telepty daemon started (pid ${before.pid}) → http://127.0.0.1:3848\x1b[0m`));
    recordIdentity(capture, 'started', before);
    const restart = check(capture, 'restart', await work.cli('daemon', 'restart'), { stderr: '' });
    const now = await replaced(work, before);
    assert.equal(String(restart.stdout), lines(`\x1b[32m✅ Telepty daemon restarted (pid ${now.pid}) → http://127.0.0.1:3848\x1b[0m`));
    recordIdentity(capture, 'restarted', now);
    await teardown(capture, work, 'stop', now);
    check(capture, 'already-stopped', await work.cli('daemon', 'stop'), { stdout: lines('No telepty daemon running.'), stderr: '' });
    const log = fs.readFileSync(path.join(work.logs, 'daemon-restart.log'));
    capture('restart-audit', { transport: 'file', bytes: log });
    for (const verb of ['restart', 'stop']) {
      assert.match(String(log), new RegExp(`event=stop-initiated initiator_pid=\\d+ initiator_ppid=1 initiator_argv="daemon ${verb}" verdict=explicit port=3848 session=none`));
    }
  },
  async 'CT-LC-2'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    const response = await work.request('/api/daemon/stop', { method: 'POST', body: { pid: before.pid, instance_id: before.instance } });
    capture('accepted-stop', response);
    assert.equal(response.status, 202);
    assert.deepEqual(JSON.parse(response.bytes), { success: true, accepted: true, pid: before.pid,
      instance_id: before.instance, already_stopping: false });
    await stopped(work, before);
    assert.equal(work.state(), null);
  },
  async 'CT-LC-3'({ suite, capture }) {
    const work = suite.fixture('scenario');
    const peer = suite.fixture('secondary', 3849);
    await install(capture, work);
    await install(capture, peer, 'secondary-install');
    const a = await work.foreground();
    const b = await peer.foreground();
    await unchanged(peer, b);
    check(capture, 'cleanup', await work.cli('cleanup-daemons'), { stdout: lines('Stopped 2 telepty daemon(s).'), stderr: '' });
    await stopped(work, a);
    await stopped(peer, b);
  },
  async 'CT-LC-4'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const state = path.join(work.home, '.telepty', 'data-control');
    fs.writeFileSync(state, 'compat preserved value\n', { flag: 'wx' });
    const before = await work.foreground();
    const dry = check(capture, 'dry-run', await work.cli('uninstall', '--dry-run'));
    assert(String(dry.stdout).startsWith('🔎 Dry run — nothing was stopped, unloaded, or deleted.\nWould stop any running telepty daemons (state file → process scan → port owner).\n'));
    await unchanged(work, before);
    const keep = check(capture, 'keep', await work.cli('uninstall'));
    assert(String(keep.stdout).startsWith('Stopped 1 telepty daemon(s).\n'));
    await stopped(work, before);
    assert.equal(fs.readFileSync(state, 'utf8'), 'compat preserved value\n');
    const purge = check(capture, 'purge', await work.cli('uninstall', '--purge'));
    assert(String(purge.stdout).split('\n').includes('Deleted state directory: ' + path.dirname(state)));
    assert(!fs.existsSync(path.dirname(state)));
  },
  async 'CT-LC-5'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    const plan = JSON.parse(check(capture, 'update-plan', await work.cli('update', '--plan'), { stderr: '' }).stdout);
    assert.deepEqual([plan.schema, plan.platform, plan.read_only, plan.assessment, plan.guard_blocks_update,
      plan.installation.version, plan.daemon.recorded_pid, plan.daemon.process_liveness, plan.changes_performed],
    ['telepty.update-plan/v1', 'linux', true, 'informational', false, version, before.pid, 'unknown', []]);
    await unchanged(work, before);
    const failed = check(capture, 'update-command-failed', await work.cli('update', undefined, { TELEPTY_UPDATE_COMMAND: '/bin/false' }), {
      stdout: lines('\x1b[36m🔄 Updating telepty to the latest version...\x1b[0m'),
      stderr: '\n❌ Update failed. Please try running: npm install -g @dmsdc-ai/aigentry-telepty@latest\n',
    });
    assert.equal(failed.rc, 0);
    await unchanged(work, before);
    const updated = check(capture, 'offline-update', await work.cli('update'));
    assert(String(updated.stdout).split('\n').includes('🎉 You are now using the latest version.'));
    const now = await replaced(work, before);
    await teardown(capture, work, 'stop', now);
  },
  async 'CT-LC-6'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const status = JSON.parse(check(capture, 'status', await work.cli('service', 'status'), { rc: 5, stderr: '' }).stdout);
    assert.deepEqual([status.schema, status.platform, status.kind, status.installed, status.descriptor.ownership,
      status.startup.reason, status.exitCode],
    ['telepty.service-status/v1', 'linux', 'none', false, 'absent', 'user-manager-unreachable', 5]);
    check(capture, 'system-scope', await work.cli('service', '--system'), { rc: 5, stdout: '',
      stderr: lines('❌ System-scope service changes require administrator-managed installation; this command supports --user only.') });
    for (const verb of ['install', 'uninstall']) {
      const preview = check(capture, verb, await work.cli('service', verb), { rc: 5, stdout: lines(
        '🔎 Dry run — nothing was written, loaded, removed or started.',
        '  No supported OS service manager for this host (user-manager-unreachable).',
      ), stderr: '' });
      assert.equal(preview.rc, status.exitCode);
    }
    assert(work.noListener() && !work.state());
    assert.deepEqual(work.descriptors(), []);
  },
  async 'CT-LC-7'({ suite, capture }) {
    const work = suite.fixture('scenario');
    await install(capture, work);
    const before = await work.foreground();
    check(capture, 'preuninstall', await work.hook('preuninstall'), { stdout: '', stderr: '' });
    await stopped(work, before);
    assert.equal(work.state(), null);
  },
};
