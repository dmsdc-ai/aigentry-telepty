import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertStampInWindow } from './case-scope.mjs';
import { version } from './isolation.mjs';

const label = 'com.aigentry.telepty';
const fixedPath = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
const older = '0.11.3';
const packageName = '@dmsdc-ai/aigentry-telepty';
const noTty = '⏭️  Skipping interactive skill installation (no TTY).';

function json(capture, name, value, kind) {
  capture(name, { transport: 'json', bytes: Buffer.from(JSON.stringify(value)) }, kind);
}

function checked(capture, name, result, { exit = 0, tagDeadline } = {}) {
  capture(name, result);
  if (tagDeadline) throw new Error('Precondition: ' + tagDeadline);
  assert.equal(result.rc, exit, 'Precondition: ' + name);
  assert.equal(result.signal, null);
  return String(result.stdout).split('\n');
}

function replaced(before, after, start) {
  assert.notEqual(after.pid, before.pid);
  assert.notEqual(after.instance, before.instance);
  assertStampInWindow('replacement-process-start', after.tick, start, Date.now(), 0,
    'Replacement start is outside the action interval', { resolutionMs: 1000 });
}

function checkRegistry(capture, work, mark = 0, name = 'registry-requests') {
  const requests = work.registry.requests.slice(mark);
  json(capture, name, [...requests].sort());
  assert(requests.includes(packageName) && requests.some(route => /^\/tarballs\/\d+\.tgz$/.test(route)),
    'Registry supplied the tag install by name');
}

async function removeService(capture, work, daemon) {
  const current = await work.identify({ service: true });
  assert.deepEqual([current.pid, current.tick, current.instance], [daemon.pid, daemon.tick, daemon.instance]);
  work.verifyBin();
  checked(capture, 'service-uninstall', await work.command(work.bin, ['service', 'uninstall', '--yes']));
  assert(!fs.existsSync(work.plist), 'Service uninstall removed the descriptor');
  await work.stopped(daemon);
}

const plistHeader = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n';
const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&apos;');

function installerPlist(work, kind) {
  const js = kind === 'js';
  const args = js ? [work.node, work.cli, 'daemon'] : [work.bin, 'daemon'];
  const agentPath = js ? [...new Set([path.dirname(work.node), ...fixedPath.split(':')])].join(':') : fixedPath;
  const logs = path.join(work.stateDir, 'logs');
  const env = '    <key>EnvironmentVariables</key>\n    <dict>\n        <key>PATH</key>\n' +
    '        <string>' + xml(agentPath) + '</string>\n    </dict>\n';
  const head = plistHeader + '<plist version="1.0">\n<dict>\n    <key>Label</key>\n    <string>' + label +
    '</string>\n    <key>ProgramArguments</key>\n    <array>\n' +
    args.map(arg => '        <string>' + (js ? xml(arg) : arg) + '</string>\n').join('') + '    </array>\n';
  const flags = '    <key>RunAtLoad</key>\n    <true/>\n    <key>KeepAlive</key>\n    <true/>\n';
  const paths = '    <key>StandardOutPath</key>\n    <string>' + xml(path.join(logs, 'launchd.out.log')) +
    '</string>\n    <key>StandardErrorPath</key>\n    <string>' + xml(path.join(logs, 'launchd.err.log')) + '</string>\n';
  return head + (js ? env + paths + flags : flags + env) + '</dict>\n</plist>' + (js ? '' : '\n');
}

export async function nativeInstallCase({ suite, capture }, kind) {
  assert(suite.native, 'Native installer requires native class D');
  const work = await suite.fixture(capture);
  if (kind === 'sh') {
    await work.beforeSweep();
    json(capture, 'brew/input', { npm: 'absent', programs: ['brew'], standInExit: 79 }, 'constructed');
    const bootstrap = await work.installer('sh', { bootstrap: true });
    assert.deepEqual(checked(capture, 'brew/bootstrap', bootstrap, { exit: 79 }), [
      '🚀 Installing @dmsdc-ai/aigentry-telepty...',
      '⚠️ Node.js/npm not found. Attempting to install Node.js...', '',
    ]);
    assert.equal(String(bootstrap.stderr), 'brew <install> <node>\n');
    assert(!fs.existsSync(work.plist) && work.state() === null && work.registry.requests.length === 0);
  }
  let before, peer;
  for (const phase of ['first-install', 'reinstall']) {
    await work.beforeSweep(before, peer);
    const mark = work.registry.requests.length;
    const started = Date.now();
    const result = await work.installer(kind);
    const missedLiveness = kind === 'js' &&
      /^❌ Installation failed: launchd service com\.aigentry\.telepty (?:was not found after load|loaded but has no live PID\.)/m.test(String(result.stderr));
    const lines = checked(capture, 'hosted-launchagent-' + phase, result,
      { tagDeadline: missedLiveness ? 'tag launchd liveness deadline' : undefined });
    assert(lines.includes(kind === 'js' ? '✅ macOS LaunchAgent installed and started.' :
      '✅ macOS LaunchAgent installed and started. (Auto-starts on boot)'));
    if (kind === 'js') {
      assert(lines.includes(noTty));
      if (!before) assert(lines.includes('   Stopped 0 daemon(s).'));
    }
    work.verifyBin();
    const agent = work.readAgent();
    capture(phase + '/plist', { transport: 'plist', bytes: agent });
    assert(agent.equals(Buffer.from(installerPlist(work, kind))), 'Tag plist bytes differ');
    const now = await work.identify({ service: true, previous: before });
    capture(phase + '/meta', now.result);
    checkRegistry(capture, work, mark, phase + '/registry-requests');
    if (before) {
      replaced(before, now, started);
      await work.exited(before);
      await work.secondaryStopped(peer);
      await removeService(capture, work, now);
    } else {
      if (kind === 'js') {
        const refused = await work.installer(kind, { refuse: true });
        checked(capture, 'supervision-preflight-refusal', refused, { exit: 1 });
        assert(String(refused.stderr).split('\n').includes(
          '❌ Installation failed: Supervision preflight refused (PRINCIPAL_TRUST_UNAVAILABLE); no service was unloaded, stopped or replaced.'));
        const unchanged = await work.identify({ service: true });
        assert.deepEqual([unchanged.pid, unchanged.tick, unchanged.instance], [now.pid, now.tick, now.instance]);
        assert(work.readAgent().equals(agent), 'Preflight refusal kept the original descriptor');
      }
      before = now;
      peer = await work.secondary();
      capture('second-daemon/meta', peer.result);
    }
  }
}

