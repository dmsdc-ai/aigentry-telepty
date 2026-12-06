import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

export const version = '0.11.4';
const loopback = '127.0.0.1';
const defaultPort = 3848;
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function until(probe, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

function requireContainer() {
  assert(process.platform === 'linux' && process.pid === 1 && fs.existsSync('/.dockerenv'),
    'Run as PID 1 in a disposable Linux Docker container');
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo'], 'Docker must use --network none');
  const [lowPort, highPort] = fs.readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
  assert(Number.isInteger(lowPort) && Number.isInteger(highPort) && (defaultPort < lowPort || defaultPort > highPort),
    'The default port must be outside the ephemeral allocation range');
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8');
  // Mountinfo field 5 is the mount point. Require private scratch storage and no nested mounts.
  const scratch = mounts.split('\n').map(line => line.split(' ')).filter(fields => /^\/tmp(?:\/|$)/.test(fields[4] || ''));
  assert(scratch.length === 1 && scratch[0][4] === '/tmp' &&
    scratch[0][scratch[0].indexOf('-') + 1] === 'tmpfs', 'Mount /tmp as a private tmpfs with no nested mounts');
}

function startTick(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

function ownsListener(pid, port) {
  const address = '0100007F:' + port.toString(16).padStart(4, '0').toUpperCase();
  const listeners = fs.readFileSync('/proc/net/tcp', 'utf8').trim().split('\n').slice(1)
    .map(line => line.trim().split(/\s+/)).filter(row => row[1] === address && row[3] === '0A');
  if (listeners.length !== 1) return false;
  const fds = `/proc/${pid}/fd`;
  return fs.readdirSync(fds).some(fd => {
    try { return fs.readlinkSync(path.join(fds, fd)) === `socket:[${listeners[0][9]}]`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  });
}

function launch(file, argv, env, cwd) {
  const child = spawn(file, argv, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  const done = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', (rc, signal) => resolve({ rc, signal }));
  });
  function collect(previous, chunk) {
    if (previous.length + chunk.length > 8 * 1024 * 1024) {
      child.kill('SIGKILL');
      return previous;
    }
    return Buffer.concat([previous, chunk]);
  }
  child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
  child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
  child.stdin.on('error', () => {});
  return { child, done, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

function waitForClose(run, timeoutMs) {
  const deadline = new AbortController();
  const timeout = sleep(timeoutMs, null, { signal: deadline.signal, ref: false });
  return Promise.race([run.done, timeout]).finally(() => deadline.abort());
}

async function stop(run) {
  run.child.kill('SIGTERM');
  if (await waitForClose(run, 3000)) return;
  run.child.kill('SIGKILL');
  if (await waitForClose(run, 5000)) return;

  // A descendant can retain an inherited pipe even after the owned child exits.
  for (const pipe of run.child.stdio) pipe?.destroy();
  throw new Error(`PID ${run.child.pid} did not close its stdio within 5 seconds of SIGKILL`);
}

export function openSuite(archive, digest, dependencyRoot) {
  requireContainer();
  assert.match(digest || '', /^[0-9a-f]{64}$/);
  const bytes = fs.readFileSync(archive);
  assert.equal(sha256(bytes), digest, 'Subject archive digest');
  const root = fs.mkdtempSync('/tmp/telepty-compat-');
  assert.equal(fs.realpathSync(root), root);
  try {
    const copy = path.join(root, 'subject.tgz');
    fs.writeFileSync(copy, bytes, { mode: 0o600 });
    execFileSync('/usr/bin/tar', ['-xzf', copy, '-C', root]);
    const subject = path.join(root, 'package');
    const cli = path.join(subject, 'cli.js');
    const daemon = path.join(subject, 'daemon.js');
    for (const file of [cli, daemon]) assert.equal(fs.realpathSync(file), file);
    const manifest = JSON.parse(fs.readFileSync(path.join(subject, 'package.json'), 'utf8'));
    assert.equal(manifest.version, version);
    assert.equal(manifest.bin.telepty, 'cli.js');
    fs.symlinkSync(fs.realpathSync(dependencyRoot), path.join(subject, 'node_modules'), 'dir');
    const dependency = createRequire(path.join(subject, 'package.json'));
    return { root, cli, daemon, dependency, digest, close: () => fs.rmSync(root, { recursive: true, force: true }) };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const commands = new Set(['boot-capabilities', '--version', '--help', 'allow-check', 'allow-create-v1', 'allow',
  'attach', 'spawn', 'list', 'session', 'read-screen', 'inject', 'inject-bound-v1', 'injects',
  'broadcast', 'send-key', 'listen']);

export async function fixture(suite, { offline = false, prepare, sharedToken, cliFileToken = false } = {}) {
  requireContainer();
  const root = fs.mkdtempSync(path.join(suite.root, 'fixture-'));
  const home = path.join(root, 'home');
  const state = path.join(home, '.telepty');
  const cwd = path.join(root, 'work');
  const tmp = path.join(root, 'tmp');
  for (const directory of [home, state, cwd, tmp]) fs.mkdirSync(directory, { mode: 0o700 });
  const token = sharedToken ?? randomBytes(32).toString('hex');
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8', TZ: 'UTC', NODE_NO_WARNINGS: '1', TELEPTY_BIND: loopback, TELEPTY_HOST: loopback,
    TELEPTY_MACHINE_ID: 'compat-fixture', TELEPTY_NO_TAILNET_AUTO: '1', TELEPTY_AUTH_TOKEN: token, TELEPTY_CLIENT_RESTART: 'off', TELEPTY_SKIP_DAEMON_REPAIR: '1',
    TELEPTY_PORT: '0',
  };
  const children = [];
  const peers = new Map();
  const sockets = [];
  let run, port, tick, identity;
  const close = async () => {
    for (const socket of sockets) socket.terminate();
    const errors = [];
    for (const child of children.reverse()) {
      try { await stop(child); } catch (error) { errors.push(error); }
    }
    fs.rmSync(root, { recursive: true, force: true });
    if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join(' | '));
  };
  function checkHome() {
    assert.equal(fs.realpathSync(state), state, 'Fixture state was redirected');
    assert.equal(fs.realpathSync(cwd), cwd, 'Fixture cwd was redirected');
    assert.equal(fs.realpathSync(tmp), tmp, 'Fixture temp directory was redirected');
    assert.notEqual(home, os.homedir());
    assert.notEqual(state, path.join(os.homedir(), '.telepty'));
    assert(state.startsWith(suite.root + '/'), 'Fixture state falls outside the suite directory');
    assert.equal(env.HOME, home);
    assert.equal(env.USERPROFILE, home);
    assert.equal(env.TELEPTY_BIND, loopback);
    assert.equal(env.TELEPTY_HOST, loopback);
    assert.equal(env.TELEPTY_AUTH_TOKEN, token);
  }
  function checkPort() {
    checkHome();
    assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== defaultPort, 'Unsafe fixture port');
  }
  function checkListener() {
    checkPort();
    const pid = run.child.pid;
    assert.equal(startTick(pid), tick, 'Daemon PID start time changed');
    assert(ownsListener(pid, port), 'Fixture child does not own the listener');
  }
  async function request(route, { method = 'GET', body, headers = {}, auth = true } = {}) {
    checkListener();
    assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${route}`);
    const response = await fetch(`http://${loopback}:${port}${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { ...(auth ? { 'x-telepty-token': token } : {}), ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = Buffer.from(await response.arrayBuffer());
    return { status: response.status, bytes: raw, json: () => JSON.parse(raw.toString('utf8')) };
  }
  async function verify() {
    const result = await request('/api/meta');
    assert.equal(result.status, 200);
    const meta = result.json();
    assert.equal(meta.pid, run.child.pid);
    assert.equal(meta.port, port);
    assert.equal(meta.host, loopback);
    assert.equal(meta.version, version);
    assert.match(meta.instance_id, /^[A-Za-z0-9_-]{24}$/);
    if (identity) assert.equal(meta.instance_id, identity.instance_id, 'Daemon instance changed');
    return meta;
  }
  async function cliStart(args) {
    assert(commands.has(args[0]), 'Command outside this work package');
    assert.equal(fs.realpathSync(suite.cli), suite.cli);
    checkPort();
    assert.equal(env.TELEPTY_PORT, String(port));
    if (offline) {
      assert(['boot-capabilities', '--version', '--help', 'allow-check'].includes(args[0]),
        `Unexpected daemon-free CLI command: ${args[0]}`);
      assert(!fs.existsSync(path.join(state, 'daemon-state.json')), 'Unexpected daemon claim in the offline fixture');
    } else {
      await verify();
      for (const peer of peers.values()) await peer.verify();
    }
    const childEnv = { ...env };
    if (cliFileToken) delete childEnv.TELEPTY_AUTH_TOKEN;
    const child = launch(process.execPath, [suite.cli, ...args], childEnv, cwd);
    children.push(child);
    return child;
  }
  async function cli(args) {
    const child = await cliStart(args);
    child.child.stdin.end();
    const status = await waitForClose(child, 25000);
    if (!status) {
      await stop(child);
      throw new Error(`Timed out waiting for CLI command ${args[0]}`);
    }
    if (status.error) throw status.error;
    return { ...status, stdout: child.stdout, stderr: child.stderr };
  }
  async function websocket(route, headers = {}) {
    await verify();
    assert(route.startsWith('/api/') && !route.includes('\\'), `Invalid fixture route: ${route}`);
    const WebSocket = suite.dependency('ws');
    const socket = new WebSocket(`ws://${loopback}:${port}${route}`, {
      headers: { 'x-telepty-token': token, ...headers }, handshakeTimeout: 5000, followRedirects: false,
    });
    sockets.push(socket);
    const frames = [];
    socket.on('message', (data, binary) => frames.push(binary ? data : JSON.parse(data.toString())));
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.on('error', reject);
    });
    return { socket, frames };
  }
  try {
    if (cliFileToken) fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ authToken: token }), { mode: 0o600 });
    if (prepare) prepare({ env, home, state });
    checkHome();
    assert.equal(env.TELEPTY_PORT, '0');
    if (offline) {
      const { createServer } = await import('node:net');
      const reservation = createServer(socket => socket.destroy());
      await new Promise((resolve, reject) => {
        reservation.once('error', reject);
        reservation.listen(0, loopback, resolve);
      });
      port = reservation.address().port;
      await new Promise(resolve => reservation.close(resolve));
      checkPort();
    } else {
      assert.equal(fs.realpathSync(suite.daemon), suite.daemon);
      run = launch(process.execPath, [suite.daemon], env, cwd);
      children.push(run);
      port = await until(() => {
        assert(run.child.exitCode === null && run.child.signalCode === null,
          `Fixture daemon exited: ${run.stderr.toString('utf8')}`);
        const match = /daemon listening on http:\/\/127\.0\.0\.1:(\d+)\b/.exec(run.stdout.toString('utf8'));
        return match && Number(match[1]);
      }, 'daemon to announce its assigned port');
      checkPort();
      const claim = JSON.parse(fs.readFileSync(path.join(state, 'daemon-state.json'), 'utf8'));
      assert.equal(claim.pid, run.child.pid);
      assert.equal(claim.port, 0);
      assert.equal(claim.version, version);
      tick = startTick(claim.pid);
      identity = await verify();
    }
    env.TELEPTY_PORT = String(port);
    function usePeer(name, peer, credential = peer.token) {
      assert.match(name, /^[a-z]+$/);
      assert(peer.identity && peer.root.startsWith(suite.root + '/'), 'Peer must belong to this suite');
      assert.notEqual(peer.port, defaultPort);
      peers.clear();
      peers.set(name, peer);
      fs.writeFileSync(path.join(state, 'peers.json'), JSON.stringify({ peers: { [name]: {
        transport: 'http', host: loopback, port: peer.port, token: credential, machineId: name,
      } } }), { mode: 0o600 });
    }
    return { root, home, state, cwd, port, token, identity, verify, request, websocket, cli, cliStart, usePeer, close,
      get stdout() { return run?.stdout ?? Buffer.alloc(0); } };
  } catch (error) {
    await close();
    throw error;
  }
}
