import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { BlockList } from 'node:net';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { caseCommandTimeout, ownCaseResource, requestSignal } from './case-scope.mjs';
import { until, version } from './isolation.mjs';
import { evidenceSecrets } from './evidence.mjs';
import { macListenerCounts, macProcessStart, ownsListener, portIsVacant, requireEnvironment } from './platform.mjs';
import { openRegistry, prepareRegistry } from './registry.mjs';

const packageName = '@dmsdc-ai/aigentry-telepty';
const packages = [packageName, 'aigentry-telepty', 'telepty'];
const bins = ['aigentry-telepty', 'telepty', 'telepty-install', 'telepty-mcp'];
const fixedPath = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
const label = 'com.aigentry.telepty';
const loopback = '127.0.0.1';
const port = 3848;
const secondPort = 3849;
const proxyPort = 3850;
const runnerHome = '/Users/runner';
const node = fs.realpathSync(process.execPath);
const npm = path.join(path.dirname(node), 'npm');
const inspectionEnv = { PATH: fixedPath, LC_ALL: 'C', TZ: 'UTC' };
let admission;

const present = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const same = (file, target) => fs.realpathSync(file) === target;

function requireReading(condition, name, reading) {
  if (condition) return;
  console.error('Native reading ' + name + ' ' + JSON.stringify(reading));
  throw new Error('Precondition: ' + name);
}

function readToolJson(output, name, hasExpectedShape) {
  let value;
  try { value = JSON.parse(output); } catch { /* The named reading reports an invalid JSON stream. */ }
  requireReading(value !== undefined && hasExpectedShape(value), name, {
    kind: value === undefined ? 'invalid-json' : Array.isArray(value) ? 'array' : typeof value,
    rows: output ? output.split('\n').length : 0,
  });
  return value;
}

function inspect(file, args, options = {}) {
  const out = spawnSync(file, args, { encoding: 'utf8', env: inspectionEnv,
    timeout: caseCommandTimeout(15000), maxBuffer: 16 * 1024 * 1024, ...options });
  requireReading(!out.error && out.status === 0 && !out.signal && out.stderr === '' &&
    typeof out.stdout === 'string', 'native tool inspection', {
    tool: path.basename(file),
    outcome: out.error?.code === 'ETIMEDOUT' ? 'timeout' : out.error ? 'execution-error'
      : out.signal ? 'signal' : out.status !== 0 ? 'nonzero-exit' : 'unexpected-stream',
    stdout: out.stdout ? 'present' : 'empty', stderr: out.stderr ? 'present' : 'empty',
  });
  return out.stdout.trim();
}

function sweepCandidates(allowed = []) {
  const rows = inspect('/bin/ps', ['-Aww', '-o', 'pid=', '-o', 'command=']).split('\n');
  const daemonPids = [];
  const reading = { rows: rows.length, parsed: 0, kernel: 0 };
  for (const line of rows) {
    const row = /^(\d+)[ \t]+(\S.*)$/.exec(line.trimStart());
    const pid = Number(row?.[1]);
    requireReading(Number.isSafeInteger(pid), 'installer process census', reading);
    reading.parsed++;
    if (pid === 0) {
      reading.kernel++;
      continue;
    }
    // The installer scans these spellings, including a bare cli.js daemon command.
    if (/telepty-daemon|telepty daemon|cli\.js daemon/i.test(row[2]) ||
        /daemon\.js/i.test(row[2]) && /aigentry-telepty/i.test(row[2])) daemonPids.push(pid);
  }
  assert(daemonPids.every(pid => allowed.includes(pid)), 'Found an unowned installer cleanup candidate');
  return daemonPids.length;
}

function hostedStructure(scan) {
  const paths = { toolCache: 'unread', workspace: 'unread', temp: 'unread' };
  const reading = scan.hostedStructure = { account: 'unread', paths,
    ancestors: 0, runnerWorkers: 0, ancestry: 'unread' };
  try {
    reading.account = 'unverified';
    const account = os.userInfo();
    const home = fs.realpathSync(account.homedir);
    assert(account.username === 'runner' && home === runnerHome && process.getuid() > 0);
    reading.account = 'matched';

    reading.ancestry = 'unverified';
    let pid = process.ppid;
    const seen = new Set();
    while (seen.size < 64) {
      assert(Number.isSafeInteger(pid) && pid > 0 && !seen.has(pid));
      const line = inspect('/bin/ps', ['-ww', '-p', String(pid), '-o', 'ppid=', '-o', 'comm=']);
      const row = /^(\d+)[ \t]+(\S[^\r\n]*)$/.exec(line);
      assert(row);
      const parent = Number(row[1]);
      assert(Number.isSafeInteger(parent) && (pid === 1 ? parent === 0 : parent > 0));
      seen.add(pid);
      reading.ancestors = seen.size;
      if (path.basename(row[2]) === 'Runner.Worker') reading.runnerWorkers++;
      // PID 1's parent is the only accepted zero; never query it.
      if (pid === 1) break;
      pid = parent;
    }
    assert(seen.has(1) && reading.runnerWorkers > 0);
    reading.ancestry = 'matched';

    function checkDirectory(name, kind, matches) {
      paths[kind] = 'unverified';
      const value = process.env[name];
      assert(typeof value === 'string' && path.isAbsolute(value));
      const directory = fs.realpathSync(value);
      assert(fs.statSync(directory).isDirectory() && matches(directory));
      paths[kind] = 'matched';
      return directory;
    }
    const work = path.join(home, 'work');
    checkDirectory('RUNNER_TOOL_CACHE', 'toolCache', directory =>
      directory === path.join(home, 'hostedtoolcache') && node.startsWith(directory + '/'));
    const workspace = checkDirectory('GITHUB_WORKSPACE', 'workspace', directory => directory.startsWith(work + '/'));
    const temp = checkDirectory('RUNNER_TEMP', 'temp', directory => directory.startsWith(work + '/'));
    return { home, temp, workspace };
  } catch {
    throw new Error('Precondition: hosted macOS runner structure | ' + JSON.stringify(reading));
  }
}

const hostedProofFailure = 'Precondition: provider-authenticated hosted macOS job proof failed';

export function hostedProofFailureMessage(status) {
  switch (status) {
    case 20: return `${hostedProofFailure} during local job context validation`;
    case 21: return `${hostedProofFailure} during token request configuration`;
    case 22: return `${hostedProofFailure} during issuer discovery`;
    case 23: return `${hostedProofFailure} during signing key retrieval`;
    case 24: return `${hostedProofFailure} during the token request`;
    case 25: return `${hostedProofFailure} during signature and claim verification`;
    case 26: return `${hostedProofFailure}: debug flags are enabled`;
    case 27: return `${hostedProofFailure}: token request URL is missing`;
    case 28: return `${hostedProofFailure}: token request URL was rejected`;
    case 29: return `${hostedProofFailure}: token request bearer is missing`;
    case 30: return `${hostedProofFailure}: token request bearer format was rejected`;
    default: return hostedProofFailure;
  }
}