// The constructed prior endpoint speaks only the public meta and graceful-stop
// protocol. The replacement must come from the installed tag through real launchd.
function olderEndpoint() {
  const fs = require('node:fs');
  const { createServer } = require('node:http');
  const { randomBytes } = require('node:crypto');
  const { token, stateFile, version, port, host, firstStart } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  fs.writeFileSync(firstStart, '', { flag: 'wx', mode: 0o600 });
  const instanceId = randomBytes(18).toString('base64url');
  const claim = { pid: process.pid, host, port, version, instanceId, startedAt: new Date().toISOString() };
  const server = createServer(async (req, res) => {
    if (req.headers['x-telepty-token'] !== token) return res.writeHead(401).end();
    if (req.method === 'GET' && req.url === '/api/meta') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ pid: claim.pid, host, port, version, instance_id: instanceId }));
    }
    if (req.method === 'POST' && req.url === '/api/daemon/stop') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.pid !== claim.pid || body.instance_id !== instanceId) return res.writeHead(409).end();
      res.setHeader('content-type', 'application/json');
      res.writeHead(202).end(JSON.stringify({ accepted: true, pid: claim.pid, instance_id: instanceId }));
      return server.close(() => process.exit(0));
    }
    res.writeHead(404).end();
  });
  process.title = 'telepty-daemon';
  server.listen(port, host, () => fs.writeFileSync(stateFile, JSON.stringify(claim), { flag: 'wx', mode: 0o600 }));
  process.on('exit', () => fs.unlinkSync(stateFile));
}

const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";

export async function nativeOwnedHookCase({ suite, capture }, owned) {
  assert(suite.native);
  const work = await suite.fixture(capture);
  checked(capture, 'initial-package-install', await work.install());
  work.verifyBin();
  const launch = path.join(work.root, 'node');
  const fixture = path.join(work.root, 'older.cjs');
  const config = path.join(work.root, 'older.json');
  const firstStart = path.join(work.root, 'older-started');
  fs.writeFileSync(fixture, '(' + olderEndpoint.toString() + ')();\n', { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(config, JSON.stringify({
    stateFile: work.stateFile, host: '127.0.0.1', port: 3848, version: older, token: work.token, firstStart,
  }), { flag: 'wx', mode: 0o600 });
  // A real, non-KeepAlive job makes the tag's start request observable.
  fs.writeFileSync(launch, '#!/bin/sh\nif [ ! -e ' + shell(firstStart) + ' ]; then\n  exec ' +
    [work.node, fixture, config].map(shell).join(' ') + '\nfi\nexec ' + shell(work.node) + ' "$@"\n',
  { flag: 'wx', mode: 0o500 });
  const descriptor = plistHeader + '<plist version="1.0"><dict><key>Label</key><string>' + label +
    '</string><key>ProgramArguments</key><array>' + [launch, work.cli, 'daemon'].map(arg =>
      '<string>' + xml(arg) + '</string>').join('') + '</array><key>RunAtLoad</key><true/></dict></plist>\n';
  fs.writeFileSync(work.plist, descriptor, { flag: 'wx', mode: 0o600 });
  capture('constructed/descriptor', { transport: 'plist', bytes: Buffer.from(descriptor) }, 'constructed');
  let child;
  if (owned) work.bootstrapAgent();
  else child = work.launch(work.node, [fixture, config]).child;
  const before = await work.identify({ expected: older, child, service: owned });
  capture('older/meta', before.result, 'constructed');
  const mark = work.registry.requests.length;
  const started = Date.now();
  const reinstall = await work.install();
  const missedVersion = String(reinstall.stderr).split('\n').some(line =>
    line.startsWith('[telepty postinstall] Port 3848 did not report ' + version + ' before the deadline.'));
  const stdout = checked(capture, 'postinstall-reinstall', reinstall,
    { tagDeadline: missedVersion ? 'postinstall version deadline' : undefined });
  work.verifyBin();
  checkRegistry(capture, work, mark);
  if (owned) {
    const after = await work.identify({ previous: before, service: true });
    replaced(before, after, started);
    await work.exited(before);
    assert(stdout.includes('[telepty postinstall] launchd started ' + version + ' daemon (pid ' + after.pid + ').'));
    capture('replacement/meta', after.result);
  } else {
    assert(String(reinstall.stderr).split('\n').includes('[telepty postinstall] Daemon upgrade deferred because service ownership could not be verified. Check telepty service status, then run TELEPTY_PORT=3848 telepty daemon restart.'));
    const after = await work.identify({ expected: older, child });
    assert.deepEqual([after.pid, after.tick, after.instance], [before.pid, before.tick, before.instance]);
    capture('unchanged/meta', after.result, 'constructed');
  }
}
