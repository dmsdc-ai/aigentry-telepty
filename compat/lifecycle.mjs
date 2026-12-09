import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
export { admitNativeLifecycle, nativeEvidenceDestination, openNativeLifecycle } from './lifecycle-native.mjs';
import { noteRequestFailure, ownCaseResource, requestSignal } from './case-scope.mjs';
import { openSuite, until, version } from './isolation.mjs';
import { openRegistry } from './registry.mjs';

const loopback = '127.0.0.1';
const defaultPort = 3848;
const secondaryPort = 3849;
const fixturePorts = [defaultPort, secondaryPort, 3850];
const packageName = '@dmsdc-ai/aigentry-telepty';
const node = '/usr/local/bin/node';
const npm = '/usr/local/bin/npm';
const systemPath = '/usr/local/bin:/usr/bin:/bin';
const binaries = { telepty: 'cli.js', 'telepty-mcp': 'mcp-server/index.mjs',
  'telepty-install': 'install.js', 'aigentry-telepty': 'install.js' };
const mcpRead = /^\/api\/sessions\/mcp-(?:a1|box\/mailbox|live(?:\/screen\?lines=50)?)$/;
const bootstrapManagers = ['none', 'apt-get', 'yum', 'dnf', 'pacman', 'pkg'];
const credentialWitness = 'printf "G2-CHILD %s\\n" "$$"; exec /bin/cat';
const credentialBridgeArgs = ['allow', '--id', 's1', '--', '/bin/sh', '-c', credentialWitness];
const bootstrapTool = '#!/bin/bash\nprintf -v args " <%s>" "$@"\nprintf "%s%s\\n" "${0##*/}" "$args" >&2\n'
  + 'case "${0##*/}:$*" in curl:*|sudo:"-E bash -"|sudo:"bash -") exit 0;; esac\nexit 79\n';