function requireHostedJobProof() {
  if (!/^[1-9][0-9]*$/.test(process.env.COMPAT_CHECK_RUN_ID ?? '')) {
    throw new Error('Precondition: hosted macOS step check-run ID is missing or invalid');
  }

  let result;
  try {
    const verifier = fileURLToPath(new URL('./github-hosted-proof.mjs', import.meta.url));
    result = spawnSync(node, [verifier], {
      shell: false,
      stdio: 'ignore',
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
  } catch {
    throw new Error(hostedProofFailure);
  }
  if (result.error || result.signal !== null) {
    throw new Error(hostedProofFailure);
  }
  if (result.status !== 0) {
    throw new Error(hostedProofFailureMessage(result.status));
  }
}

export function admitNativeLifecycle() {
  assert.equal(process.platform, 'darwin', 'Native class D requires its supported hosted OS');
  assert.equal(process.env.COMPAT_NATIVE_CLASS_D, 'hosted-lifecycle-v1', 'Native class D requires its job opt-in');
  requireHostedJobProof();
  const scan = {};
  const { home, temp, workspace } = hostedStructure(scan);
  console.log('Native hosted structure ' + JSON.stringify(scan.hostedStructure));
  requireEnvironment((kind, counts) => { scan[kind] = counts; }, [secondPort, proxyPort]);
  assert(same(os.homedir(), home) && process.getuid() > 0, 'Native class D requires the unprivileged account home');
  for (const directory of [path.join(home, 'Library'), path.join(home, 'Library/LaunchAgents')]) {
    if (present(directory)) assert(same(directory, directory) && fs.statSync(directory).isDirectory(),
      'Account LaunchAgent directory must be canonical');
  }
  assert(!present(path.join(home, '.telepty')), 'Found state in the real home');
  scan.listeners.secondary = macListenerCounts(secondPort);
  scan.listeners.proxy = macListenerCounts(proxyPort);
  assert(scan.listeners.secondary.ipv4 + scan.listeners.secondary.ipv6 === 0, 'Second fixture port already has a listener');
  assert(scan.listeners.proxy.ipv4 + scan.listeners.proxy.ipv6 === 0, 'Closed proxy port is already occupied');
  scan.processes.cleanupCandidates = sweepCandidates();
  scan.launchd = {};
  for (const scope of ['system', 'gui/' + process.getuid()]) {
    const output = inspect('/bin/launchctl', ['print', scope]);
    scan.launchd[scope === 'system' ? 'system' : 'gui'] = checkLaunchdDomain(output, scope, home);
  }

  const inherited = process.env.PATH?.split(':');
  assert(inherited?.length && inherited.every(directory => path.isAbsolute(directory)), 'Expected absolute inherited PATH entries');
  const paths = [...new Set([...inherited, ...fixedPath.split(':')])];
  for (const directory of paths) {
    assert(bins.every(bin => !present(path.join(directory, bin))), 'Found a telepty bin or shim');
  }
  const npmFile = fs.realpathSync(npm);
  assert(npmFile.startsWith(path.dirname(path.dirname(node)) + '/') && fs.statSync(npmFile).isFile(), 'Expected the matrix npm');
  const realGlobal = inspect(node, [npmFile, 'root', '-g'], { cwd: home,
    env: { ...inspectionEnv, PATH: process.env.PATH, HOME: home,
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^npm_config_(prefix|userconfig|globalconfig)$/i.test(key))),
      npm_config_logs_max: '0', npm_config_update_notifier: 'false',
      npm_config_offline: 'true', npm_config_timing: 'false', npm_config_cache: '/dev/null' } });
  requireReading(path.isAbsolute(realGlobal) && !/[\r\n]/.test(realGlobal), 'npm global root reading',
    { rows: realGlobal ? realGlobal.split('\n').length : 0, absolute: path.isAbsolute(realGlobal) });
  const roots = new Set([realGlobal, path.join(home, '.npm-global/lib/node_modules'),
    '/usr/local/lib/node_modules', '/opt/homebrew/lib/node_modules',
    ...paths.map(directory => path.resolve(directory, '../lib/node_modules'))]);
  for (const root of roots) {
    assert(packages.every(name => !present(path.join(root, name))), 'Found a global telepty package');
  }
  scan.packages = { pathDirectories: paths.length, globalRoots: roots.size };
  const tailnet = new BlockList();
  tailnet.addSubnet('100.64.0.0', 10, 'ipv4');
  assert(!Object.values(os.networkInterfaces()).flat().some(address => address.family === 'IPv4' &&
    !address.internal && tailnet.check(address.address, 'ipv4')), 'Found an address that activates tag tailnet auto-bind');
  admission = { home, temp, workspace, scan };
  return admission;
}

function nativeEvidencePaths(temp, parentRequired) {
  const parent = path.join(temp, 'native-d-evidence');
  const run = path.join(parent, 'run');
  const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
  assert(same(temp, temp) && fs.lstatSync(temp).isDirectory() &&
    (stat ? stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0 &&
      same(parent, parent) : !parentRequired) &&
    !present(run), 'Precondition: native evidence directory must be canonical and fresh');
  return { parent, run };
}

export function nativeEvidenceDestination(output) {
  assert(admission, 'Native evidence requires guarded job admission');
  const { run } = nativeEvidencePaths(admission.temp, true);
  assert.equal(output, run, 'Precondition: native evidence output must be the admitted run directory');
  return run;
}

function verifyArchive(archive, digest) {
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), digest, 'Subject archive digest');
}

async function prepareNativeRegistry() {
  const { temp, workspace } = admitNativeLifecycle();
  const { parent: evidence } = nativeEvidencePaths(temp, false);
  assert(!present(evidence), 'Precondition: native preparation evidence directory must be fresh');
  const input = path.join(temp, 'native-d-input');
  const tag = path.join(input, 'tag');
  process.umask(0o077);
  fs.mkdirSync(input);
  fs.mkdirSync(evidence);
  fs.mkdirSync(tag);
  const git = args => inspect('/usr/bin/git', args, { cwd: workspace, timeout: 60000 });
  const commit = git(['rev-parse', 'v0.11.4^{commit}']);
  requireReading(/^[a-f0-9]{40}$/.test(commit), 'tag revision reading',
    { rows: commit ? commit.split('\n').length : 0 });
  assert.equal(commit, '60c5a8be669127977acd74bd1dea618d37882fce');
  git(['diff', '--exit-code', 'v0.11.4', '--', '.', ':!compat', ':!.github/workflows/compat.yml']);
  git(['archive', '--output=' + path.join(input, 'tag.tar'), 'v0.11.4']);
  inspect('/usr/bin/tar', ['-xf', path.join(input, 'tag.tar'), '-C', tag]);
  const packed = inspect(node, [npm, 'pack', '--ignore-scripts', '--offline', '--loglevel=error', '--json', '--pack-destination', input],
    { cwd: tag, env: { ...inspectionEnv, HOME: input, PATH: path.dirname(node) + ':' + fixedPath }, timeout: 60000 });
  const pack = readToolJson(packed, 'npm pack reading', value => Array.isArray(value) && value.length === 1 &&
    typeof value[0]?.filename === 'string' && /^[\w.-]+\.tgz$/.test(value[0].filename));
  const archive = path.join(input, 'subject.tgz');
  fs.renameSync(path.join(input, pack[0].filename), archive);
  const sha256 = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  fs.writeFileSync(path.join(input, 'subject.sha256'), sha256 + '\n');
  prepareRegistry(path.join(tag, 'package-lock.json'), path.join(input, 'tarballs'));

  const preparation = prepareMatrixNodeLink();
  console.log('Native matrix Node preparation ' + JSON.stringify(preparation));
  fs.writeFileSync(path.join(input, 'matrix-node-preparation.json'), JSON.stringify(preparation), { flag: 'wx' });
  assert(preparation.verified, 'Precondition: matrix Node on LaunchAgent PATH');
}

