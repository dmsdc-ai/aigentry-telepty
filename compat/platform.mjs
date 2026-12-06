import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const defaultPort = 3848;
export const native = process.platform !== 'linux';
export const runtimeOS = native ? 'macos' : 'linux';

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

function linuxStartTick(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

function listenersOnPort(table, port) {
  const hex = port.toString(16).padStart(4, '0').toUpperCase();
  return fs.readFileSync(table, 'utf8').trim().split('\n').slice(1)
    .map(line => line.trim().split(/\s+/)).filter(row => row[1].endsWith(':' + hex) && row[3] === '0A');
}

function linuxOwnsListener(pid, port) {
  const listeners = listenersOnPort('/proc/net/tcp', port).filter(row => row[1].startsWith('0100007F:'));
  if (listeners.length !== 1) return false;
  const fds = `/proc/${pid}/fd`;
  return fs.readdirSync(fds).some(fd => {
    try { return fs.readlinkSync(path.join(fds, fd)) === `socket:[${listeners[0][9]}]`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  });
}

function macCommand(file, args) {
  const result = spawnSync(file, args, {
    encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', TZ: 'UTC' },
  });
  assert(!result.error && result.status === 0 && result.stderr === '', `Could not inspect machine with ${file}`);
  return result.stdout;
}

function macListeners(port) {
  const [title, columns, ...rows] = macCommand('/usr/sbin/netstat', ['-an', '-p', 'tcp']).trim().split('\n');
  assert.match(title, /^Active Internet connections/);
  assert.match(columns, /^Proto\s+Recv-Q\s+Send-Q\s+Local Address\s+Foreign Address\s+\(state\)/);
  const listeners = [];
  for (const row of rows) {
    const match = /^(tcp[46]+)\s+\d+\s+\d+\s+(\S+)\.(\d+|\*)\s+\S+\s+(LISTEN|CLOSED|SYN_SENT|SYN_RCVD|ESTABLISHED|CLOSE_WAIT|FIN_WAIT_1|CLOSING|LAST_ACK|FIN_WAIT_2|TIME_WAIT)\s*$/.exec(row);
    assert(match, 'Unrecognized TCP table row');
    if (match[4] === 'LISTEN') {
      assert(/^\d+$/.test(match[3]), 'TCP listener port was not numeric');
      if (Number(match[3]) === port) listeners.push({ protocol: match[1], address: match[2] });
    }
  }
  return listeners;
}

export function portIsVacant(port) {
  if (native) return macListeners(port).length === 0;
  const ipv6 = '/proc/net/tcp6';
  return listenersOnPort('/proc/net/tcp', port).length === 0 &&
    (!fs.existsSync(ipv6) || listenersOnPort(ipv6, port).length === 0);
}

export function startTick(pid) {
  if (!native) return linuxStartTick(pid);
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid process ID');
  const start = macCommand('/bin/ps', ['-p', String(pid), '-o', 'lstart=']).trim();
  assert.match(start, /^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/, 'Unrecognized process start time');
  assert(Number.isFinite(Date.parse(start + ' UTC')), 'Invalid process start time');
  return start;
}

export function ownsListener(pid, port) {
  if (!native) return linuxOwnsListener(pid, port);
  const [endpoint, ...others] = macListeners(port);
  if (others.length || endpoint?.protocol !== 'tcp4' || endpoint.address !== '127.0.0.1') return false;
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid listener owner PID');
  const records = macCommand('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid),
    '-iTCP:' + port, '-sTCP:LISTEN', '-Fpn']).trim().split('\n');
  return records.length === 3 && records[0] === 'p' + pid && /^f\d+$/.test(records[1]) &&
    records[2] === 'n127.0.0.1:' + port;
}

export function bridgeCommand(pid) {
  if (!native) return fs.readFileSync('/proc/' + pid + '/cmdline');
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid bridge PID');
  const command = macCommand('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command=']).trim();
  assert(command.length > 0 && !command.includes('\n'), 'Unrecognized bridge command line');
  return Buffer.from(command);
}