function absent(file, read) {
  try { return read(file); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function processInfo(pid) {
  const malformed = 'Malformed Linux process stat';
  const maxPid = 0x7fffffff;
  assert(Number.isSafeInteger(pid) && pid > 0 && pid <= maxPid, malformed);
  const stat = absent(`/proc/${pid}/stat`, file => fs.readFileSync(file, 'utf8'));
  if (stat === null) return null;
  // comm can contain spaces, parentheses and newlines. The numeric fields after state cannot.
  const prefix = String(pid) + ' (';
  const close = stat.lastIndexOf(')');
  assert(stat.startsWith(prefix) && close >= prefix.length &&
    stat[close + 1] === ' ' && stat.endsWith('\n'), malformed);
  const tail = stat.slice(close + 2, -1);
  assert(!/[\r\n\u2028\u2029]/.test(tail), malformed);
  const fields = tail.split(' ');
  const state = fields[0];
  const parent = Number(fields[1]);
  const tick = fields[19];
  const unsigned = /^(?:0|[1-9]\d*)$/;
  // Fields 3 through 52 include state, parent PID (4), and start time (22).
  assert(fields.length >= 50 && /^[RSDZTtXxKWPI]$/.test(state) &&
    fields.slice(1).every(field => /^-?\d+$/.test(field)) &&
    unsigned.test(fields[1]) && Number.isSafeInteger(parent) && parent <= maxPid &&
    unsigned.test(tick) && BigInt(tick) <= 0xffffffffffffffffn, malformed);
  return { state, parent, tick };
}

function socketRows(table) {
  return fs.readFileSync(table, 'utf8').trim().split('\n').slice(1)
    .map(row => row.trim().split(/\s+/));
}

function tcpListeners(rows) {
  return rows.filter(row => row[3] === '0A').map(row => {
    const [address, port] = row[1].split(':');
    return { address, port: Number.parseInt(port, 16), inode: row[9] };
  });
}

function listening() {
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap(table => tcpListeners(socketRows(table)));
}

function ownsSocket(pid, listener) {
  return (absent(`/proc/${pid}/fd`, fs.readdirSync) ?? []).some(entry =>
    absent(`/proc/${pid}/fd/${entry}`, fs.readlinkSync) === `socket:[${listener.inode}]`);
}

function inspectServices(home) {
  const roots = ['/etc/systemd/system', '/etc/systemd/user', '/run/systemd/system', '/run/systemd/user',
    '/usr/lib/systemd/system', '/usr/lib/systemd/user', '/usr/local/lib/systemd/system',
    '/usr/local/lib/systemd/user', '/etc/init.d', path.join(home, '.config/systemd/user')];
  function inspect(directory) {
    const listing = absent(directory, file => fs.readdirSync(file, { withFileTypes: true }));
    const entries = [];
    const matches = [];
    for (const entry of (listing ?? []).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const file = path.join(directory, entry.name);
      const target = entry.isSymbolicLink() ? fs.readlinkSync(file) : null;
      const nested = entry.isDirectory() ? inspect(file) : null;
      const stat = nested ? null : absent(file, fs.statSync);
      const contents = stat?.isFile() ? fs.readFileSync(file, 'utf8') : null;
      const telepty = /telepty/i.test(entry.name) || /telepty/i.test(target ?? '') || /telepty/i.test(contents ?? '');
      entries.push({ name: entry.name, target, contentsRead: contents !== null, telepty, ...(nested && { directory: nested }) });
      if (telepty) matches.push(file);
      if (nested) matches.push(...nested.matches);
    }
    return { path: directory, present: listing !== null, entries, matches };
  }
  return roots.map(inspect);
}

const serviceDescriptors = home => inspectServices(home).flatMap(root => root.matches);

function productionExclusion(home) {
  assert(process.platform === 'linux' && process.pid === 1 && process.getuid() > 0,
    'Class D requires an unprivileged PID 1 in disposable Linux Docker');
  assert(fs.existsSync('/.dockerenv'));
  assert.match(home ?? '', /^\/tmp\/compat-build\.[\w]+\/home$/);
  assert.equal(fs.realpathSync(home), home);
  const network = fs.readdirSync('/sys/class/net').sort();
  assert.deepEqual(network, ['lo']);
  const [low, high] = fs.readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
  assert(Number.isInteger(low) && Number.isInteger(high) && fixturePorts.every(port => port < low || port > high));
  const status = fs.readFileSync('/proc/self/status', 'utf8');
  const privileges = status.split('\n').filter(line => /^(CapEff|CapBnd|NoNewPrivs):/.test(line));
  assert.match(privileges.join('\n'), /^CapEff:\s+0+$/m);
  assert.match(privileges.join('\n'), /^CapBnd:\s+0+$/m);
  assert.match(privileges.join('\n'), /^NoNewPrivs:\s+1$/m);
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => line.split(' '));
  const rootOptions = mounts.find(fields => fields[4] === '/')?.[5].split(',');
  assert(rootOptions?.includes('ro'), 'Container root must be read-only');
  assert(mounts.find(fields => fields[4] === '/proc')?.slice(-3).includes('proc'), 'Expected the instance procfs');
  const processes = fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b)
    .map(pid => {
      const info = processInfo(pid);
      return { pid, parent: info?.parent ?? null, state: info?.state ?? null };
    });
  const services = inspectServices(home);
  const sockets = ['tcp', 'tcp6', 'udp', 'udp6', 'unix'].map(table => {
    const rows = socketRows('/proc/net/' + table);
    const listeners = table.startsWith('tcp') ? tcpListeners(rows).map(({ address, port }) => ({ address, port })) : rows;
    return { table, rowCount: rows.length, listeners };
  });
  assert.deepEqual(processes.map(({ pid }) => pid), [1], 'Process table is not fresh');
  assert.equal(processes[0].parent, 0, 'Expected the instance PID namespace init');
  assert(services.every(root => root.matches.length === 0), 'Telepty service descriptor found');
  assert(sockets.every(table => table.listeners.length === 0), 'Unexpected sockets in fresh network namespace');
  const searchPaths = [...systemPath.split(':'), '/usr/sbin', '/sbin'];
  const tools = Object.fromEntries(['systemctl', 'sudo', 'brew', 'pkg', 'lsof', 'which', 'nohup', 'curl',
    'apt-get', 'ps', 'loginctl', 'npm'].map(tool => [tool, searchPaths.map(directory => path.join(directory, tool))
    .filter(file => absent(file, candidate => { fs.accessSync(candidate, fs.constants.X_OK); return true; }))]));
  for (const tool of ['systemctl', 'sudo', 'brew', 'pkg', 'lsof']) assert.equal(tools[tool].length, 0, `Unexpected ${tool}`);
  for (const tool of ['ps', 'nohup', 'npm']) {
    assert(tools[tool].some(file => systemPath.split(':').includes(path.dirname(file))), `Expected ${tool} on fixture PATH`);
  }
  const packages = fs.readFileSync('/opt/compat-tools/system-packages.tsv', 'utf8').trim().split('\n').sort();
  return { processes, processCount: processes.length, services, sockets, searchPaths, tools, packages,
    network, ephemeralPortRange: [low, high], privileges, rootOptions };
}