function prepareMatrixNodeLink() {
  const link = '/usr/local/bin/node';
  const stat = fs.lstatSync(link, { throwIfNoEntry: false });
  const previous = !stat ? 'absent' : stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'directory' : 'file';
  if (previous !== 'absent' && previous !== 'link') return { previous, result: 'protected-entry', verified: false };
  const verify = file => {
    assert(fs.lstatSync(file).isSymbolicLink() && same(file, node), 'Expected a link to the matrix Node');
    assert.equal(inspect(file, ['--version']), process.version, 'Matrix Node version changed');
  };
  const owns = (file, expected) => {
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    return current?.isSymbolicLink() && current.dev === expected.dev && current.ino === expected.ino;
  };
  if (stat && fs.existsSync(link) && same(link, node)) {
    verify(link);
    return { previous, result: 'already-resolved', verified: true };
  }

  const directory = fs.mkdtempSync(path.join(path.dirname(link), '.telepty-compat-node-'));
  const staged = path.join(directory, 'next');
  const saved = path.join(directory, 'previous');
  let installed;
  let preserveBackup = false;
  try {
    fs.symlinkSync(node, staged);
    verify(staged);
    if (stat) {
      fs.symlinkSync(fs.readlinkSync(link), saved);
      assert(owns(link, stat), 'Existing Node link changed');
      const stagedStat = fs.lstatSync(staged);
      // Both links are on the same filesystem. A failed rename leaves the original link in place.
      fs.renameSync(staged, link);
      installed = stagedStat;
    } else {
      fs.symlinkSync(node, link); // Exclusive creation preserves any entry that appeared meanwhile.
      installed = fs.lstatSync(link);
    }
    verify(link);
    return { previous, result: 'linked', verified: true };
  } catch {
    if (installed) {
      preserveBackup = Boolean(stat);
      assert(owns(link, installed), 'Matrix Node link changed during verification');
      if (stat) fs.renameSync(saved, link);
      else fs.unlinkSync(link);
      preserveBackup = false;
    }
    return { previous, result: 'link-denied', verified: false };
  } finally {
    if (!preserveBackup) {
      try { fs.rmSync(directory, { recursive: true, force: true }); }
      catch { console.error('Matrix Node staging cleanup incomplete'); }
    }
  }
}

function observation(capture, label, reading, kind) {
  capture(label, { transport: 'json', bytes: Buffer.from(JSON.stringify(reading)) }, kind);
}

function managerResult(args, env, capture, name, expectedHeader) {
  const result = spawnSync('/bin/launchctl', args, { env, encoding: 'utf8', timeout: caseCommandTimeout(15000),
    maxBuffer: 16 * 1024 * 1024 });
  const header = result.stdout?.trimStart().split('\n')[0].trimEnd().replace(/[ \t]*=[ \t]*/, ' = ');
  const parsed = typeof result.stdout === 'string' && (!expectedHeader || header === expectedHeader);
  observation(capture, name, { kind: result.error ? 'execution-error' : result.status === 0 ? 'accepted' : 'refused',
    stdout: result.stdout ? 'present' : 'empty', stderr: result.stderr ? 'present' : 'empty', parsed });
  assert(result.status === 0 && !result.error && !result.signal && !result.stderr && parsed, 'Precondition: ' + name);
  return result.stdout;
}

function readProcessStart(pid) {
  try {
    return macProcessStart(pid);
  } catch {
    requireReading(false, 'macOS process start reading', { requested: 1, parsed: 0 });
  }
}

function launchdIndentColumn(indent) {
  let column = 0;
  for (const char of indent) column += char === '\t' ? 8 - column % 8 : 1;
  return column;
}

const domainEnvironmentMapping = /^[^\s=]+[ \t]*=>(?:[ \t]+.*)?$/;

function rejectedRowKind(value, environment) {
  if (domainEnvironmentMapping.test(value)) return 'environment-mapping';
  const separator = value.indexOf('=');
  if (separator < 1) return 'unknown';
  const key = value.slice(0, separator).trimEnd();
  const setting = value.slice(separator + 1).trimStart();
  if (!setting || setting.startsWith('>')) return 'unknown';
  if (setting === '{' || setting === '{}') {
    if (key === 'services') return 'services';
    if (environment.test(key)) return 'environment';
    return 'other-block';
  }
  if (key === 'handle') return 'handle';
  if (key === 'properties') return 'properties-scalar';
  return 'other-assignment';
}

const domainField = /^([a-z][a-z0-9 -]*?)[ \t]*=[ \t]*(\S.*)$/;
// A row of some block, under whatever name the build gave it: one name and
// one value. Anything else in a block is a line this reader cannot account
// for, and is refused rather than passed over.
const domainSettingRow = /^[^=\s][^=]*=/;
const domainBlock = /^([^=]+?)[ \t]*=[ \t]*\{(\})?$/;
const domainServiceRow = /^(?:\d+|-)[ \t]+(?:-?\d+|-)[ \t]+\S.*$/;
// A record in a printed table, in the one geometry a recorded listing shows:
// a hexadecimal or decimal lead, three or more columns, and tab-stop padding
// between them — a tab, or a run of two or more spaces. No `=` and no `=>`
// anywhere in the row: a row carrying a separator is a setting or a field and
// is never read as a record. Prose, single-space columns and two-column rows
// are left unresolved, as they were.
const domainRecordRow =
  /^(?:0[xX][0-9a-fA-F]+|\d+)(?:(?:\t[ \t]*| {2,})[^=\s][^=]*){2,}$/;

// Look beyond the first error for structural collisions, even when the
// corrected row itself would fail. Ignore names inside subsequent blocks.
function assignmentEvidence(lines, index, value, indent, anchored, fields, sections, environment) {
  const key = value.slice(0, value.indexOf('=')).trimEnd();
  let role = 'optional';
  if (!domainField.test(value)) role = 'invalid';
  else if (/environment/i.test(key) || key === 'services') role = 'reserved';
  else if (key === 'type') role = 'required-type';
  else if (key === 'service count') role = 'required-count';

  let duplicate = fields.has(key);
  let blockConflict = sections.has(key);
  let depth = 0;
  let table = false;
  for (let i = index + 1; i < lines.length; i++) {
    const row = lines[i].trim();
    if (row === '}') {
      if (!depth) break;
      depth--;
      continue;
    }
    // Table contents are opaque even when a value ends in an opening delimiter.
    if (depth && table) continue;
    const block = domainBlock.exec(row);
    if (block) {
      if (!depth) {
        const name = block[1].trim();
        if (name === key) blockConflict = true;
        table = name === 'services' || environment.test(name);
      }
      if (!block[2]) depth++;
    } else if (!depth && domainField.exec(row)?.[1] === key) {
      duplicate = true;
    }
  }
  const pattern = indent === '\t\t' ? 'tabs' : indent === '\t \t' ? 'mixed-tab-stop'
    : indent === ' '.repeat(16) ? 'spaces' : 'other';
  return { role, duplicate, blockConflict, pattern, alignment: 'next-level',
    widthSource: anchored ? 'services-opener' : 'minimum-indent' };
}

// Describe formatting only. Never tokenize table payloads or emit input substrings.
function traceSyntax(row, parent) {
  if (!row) return 'blank';
  if (row === '}') return 'close';
  if (parent === 'services') return domainServiceRow.test(row) ? 'service-record' : 'service-fragment';
  if (parent === 'environment') {
    return domainEnvironmentMapping.test(row) ? 'environment-record' : 'environment-fragment';
  }
  const separator = row.indexOf('=');
  if (separator < 0) {
    if (row === '{') return 'bare-open';
    if (row === '[' || row === '(') return 'list-open';
    if (/^[\])],?$/.test(row)) return 'list-close';
    if (/^(?:[-*][ \t]+|\d+[.)][ \t]+)|,$/.test(row)) return 'list-item';
    if (/^\||[|\\]$/.test(row)) return 'continuation';
    if (row.includes('\t')) return 'tabular';
    return /\s/.test(row) ? 'no-separator' : 'bare-token';
  }
  const rhs = row.slice(separator + 1).trimStart();
  if (!rhs) return 'empty-assignment';
  if (rhs.startsWith('>')) return 'arrow';
  if (rhs === '{' || rhs === '{}') {
    const key = row.slice(0, separator).trimEnd();
    const group = key === 'services' ? 'services'
      : /^(?:(?:inherited|default) )?environment$/.test(key) ? 'environment' : 'map';
    return group + (rhs === '{' ? '-open' : '-empty');
  }
  if (rhs === '[' || rhs === '(') return 'list-open';
  return rhs.includes(' | ') ? 'flag-list' : 'scalar';
}

function traceRow(line, parent) {
  if (line.length > 4096) return { syntax: 'limited' };
  const indent = /^[ \t]*/.exec(line)[0];
  const whitespace = !indent ? 'none' : !indent.includes(' ') ? 'tabs'
    : !indent.includes('\t') ? 'spaces' : 'mixed';
  const syntax = traceSyntax(line.slice(indent.length).trimEnd(), parent);
  return { syntax, whitespace };
}

