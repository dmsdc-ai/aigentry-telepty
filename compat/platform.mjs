import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { isIP, Socket } from 'node:net';
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { caseCommandTimeout } from './case-scope.mjs';
import { evidenceSecrets } from './evidence.mjs';

export const defaultPort = 3848;
export const windows = process.platform === 'win32';
export const native = process.platform !== 'linux';
export const runtimeOS = windows ? 'windows' : native ? 'macos' : 'linux';
const windowsRoot = 'C:\\Windows';
const system32 = path.win32.join(windowsRoot, 'System32');
export const tarProgram = windows ? path.join(system32, 'tar.exe') : '/usr/bin/tar';
export const fixtureSystemEnvironment = windows ? Object.freeze({
  SystemRoot: windowsRoot,
  WINDIR: windowsRoot,
  ComSpec: path.join(system32, 'cmd.exe'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
}) : Object.freeze({});
export const systemPath = windows ? system32 : '/usr/bin:/bin';

// Only the ConPTY controls used by these fixtures: private modes, cursor position and
// movement, display and line erase, SGR attributes, and OSC 0/2 titles (BEL or ST).
const windowsPtyTitle = /\x1b\][02];([^\x1b\x07\r\n]*)(?:\x07|\x1b\\)/g;
const windowsPtyControl = /\x1b\[\?[0-9;]+[hl]|\x1b\[[0-9;]*[A-HfJK]|\x1b\[[0-9;:]*m/g;

export function windowsPtyText(output, { keepSgr = false } = {}) {
  return output.replace(windowsPtyTitle, '')
    .replace(windowsPtyControl, control => keepSgr && control.endsWith('m') ? control : '')
    .replaceAll('\r', '');
}

export function windowsPtyTitles(output) {
  return [...output.matchAll(windowsPtyTitle)].map(match => match[1]);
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

function linuxStartTick(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

function listenersOnPort(table, port) {
  const hex = port.toString(16).padStart(4, '0').toUpperCase();
  return fs.readFileSync(table, 'utf8').trim().split('\n').slice(1)
    .map(line => line.trim().split(/\s+/)).filter(row => row[1].endsWith(':' + hex) && row[3] === '0A');
}

function linuxOwnsListener(pid, port, singleIPv4) {
  const rows = listenersOnPort('/proc/net/tcp', port);
  const ipv6 = '/proc/net/tcp6';
  if (singleIPv4 && (rows.length !== 1 || fs.existsSync(ipv6) && listenersOnPort(ipv6, port).length !== 0)) return false;
  const listeners = rows.filter(row => row[1].startsWith('0100007F:'));
  if (listeners.length !== 1) return false;
  const fds = `/proc/${pid}/fd`;
  return fs.readdirSync(fds).some(fd => {
    try { return fs.readlinkSync(path.join(fds, fd)) === `socket:[${listeners[0][9]}]`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  });
}

function scrubInspectionMessage(value, ...extraRoots) {
  const roots = [os.userInfo().homedir, os.homedir(), process.env.RUNNER_TEMP, process.env.GITHUB_WORKSPACE,
    admittedRoot, ...extraRoots].filter(Boolean).flatMap(scratchSpellings);
  const { scrubText } = evidenceSecrets(...roots);
  return scrubText(value)
    .replace(/(?:[A-Za-z]:[\\/]|\\\\(?=[\w.$-]))[^\r\n"'<>|]*/g, '<path>')
    .replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 512);
}

function inspectionOutput(file, result, started) {
  const reasons = [
    result.error?.code === 'ETIMEDOUT' ? 'timed out' : result.error ? 'could not complete (' + result.error.code + ')' : '',
    result.status !== null && result.status !== 0 ? 'exit ' + result.status : '',
    result.signal ? 'signal ' + result.signal : '',
    result.stderr ? 'wrote to stderr' : '',
  ].filter(Boolean);
  if (!result.error && result.status === 0 && result.stderr === '') return result.stdout;
  const excerpt = scrubInspectionMessage(result.stderr ?? '', file);
  throw Object.assign(new Error(`Could not inspect machine with ${path.basename(file)} after ${Math.round(performance.now() - started)} ms`
    + `: ${reasons.join(', ') || 'missing command result'}${excerpt ? ' | ' + excerpt : ''}`), {
    inspectionShape: JSON.stringify({ timedOut: result.error?.code === 'ETIMEDOUT', error: Boolean(result.error),
      status: typeof result.status, signal: typeof result.signal, stderr: result.stderr ? 'nonempty' : 'empty' }),
    ...(windows ? { inspectionStatus: {
      kind: result.error?.code === 'ETIMEDOUT' ? 'timeout' : result.error ? 'spawn-error'
        : result.status ? 'nonzero-exit' : result.signal ? 'signal' : result.stderr ? 'stderr' : 'missing-result',
      exitStatus: result.status,
      ...(/^[A-Z][A-Z0-9_]{1,63}$/.test(result.error?.code ?? '') ? { code: result.error.code } : {}),
    } } : {}),
  });
}

function macCommand(file, args) {
  const started = performance.now();
  const result = spawnSync(file, args, {
    encoding: 'utf8', timeout: caseCommandTimeout(10000), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', TZ: 'UTC' },
  });
  return inspectionOutput(file, result, started);
}

function winCommand(file, args, cwd = admittedRoot ? process.cwd() : system32, timeout = 15000, checkOutput) {
  const started = performance.now();
  const result = spawnSync(file, args, {
    encoding: 'utf8', timeout: caseCommandTimeout(timeout), killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true, cwd,
    env: { ...fixtureSystemEnvironment, PATH: systemPath,
      PSModulePath: path.join(system32, 'WindowsPowerShell', 'v1.0', 'Modules'),
      ...(admittedRoot ? { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
        TMP: process.env.TMP, TEMP: process.env.TEMP } : {}) },
  });
  checkOutput?.(result);
  return inspectionOutput(file, result, started).trim();
}

const psLiteral = value => "'" + value.replace(/'/g, "''") + "'";
function powershell(script, timeout) {
  const executable = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return winCommand(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " +
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ' + script], undefined, timeout);
}

function winRows(script, timeout) {
  const output = powershell(script + '; ConvertTo-Json -InputObject @($rows) -Depth 5 -Compress', timeout);
  const rows = JSON.parse(output);
  assert(Array.isArray(rows), 'Expected a Windows inspection result array');
  return rows;
}

const winTcpState = /^(?:LISTENING|CLOSED|SYN_SENT|SYN_RECEIVED|ESTABLISHED|FIN_WAIT_1|FIN_WAIT_2|CLOSE_WAIT|CLOSING|LAST_ACK|TIME_WAIT|DELETE_TCB|BOUND)$/;

function networkRowShape(row) {
  return row.trim().split(/\s+/).slice(0, 16).map(field => {
    if (/^(?:TCP(?:v6)?|UDP|tcp[46]+|Proto|Listen|Local|Address|Foreign|State|PID)$/.test(field) ||
      winTcpState.test(field) || /^\d+(?:\/\d+)*$/.test(field)) return field.replace(/\d+/g, '#');
    if (field === '*:*') return '*:*';
    if (/^\[[^\]]+\]:\d+$/.test(field)) return '[<address>]:#';
    if (/[:.][\d*]+$/.test(field)) return field.endsWith('*') ? '<address>:*' : '<address>:#';
    return '<field>';
  }).join(' ');
}

function requireNetworkRow(condition, message, row) {
  if (condition) return;
  const shape = networkRowShape(row ?? '');
  throw Object.assign(new Error(message + ': ' + shape), { inspectionShape: shape });
}

function winListeners(port, families = ['tcp', 'tcpv6']) {
  assert(Number.isSafeInteger(port) && port > 0 && port <= 65535, 'Invalid listener port');
  const endpointPattern = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/;
  const listeners = [];
  // Windows selects one address family for each -p value. The guard needs both.
  for (const family of families) {
    const [title, header, ...rows] = winCommand(path.join(system32, 'netstat.exe'), ['-ano', '-p', family])
      .split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    requireNetworkRow(title === 'Active Connections', 'Unrecognized Windows netstat title', title);
    requireNetworkRow(/^Proto\s+Local Address\s+Foreign Address\s+State\s+PID$/.test(header ?? ''),
      'Unrecognized Windows netstat columns', header);
    for (const row of rows) {
      const [protocol, local, foreign, state, ownerText, ...extra] = row.split(/\s+/);
      const endpoint = endpointPattern.exec(local ?? '');
      const remote = endpointPattern.exec(foreign ?? '');
      const owner = Number(ownerText);
      requireNetworkRow((protocol === 'TCP' || family === 'tcpv6' && protocol === 'TCPv6') && extra.length === 0 &&
        winTcpState.test(state) && endpoint && isIP(endpoint[1] ?? endpoint[2]) && Number(endpoint[3]) <= 65535 &&
        remote && isIP(remote[1] ?? remote[2]) && Number(remote[3]) <= 65535 &&
        /^\d+$/.test(ownerText) && Number.isSafeInteger(owner) && owner <= 0xffffffff,
      'Unrecognized Windows netstat TCP row', row);
      if (state === 'LISTENING' && Number(endpoint[3]) === port) {
        listeners.push({ address: endpoint[1] ?? endpoint[2], owner });
      }
    }
  }
  return listeners;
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
  if (windows) return winListeners(port).length === 0;
  if (native) return macListeners(port).length === 0;
  const ipv6 = '/proc/net/tcp6';
  return listenersOnPort('/proc/net/tcp', port).length === 0 &&
    (!fs.existsSync(ipv6) || listenersOnPort(ipv6, port).length === 0);
}

export function macListenerCounts(port) {
  assert.equal(process.platform, 'darwin');
  const rows = macListeners(port);
  return { ipv4: rows.filter(row => row.protocol.includes('4')).length,
    ipv6: rows.filter(row => row.protocol.includes('6')).length };
}

export function startTick(pid) {
  if (!native) return linuxStartTick(pid);
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid process ID');
  assert(!windows, 'Windows fixture identity uses the owned child handle');
  const row = macCommand('/bin/ps', ['-p', String(pid), '-o', 'ppid=', '-o', 'lstart=']).trim();
  const identity = /^(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.exec(row);
  assert(identity, 'Unrecognized fixture child parent or process start time');
  assert.equal(Number(identity[1]), process.pid, 'Fixture child parent is not the harness');
  const start = identity[2];
  assert(Number.isFinite(Date.parse(start + ' UTC')), 'Invalid process start time');
  return start;
}

export function ownsListener(pid, port, { singleIPv4 = false, onMacObservation } = {}) {
  if (!native) return linuxOwnsListener(pid, port, singleIPv4);
  if (windows) {
    const rows = winListeners(port);
    return rows.length === 1 && rows[0].address === '127.0.0.1' && rows[0].owner === pid;
  }
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid listener owner PID');
  const observation = { netstat: { parsed: false, rows: {} }, lsof: { parsed: false, descriptors: 0 } };
  let endpoints, records;
  try {
    endpoints = macListeners(port);
    observation.netstat.parsed = true;
    for (const { protocol, address } of endpoints) {
      const addressClass = address === '127.0.0.1' ? 'ipv4-loopback' : address === '::1' ? 'ipv6-loopback'
        : ['*', '0.0.0.0', '::'].includes(address) ? 'wildcard' : 'other';
      const kind = protocol + '/' + addressClass;
      observation.netstat.rows[kind] = (observation.netstat.rows[kind] ?? 0) + 1;
    }
  } catch {
    // An unparsed or failed table cannot prove ownership.
  }
  try {
    const output = macCommand('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid),
      '-iTCP:' + port, '-sTCP:LISTEN', '-Fpn']).trim();
    records = output ? output.split('\n') : [];
    if (records[0] === 'p' + pid) {
      observation.lsof.descriptors = records.filter(record => /^f\d+$/.test(record)).length;
    }
    observation.lsof.parsed = records.length === 0 || (records[0] === 'p' + pid &&
      records.length === 1 + 2 * observation.lsof.descriptors &&
      records.slice(1).every((record, i) => i % 2 ? /^n\S+$/.test(record) : /^f\d+$/.test(record)));
  } catch {
    // A failed lsof invocation cannot prove ownership, including a no-match exit.
  }
  onMacObservation?.(observation);
  const endpoint = endpoints?.[0];
  const owned = observation.netstat.parsed && observation.lsof.parsed && endpoints.length === 1 &&
    endpoint.protocol === 'tcp4' && endpoint.address === '127.0.0.1' &&
    records.length === 3 && records[2] === 'n127.0.0.1:' + port;
  const expectedEndpoint = endpoints?.length === 1 && endpoint.protocol === 'tcp4' && endpoint.address === '127.0.0.1';
  if (!owned && !onMacObservation && (!observation.netstat.parsed || (expectedEndpoint && !observation.lsof.parsed))) {
    throw new Error('Could not prove macOS listener ownership | ' + JSON.stringify(observation));
  }
  return owned;
}

export function bridgeCommand(pid) {
  if (!native) return fs.readFileSync('/proc/' + pid + '/cmdline');
  assert(Number.isSafeInteger(pid) && pid > 0, 'Invalid bridge PID');
  if (windows) {
    const rows = winRows(`$rows = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=${pid}" ` +
      '| Select-Object ProcessId,CommandLine', 30000);
    assert(rows.length === 1 && rows[0].ProcessId === pid && typeof rows[0].CommandLine === 'string' &&
      rows[0].CommandLine.length > 0 && !/[\r\n\0]/.test(rows[0].CommandLine), 'Unrecognized Windows bridge command line');
    return Buffer.from(rows[0].CommandLine);
  }
  const command = macCommand('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command=']).trim();
  assert(command.length > 0 && !command.includes('\n'), 'Unrecognized bridge command line');
  // The shebang can leave argv[0] as bare "node". Pin the mapped executable independently.
  const files = macCommand('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'txt', '-Fpn']).trim().split('\n');
  const executable = fs.realpathSync(process.execPath);
  assert.equal(files[0], 'p' + pid);
  assert(files.includes('n' + executable) || files.includes('n' + process.execPath),
    'macOS bridge does not map the admitted Node executable');
  return Buffer.from(command);
}

function quoteWindowsArgument(value) {
  if (value && !/[ \t"]/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

export function assertBridgeCommand(bytes, args) {
  const command = bytes.toString('utf8');
  if (!native) {
    const [node, ...words] = command.split('\0');
    assert.equal(path.basename(node), 'node');
    assert.deepEqual(words, [...args, '']);
    return [node, ...args];
  }
  if (windows) {
    const words = [process.execPath, ...args];
    assert.equal(command, words.map(quoteWindowsArgument).join(' '), 'Unexpected hosted bridge command line');
    return words;
  }
  // ps flattens argv, including the shell script in the restart control.
  // Match the complete admitted suffix without splitting that script into words.
  const [, node, suffix] = /^(\S+) +(.+)$/.exec(command) ?? [];
  assert(node, 'Expected a macOS bridge command line');
  assert(node === 'node' || (path.isAbsolute(node) && fs.realpathSync(node) === fs.realpathSync(process.execPath)),
    'Unexpected macOS bridge argv[0]');
  assert.equal(suffix, args.join(' '), 'Unexpected macOS bridge arguments');
  return [node, ...args];
}

export function killCliPty(pty) {
  if (windows) pty.kill();
  else pty.kill('SIGKILL');
}

// The locked Windows node-pty backend owns these pipes and a Conout worker.
// Its natural-exit path closes output, while the console kill path disposes the worker.
export async function closeWindowsCliPtyHandles(pty) {
  const agent = pty._agent;
  const worker = agent?._conoutSocketWorker?._worker;
  assert(agent?.inSocket instanceof Socket && agent.outSocket instanceof Socket &&
    worker instanceof Worker, 'Unrecognized Windows CLI PTY resources');
  agent.inSocket.destroy();
  agent.outSocket.destroy();
  await worker.terminate();
  assert(agent.inSocket.destroyed && agent.outSocket.destroyed && worker.threadId === -1,
    'Windows CLI PTY resources survived disposal');
}

export function removeFixtureTree(root) {
  if (windows) return removeWindowsFixtureTree(root);
  fs.rmSync(root, { recursive: true, force: true });
}

const removalCounts = { retriedRemovals: 0, maxAttempt: 0 };

export function windowsRemovalSummary() {
  return { ...removalCounts };
}

async function removeWindowsFixtureTree(root) {
  // Node v20.20.2 lib/internal/fs/rimraf.js, _rmdirSync: the first rmdirSync
  // rethrows EBUSY before the notEmptyErrorCodes branch and its retry loop.
  // Own all eight waits on both runtimes: 100 + 200 + ... + 800 ms.
  for (let attempt = 1; ; attempt++) {
    removalCounts.maxAttempt = Math.max(removalCounts.maxAttempt, attempt);
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 0 });
      return;
    } catch (error) {
      if (attempt === 9 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      if (attempt === 1) removalCounts.retriedRemovals++;
      await sleep(attempt * 100);
    }
  }
}

export function windowsRemovalCandidates(root, startedAt) {
  if (!(windows && admittedRoot && path.resolve(root) === root && root.startsWith(admittedRoot + path.sep))) {
    return { failure: { step: 'admission', kind: 'unconfined-root' } };
  }
  // Win32_Process exposes command line, executable path and start time, but no current directory.
  // Keep paths and process IDs inside PowerShell. The two groups are leads, not proof of a handle.
  const script = String.raw`
    try {
      $processes = Get-CimInstance -ClassName Win32_Process -OperationTimeoutSec 50 -Property ProcessId,Name,CommandLine,ExecutablePath,CreationDate
    } catch { exit 31 }
    try {
      $root = ${psLiteral(root)}
      $reference = [regex]::Escape($root) + '(?=[\\\s"\x27]|$)'
      $started = [DateTimeOffset]::FromUnixTimeMilliseconds(${startedAt}).UtcDateTime
      $rows = foreach ($process in $processes) {
        if ($process.ProcessId -eq $PID -or $process.ProcessId -eq ${process.pid}) { continue }
        $command = ([string]$process.CommandLine).Replace('/', '\')
        $image = ([string]$process.ExecutablePath).Replace('/', '\')
        if ($command -match $reference -or $image -match $reference) {
          [pscustomobject]@{ name = $process.Name; kind = 'fixtureReference' }
        } elseif ($process.CreationDate -is [DateTime] -and $process.CreationDate.ToUniversalTime() -ge $started) {
          [pscustomobject]@{ name = $process.Name; kind = 'startedDuringFixture' }
        }
      }
      ConvertTo-Json -InputObject @($rows) -Compress
    } catch { exit 32 }
  `;
  let output;
  try {
    output = powershell(script, 60000);
  } catch (error) {
    const status = error.inspectionStatus ?? { kind: 'unexpected-error' };
    const step = status.exitStatus === 31 ? 'cim-query' : status.exitStatus === 32 ? 'candidate-projection' : 'powershell';
    return { failure: { step, ...status } };
  }
  const groups = { fixtureReference: new Map(), startedDuringFixture: new Map() };
  try {
    const rows = JSON.parse(output);
    if (!Array.isArray(rows)) return { failure: { step: 'decode', kind: 'unexpected-shape' } };
    for (const row of rows) {
      if (!row || !Object.hasOwn(groups, row.kind) || typeof row.name !== 'string') {
        return { failure: { step: 'decode', kind: 'unexpected-shape' } };
      }
      const name = /^[\w-][\w.-]{0,63}\.exe$/i.test(row.name) ? row.name.toLowerCase() : '<other>';
      const names = groups[row.kind];
      names.set(name, (names.get(name) ?? 0) + 1);
    }
  } catch {
    return { failure: { step: 'decode', kind: 'invalid-json' } };
  }
  return { candidates: Object.fromEntries(Object.entries(groups).map(([kind, names]) =>
    [kind, [...names].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count }))])) };
}

export function assertPrivateFixtureFile(file) {
  const stat = fs.statSync(file);
  if (!windows) {
    assert.equal(stat.mode & 0o777, 0o600);
    return;
  }
  assert(admittedRoot && file.startsWith(admittedRoot + path.sep) && fs.realpathSync(file) === file &&
    stat.isFile(), 'Expected a canonical file below Windows scratch');
  assert.equal(stat.mode & 0o777, 0o666, 'Expected the Windows writable-file mode projection');
  const result = powershell(`$file = [IO.FileInfo]::new(${psLiteral(file)}); ` +
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User; $acl = $file.GetAccessControl(); ' +
    '$rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); ' +
    'if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value ' +
    '-or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value ' +
    '-or $rules[0].FileSystemRights -ne "FullControl" -or $rules[0].AccessControlType -ne "Allow") ' +
    '{ throw "Unexpected fixture file ACL" }; "private"');
  assert.equal(result, 'private', 'Expected an owner-only fixture file');
}

export function assertTagFileMode(file) {
  if (!windows) return assertPrivateFixtureFile(file);
  const stat = fs.lstatSync(file);
  assert(admittedRoot && file.startsWith(admittedRoot + path.sep) && fs.realpathSync(file) === file &&
    stat.isFile(), 'Expected a canonical tag file below Windows scratch');
  assert.equal(stat.mode & 0o777, 0o666, 'Expected the Windows writable-file mode projection');
  const result = powershell(`$file = [IO.FileInfo]::new(${psLiteral(file)}); ` +
    '$acl = $file.GetAccessControl(); ' +
    '$rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); ' +
    '$explicit = @($rules | Where-Object { !$_.IsInherited }); ' +
    'if ($acl.AreAccessRulesProtected -or $rules.Count -eq 0 -or $explicit.Count -ne 0) ' +
    '{ throw "Expected inherited file rules only" }; "inherited"');
  assert.equal(result, 'inherited', 'Tag file access rules must come from its parent directory');
}

export function fixtureSocketAddress(state, leaf) {
  if (!windows) return path.join(state, leaf);
  const prefix = path.basename(path.dirname(path.dirname(state)));
  assert.match(prefix, /^fixture-[A-Za-z0-9]+$/);
  assert.match(leaf, /^[\w.-]+$/);
  return '\\\\.\\pipe\\telepty-compat-' + prefix + '-' + randomUUID() + '-' + leaf;
}

export function buildDiscoveryFixture(file) {
  assert(windows && admittedRoot && file.startsWith(admittedRoot + path.sep) &&
    fs.realpathSync(path.dirname(file)) === path.dirname(file) &&
    path.basename(file) === 'tailscale.exe' && !fs.lstatSync(file, { throwIfNoEntry: false }),
    'Invalid Windows discovery fixture path');
  const source = `
using System;
using System.IO;
static class Fixture {
  static int Main(string[] args) {
    if (args.Length != 2 || args[0] != "status" || args[1] != "--json") return 2;
    string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "sample.json");
    if (!File.Exists(file)) return 2;
    Console.Write(File.ReadAllText(file));
    return 0;
  }
}`;
  assert.equal(powershell(`Add-Type -TypeDefinition ${psLiteral(source)} -OutputAssembly ${psLiteral(file)} ` +
    '-OutputType ConsoleApplication', 30000), '');
}

export function scratchSpellings(root) {
  if (!windows) return [root];
  const forward = root.replaceAll('\\', '/');
  return [root, forward, forward.replace(/^([A-Za-z]):\//, (_, drive) => '/' + drive.toLowerCase() + '/')];
}

const teleptyName = /(?:^|[\s/"'@.\\])(?:aigentry-)?telepty(?:-(?:daemon|broker|install|mcp))?(?:$|[\s/."'@\\])/i;
// Tag entry points under a telepty-named package or checkout, including suffixed worktree names.
const teleptyEntry = /(?:^|[\s/"'\\])(?:[\w.@-]*[-_.])?telepty(?:[-_.@][\w.@-]+)?[/\\](?:[^\s"'\\/]+[/\\])*(?:cli\.js|daemon\.js|install\.js|mcp-server[/\\]index\.mjs)(?=$|[\s"'])/i;

function namesTeleptyProcess(value) {
  return teleptyName.test(value) || teleptyEntry.test(value);
}

function assertCleanHome(home) {
  assert(!fs.lstatSync(path.join(home, '.telepty'), { throwIfNoEntry: false }), 'Found state in the real home');
  assert(!fs.lstatSync(path.join(home, '.config', 'aigentry-telepty'), { throwIfNoEntry: false }),
    'Found telepty configuration in the real home');
}

function assertPortRange(first, count, extraPorts = []) {
  assert(Number.isSafeInteger(first) && Number.isSafeInteger(count) && first > 0 && count > 0 &&
    first + count <= 65536, 'Unrecognized ephemeral TCP port range');
  assert([defaultPort, ...extraPorts].every(port => port < first || port >= first + count),
    extraPorts.length === 0 ? 'TCP 3848 must be outside every ephemeral allocation range'
      : 'Fixture and closed proxy ports must be outside every ephemeral allocation range');
}

const inspectWindows = script => winRows(script, 60000);

function descriptorShape(value, depth = 3) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return depth ? { array: [...new Set(value.slice(0, 16)
      .map(item => JSON.stringify(descriptorShape(item, depth - 1))))].map(item => JSON.parse(item)) } : 'array';
  }
  if (depth && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 24)
      .map(([key, item]) => [key, descriptorShape(item, depth - 1)]));
  }
  return typeof value;
}

function requireDescriptor(condition, message, value) {
  if (condition) return;
  const shape = JSON.stringify(descriptorShape(value));
  throw Object.assign(new Error(message + ': ' + shape), { inspectionShape: shape });
}

function checkWindowsProfile() {
  const homes = inspectWindows('$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; ' +
    '$rows = Get-CimInstance Win32_UserProfile -Filter ("SID=\'{0}\'" -f $sid) | Select-Object SID,LocalPath');
  requireDescriptor(homes.length === 1 && /^S-1-[\d-]+$/.test(homes[0]?.SID) && typeof homes[0]?.LocalPath === 'string' &&
    path.isAbsolute(homes[0].LocalPath), 'Could not identify the account’s Windows profile', homes);
  assertCleanHome(fs.realpathSync(homes[0].LocalPath));
}

function checkWindowsEffectiveHome() {
  const effectiveHome = os.homedir();
  assert(path.isAbsolute(effectiveHome), 'The effective Windows home must be absolute');
  assertCleanHome(fs.realpathSync(effectiveHome));
}

function checkWindowsProcesses() {
  const processes = inspectWindows('$rows = Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine');
  for (const row of processes) {
    requireDescriptor(row && Number.isSafeInteger(row.ProcessId) && row.ProcessId >= 0 && typeof row.Name === 'string' && row.Name.length &&
      [row.ExecutablePath, row.CommandLine].every(value => value === null || typeof value === 'string'),
    'Unrecognized Windows process table row', row);
    if (row.ProcessId === process.pid) continue;
    assert(![row.Name, row.ExecutablePath, row.CommandLine].some(value => value && namesTeleptyProcess(value)),
      'Found a telepty process');
  }
  assert(processes.some(row => row.ProcessId === process.pid && row.ExecutablePath && row.CommandLine),
    'Process table did not include the compatibility runner');
}

function checkWindowsServices() {
  const services = inspectWindows('$rows = Get-CimInstance Win32_Service | Select-Object Name,DisplayName,PathName');
  assert(services.length > 0, 'Windows service table was empty');
  for (const row of services) {
    requireDescriptor(row && [row.Name, row.DisplayName, row.PathName].every(value => typeof value === 'string' && value.length),
      'Unrecognized Windows service descriptor', row);
    assert(![row.Name, row.DisplayName, row.PathName].some(namesTeleptyProcess), 'Found a telepty service');
  }
}

function checkWindowsTasks() {
  // Materialize the CIM action class and fields. An executable action and a COM
  // handler have different required fields. PowerShell can unwrap a singleton.
  const tasks = inspectWindows('$rows = foreach ($task in (Get-ScheduledTask)) { ' +
    '$actions = @(foreach ($action in $task.Actions) { [pscustomobject]@{ ' +
    'Kind=$action.CimClass.CimClassName; Id=$action.Id; Execute=$action.Execute; Arguments=$action.Arguments; ' +
    'WorkingDirectory=$action.WorkingDirectory; ClassId=if ($action.ClassId -is [Guid]) { [string]$action.ClassId } else { $action.ClassId }; Data=$action.Data; ' +
    'Server=$action.Server; From=$action.From; To=$action.To; Cc=$action.Cc; Bcc=$action.Bcc; ' +
    'ReplyTo=$action.ReplyTo; Subject=$action.Subject; Body=$action.Body; Attachments=$action.Attachments; ' +
    'Title=$action.Title; MessageBody=$action.MessageBody } }); ' +
    '[pscustomobject]@{ TaskName=$task.TaskName; TaskPath=$task.TaskPath; Actions=$actions } }');
  assert(tasks.length > 0, 'Windows scheduled task table was empty');
  for (const row of tasks) {
    const actions = Array.isArray(row?.Actions) ? row.Actions : [row?.Actions];
    requireDescriptor(typeof row?.TaskName === 'string' && row.TaskName.length &&
      typeof row.TaskPath === 'string' && row.TaskPath.length && actions.length > 0,
    'Unrecognized Windows scheduled task descriptor', row);
    assert(![row.TaskName, row.TaskPath].some(namesTeleptyProcess), 'Found a telepty scheduled task');
    for (const action of actions) {
      const kind = action?.Kind;
      const fields = action && Object.values(action).flat();
      const hasRequiredField = kind === 'MSFT_TaskExecAction' ? Boolean(action.Execute) :
        kind === 'MSFT_TaskComHandlerAction' ? Boolean(action.ClassId) :
        kind === 'MSFT_TaskSendEmailAction' || kind === 'MSFT_TaskShowMessageAction';
      const valid = action && !Array.isArray(action) && hasRequiredField &&
        fields.every(value => value === null || typeof value === 'string') &&
        (kind !== 'MSFT_TaskExecAction' || typeof action.Execute === 'string') &&
        (kind !== 'MSFT_TaskComHandlerAction' || typeof action.ClassId === 'string') &&
        Object.entries(action).every(([key, value]) => key === 'Attachments' || !Array.isArray(value));
      requireDescriptor(valid, 'Unrecognized Windows scheduled task descriptor', row);
      assert(!fields.some(value => value && namesTeleptyProcess(value)), 'Found a telepty scheduled task');
    }
  }
}

function checkWindowsPortRange(family) {
  const range = winCommand(path.join(system32, 'netsh.exe'), ['interface', family, 'show', 'dynamicport', 'tcp']);
  const match = /^Protocol tcp Dynamic Port Range\s*\r?\n-+\s*\r?\nStart Port\s*:\s*(\d+)\s*\r?\nNumber of Ports\s*:\s*(\d+)$/i.exec(range);
  requireNetworkRow(match, 'Unrecognized Windows ' + family + ' dynamic TCP port range', range);
  assertPortRange(Number(match[1]), Number(match[2]));
}

const windowsInspections = [
  ['Account profile', checkWindowsProfile],
  ['Effective home', checkWindowsEffectiveHome],
  ['Process table', checkWindowsProcesses],
  ['Default IPv4 TCP listener', () => assert(winListeners(defaultPort, ['tcp']).length === 0, 'TCP 3848 already has an IPv4 listener')],
  ['Default IPv6 TCP listener', () => assert(winListeners(defaultPort, ['tcpv6']).length === 0, 'TCP 3848 already has an IPv6 listener')],
  ['Service descriptors', checkWindowsServices],
  ['Scheduled task descriptors', checkWindowsTasks],
  ['IPv4 dynamic TCP range', () => checkWindowsPortRange('ipv4')],
  ['IPv6 dynamic TCP range', () => checkWindowsPortRange('ipv6')],
];

function requireCleanWindows() {
  for (const [, inspect] of windowsInspections) inspect();
}

function noMacServices(home, observe) {
  const xmlEntities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  let descriptors = 0;
  for (const directory of [path.join(home, 'Library', 'LaunchAgents'), '/Library/LaunchAgents',
    '/Library/LaunchDaemons']) {
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })) continue;
    for (const file of fs.readdirSync(directory)) {
      assert(!teleptyName.test(file), 'Found a telepty launch descriptor name');
      if (!file.endsWith('.plist')) continue;
      descriptors++;
      const xml = macCommand('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', path.join(directory, file)]);
      assert.match(xml, /<plist\b[\s\S]*<\/plist>\s*$/, 'Unrecognized launch descriptor');
      const text = xml.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos|#x[\da-fA-F]+|#\d+);/g,
        (_, entity) => xmlEntities[entity] ?? String.fromCodePoint(
          entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))));
      assert(!namesTeleptyProcess(text), 'Found telepty in a launch descriptor');
    }
  }

  const [header, ...jobs] = macCommand('/bin/launchctl', ['list']).trimEnd().split('\n');
  assert.match(header, /^PID\s+Status\s+Label$/, 'Unrecognized launchctl list header');
  for (const line of jobs) {
    const job = /^(?:-|[1-9]\d*)\s+-?\d+\s+(\S.*)$/.exec(line);
    assert(job, 'Unrecognized loaded launch job');
    assert(!teleptyName.test(job[1]), 'Found a loaded telepty launch job');
  }
  observe?.({ descriptors, loadedJobs: jobs.length });
}