async function waitForChild(run, timeoutMs) {
  let timer;
  try {
    return await Promise.race([run.result, new Promise((_, reject) => {
      timer = setTimeout(() => {
        run.child.kill('SIGKILL');
        for (const pipe of run.child.stdio) pipe?.destroy();
        run.child.unref();
        reject(new Error('Lifecycle child did not close by its deadline'));
      }, timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function checkedFile(root, file) {
  assert.equal(fs.realpathSync(path.dirname(file)), path.dirname(file), 'Noncanonical input parent');
  assert(file.startsWith(root + '/'), 'Input escaped fixture storage');
  assert.equal(fs.realpathSync(file), file, 'Noncanonical input');
  assert(fs.statSync(file).isFile());
  return file;
}

export async function openLifecycle(archive, digest, dependencies) {
  const scan = productionExclusion(process.env.HOME);
  const suite = openSuite(archive, digest, dependencies);
  const running = new Map();
  const pinnedListeners = new Map();
  let registry;
  try {
    assert.equal(fs.realpathSync(node), process.execPath);
    const verifiedArchive = checkedFile(suite.root, path.join(suite.root, 'subject.tgz'));
    registry = await openRegistry(verifiedArchive, '/opt/compat-dependencies/package-lock.json', '/opt/compat-tarballs');
    const registrySocket = listening().find(listener => listener.port === registry.port && listener.address === '0100007F');
    assert(registrySocket && ownsSocket(1, registrySocket));
    function checkAllListeners() {
      const sockets = listening();
      assert(sockets.some(listener => listener.inode === registrySocket.inode && ownsSocket(1, listener)));
      for (const listener of sockets) {
        assert.equal(listener.address, '0100007F', 'Non-loopback socket in lifecycle instance');
        if (listener.port === registry.port) {
          assert.equal(listener.inode, registrySocket.inode);
          continue;
        }
        const known = pinnedListeners.get(listener.port);
        assert(known && processInfo(known.pid)?.tick === known.tick && ownsSocket(known.pid, listener),
          'Unexpected listener in lifecycle instance');
      }
    }
    return {
      ...suite, scan, registry,
      countDetachedChildren() {
        const owned = new Set([...running.keys()].map(child => child.pid));
        return [...pinnedListeners.values()].filter(({ pid, tick }) => {
          const info = processInfo(pid);
          return !owned.has(pid) && info?.tick === tick && info.state !== 'Z';
        }).length;
      },
      fixture(label, port = defaultPort) {
        assert(/^[a-z][a-z0-9-]*$/.test(label));
        assert(fixturePorts.includes(port) && port !== registry.port);
        const home = path.join(suite.root, label);
        const stateDir = path.join(home, '.telepty');
        const stateFile = path.join(stateDir, 'daemon-state.json');
        const prefix = path.join(home, 'prefix');
        const bootstrapBin = path.join(home, 'bootstrap-bin');
        const installed = path.join(prefix, 'lib/node_modules', packageName);
        const localArchive = path.join(home, 'subject.tgz');
        const reinstallArchive = path.join(home, 'subject-reinstall.tgz');
        for (const directory of [home, stateDir, prefix, path.join(home, 'tmp')]) fs.mkdirSync(directory, { mode: 0o700 });
        assert.equal(fs.realpathSync(home), home);
        assert.deepEqual(serviceDescriptors(home), []);
        fs.copyFileSync(verifiedArchive, localArchive, fs.constants.COPYFILE_EXCL);
        const token = suite.registerSecret(randomBytes(24).toString('hex'));
        fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({ authToken: token }), { mode: 0o600 });
        const env = {
          HOME: home, USERPROFILE: home, TMPDIR: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
          TEMP: path.join(home, 'tmp'), XDG_RUNTIME_DIR: path.join(home, 'tmp'),
          PATH: path.join(prefix, 'bin') + ':' + systemPath, LANG: 'C.UTF-8', TZ: 'UTC', USER: 'compat',
          npm_config_prefix: prefix, npm_config_cache: path.join(home, 'npm-cache'),
          npm_config_registry: registry.origin, npm_config_userconfig: path.join(home, 'npmrc'),
          npm_config_globalconfig: path.join(home, 'global-npmrc'), npm_config_fetch_retries: '0',
          npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
          npm_config_nodedir: '/usr/local',
          npm_config_foreground_scripts: 'true',
          TELEPTY_BIND: loopback, TELEPTY_HOST: loopback, TELEPTY_PORT: String(port),
          TELEPTY_MACHINE_ID: 'compat-' + label, TELEPTY_NO_TAILNET_AUTO: '1', TELEPTY_AUTH_TOKEN: token,
        };
        const state = () => absent(stateFile, file => JSON.parse(fs.readFileSync(checkedFile(home, file))));
        const inUse = () => listening().filter(listener => listener.port === port);
        const childRuns = new Map();
        let identity;
        function checkListener(pid) {
          const info = processInfo(pid);
          const sockets = inUse();
          assert(info?.parent === 1 && info.state !== 'Z' && /^\d+$/.test(info.tick));
          assert(sockets.length === 1 && sockets[0].address === '0100007F' && ownsSocket(pid, sockets[0]),
            'Daemon does not own its sole IPv4 loopback listener');
          return info.tick;
        }
        async function request(route, { method = 'GET', body, pid = identity?.pid, credential = token } = {}, mcp = false) {
          const readRoute = /^\/api\/(?:meta|peers|ledger\/status|sessions(?:\/(?:s1|p1|peer-box)(?:\/mailbox)?)?|inject-observations\/[a-f0-9-]{36})$/;
          const writeRoute = /^\/api\/(?:daemon\/stop|sessions\/(?:register|(?:s1|p1)\/inject)|peers\/first\/sessions\/peer-box\/inject)$/;
          assert(method === 'GET' ? (readRoute.test(route) || mcp && mcpRead.test(route)) && !body
            : method === 'POST' && writeRoute.test(route) && body);
          assert.equal(credential, token, 'Credential must belong to this fixture');
          const before = checkListener(pid);
          if (identity?.pid === pid) assert.equal(before, identity.tick);
          try {
            const response = await fetch(`http://${loopback}:${port}${route}`, {
              redirect: 'error', signal: requestSignal(method === 'POST' ? 6000 : 2000), method,
              headers: { 'x-telepty-token': credential, ...(body && { 'content-type': 'application/json' }) },
              body: body && JSON.stringify(body),
            });
            return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
          } catch (error) {
            const run = childRuns.get(pid);
            // Detached starts using stdio: ignore have no child exit status or stderr to collect.
            noteRequestFailure(suite, error, 'http', run?.child ?? { exited: !alive({ pid, tick: before }) },
              run ? Buffer.concat(run.stderr) : null);
            throw error;
          }
        }
        async function identify(expected = version) {
          const recorded = await until(() => {
            const claim = state();
            return claim?.version === expected && inUse().length && claim;
          }, 'recorded daemon and listener');
          assert(Number.isSafeInteger(recorded.pid) && recorded.pid > 1);
          assert.equal(recorded.port, port);
          assert.equal(recorded.host, loopback);
          const tick = checkListener(recorded.pid);
          const result = await request('/api/meta', { pid: recorded.pid });
          assert.equal(result.status, 200);
          const meta = JSON.parse(result.bytes);
          assert.deepEqual([meta.pid, meta.version, meta.port, meta.host], [recorded.pid, expected, port, loopback]);
          assert.match(meta.instance_id, /^[\w-]{24}$/);
          if (recorded.instanceId !== undefined) assert.equal(recorded.instanceId, meta.instance_id);
          assert.equal(checkListener(recorded.pid), tick);
          assert.deepEqual(state(), recorded);
          identity = { pid: meta.pid, instance: meta.instance_id, tick };
          pinnedListeners.set(port, identity);
          return { ...identity, meta, result };
        }
        function begin(file, args, changes = {}, pipeInput = false) {
          checkAllListeners();
          assert.deepEqual(serviceDescriptors(home), [], 'Unexpected service descriptor before launch');
          assert.equal(fs.realpathSync(home), home);
          if (Object.hasOwn(changes, 'PATH')) {
            assert.equal(file, '/bin/bash');
            assert.deepEqual(args, [checkedFile(suite.root, path.join(path.dirname(suite.cli), 'install.sh'))]);
            assert(!pipeInput);
          }
          if (Object.hasOwn(changes, 'TELEPTY_PORT')) {
            assert.equal(file, path.join(prefix, 'bin', 'telepty-mcp'));
            assert.deepEqual(args, []);
            assert(pipeInput);
          }
          if (Object.hasOwn(changes, 'TELEPTY_SESSION_CREDENTIAL_REFRESH')) {
            assert.equal(label, 'credential-replacement');
            assert.equal(file, node);
            assert.deepEqual(args, [bin('telepty'), ...credentialBridgeArgs]);
            assert(!pipeInput && changes.TELEPTY_CLIENT_RESTART === 'off');
          }
          const allowedChanges = {
            npm_config_global: ['true', 'false'], npm_command: ['install', 'exec', undefined],
            npm_package_json: [path.join(installed, 'package.json')],
            TELEPTY_SKIP_POSTINSTALL: ['1'], TELEPTY_ALLOW_DAEMON_DOWNGRADE: ['1'],
            TELEPTY_SUPERVISION_TRUST_FILE: [path.join(home, 'missing-trust.json')],
            TELEPTY_CLIENT_RESTART: ['off'], TELEPTY_UPDATE_COMMAND: ['/bin/false'],
            TELEPTY_SESSION_CREDENTIAL_REFRESH: ['1'],
            PATH: [bootstrapBin], TELEPTY_PORT: [String(secondaryPort)],
          };
          for (const [key, value] of Object.entries(changes)) {
            assert(Object.hasOwn(allowedChanges, key) && allowedChanges[key].includes(value), 'Unadmitted lifecycle environment override');
          }
          const child = spawn(file, args, { cwd: home, env: { ...env, ...changes }, stdio: [pipeInput ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
          child.stdin?.on('error', () => {});
          const stdout = [], stderr = [];
          let size = 0;
          function collect(target, chunk) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > 4 * 1024 * 1024) child.kill('SIGKILL');
            else target.push(bytes);
          }
          child.stdout.on('data', bytes => collect(stdout, bytes));
          child.stderr.on('data', bytes => collect(stderr, bytes));
          const result = new Promise(resolve => {
            child.once('error', error => stderr.push(Buffer.from(error.message)));
            child.once('close', (rc, signal) => {
              running.delete(child);
              resolve({ rc, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
            });
          });
          const run = { child, result, stdout, stderr };
          const isAlive = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
          ownCaseResource(async () => {
            if (isAlive()) child.kill('SIGKILL');
            await waitForChild(run, 5000);
          }, isAlive);
          childRuns.set(child.pid, run);
          running.set(child, run);
          return run;
        }
        const finish = run => waitForChild(run, 45000);
        function bin(name) {
          assert(Object.hasOwn(binaries, name));
          const link = path.join(prefix, 'bin', name);
          const target = checkedFile(home, path.join(installed, binaries[name]));
          assert.equal(fs.realpathSync(link), target);
          return target;
        }
        async function cli(command, option, changes) {
          const options = { daemon: ['start', 'stop', 'restart'], '--version': [undefined],
            'cleanup-daemons': [undefined], uninstall: ['--dry-run', '--purge', undefined],
            update: [undefined, '--plan'], service: ['status', 'install', 'uninstall', '--system'],
            'allow-create-v1': [undefined], allow: [undefined], injects: ['--json'] };
          assert(Object.hasOwn(options, command) && options[command].includes(option));
          if (inUse().length) await identify(state()?.version);
          else assert(!state() || !alive(state()), 'Live daemon state without an admitted listener');
          const args = option ? [command, option] : [command];
          if (command === 'service' && option !== '--system') args.push(option === 'status' ? '--json' : '--dry-run');
          if (command === 'update' && option === '--plan') args.push('--json');
          if (command === 'allow-create-v1' || command === 'allow') args.push('--id', 'lifecycle-case', '--', '/bin/true');
          return finish(begin(node, [bin('telepty'), ...args], changes));
        }
        function alive(previous) {
          const info = processInfo(previous.pid);
          return Boolean(info && info.state !== 'Z' && (previous.tick === undefined || previous.tick === info.tick));
        }
        function noListener() { return inUse().length === 0; }
        return { home, prefix, port, token, state, request, identify, alive, noListener, cli, bin,
          logs: path.join(stateDir, 'logs'),
          descriptors: () => serviceDescriptors(home),
          async bridge() {
            await identify();
            const run = begin(node, [bin('telepty'), 'allow', '--id', 's1', '--', '/bin/cat']);
            return { output: () => Buffer.concat(run.stdout), async close() {
              run.child.kill('SIGTERM');
              return finish(run);
            } };
          },
          async credentialBridge() {
            await identify();
            const run = begin(node, [bin('telepty'), ...credentialBridgeArgs],
              { TELEPTY_SESSION_CREDENTIAL_REFRESH: '1', TELEPTY_CLIENT_RESTART: 'off' });
            const live = () => run.child.exitCode === null && run.child.signalCode === null;
            return { pid: run.child.pid, live,
              output: () => Buffer.concat(run.stdout),
              childTick(pid) {
                assert(live() && Number.isSafeInteger(pid) && pid > 1, 'Invalid credential witness child');
                const info = processInfo(pid);
                assert(info?.parent === run.child.pid && info.state !== 'Z' && /^\d+$/.test(info.tick),
                  'Credential witness is not a live child of the owned wrapper');
                return info.tick;
              },
              childExit(pid, tick) {
                assert(!live() && Number.isSafeInteger(pid) && pid > 1 && /^\d+$/.test(tick),
                  'Expected a previously witnessed PTY child after wrapper exit');
                const info = processInfo(pid);
                if (!info) return 'absent';
                assert(/^\d+$/.test(info.tick) && /^[RSDZTtXxKWPI]$/.test(info.state),
                  'Unrecognized witnessed PTY child process state');
                if (info.tick !== tick) return 'pid-reused';
                return info.state === 'Z' ? 'zombie' : false;
              },
              async close() {
                assert(live(), 'Credential wrapper exited before teardown');
                run.child.kill('SIGTERM');
                return finish(run);
              },
            };
          },
          async mcpFixture() {
            const admitted = await identify();
            async function verify() {
              const now = await identify();
              assert.deepEqual([now.pid, now.tick, now.instance], [admitted.pid, admitted.tick, admitted.instance]);
            }
            return { home, cwd: home, port, token, verify, machineId: env.TELEPTY_MACHINE_ID, offlinePort: secondaryPort,
              async request(route, options) {
                if (options?.method === 'POST') {
                  assert.equal(route, '/api/sessions/register');
                  assert(['mcp-a1', 'mcp-a', 'mcp-box'].includes(options.body.session_id));
                }
                await verify();
                const result = await request(route, options, true);
                suite.registerJson(result.bytes);
                return { ...result, json: () => JSON.parse(result.bytes) };
              },
              async cliStart(args) {
                assert.deepEqual(args, ['allow', '--id', 'mcp-live', '--', '/bin/cat']);
                await verify();
                const run = begin(node, [bin('telepty'), ...args]);
                return { child: run.child, get stdout() { return Buffer.concat(run.stdout); } };
              },
              async startMcp(offlinePort) {
                assert(offlinePort === undefined || offlinePort === secondaryPort);
                await verify();
                if (offlinePort !== undefined) {
                  assert(offlinePort !== port && offlinePort !== registry.port && !listening().some(row => row.port === offlinePort));
                }
                bin('telepty-mcp');
                assert.equal(fs.realpathSync(path.join(prefix, 'bin')), path.join(prefix, 'bin'));
                assert(!fs.existsSync(path.join(prefix, 'bin', 'node')));
                return begin(path.join(prefix, 'bin', 'telepty-mcp'), [],
                  offlinePort === undefined ? {} : { TELEPTY_PORT: String(offlinePort) }, true).child;
              },
            };
          },
          record(value) {
            assert.equal(fs.realpathSync(stateDir), stateDir);
            assert(!fs.existsSync(stateFile) || fs.realpathSync(stateFile) === stateFile);
            if (value === null) fs.rmSync(stateFile, { force: true });
            else fs.writeFileSync(stateFile, JSON.stringify(value), { mode: 0o600 });
          },
          async install(source = 'archive', changes = {}) {
            assert(['archive', 'name', 'reinstall'].includes(source));
            assert(ownsSocket(1, listening().find(item => item.address === '0100007F' && item.port === registry.port) ?? {}),
              'Registry listener ownership');
            if (inUse().length) {
              const claim = state();
              if (claim && Number.isSafeInteger(claim.pid) && claim.pid > 0 && claim.version === version) await identify(version);
              else assert(identity && checkListener(identity.pid) === identity.tick,
                'No pinned case-owned listener for the constructed hook record');
            }
            if (source === 'reinstall') fs.copyFileSync(verifiedArchive, reinstallArchive, fs.constants.COPYFILE_EXCL);
            const archive = source === 'reinstall' ? reinstallArchive : localArchive;
            const target = source === 'name' ? packageName : checkedFile(home, archive);
            return finish(begin(npm, ['install', '-g', target], changes));
          },
          hook(script, changes = {}, nested = false) {
            assert(['postinstall', 'preuninstall'].includes(script));
            if (inUse().length) {
              const recorded = state();
              assert(identity && checkListener(identity.pid) === identity.tick);
              assert(recorded === null || [0, identity.pid].includes(recorded.pid), 'Hook state names an unowned PID');
              if (recorded?.pid === identity.pid) {
                assert.deepEqual([recorded.host, recorded.port], [loopback, port]);
              }
            }
            const file = checkedFile(nested ? suite.root : home, path.join(nested ? path.dirname(suite.cli) : installed, 'scripts', script + '.js'));
            return finish(begin(node, [file], { npm_config_global: 'true', npm_command: 'install',
              npm_package_json: path.join(installed, 'package.json'), ...changes }));
          },
          installer(kind, { runHook = false } = {}) {
            assert(['js', 'sh'].includes(kind));
            const file = checkedFile(suite.root, path.join(path.dirname(suite.cli), 'install.' + kind));
            return finish(begin(kind === 'js' ? node : '/bin/bash', [file], runHook ? {} : { TELEPTY_SKIP_POSTINSTALL: '1' }));
          },
          async missingNpm(manager) {
            assert(bootstrapManagers.includes(manager));
            assert(noListener() && !state());
            fs.mkdirSync(bootstrapBin, { mode: 0o700 });
            const commands = manager === 'none' ? [] : [manager];
            if (['apt-get', 'yum', 'dnf'].includes(manager)) commands.push('curl', 'sudo');
            else if (manager === 'pacman') commands.push('sudo');
            for (const command of commands) {
              fs.writeFileSync(path.join(bootstrapBin, command), bootstrapTool, { flag: 'wx', mode: 0o500 });
            }
            assert.equal(fs.realpathSync(bootstrapBin), bootstrapBin);
            const parent = fs.lstatSync(bootstrapBin);
            assert(parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
            assert.deepEqual(fs.readdirSync(bootstrapBin).sort(), commands.sort());
            for (const command of commands) {
              const file = checkedFile(home, path.join(bootstrapBin, command));
              const stat = fs.lstatSync(file);
              assert(stat.uid === process.getuid() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o500);
              assert.equal(fs.readFileSync(file, 'utf8'), bootstrapTool);
            }
            const script = checkedFile(suite.root, path.join(path.dirname(suite.cli), 'install.sh'));
            const result = await finish(begin('/bin/bash', [script], { PATH: bootstrapBin }));
            assert(noListener() && !state() && !fs.existsSync(installed));
            return result;
          },
          async foreground() {
            assert(noListener() && !state());
            const run = begin(node, [bin('telepty'), 'daemon']);
            const daemon = await identify();
            assert.equal(daemon.pid, run.child.pid);
            return daemon;
          },
          async constructed(reportedVersion, { stop = 'accept', capabilities = ['wrapped-sessions', 'register-create-only'] } = {}) {
            assert(noListener() && !state());
            assert(['accept', 'drop'].includes(stop));
            const config = path.join(home, 'stand-in.json');
            fs.writeFileSync(config, JSON.stringify({ port, reportedVersion, stop, capabilities, token, stateFile }),
              { flag: 'wx', mode: 0o600 });
            const run = begin(node, [fs.realpathSync(new URL(import.meta.url)), '--stand-in', checkedFile(home, config)]);
            const daemon = await identify(reportedVersion);
            assert.equal(daemon.pid, run.child.pid);
            return daemon;
          },
        };
      },
      async close() {
        const children = [...running.values()];
        for (const run of children) run.child.kill('SIGKILL');
        const closed = await Promise.allSettled(children.map(run => waitForChild(run, 5000)));
        await registry.close();
        suite.close();
        const errors = closed.filter(result => result.status === 'rejected').map(result => result.reason);
        if (errors.length) throw new AggregateError(errors, 'Lifecycle children did not close during cleanup');
      },
    };
  } catch (error) {
    if (registry) await registry.close();
    suite.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === '--stand-in') {
  assert.equal(process.platform, 'linux', 'The lifecycle stand-in requires the Linux container');
  assert.equal(process.ppid, 1);
  assert(fs.existsSync('/.dockerenv'));
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo']);
  const configFile = checkedFile(process.env.HOME, process.argv[3]);
  const { port, reportedVersion, stop, capabilities, token, stateFile } = JSON.parse(fs.readFileSync(configFile));
  assert([defaultPort, secondaryPort].includes(port));
  assert.equal(stateFile, path.join(process.env.HOME, '.telepty/daemon-state.json'));
  assert.equal(fs.realpathSync(path.dirname(stateFile)), path.dirname(stateFile));
  const instance = randomBytes(18).toString('base64url');
  const claim = { pid: process.pid, version: reportedVersion, host: loopback, port,
    startedAt: new Date().toISOString(), instanceId: instance };
  const meta = { pid: process.pid, version: reportedVersion, host: loopback, port, instance_id: instance, capabilities };
  process.title = 'telepty-daemon';
  const server = createServer(async (request, response) => {
    if (request.socket.remoteAddress !== loopback || request.headers['x-telepty-token'] !== token) {
      response.writeHead(401).end();
      return;
    }
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET' && request.url === '/api/meta') response.end(JSON.stringify(meta));
    else if (request.method === 'POST' && request.url === '/api/daemon/stop') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.pid !== claim.pid || body.instance_id !== instance) response.writeHead(409).end('{}');
      else if (stop === 'drop') request.socket.destroy();
      else {
        response.writeHead(202).end(JSON.stringify({ accepted: true, pid: claim.pid, instance_id: instance }));
        server.close(() => process.exit());
      }
    } else if (request.method === 'POST' && request.url === '/api/sessions/register') {
      response.writeHead(409).end('{"code":"SESSION_EXISTS","error":"constructed duplicate"}');
    } else response.writeHead(404).end('{}');
  });
  function clear() { fs.rmSync(stateFile, { force: true }); }
  process.on('exit', clear);
  process.on('SIGTERM', () => server.close(() => process.exit()));
  server.listen(port, loopback);
  await once(server, 'listening');
  fs.writeFileSync(stateFile, JSON.stringify(claim), { flag: 'wx', mode: 0o600 });
}