// Shape hypotheses only. A value shape alone never establishes a field grammar.
function scalarShape(key, value) {
  let shape = 'unknown';
  if (/^\d{1,20}$/.test(value)) shape = 'decimal';
  else if (/^0x[\da-fA-F]{1,16}$/.test(value)) shape = 'hex';
  else if (/^\d{1,12}\.\d{1,9}$/.test(value)) shape = 'fraction';
  else if (/^\d{1,12}(?:\.\d{1,9})? ?(?:ns|us|ms|s|sec|seconds|minutes|hours)$/.test(value)) shape = 'duration';
  else if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z| ?[+-]\d\d:?\d\d)?$/.test(value)) shape = 'timestamp';
  else if (/^\d+:\d\d:\d\d(?:\.\d+)?$/.test(value)) shape = 'clock';
  else if (/^(?:\d+ \(0x[\da-fA-F]+\)|0x[\da-fA-F]+ \(\d+\)|\d+:\d+|<[\w.-]+>|\[\d+\])$/.test(value)) shape = 'structured';

  let family = 'unknown';
  if (/^(?:uid|asid|creator pid|security session id)$/.test(key) && /^\d{1,10}$/.test(value)) family = 'numeric';
  if (/^(?:active count|request count|port count|endpoint count|service loads)$/.test(key) &&
      /^\d{1,10}$/.test(value)) family = 'counter';
  if (/^(?:execution time|idle time|last exit time|time since boot)$/.test(key) &&
      /^\d{1,12}(?:\.\d{1,6})?(?: (?:ns|us|ms|s))?$/.test(value)) family = 'timing';
  return { shape, family };
}

function recordShape(table, row) {
  const columns = row.split(/[ \t]+/, 6);
  const flags = columns.slice(1, -1).some(token => /^[A-Z-]{1,12}$/.test(token)) ? 'letters'
    : columns.some(token => /^\[[A-Za-z+-]+\]$/.test(token)) ? 'bracketed' : 'none';
  let format = 'unknown';
  if (/^(?:\d+[ \t]+)?(?:system|(?:gui|user|pid|session)\/\d+)$/.test(row)) format = 'domain';
  else if (/^(?:0x[\da-fA-F]+|\d+)[ \t]+(?:[A-Z-]+[ \t]+)?[a-zA-Z][\w.-]*$/.test(row)) format = 'endpoint';
  else if (/^\d+[ \t]+0x[\da-fA-F]+[ \t]+<[\w.-]+>$/.test(row)) format = 'object';
  else if (/^0x[\da-fA-F]+[ \t]+0x[\da-fA-F]+$/.test(row)) format = 'hex';
  else if (/^\d+[ \t]+-?\d+(?:[ \t]+\d+)?$/.test(row)) format = 'numeric';
  else if (/^(?:\d+|-)[ \t]+(?:-?\d+|-)[ \t]+[a-zA-Z][\w.-]*$/.test(row)) format = 'service';
  // Decimal + system and decimal + dash + label each fit two grammars.
  const ambiguous = /^\d+[ \t]+(?:system|-[ \t]+[a-zA-Z][\w.-]*)$/.test(row);
  if (ambiguous) format = 'ambiguous';
  const family = ambiguous || format === 'domain' && !/^(?:subdomains|domains)$/.test(table) ||
    format === 'endpoint' && !/^(?:ports|endpoints)$/.test(table) || format === 'service'
    ? 'unknown' : format;
  const lead = /^0x[\da-fA-F]+$/.test(columns[0]) ? 'hex' : /^\d+$/.test(columns[0]) ? 'decimal'
    : columns[0] === '-' ? 'dash' : 'other';
  return { format, family, lead, flags, columns: columns.length > 5 ? 'many' : columns.length };
}

// Recover by lexical nesting after column errors. Later faults may cascade.
// The parser already checked the envelope and anchored width at eight.
// No names, token offsets, environment findings or corrected input escape.
function refusalStructure(first, second) {
  let limited = false;
  const environment = /^(?:(?:inherited|default) )?environment$/;
  const stack = [], fields = new Map(), sections = new Set(), failures = new Set();
  let services = 0, security = false, scalar, record, sibling, unknown = 0, extraIndent = 0;
  function visit(index, line) {
    if (limited) return;
    if (/[^\t -~]/.test(line)) {
      limited = true;
      return;
    }
    const row = line.trim();
    const afterSecurity = security;
    security = false;
    if (!row) return;
    const prefix = /^[ \t]*/.exec(line)[0];
    const col = launchdIndentColumn(prefix);
    const depth = stack.length, parent = stack.at(-1);
    if (!prefix) failures.add('missing-indent');
    if (row === '}') {
      if (!depth || col !== 8 * depth) failures.add('invalid-close-indent');
      else security = depth === 1 && parent === 'security context';
      stack.pop();
      return;
    }
    const expected = 8 * (depth + 1);
    const service = depth === 1 && parent === 'services';
    if (index !== first && index !== second && (col < expected || (!service && col >= expected + 8))) {
      extraIndent = Math.min(31, extraIndent + 1);
      failures.add('invalid-child-indent');
    }
    if (environment.test(parent)) {
      if (!domainEnvironmentMapping.test(row)) failures.add('environment-row');
      return;
    }
    if (service) {
      if (domainServiceRow.test(row)) services++;
      else failures.add('service-row');
      return;
    }
    const opening = domainBlock.exec(row);
    if (opening) {
      const key = opening[1].trim();
      if (col !== expected) failures.add('invalid-block-indent');
      if (!depth) {
        if (sections.has(key) || fields.has(key) || (/environment/i.test(key) && !environment.test(key))) {
          failures.add('top-level-block');
        }
        sections.add(key);
      } else if (/environment/i.test(key) || /^(?:type|handle|service count|services)$/i.test(key)) {
        failures.add('nested-block');
      }
      if (!opening[2]) stack.push(key);
      if (stack.length > 32) limited = true;
    } else if (!depth) {
      const field = domainField.exec(row);
      if (!field || field[2].startsWith('>') || /environment/i.test(field[1]) ||
          fields.has(field[1]) || sections.has(field[1])) failures.add('top-level-field');
      else fields.set(field[1], field[2]);
      if (index === first && field) scalar = { ...scalarShape(field[1], field[2]), afterSecurity };
    } else {
      if (/^[^=]*environment[^=]*=|^[^=]*=>|^(?:type|handle|service count|services)[ \t]*=/i.test(row)) {
        failures.add('nested-row');
      }
      if (row.includes('=')) return;
      const shape = recordShape(parent, row);
      if (shape.family === 'unknown') unknown = Math.min(31, unknown + 1);
      if (index !== second && index !== second + 1) return;
      const starts = Array.from(line.matchAll(/\S+/g)).slice(0, 6).map(m => launchdIndentColumn(line.slice(0, m.index)));
      const padding = /^(?:\t\t)? +$/.test(prefix) ? 'spaces' : /^\t\t\t+ *$/.test(prefix) ? 'tab-stop' : 'mixed';
      const sample = { ...shape, padding, starts };
      if (index === second) record = { ...sample,
        table: parent === 'domains' ? 'domains' : parent === 'subdomains' ? 'subdomains'
          : parent === 'ports' ? 'ports' : parent === 'endpoints' ? 'endpoints' : 'other' };
      else sibling = sample;
    }
  }
  function finish() {
    if (limited) return { scan: 'limited' };
    if (stack.length) failures.add('unclosed-block');
    if (fields.get('type') !== 'system') failures.add('type-field');
    if (!/^\d+$/.test(fields.get('handle') ?? '')) failures.add('handle-field');
    const count = fields.get('service count') ?? '';
    if (!/^\d+$/.test(count)) failures.add('service-count-field');
    else if (Number(count) !== services) failures.add('service-count-mismatch');
    if (!sections.has('services')) failures.add('services-block-missing');
    if (![...sections].some(key => environment.test(key))) failures.add('environment-block-missing');
    if (!scalar || !record) {
      return { scan: 'unresolved', scalar: scalar ?? null, unknown, extraIndent, failures: [...failures] };
    }
    const { starts, ...focus } = record;
    const aligned = focus.columns !== 'many' && sibling?.starts.length === starts.length && starts.every((n, i) => n === sibling.starts[i]);
    const paired = aligned && focus.family !== 'unknown' && focus.family === sibling.family &&
      focus.lead === sibling.lead && focus.flags === sibling.flags && focus.padding === sibling.padding;
    // Only discount the immediately adjacent sibling's extra column when
    // testing the paired layout. Keep the strict fault in the evidence.
    const pairOnly = paired && extraIndent === 1 && failures.size === 1 && failures.has('invalid-child-indent');
    const remainder = failures.size === 0 ? 'clear' : pairOnly ? 'paired-indent-only' : 'invalid';
    return { scan: 'complete', remainder, scalar, record: focus, sibling: sibling ? {
      family: sibling.family, columns: sibling.columns, padding: sibling.padding,
      column: sibling.starts[0] > 256 ? 'overflow' : sibling.starts[0], aligned, paired,
    } : null, unknown, extraIndent, failures: [...failures] };
  }
  return { visit, finish };
}