function requireHostedRunner() {
  assert(process.platform === 'darwin' || windows, 'Native compatibility requires a supported hosted OS');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Native compatibility requires GitHub Actions');
  assert.equal(process.env.CI, 'true', 'Native compatibility requires CI');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Native compatibility requires a GitHub-hosted runner');
  assert.equal(process.env.COMPAT_NATIVE_RUNNER, 'hosted-disposable', 'Native compatibility requires the cross job marker');
}

export function requireEnvironment(observe, extraPorts) {
  if (!native) return requireContainer();
  requireHostedRunner();
  if (windows) return requireCleanWindows();
  const home = fs.realpathSync(os.userInfo().homedir);
  assertCleanHome(home);
  const processes = macCommand('/bin/ps', ['-Aww', '-o', 'pid=', '-o', 'command=']).trim().split('\n');
  let sawSelf = false;
  for (const line of processes) {
    const row = /^\s*(\d+)\s+(\S.*)$/.exec(line);
    assert(row, 'Unrecognized process table row');
    if (Number(row[1]) === process.pid) {
      sawSelf = true;
      continue;
    }
    assert(!namesTeleptyProcess(row[2]), 'Found a telepty process');
  }
  assert(sawSelf, 'Process table did not include the compatibility runner');
  observe?.('processes', { rows: processes.length });
  if (observe) {
    const counts = macListenerCounts(defaultPort);
    observe('listeners', counts);
    assert(counts.ipv4 + counts.ipv6 === 0, 'TCP 3848 already has a listener');
  } else {
    assert(portIsVacant(defaultPort), 'TCP 3848 already has a listener');
  }
  noMacServices(home, observe && (counts => observe('services', counts)));
  const keys = ['first', 'last', 'hifirst', 'hilast', 'lowfirst', 'lowlast'];
  const values = macCommand('/usr/sbin/sysctl', ['-n', ...keys.map(key => 'net.inet.ip.portrange.' + key)])
    .trim().split('\n');
  assert(values.length === keys.length && values.every(value => /^\d+$/.test(value) && +value >= 1 && +value <= 65535),
    'Unrecognized ephemeral TCP port ranges');
  for (let i = 0; i < keys.length; i += 2) {
    const [a, b] = values.slice(i, i + 2).map(Number);
    assertPortRange(Math.min(a, b), Math.abs(a - b) + 1, extraPorts);
  }
}