const teleptyName = /(?:^|[\s/"'@.\\])(?:aigentry-)?telepty(?:-(?:daemon|broker|install|mcp))?(?:$|[\s/."'\\])/i;

function noMacServices(home) {
  for (const directory of [path.join(home, 'Library', 'LaunchAgents'), '/Library/LaunchAgents',
    '/Library/LaunchDaemons', '/System/Library/LaunchAgents', '/System/Library/LaunchDaemons']) {
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })) continue;
    for (const file of fs.readdirSync(directory)) {
      assert(!teleptyName.test(file), 'Found a telepty launch descriptor name');
      if (!file.endsWith('.plist')) continue;
      const xml = macCommand('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', path.join(directory, file)]);
      assert.match(xml, /<plist\b[\s\S]*<\/plist>\s*$/, 'Unrecognized launch descriptor');
      assert(!teleptyName.test(xml.replace(/<[^>]*>/g, ' ').replace(/&#(x[\da-f]+|\d+);/gi,
        (_, code) => String.fromCodePoint(code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code)))),
      'Found telepty in a launch descriptor');
    }
  }
}

export function requireEnvironment() {
  if (!native) return requireContainer();
  assert.equal(process.platform, 'darwin', 'Native compatibility requires a supported hosted OS');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Native compatibility requires GitHub Actions');
  assert.equal(process.env.CI, 'true', 'Native compatibility requires CI');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Native compatibility requires a GitHub-hosted runner');
  assert.equal(process.env.COMPAT_NATIVE_RUNNER, 'hosted-disposable', 'Native compatibility requires the cross job marker');
  const home = fs.realpathSync(os.userInfo().homedir);
  assert(!fs.lstatSync(path.join(home, '.telepty'), { throwIfNoEntry: false }), 'Found state in the real home');
  assert(!fs.lstatSync(path.join(home, '.config', 'aigentry-telepty'), { throwIfNoEntry: false }),
    'Found telepty configuration in the real home');
  const processes = macCommand('/bin/ps', ['-Aww', '-o', 'pid=', '-o', 'command=']).trim().split('\n');
  let sawSelf = false;
  for (const line of processes) {
    const row = /^\s*(\d+)\s+(\S.*)$/.exec(line);
    assert(row, 'Unrecognized process table row');
    if (Number(row[1]) === process.pid) sawSelf = true;
    assert(!teleptyName.test(row[2]), 'Found a telepty process');
  }
  assert(sawSelf, 'Process table did not include the compatibility runner');
  assert(portIsVacant(defaultPort), 'TCP 3848 already has a listener');
  noMacServices(home);
  const keys = ['first', 'last', 'hifirst', 'hilast', 'lowfirst', 'lowlast'];
  const values = macCommand('/usr/sbin/sysctl', ['-n', ...keys.map(key => 'net.inet.ip.portrange.' + key)])
    .trim().split('\n');
  assert(values.length === keys.length && values.every(value => /^\d+$/.test(value) && +value >= 1 && +value <= 65535),
    'Unrecognized ephemeral TCP port ranges');
  for (let i = 0; i < keys.length; i += 2) {
    const [a, b] = values.slice(i, i + 2).map(Number);
    assert(defaultPort < Math.min(a, b) || defaultPort > Math.max(a, b),
      'TCP 3848 must be outside every ephemeral allocation range');
  }
}

let admittedRoot;

export function enterNativeScratch() {
  requireEnvironment();
  const temp = process.env.RUNNER_TEMP;
  assert(temp && path.isAbsolute(temp), 'RUNNER_TEMP must be absolute');
  const parent = fs.realpathSync(temp);
  assert(fs.statSync(parent).isDirectory(), 'RUNNER_TEMP must be a directory');
  process.umask(0o077);
  const root = fs.mkdtempSync(path.join(parent, 'cross-'));
  try {
    macCommand('/bin/chmod', ['-N', root]);
    const stat = fs.lstatSync(root);
    assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700 &&
      fs.realpathSync(root) === root, 'Expected a private owned runner scratch directory');
    const [home, tmp, work] = ['home', 'tmp', 'work'].map(name => {
      const directory = path.join(root, name);
      fs.mkdirSync(directory, { mode: 0o700 });
      return directory;
    });
    for (const name of Object.keys(process.env)) {
      if (/^(TELEPTY|AIGENTRY)_/i.test(name)) delete process.env[name];
    }
    Object.assign(process.env, { HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home });
    process.chdir(work);
    admittedRoot = root;
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export function checkSuiteRoot(root) {
  if (!native) return requireEnvironment();
  assert(admittedRoot && root === admittedRoot && fs.realpathSync(root) === root,
    'Native suite requires its admitted scratch directory');
}