function assignmentTrace(first, replay, { lines, index, parent }) {
  // Track standalone formatting delimiters. A budget limit or ambiguous boundary ends
  // inference, leaving the actual parser's two observations authoritative.
  const stack = [];
  let balance = 'limited';
  let remaining = 2 ** 20;
  const windows = [[], []];
  const centers = [first, index];
  // Share the bounded walk. A formatting mismatch ends window inference
  // independently of the structural checks on the remaining rows.
  const structure = parent === 'map' ? refusalStructure(first, index) : null;
  let tracing = true, scanned = 0;
  for (let i = 0; i < Math.min(lines.length, 32768); i++) {
    remaining -= lines[i].length + 1;
    if (remaining < 0 || lines[i].length > 4096) break;
    scanned++;
    structure?.visit(i, lines[i]);
    if (!tracing) continue;
    const current = stack.at(-1) ?? 'root';
    const row = lines[i].trim();
    const syntax = traceSyntax(row, current);
    for (const [slot, center] of centers.entries()) {
      if (Math.abs(i - center) <= 3) windows[slot].push(syntax);
    }
    if (syntax === 'close' || syntax === 'list-close') {
      if (!stack.length) {
        balance = 'unmatched-close';
        tracing = false;
        continue;
      }
      const expected = current === 'square' ? ']' : current === 'round' ? ')' : '}';
      if (row[0] !== expected) {
        balance = 'mismatched';
        tracing = false;
        continue;
      }
      stack.pop();
    } else if (syntax === 'list-open') {
      if (stack.length >= 32) { tracing = false; continue; }
      stack.push(row.endsWith('[') ? 'square' : 'round');
    } else if (syntax === 'bare-open' || syntax === 'map-open' ||
        syntax === 'services-open' || syntax === 'environment-open') {
      if (stack.length >= 32) { tracing = false; continue; }
      stack.push(syntax === 'services-open' ? 'services'
        : syntax === 'environment-open' ? 'environment' : 'map');
    }
    if (i === lines.length - 1) balance = stack.length ? 'unclosed' : 'balanced';
  }
  function context(center, slot, group, role, depth, expected, observed) {
    const offset = Math.min(3, center);
    const sequence = windows[slot];
    const size = offset + 1 + Math.min(3, lines.length - center - 1);
    const row = traceRow(lines[center], group);
    while (sequence.length < size) sequence.push('limited');
    sequence[offset] = row.syntax;
    return { parent: group, role, depth: depth > 32 ? 'overflow' : depth,
      expected: expected > 256 ? 'overflow' : expected,
      observed: observed > 256 ? 'overflow' : observed,
      whitespace: row.whitespace ?? 'limited', syntax: row.syntax,
      start: center <= 3, stop: center + 4 >= lines.length,
      before: sequence.slice(0, offset), after: sequence.slice(offset + 1) };
  }
  return {
    first: context(first, 0, 'root', 'optional', 0, 8, 16),
    second: context(index, 1, parent, parent === 'root' ? 'field' : parent === 'map' ? 'nested' : 'record',
      replay.stackDepth, replay.expectedChildColumn, replay.observedColumn),
    distance: index === first + 1 ? 'adjacent' : index <= first + 3 ? 'near' : 'distant',
    balance,
    ...(structure && { structure: scanned === lines.length ? structure.finish() : { scan: 'limited' } }),
  };
}

/** The column the root's own fields are printed at, or `null`.
 *
 * A single field one level deeper than the opener is ambiguous — it reads as
 * well as a row of a block that was not seen — and stays refused. A whole
 * root printed at the next tab stop is a layout: every field agrees on it,
 * no field sits at the opener's column, and the required fields are among
 * them. Nothing here is read for content; only columns are counted.
 */