export function macProcessStart(pid) {
  assert(process.platform === 'darwin' && Number.isSafeInteger(pid) && pid > 0);
  const row = macCommand('/bin/ps', ['-p', String(pid), '-o', 'lstart=']).trim();
  assert.match(row, /^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/);
  const time = Date.parse(row + ' UTC');
  assert(Number.isFinite(time), 'Unrecognized macOS process start time');
  return time;
}

let admittedRoot;

function protectScratch(root) {
  if (!windows) {
    macCommand('/bin/chmod', ['-N', root]);
    const stat = fs.lstatSync(root);
    assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700,
      'Expected owner-only mode on runner scratch');
    return;
  }
  const result = powershell(`$dir = [IO.DirectoryInfo]::new(${psLiteral(root)}); ` +
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User; ' +
    '$acl = [Security.AccessControl.DirectorySecurity]::new(); $acl.SetOwner($sid); ' +
    '$acl.SetAccessRuleProtection($true, $false); ' +
    '$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","ContainerInherit,ObjectInherit","None","Allow")); ' +
    '$dir.SetAccessControl($acl); $actual = $dir.GetAccessControl(); ' +
    '$rules = @($actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); ' +
    'if (!$actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value ' +
    '-or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].IsInherited ' +
    '-or $rules[0].FileSystemRights -ne "FullControl" -or $rules[0].AccessControlType -ne "Allow" ' +
    '-or [int]$rules[0].InheritanceFlags -ne 3 -or $rules[0].PropagationFlags -ne "None") { throw "Unexpected scratch ACL" }; "private"');
  assert.equal(result, 'private', 'Could not verify owner-only runner scratch ACL');
}