function rootFieldColumn(lines, width) {
  if (!Number.isFinite(width) || width <= 0) return null;
  const columns = new Set();
  const required = new Set();
  let depth = 0;
  for (const line of lines) {
    const [, indent, value] = /^([ \t]+)(\S.*)$/.exec(line.trimEnd()) ?? [];
    if (!indent) continue;
    const column = launchdIndentColumn(indent);
    if (value === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    const opening = domainBlock.exec(value);
    if (depth === 0 && !opening) {
      columns.add(column);
      const row = domainField.exec(value);
      if (row && ['type', 'handle', 'service count'].includes(row[1])) required.add(row[1]);
    }
    if (opening && !opening[2] && column <= width) depth++;
  }
  // Every root field at the next tab stop, and the three the envelope must
  // carry among them. One field there on its own stays ambiguous.
  return columns.size === 1 && columns.has(width * 2) && required.size === 3 ? width * 2 : null;
}

export function readLaunchdDomain(output, scope, homeMatches) {
  const probe = {};
  const reading = parseLaunchdDomain(output, scope, homeMatches, probe);
  if (probe.evidence) {
    // Only the column changes. Never forward caller callbacks or probe findings.
    const position = {};
    const replay = parseLaunchdDomain(output, scope, () => true, null, probe.index, position);
    reading.assignment = { ...probe.evidence, corrected: replay.reason ?? 'valid' };
    if (replay.reason === 'invalid-child-indent') {
      reading.assignment.nextRowKind = replay.rowKind;
      const { role, pattern, widthSource, duplicate, blockConflict } = probe.evidence;
      if (replay.rowKind === 'unknown' && role === 'optional' && pattern === 'tabs' &&
          widthSource === 'services-opener' && !duplicate && !blockConflict && position.index > probe.index) {
        try {
          reading.assignment.trace = assignmentTrace(probe.index, replay, position);
        } catch {
          // Preserve the refusal without exposing a diagnostic error.
        }
      }
    }
  }
  return reading;
}

function parseLaunchdDomain(output, scope, homeMatches, probe, correctedIndex = -1, position = null) {
  const lines = output.split('\n');
  const reading = { blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
    reason: null };
  // Counted outside the reading: a listing with no table of records answers
  // exactly as it did before, key for key.
  let records = 0;
  let stage = 'header';
  const matches = new Set();
  const stack = [];
  const fields = new Map();
  const sections = new Set();
  const environment = /^(?:(?:inherited|default) )?environment$/;
  // The one block read as a table of records, and the one column the root's
  // own fields are printed at. Each is fixed by the first row that uses it,
  // so a listing cannot change its mind halfway and still be read.
  let tableBlock = null;
  // What each block turned out to hold. A block is records or settings,
  // never a mixture: a reader that accepts both in one block cannot say
  // which rows it enumerated and which it only counted.
  const blockKind = new Map();

  /** The kinds a name carries, wherever the name was printed.
   *
   * A setting that would refuse admission as `KEY => value` refuses it as a
   * column, a service label or a row of some inner block too: the question
   * is whether the manager carries a name that reaches a launched daemon,
   * and the shape it was printed in is not an answer to that. A `HOME` with
   * no readable value cannot be shown to be the account's own, so it counts;
   * not observed is never the same as observed to be fine. Only kinds are
   * kept — never a name and never a value.
   */
  function noteName(key, setting, valued) {
    if (key === 'HOST' || key === 'PORT') matches.add('bind');
    if (key.startsWith('TELEPTY_')) matches.add('telepty');
    if (key === 'NODE_OPTIONS' || key.startsWith('DYLD_')) matches.add('loader');
    if (key === 'HOME' && (!valued || !homeMatches(setting))) matches.add('home');
  }

  /** One token as the name it is: padding, quoting and case are not part of
   *  a name, and a listing may print any of the three however it likes. */
  function normaliseToken(token) {
    return token.trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim().toUpperCase();
  }

  /**
   * Every token of a line, looked at once, before any branch decides what
   * that line is.
   *
   * Asking each branch to look for names finds names only where a branch
   * already looks, and a listing chooses its own rows: the same name can
   * arrive as a setting in any block at any depth, as a column of a table,
   * or as the label of a service. Where a name was printed with a value that
   * value is weighed; a token on its own carries none.
   */
  function noteNamesIn(line) {
    {
      const text = line.trimEnd();
      // One line's own shape decides which of its tokens carries a value:
      // the name on the left of `=>` or `=`, and no other. A token printed
      // with no value of its own is weighed as what it is — a name nobody
      // showed a value for.
      const row = /^[ \t]*(.+?)[ \t]*=>(?:[ \t]+([\s\S]*))?$/.exec(text) ??
        /^[ \t]*([^=]+?)[ \t]*=[ \t]*([\s\S]*)$/.exec(text);
      const named = row ? normaliseToken(row[1]) : null;
      if (named) noteName(named, row[2] ?? '', true);
      for (const token of text.trim().split(/[ \t]+/)) {
        const key = normaliseToken(token);
        if (key && key !== named) noteName(key, '', false);
      }
    }
  }

  try {
    assert(scope === 'system' || /^gui\/[0-9]+$/.test(scope));
    assert(lines.shift()?.replace(/[ \t]*=[ \t]*/, ' = ') === scope + ' = {');
    stage = 'footer';
    assert(lines.pop() === '}');
    // The services opener gives the top-level column without using padded rows.
    // When it is absent, keep parsing so the missing block can be diagnosed.
    let serviceColumn = Infinity;
    let firstColumn = Infinity;
    for (const line of lines) {
      const [, indent, value] = /^([ \t]+)(\S.*)$/.exec(line.trimEnd()) ?? [];
      if (!indent) continue;
      const column = launchdIndentColumn(indent);
      firstColumn = Math.min(firstColumn, column);
      if (/^services[ \t]*=[ \t]*\{(?:\})?$/.test(value)) {
        serviceColumn = Math.min(serviceColumn, column);
      }
    }
    const width = Number.isFinite(serviceColumn) ? serviceColumn : firstColumn;
    const rootColumn = rootFieldColumn(lines, width);
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      // Before this line is a row of anything: its tokens as names.
      noteNamesIn(line);
      stage = 'missing-indent';
      const [, indent, value] = /^([ \t]+)(\S.*)$/.exec(line.trimEnd()) ?? [];
      assert(indent);
      const column = index === correctedIndex ? width : launchdIndentColumn(indent);
      if (value === '}') {
        stage = 'invalid-close-indent';
        assert(stack.length > 0 && column === width * stack.length);
        stack.pop();
        continue;
      }
      const childColumn = width * (stack.length + 1);
      const serviceRow = stack.length === 1 && stack[0] === 'services';
      // A build may print a block of records the way it prints the service
      // table: aligned columns, no separator anywhere in the row, padded past
      // the column its block's children start at. Such a block is read as
      // records and counted; it is never read as settings, and a block that
      // mixes records with anything else is still refused below.
      const tableRow = stack.length === 1 && !serviceRow && !environment.test(stack[0]) &&
        domainRecordRow.test(value) && (tableBlock === null || tableBlock === stack[0]);
      // A build may also print the root's own fields one whole level deeper
      // than the opener that fixes the column. That is a layout, not a
      // malformation — provided every root field agrees on it.
      const rootField = stack.length === 0 && rootColumn !== null && column === rootColumn &&
        !domainBlock.test(value);
      stage = 'invalid-child-indent';
      const validChildIndent = rootField ||
        (column >= childColumn && (serviceRow || tableRow || column < childColumn + width));
      if (!validChildIndent) {
        reading.stackDepth = stack.length;
        reading.expectedChildColumn = childColumn;
        reading.observedColumn = column;
        reading.rowKind = rejectedRowKind(value, environment);
        if (position) {
          position.lines = lines;
          position.index = index;
          position.parent = serviceRow ? 'services' : environment.test(stack.at(-1) ?? '') ? 'environment'
            : stack.length ? 'map' : 'root';
        }
        if (probe && scope === 'system' && !stack.length && childColumn === 8 &&
            column === 16 && reading.rowKind === 'other-assignment') {
          probe.index = index;
          probe.evidence = assignmentEvidence(lines, index, value, indent,
            Number.isFinite(serviceColumn), fields, sections, environment);
        }
      }
      assert(validChildIndent);
      if (environment.test(stack.at(-1) ?? '')) {
        stage = 'environment-row';
        // The names themselves were read by the token pass, in every shape
        // they can be printed in; this branch only counts the rows.
        assert(/^([^\s=]+)[ \t]*=>(?:[ \t]+(.*))?$/.test(value));
        reading.variables++;
        continue;
      }
      if (serviceRow) {
        stage = 'service-row';
        assert(domainServiceRow.test(value));
        reading.services++;
        continue;
      }
      if (tableRow) {
        // Counted, and read for the one thing this reader is for: a name
        // that would refuse admission as a setting refuses it here too.
        // Nothing else is interpreted and nothing is carried out.
        stage = 'mixed-block';
        assert(blockKind.get(stack[0]) !== 'settings');
        stage = 'record-row';
        blockKind.set(stack[0], 'records');
        tableBlock = stack[0];
        records++;
        continue;
      }
      const opening = domainBlock.exec(value);
      if (opening) {
        stage = 'invalid-block-indent';
        assert(column === childColumn);
        stage = stack.length === 0 ? 'top-level-block' : 'nested-block';
        const key = opening[1].trim();
        assert(key);
        if (stack.length === 0) {
          assert(!sections.has(key) && !fields.has(key));
          sections.add(key);
          if (environment.test(key)) reading.blocks++;
          else assert(!/environment/i.test(key));
        } else assert(!/environment/i.test(key) && !/^(?:type|handle|service count|services)$/i.test(key));
        if (!opening[2]) stack.push(key);
      } else if (stack.length === 0) {
        stage = 'top-level-field';
        const row = domainField.exec(value);
        assert(row && !row[2].startsWith('>') && !/environment/i.test(row[1]) &&
          !fields.has(row[1]) && !sections.has(row[1]));
        fields.set(row[1], row[2]);
      } else {
        if (stack.length === 1) {
          stage = 'mixed-block';
          assert(blockKind.get(stack[0]) !== 'records');
          blockKind.set(stack[0], 'settings');
        }
        // A row of a block is a setting, or it is a line this reader cannot
        // account for. Passing such a line over would let a listing carry
        // anything at all behind one unreadable row, and the reading would
        // still say it read the listing.
        // A block's row is a setting, or a row printed in one of the shapes
        // this reader knows — a service row, a record row. Anything else is
        // a line it cannot account for, and passing such a line over would
        // let a listing carry anything at all behind one unreadable row
        // while the reading still said it read the listing.
        stage = 'line-unread';
        assert(domainSettingRow.test(value) || domainServiceRow.test(value) ||
          domainRecordRow.test(value));
        stage = 'nested-row';
        assert(!/^[^=]*environment[^=]*=/i.test(value) && !/^[^=]*=>/.test(value) &&
          !/^(?:type|handle|service count|services)[ \t]*=/i.test(value));
      }
    }
    stage = 'unclosed-block';
    assert(stack.length === 0);
    stage = 'type-field';
    assert(scope === 'system' ? fields.get('type') === 'system' : ['gui', 'login'].includes(fields.get('type')));
    stage = 'handle-field';
    assert(/^\d+$/.test(fields.get('handle') ?? ''));
    stage = 'service-count-field';
    assert(/^\d+$/.test(fields.get('service count') ?? ''));
    stage = 'services-block-missing';
    assert(sections.has('services'));
    stage = 'service-count-mismatch';
    assert(Number(fields.get('service count')) === reading.services);
    stage = 'environment-block-missing';
    assert(reading.blocks > 0);
    reading.parsed = true;
  } catch {
    reading.reason = stage;
  }
  if (records > 0) reading.records = records;
  reading.matchingKinds = [...matches].sort();
  reading.registrationPresent = /com\.aigentry\.telepty|\btelepty-daemon\b/i.test(output);
  return reading;
}

function checkLaunchdDomain(output, scope, home) {
  const name = scope === 'system' ? 'hosted-system-domain' : 'hosted-gui-domain';
  const reading = readLaunchdDomain(output, scope, setting =>
    path.isAbsolute(setting) && fs.existsSync(setting) && same(setting, home));
  requireReading(reading.parsed, name, reading);
  requireReading(!reading.registrationPresent, name, { registration: 'present' });
  requireReading(reading.matchingKinds.length === 0, 'hosted launchd environment', reading);
  return reading;
}

async function nativeFixture({ root, home, source, registry, capture, evidence, verify }) {
  const prefix = path.join(root, 'prefix');
  const tmp = path.join(root, 'tmp');
  const standIns = path.join(root, 'stand-ins');
  const agents = path.join(home, 'Library/LaunchAgents');
  const plist = path.join(agents, label + '.plist');
  const stateDir = path.join(home, '.telepty');
  const stateFile = path.join(stateDir, 'daemon-state.json');
  const installed = path.join(prefix, 'lib/node_modules', packageName);
  const cli = path.join(installed, 'cli.js');
  const bin = path.join(prefix, 'bin/telepty');
  const url = 'http://' + loopback;
  const gui = 'gui/' + process.getuid();
  const target = gui + '/' + label;
  const token = evidence.registerSecret(randomBytes(24).toString('hex'));
  const env = { ...inspectionEnv, HOME: home, USERPROFILE: home, TMPDIR: tmp,
    PATH: path.join(prefix, 'bin') + ':' + standIns + ':' + path.dirname(node) + ':' + fixedPath,
    TELEPTY_AUTH_TOKEN: token, TELEPTY_NO_TAILNET_AUTO: '1', TELEPTY_BIND: loopback,
    npm_config_prefix: prefix, npm_config_cache: path.join(root, 'npm-cache'),
    npm_config_registry: registry.origin, npm_config_userconfig: path.join(root, 'npmrc'),
    npm_config_globalconfig: path.join(root, 'global-npmrc'), npm_config_fetch_retries: '0',
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    npm_config_nodedir: path.dirname(path.dirname(node)), npm_config_foreground_scripts: 'true',
    HTTP_PROXY: url + ':' + proxyPort, HTTPS_PROXY: url + ':' + proxyPort, ALL_PROXY: url + ':' + proxyPort,
    http_proxy: url + ':' + proxyPort, https_proxy: url + ':' + proxyPort, all_proxy: url + ':' + proxyPort,
    NO_PROXY: loopback, no_proxy: loopback };
  // Reserve a closed proxy destination outside this case's listener set.
  assert(portIsVacant(proxyPort), 'Closed proxy port is already occupied');
  const lookup = spawnSync('/bin/sh', ['-c', 'command -v node'],
    { env: inspectionEnv, encoding: 'utf8', timeout: caseCommandTimeout(5000) });
  const found = lookup.stdout?.trim();
  const resolved = lookup.status === 0 && !lookup.error && !lookup.signal && lookup.stderr === '' &&
    typeof found === 'string' && path.isAbsolute(found) && !found.includes('\n') && fs.existsSync(found);
  const sameExecutable = resolved && same(found, node);
  const reading = sameExecutable && spawnSync(found, ['--version'],
    { env: inspectionEnv, encoding: 'utf8', timeout: caseCommandTimeout(5000) });
  const sameVersion = Boolean(reading && reading.status === 0 && !reading.error && !reading.signal &&
    reading.stderr === '' && reading.stdout.trim() === process.version);
  const matrixNode = { resolved, sameExecutable, sameVersion };
  observation(capture, 'matrix-node-on-launchagent-path', matrixNode);
  assert(sameExecutable && sameVersion, 'Precondition: matrix Node on LaunchAgent PATH');
  for (const dir of [prefix, tmp, standIns, stateDir]) fs.mkdirSync(dir, { mode: 0o700 });
  fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
  assert(same(agents, agents) && !present(plist));
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({ authToken: token }), { flag: 'wx', mode: 0o600 });
  const standIn = '#!/bin/bash\nprintf "%s" "${0##*/}" >&2\nprintf " <%s>" "$@" >&2\nprintf "\\n" >&2\nexit 79\n';
  for (const program of ['brew', 'curl', 'sudo', 'winget', 'choco', 'apt-get', 'yum', 'dnf', 'pacman', 'pkg', 'wget']) {
    fs.writeFileSync(path.join(standIns, program), standIn, { flag: 'wx', mode: 0o500 });
  }
  assert(ownsListener(process.pid, registry.port, { singleIPv4: true }), 'Offline registry listener owner');
  assert(portIsVacant(port) && portIsVacant(secondPort), 'Fixture ports must start vacant');

  function launch(file, args, changes = {}) {
    verify();
    const child = spawn(file, args, { cwd: root, env: { ...env, ...changes }, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    let size = 0;
    const collect = stream => chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) child.kill('SIGKILL');
      else stream.push(chunk);
    };
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.once('error', error => stderr.push(Buffer.from(error.message)));
    const result = new Promise(resolve => child.once('close', (rc, signal) =>
      resolve({ rc, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) })));
    const alive = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
    ownCaseResource(async () => {
      if (alive()) child.kill('SIGKILL');
      await childResult(result, 5000);
    }, alive);
    return { child, result };
  }

  async function childResult(result, timeout = 90000) {
    return Promise.race([result, once(requestSignal(timeout), 'abort').then(() => {
      throw new Error('Native lifecycle command deadline');
    })]);
  }

  function state(file = stateFile) {
    if (!present(file)) return null;
    assert(same(file, file) && fs.lstatSync(file).isFile(), 'Noncanonical daemon claim');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  async function identify({ file = stateFile, listen = port, expected = version, previous, child, service = false } = {}) {
    let socket;
    try {
      const claim = await until(() => {
        const current = state(file);
        if (!current || current.version !== expected || current.pid === previous?.pid || portIsVacant(listen)) return false;
        assert.equal(current.port, listen, 'Daemon claim port');
        assert.equal(current.host, loopback, 'Daemon claim host');
        assert(child === undefined || child.pid === current.pid, 'Child and daemon claim disagree');
        return ownsListener(current.pid, listen, { singleIPv4: true, onMacObservation: reading => { socket = reading; } }) && current;
      }, service ? 'hosted-launchagent-daemon' : 'fixture daemon claim and owned listener');
      const tick = readProcessStart(claim.pid);
      if (service) {
        const output = managerResult(['print', target], inspectionEnv, capture, 'loaded-launchagent', target + ' = {');
        const livePid = Number(/^\tpid[ \t]*=[ \t]*(\d+)[ \t]*$/m.exec(output)?.[1]);
        const program = /^\tprogram[ \t]*=[ \t]*(\S.*)$/m.exec(output)?.[1].trimEnd();
        const reading = { pid: Number.isSafeInteger(livePid) && livePid > 0 ? 'parsed' : 'unparsed',
          program: program ? 'present' : 'missing', rows: output.trim().split('\n').length };
        observation(capture, 'loaded-launchagent-fields', reading);
        requireReading(reading.pid === 'parsed' && program, 'loaded LaunchAgent fields', reading);
        assert(livePid === claim.pid, 'LaunchAgent and daemon claim PID');
        assert(same(plist, plist), 'Expected canonical LaunchAgent descriptor');
        const fields = readToolJson(inspect('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]),
          'LaunchAgent descriptor reading', value =>
            Array.isArray(value?.ProgramArguments) && typeof value.ProgramArguments[0] === 'string');
        assert(same(program, fs.realpathSync(fields.ProgramArguments[0])), 'LaunchAgent running program differs from the descriptor');
      }
      const response = await fetch(url + ':' + listen + '/api/meta',
        { redirect: 'error', headers: { 'x-telepty-token': token }, signal: requestSignal(2500) });
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, 200);
      const meta = JSON.parse(bytes);
      assert.deepEqual([meta.pid, meta.version, meta.port, meta.host],
        [claim.pid, expected, listen, loopback], 'Daemon meta and claim disagree');
      assert.match(meta.instance_id, /^[\w-]{24}$/);
      if (claim.instanceId !== undefined) assert.equal(meta.instance_id, claim.instanceId);
      const observedAgain = readProcessStart(claim.pid);
      assert.equal(observedAgain, tick, 'Process changed during meta read');
      assert(ownsListener(claim.pid, listen, { singleIPv4: true }), 'Listener changed during meta read');
      assert.deepEqual(state(file), claim, 'State changed during meta read');
      return { pid: meta.pid, instance: meta.instance_id, tick, meta, result: { status: response.status, bytes } };
    } finally {
      if (socket) observation(capture, 'listener-ownership/' + (listen === port ? 'main' : 'secondary'), socket);
    }
  }

  function verifyBin() {
    assert(same(cli, cli) && fs.statSync(cli).isFile() && same(bin, cli), 'Installed bin must resolve inside the test prefix');
    assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'package.json'))).version, version);
  }

  function command(file, args, changes) { return childResult(launch(file, args, changes).result); }
  function freshCache() { return fs.mkdtempSync(path.join(root, 'npm-cache-')); }
  return {
    node, npm, env, root, home, stateDir, stateFile, token, prefix, installed, cli, bin, plist, target, gui,
    registry, identify, state, verifyBin,
    command, launch,
    install() { return command(npm, ['install', '-g', packageName], { npm_config_cache: freshCache() }); },
    installer(kind, { bootstrap = false, refuse = false } = {}) {
      assert(['js', 'sh'].includes(kind));
      assert(!bootstrap || kind === 'sh');
      assert(!refuse || kind === 'js');
      const file = path.join(source, 'install.' + kind);
      assert(same(file, file));
      return command(kind === 'js' ? node : '/bin/bash', [file], {
        npm_config_cache: freshCache(),
        ...(bootstrap ? { PATH: standIns } : {}),
        ...(refuse ? { TELEPTY_SUPERVISION_TRUST_FILE: path.join(root, 'missing-trust') } : {}),
      });
    },
    async secondary() {
      verifyBin();
      const peer = path.join(root, 'peer');
      fs.mkdirSync(peer, { mode: 0o700 });
      const child = launch(node, [cli, 'daemon'], { HOME: peer, USERPROFILE: peer, TELEPTY_PORT: String(secondPort) }).child;
      return identify({ child, file: path.join(peer, '.telepty/daemon-state.json'), listen: secondPort });
    },
    async beforeSweep(daemon, peer) {
      if (daemon) {
        const now = await identify({ service: true });
        assert.deepEqual([now.pid, now.tick, now.instance], [daemon.pid, daemon.tick, daemon.instance]);
        assert.equal(readProcessStart(peer.pid), peer.tick, 'Secondary process changed before installer');
        assert(ownsListener(peer.pid, secondPort, { singleIPv4: true }), 'Secondary listener changed before installer');
      }
      sweepCandidates(daemon ? [daemon.pid, peer.pid] : []);
    },
    async secondaryStopped(previous) {
      await until(() => portIsVacant(secondPort) && !processExists(previous.pid), 'installer stopped the second daemon');
    },
    async stopped(previous) {
      await until(() => portIsVacant(port) && !processExists(previous.pid), 'owned daemon stopped');
    },
    async exited(previous) {
      await until(() => !processExists(previous.pid), 'replaced process exited');
    },
    bootstrapAgent() {
      managerResult(['bootstrap', gui, plist], inspectionEnv, capture, 'hosted-launchagent-bootstrap');
    },
    readAgent() {
      assert(same(plist, plist));
      return fs.readFileSync(plist);
    },
  };
}