function createNativeScratchRoot() {
  const temp = process.env.RUNNER_TEMP;
  assert(temp && path.isAbsolute(temp), 'RUNNER_TEMP must be absolute');
  const parent = fs.realpathSync(temp);
  assert(fs.statSync(parent).isDirectory(), 'RUNNER_TEMP must be a directory');
  if (!windows) process.umask(0o077);
  const root = fs.mkdtempSync(path.join(parent, 'cross-'));
  try {
    assert(fs.lstatSync(root).isDirectory() && fs.realpathSync(root) === root, 'Expected canonical runner scratch directory');
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export function enterNativeScratch() {
  requireEnvironment();
  const root = createNativeScratchRoot();
  try {
    protectScratch(root);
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

const interpreters = {};

function installedFile(file) {
  const entry = fs.statSync(file, { throwIfNoEntry: false });
  return entry?.isFile() ? fs.realpathSync(file) : undefined;
}

function findWindowsInterpreter(name, cwd) {
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(directory => path.isAbsolute(directory));
  const gitRoot = path.win32.join('C:\\Program Files', 'Git');
  const cache = 'C:\\hostedtoolcache\\windows\\Python';
  const pythonRoots = name === 'python' && fs.existsSync(cache) ? fs.readdirSync(cache)
    .filter(name => /^3\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(name => path.join(cache, name, 'x64')) : [];
  // The hosted Git Bash uses a Cygwin triple with the bundled MSYS runtime.
  const [candidates, versionPattern] = name === 'bash'
    ? [[path.join(gitRoot, 'bin'), path.join(gitRoot, 'usr', 'bin')],
      /^GNU bash, version \d+\.\d+\.\d+\(\d+\)-release \((?:x86_64|i[3-6]86|aarch64)-(?:pc|w64)-(?:cygwin|msys|mingw32|mingw64)\)$/i]
    : [pythonRoots, /^Python 3\.\d+/];
  for (const directory of [...candidates, ...pathEntries]) {
    const candidate = installedFile(path.join(directory, name + '.exe'));
    if (!candidate || path.basename(candidate).toLowerCase() !== name + '.exe' ||
      /[\\/]WindowsApps[\\/]/i.test(candidate)) continue;
    let candidateKind;
    if (name === 'bash') {
      const match = /^(.*?)[\\/]((?:usr[\\/])?bin)[\\/]bash\.exe$/i.exec(candidate);
      if (!match || !installedFile(path.join(match[1], 'cmd', 'git.exe')) ||
        !installedFile(path.join(match[1], 'usr', 'bin', 'msys-2.0.dll'))) continue;
      const location = match[2].toLowerCase().startsWith('usr') ? 'Git usr/bin' : 'Git bin';
      candidateKind = location + (candidates.includes(directory) ? ' (standard install)' : ' (PATH)');
    }
    const version = winCommand(candidate, ['--version'], cwd).split(/\r?\n/, 1)[0];
    if (candidateKind && !versionPattern.test(version)) {
      const shape = scrubInspectionMessage(version, candidate).replace(/\d/g, '#');
      const message = 'Unexpected Windows Bash version for ' + candidateKind + ': ' + (shape || '<empty>');
      throw Object.assign(new Error(message), { inspectionShape: message });
    }
    assert.match(version, versionPattern, 'Unexpected Windows ' + name + ' interpreter version');
    return { path: candidate, version };
  }
  assert.fail('Could not locate the Windows ' + name + ' consumer interpreter');
}

export function prepareConsumerInterpreters(cwd) {
  if (!windows) return undefined;
  assert(admittedRoot && cwd === process.cwd(), 'Interpreter resolution requires the admitted runner cwd');
  assert(!interpreters.bash && !interpreters.python, 'Windows consumer interpreters already resolved');
  for (const name of ['bash', 'python']) interpreters[name] = findWindowsInterpreter(name, cwd);
  return interpreters;
}

export function consumerInterpreter(name) {
  if (!windows) return { bash: '/bin/bash', python: '/usr/bin/python3' }[name];
  assert(interpreters[name], 'Windows consumer interpreter was not resolved');
  return interpreters[name].path;
}

function gitForWindowsRoot() {
  return /^(.*?)[\\/](?:usr[\\/])?bin[\\/]bash\.exe$/i.exec(consumerInterpreter('bash'))[1];
}

export function consumerEnvironment(legacy, root) {
  if (!windows) return legacy;
  const git = gitForWindowsRoot();
  const directories = [path.dirname(process.execPath), path.dirname(consumerInterpreter('python')),
    path.join(git, 'usr', 'bin'), path.join(git, 'mingw64', 'bin'), path.join(git, 'bin'),
    system32, 'C:\\ProgramData\\chocolatey\\lib\\jq\\tools'];
  return { ...legacy, ...fixtureSystemEnvironment,
    PATH: [...new Set(directories)].join(path.delimiter),
    HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root };
}

export function fixtureTool(file) {
  if (!windows) return file;
  assert(['/bin/cat', '/bin/sh', '/bin/sleep'].includes(file), 'Unexpected Windows fixture tool');
  const executable = installedFile(path.join(gitForWindowsRoot(), 'usr', 'bin', path.basename(file) + '.exe'));
  assert(executable, 'Missing Git for Windows fixture tool ' + file);
  return executable;
}

export function fixtureSearchPath() {
  return windows ? [systemPath, path.dirname(fixtureTool('/bin/sh'))].join(path.delimiter) : systemPath;
}

export function assertWindowsTerminalWitnessDirectory(directory) {
  const stat = fs.lstatSync(directory);
  assert(windows && admittedRoot && directory.startsWith(admittedRoot + path.sep) &&
    path.basename(directory) === 'stand-in-bin' && stat.isDirectory() && fs.realpathSync(directory) === directory,
  'Expected a canonical Windows terminal witness directory below scratch');
  const result = powershell(`$dir = [IO.DirectoryInfo]::new(${psLiteral(directory)}); ` +
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User; $acl = $dir.GetAccessControl(); ' +
    '$rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); ' +
    'if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value ' +
    '-or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value ' +
    '-or $rules[0].FileSystemRights -ne "FullControl" -or $rules[0].AccessControlType -ne "Allow") ' +
    '{ throw "Unexpected witness directory ACL" }; "private"');
  assert.equal(result, 'private', 'Expected an owner-only Windows terminal witness directory');
}

export function compileWindowsTerminalWitness(source, executable) {
  assert(windows && admittedRoot && source.startsWith(admittedRoot + path.sep) &&
    path.dirname(source) === path.dirname(executable) && path.basename(source) === 'cmux.cs' &&
    path.basename(executable) === 'cmux.exe' && !fs.existsSync(executable), 'Unexpected Windows terminal witness paths');
  assertWindowsTerminalWitnessDirectory(path.dirname(source));
  assertPrivateFixtureFile(source);
  assert.equal(fs.lstatSync(source).nlink, 1);
  const compiler = path.join(windowsRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  assert.equal(fs.realpathSync(compiler).toLowerCase(), compiler.toLowerCase(), 'Windows terminal witness compiler was redirected');
  assert(fs.lstatSync(compiler).isFile(), 'Expected an installed Windows terminal witness compiler');
  const compilerArgs = ['/nologo', '/noconfig', '/target:exe', '/out:' + executable, source];
  assert.equal(winCommand(compiler, compilerArgs, undefined, undefined, ({ stdout, stderr }) => {
    const lines = [stdout, stderr].flatMap(stream => stream ? stream.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/) : []);
    const codes = [...new Set(lines.flatMap(line => line.match(/\bCS\d{4}\b/g) ?? []))].sort();
    assert(lines.length === 0, `Unexpected Windows terminal witness compiler output (${lines.length} lines, codes: ${codes.join(', ') || 'none'})`);
  }), '', 'Expected empty Windows terminal witness compiler stdout');
  assertPrivateFixtureFile(executable);
  const bytes = fs.readFileSync(executable);
  assert(bytes.length >= 64 && bytes.toString('ascii', 0, 2) === 'MZ', 'Windows terminal witness did not compile to an executable');
  const header = bytes.readUInt32LE(60);
  assert(header <= bytes.length - 4 && bytes.readUInt32LE(header) === 0x4550, 'Invalid Windows terminal witness PE header');
  return bytes;
}