function processExists(pid) {
  // A success owns no signal authority. Only child handles and the real manager
  // can terminate processes in this fixture.
  const rows = inspect('/bin/ps', ['-A', '-o', 'pid=']).split('\n').map(row => row.trim());
  const pids = rows.filter(row => /^\d+$/.test(row)).map(Number).filter(Number.isSafeInteger);
  const live = pids.filter(value => value !== 0);
  requireReading(pids.length === rows.length && live.includes(process.pid), 'process PID census',
    { rows: rows.length, parsed: pids.length, kernel: pids.length - live.length, harness: live.includes(process.pid) });
  return live.includes(pid);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2), ['--prepare']);
  await prepareNativeRegistry();
}

export async function openNativeLifecycle(archive, digest, input, scratch) {
  assert(admission && input === path.join(admission.temp, 'native-d-input'), 'Native class D requires guarded job inputs');
  assert.equal(archive, path.join(input, 'subject.tgz'));
  assert(same(archive, archive) && same(input, input) && scratch.startsWith(admission.temp + '/'));
  const preparation = path.join(input, 'matrix-node-preparation.json');
  const prepared = fs.lstatSync(preparation);
  assert(prepared.isFile() && prepared.nlink === 1 && prepared.size <= 512 && same(preparation, preparation),
    'Expected a confined matrix Node preparation record');
  const matrixNode = JSON.parse(fs.readFileSync(preparation, 'utf8'));
  assert(matrixNode.verified === true && ['absent', 'link'].includes(matrixNode.previous) &&
    ['already-resolved', 'linked'].includes(matrixNode.result), 'Expected verified matrix Node preparation');
  verifyArchive(archive, digest);
  const root = fs.mkdtempSync(path.join(scratch, 'native-d-'));
  const { home, scan } = admission;
  const evidence = evidenceSecrets(root, scratch, home, input, node, path.dirname(node), admission.temp);
  const copy = path.join(root, 'subject.tgz');
  fs.copyFileSync(archive, copy, fs.constants.COPYFILE_EXCL);
  verifyArchive(copy, digest);
  inspect('/usr/bin/tar', ['-xzf', copy, '-C', root]);
  const source = path.join(root, 'package');
  assert.equal(JSON.parse(fs.readFileSync(path.join(source, 'package.json'))).version, version);
  const registry = await openRegistry(copy, path.join(input, 'tag/package-lock.json'), path.join(input, 'tarballs'));
  return { ...evidence, scan, digest, native: true, packedSubject: copy,
    matrixNode: { previous: matrixNode.previous, result: matrixNode.result, verified: true },
    async fixture(capture) {
      return nativeFixture({ root, home, source, registry, capture, evidence, verify: () => verifyArchive(copy, digest) });
    },
    async close() {
      await registry.close();
      // The job VM owns the account home, the service, and every process in it.
      // Keep the installed prefix until the VM is destroyed, including on failure.
    },
  };
}
