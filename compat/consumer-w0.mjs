import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { notePlatformPidBashFailure } from './case-scope.mjs';
import { caseCommandTimeout, execPythonReplay } from './case-scope.mjs';
import { consumerEnvironment, consumerInterpreter } from './platform.mjs';

const text = bytes => bytes.toString('utf8');
const spawnResult = ({ rc, stdout, stderr, signal = null }) =>
  ({ status: rc, stdout: text(stdout), stderr: text(stderr), signal });
const runnerResult = ({ rc, stdout, stderr, truncated = false }) =>
  ({ rc, stdout: text(stdout), stderr: text(stderr), truncated });
const plain = value => JSON.parse(JSON.stringify(value));
const outsideReplay = name => () => assert.fail(`Unexpected replay call to ${name}`);

export function wave2Replay({ suite, declarations, consumerSource, teleptyChildEnv, sendChildEnv, SEND_FROM }) {
  const plan = declarations('src/orchestrator-boot/plan.ts', [
    'BOOT_CAPABILITIES_SCHEMA', 'BOOT_CAPABILITIES_MAX_BYTES', 'bootCapabilitiesDocument',
  ], { Buffer });
  const { INJECT_TIMEOUT_MS } = declarations('src/report/pump.ts', ['INJECT_TIMEOUT_MS']);

  function boot(result, { port = 3848, replies = {} } = {}) {
    return declarations('src/orchestrator-boot/cli.ts', [
      'PREFLIGHT_TIMEOUT_MS', 'PREFLIGHT_OUTPUT_BYTES', 'CREATE_VERB', 'REQUIRED_DAEMON_CAPS',
      'TELEPTY_MIN_VERSION', 'TELEPTY_INSTALL_COMMAND', 'TELEPTY_REQUIREMENT', 'TELEPTY_DAEMON_REQUIREMENT',
      'TELEPTY_PORT', 'preflightTarget', 'shown', 'sidPathSegment', 'jsonObject',
      'bootCapabilitiesRefusal', 'bootPreflight', 'localGet',
    ], {
      ...plan, env: { TELEPTY_PORT: String(port) }, CURL_CMD: 'curl',
      teleptyAuthToken: () => 'fixture', noTeleptyOnPath: () => false,
      bootDoor(script, args) {
        if (script === 'exec telepty boot-capabilities') return spawnResult(result);
        assert.equal(script, 'exec -- "$@"');
        const url = new URL(args.at(-1));
        assert.equal(url.origin, 'http://127.0.0.1:' + port);
        const reply = replies[url.pathname];
        assert(reply, 'Unexpected boot lookup: ' + url.pathname);
        return { status: 0, signal: null, stdout: text(reply.bytes) + '\n' + reply.status };
      },
    }, ['bootCapabilitiesRefusal', 'bootPreflight']);
  }

  function capabilities(result) {
    const { teleptyCapabilityVerdict } = declarations('bin/init/cli.mjs', [
      'teleptyCapabilityVerdict', 'shownJson', 'TELEPTY_REQUIRED_VERBS',
      'TELEPTY_CAPABILITIES_SCHEMA', 'TELEPTY_PROBE_TIMEOUT_MS', 'TELEPTY_PROBE_MAX_BYTES',
    ], { process: { platform: 'linux' }, Buffer, winRun: outsideReplay('winRun'), spawnSync(bin, args) {
      assert.equal(bin, '/fixture/telepty');
      assert.deepEqual(Array.from(args), ['boot-capabilities']);
      return spawnResult(result);
    } }, ['teleptyCapabilityVerdict']);
    const { boundVerbVerdict } = declarations('src/dispatch/cli.ts', ['boundVerbVerdict', 'BOUND_VERB'],
      { ...plan, TELEPTY: 'telepty', capture(bin, args) {
        assert.equal(bin, 'telepty');
        assert.deepEqual(Array.from(args), ['boot-capabilities']);
        return { status: result.rc, stdout: text(result.stdout), signal: result.signal ?? undefined };
      } }, ['boundVerbVerdict']);
    return plain([teleptyCapabilityVerdict('/fixture/telepty'), boundVerbVerdict(), boot(result).bootCapabilitiesRefusal()]);
  }

  function reportPort(result, from, expected) {
    const { defaultTeleptyPort } = declarations('src/report/pump.ts', [
      'defaultTeleptyPort', 'BROKER_SID', 'isRecord',
    ], { process: { platform: 'linux' }, crossSpawn: { sync: outsideReplay('crossSpawn.sync') },
      INJECT_TIMEOUT_MS, teleptyChildEnv: () => teleptyChildEnv({}), spawnSync(bin, args) {
      assert.equal(bin, 'telepty');
      assert.deepEqual(Array.from(args), expected);
      return spawnResult(result);
    } });
    return defaultTeleptyPort('telepty', from);
  }

  function runner(result, expected) {
    return { run(bin, args) {
      assert.equal(bin, 'telepty');
      assert.deepEqual(Array.from(args), expected);
      return Promise.resolve(runnerResult(result));
    } };
  }

  async function controllerNotice(result, expected, target, prompt) {
    const { runnerNoticePort } = declarations('src/controller-link/pump.ts', ['runnerNoticePort', 'NOTICE_TIMEOUT_MS'],
      { INJECT_TIMEOUT_MS, SEND_FROM, teleptyChildEnv });
    return plain(await runnerNoticePort(runner(result, expected), 'telepty', {}).inject(target, prompt));
  }

  async function controllerAudit(result, expected, query) {
    const { defaultAuditReader } = declarations('src/controller-link/cli.ts', [
      'defaultAuditReader', 'isObj', 'AUDIT_TIMEOUT_MS',
    ], { sendChildEnv });
    return plain(await defaultAuditReader(runner(result, expected), 'telepty', {}).page(query));
  }

  function probeHost(status, port) {
    const { probeHost } = declarations('src/report-target/cli.ts', ['probeHost', 'chomp'], {
      CURL: 'curl', PORT: port, spawnSync(bin, args) {
        assert.equal(bin, 'curl');
        assert.equal(args.at(-1), 'http://127.0.0.1:' + port + '/api/meta');
        return { status: status === 0 ? 7 : 0, stdout: String(status).padStart(3, '0') };
      },
    }, ['probeHost']);
    return probeHost('127.0.0.1');
  }

  function trackerObservation(reply, port, sid, injectId) {
    const observations = [];
    const alerts = [];
    const { pollObservationsAndHold } = declarations('src/tracker/cli.ts', [
      'pollObservationsAndHold', 'chomp', 'parseOrEmpty', 'jsonGet', 'jsonSub', 'pyDumps',
    ], {
      env: { TELEPTY_PORT: String(port) }, CURL: 'curl', teleptyAuthToken: () => 'fixture',
      capture(bin, args) {
        assert.equal(bin, 'curl');
        assert.equal(args.at(-1), 'http://127.0.0.1:' + port + '/api/inject-observations/' + injectId);
        return { status: 0, stdout: text(reply.bytes) + '\n' + reply.status };
      },
      registryRun(args) { observations.push(Array.from(args)); return 0; },
      seenContains: () => false, nowIso: () => 'fixture', OBSERVATIONS_LOG: 'events', OBSERVATIONS_SEEN: 'seen',
      DISCONNECTED_LOG: 'disconnected',
      fs: { appendFileSync() {} }, emitAlert: line => alerts.push(line), forwardToOrch() {},
    }, ['pollObservationsAndHold']);
    const hold = pollObservationsAndHold(sid, 'fixture-dispatch', injectId);
    return { hold, observations, alerts };
  }

  function cleanupProcess(snapshot, sid, { rows, supervisor, child, status = 0 } = {}) {
    const signals = [];
    const { initialProcessView, killParentTeleptyAllow, metaClearVeto } = declarations('src/cleanup/cli.ts', [
      'initialProcessView', 'killParentTeleptyAllow', 'metaClearVeto', 'psSnapshot', 'fields', 'safePid',
      'pidIsSelfOrAncestor', 'selfOrAncestorIn', 'selfAncestry',
    ], {
      path, env: {}, CLEANUP_SELF_PID: '1', CLEANUP_PS_CMD: 'ps', KILL_CMD: 'kill',
      capture(bin, args) {
        assert.equal(bin, 'ps');
        assert.deepEqual(Array.from(args), ['-eo', 'pid,ppid,command']);
        return { status, stdout: snapshot };
      },
      runQuiet(bin, args) { assert.equal(bin, 'kill'); signals.push(Array.from(args)); return 0; },
      log() {}, err() {},
    }, ['initialProcessView', 'killParentTeleptyAllow', 'metaClearVeto']);
    if (rows) return metaClearVeto(rows, { supervisor, child });
    const view = initialProcessView(sid);
    killParentTeleptyAllow(sid);
    return { view, signals };
  }

  function bridgeProcess(argv, sid) {
    const { isOrchestratorBridge } = declarations('src/bridge-auditor/cli.ts', [
      'isOrchestratorBridge', 'INTERPRETERS', 'BRIDGE_VERBS',
    ], { path, ORCH_SID: sid }, ['isOrchestratorBridge']);
    return isOrchestratorBridge(argv);
  }

  function noticeCaller(kind, result, target, { sender = 'orchestrator', prompt = 'fixture notice' } = {}) {
    const calls = [];
    const alerts = [];
    const record = (bin, args) => { assert.equal(bin, 'telepty'); calls.push(Array.from(args)); return result.rc; };
    const common = { TELEPTY: 'telepty', ORCH_SID: target, commandExists: () => true, runQuiet: record };
    let decision;
    if (kind === 'hitl') {
      const gate = { id: 'fixture', kind: 'review', question: 'Fixture question', source: sender };
      const { notifyGate } = declarations('src/hitl/cli.ts', ['notifyGate'], {
        ...common, gateField: (_file, key) => gate[key], readGate: () => gate,
      }, ['notifyGate']);
      decision = notifyGate('fixture-gate');
    } else if (kind === 'reconciler') {
      const { resumeWorker } = declarations('src/reconciler/cli.ts', ['resumeWorker', 'RESUME_MSG'], {
        ...common, ORCH_SID: sender, resumeLedger: () => 'SEND 1', RESUME_MAX_PER_HOUR: 1,
        emitAlert: line => alerts.push(line), log() {},
      }, ['resumeWorker']);
      resumeWorker(target);
    } else {
      const { forwardToOrch } = declarations('src/tracker/cli.ts', ['forwardToOrch'], {
        ...common, TRACKER_SID: sender, hostPowerState: () => 'awake',
        SLEEP_QUEUE: 'fixture-queue', nowIso: () => 'fixture',
        fs: { appendFileSync: outsideReplay('tracker sleep queue') },
      }, ['forwardToOrch']);
      forwardToOrch(prompt);
    }
    return { calls, alerts, decision };
  }

  async function gateDecision(result, target) {
    const complete = new Error('fixture exit');
    const calls = [];
    const patches = [];
    let status;
    const { cmdDecide } = declarations('src/hitl/cli.ts', ['cmdDecide', 'decideRest', 'shiftTwo'], {
      path, DECIDED_DIR: '/fixture/decided', PENDING_DIR: '/fixture/pending',
      mktempFile: name => name, claimRename: () => true, nowIso: () => 'fixture',
      gateField: (_file, name) => ({ subject_sid: target, resume: 'reinject' })[name],
      registryCloseGate(sid) { assert.equal(sid, target); },
      registryClearRedispatch: outsideReplay('registryClearRedispatch'),
      registrySetLifecycle: outsideReplay('registrySetLifecycle'),
      die: outsideReplay('HITL error'), usage: outsideReplay('HITL usage'), isFile: () => false,
      TELEPTY: 'telepty', ORCH_SID: 'orchestrator', commandExists: () => true,
      runQuiet(bin, args) { assert.equal(bin, 'telepty'); calls.push(Array.from(args)); return result.rc; },
      async gatePatch(_claim, fields) { patches.push(Object.fromEntries(fields)); },
      fs: { renameSync() {} }, out() {}, errOut() {},
      process: { exit(rc) { status = rc; throw complete; } },
    }, ['cmdDecide']);
    try { await cmdDecide('approve', ['fixture']); } catch (error) { if (error !== complete) throw error; }
    return { status, calls, patches };
  }

  function sleepDigest(result) {
    const calls = [];
    const alerts = [];
    let removed = false;
    const { deliverSleepDigest, readLines } = declarations('src/reconciler/cli.ts', [
      'deliverSleepDigest', 'readLines',
    ], {
      TELEPTY: 'telepty', ORCH_SID: 'orchestrator', SLEEP_QUEUE: 'fixture-queue',
      SLEEP_DIGEST_MAX_LINES: '1', hostPowerState: () => 'awake',
      fs: {
        readFileSync(file) { assert.equal(file, 'fixture-queue'); return 'fixture-time\tfixture note\n'; },
        rmSync(file) { assert.equal(file, 'fixture-queue'); removed = true; },
      },
      commandExists: () => true,
      runQuiet(bin, args) { assert.equal(bin, 'telepty'); calls.push(Array.from(args)); return result.rc; },
      emitAlert: line => alerts.push(line), log() {},
    }, ['deliverSleepDigest', 'readLines']);
    assert.equal(typeof readLines, 'function');
    deliverSleepDigest();
    return { calls, alerts, removed };
  }

  async function deliberation(frame, event, reply, daemon, authenticated, host = '127.0.0.1', port = daemon.port) {
    const token = authenticated ? daemon.token : '';
    let published = false;
    const bound = declarations('lib/telepty.js', [
      'TELEPTY_DEFAULT_HOST', 'TELEPTY_PORT', 'resolveTeleptyBusUrl', 'handleTeleptyBusMessage', 'notifyTeleptyBus',
    ], {
      process: { env: { TELEPTY_HOST: host, TELEPTY_PORT: String(port) } },
      URL, loadTeleptyAuthToken: () => token, teleptyBusState: {}, _deps: { appendRuntimeLog() {} },
      ackPendingTeleptyTurn: outsideReplay('transport acknowledgement'),
      completePendingTeleptySemantic: outsideReplay('semantic completion'),
      updateTeleptySessionHealth: outsideReplay('health event'),
      async fetch(url, options) {
        assert.equal(url, 'http://' + host + ':' + port + '/api/bus/publish');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['x-telepty-token'], token || undefined);
        assert.equal(options.body, JSON.stringify(event));
        published = true;
        return { ok: reply.status === 200, status: reply.status, json: async () => reply.json() };
      },
    }, [], 'aigentry-deliberation');
    const url = new URL(bound.resolveTeleptyBusUrl());
    assert.equal(url.host, host + ':' + port);
    assert.equal(url.pathname, '/api/bus');
    assert.equal(url.searchParams.get('token'), token || null);
    const outcome = plain(await bound.notifyTeleptyBus(event));
    assert(published, 'The publisher did not reach the replay transport');
    return { outcome, event: plain(bound.handleTeleptyBusMessage(frame)) };
  }

  function shell(file, names, program, args = [], env = {}, repository, diagnosePlatformPid = false) {
    const source = consumerSource(file, repository).split('\n');
    const body = names.map(name => {
      const start = source.indexOf(name + '() {');
      const end = source.indexOf('}', start + 1);
      assert(start >= 0 && end > start, 'Missing shell declaration: ' + name);
      return source.slice(start, end + 1).join('\n');
    }).join('\n');
    const executable = consumerInterpreter('bash');
    const argv = ['--noprofile', '--norc', '-c', body + '\n' + program, 'compat-replay', ...args];
    const options = {
      cwd: suite.root, timeout: caseCommandTimeout(5000), killSignal: 'SIGKILL',
      env: consumerEnvironment({
        HOME: suite.root, PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', LANG: 'C.UTF-8', ...env,
      }, suite.root),
    };
    if (!diagnosePlatformPid) return execFileSync(executable, argv, options).toString();

    const started = performance.now();
    let output;
    try {
      output = execFileSync(executable, argv, options);
    } catch (error) {
      try {
        notePlatformPidBashFailure(error, options.timeout, performance.now() - started);
      } finally {
        throw error;
      }
    }
    return output.toString();
  }

  function listingVerdict(reply, list, sid, port) {
    const file = 'bin/lib/telepty-listing.sh';
    return JSON.parse(shell(file, [
      'telepty_listing_verdict', 'telepty_listing_well_formed', 'telepty_listing_trusted', 'telepty_sid_live',
    ], String.raw`
      telepty_auth_token() { printf fixture; }
      replay_curl() {
        for last; do :; done
        test "$last" = "http://127.0.0.1:$TELEPTY_PORT/api/sessions" || return 97
        printf '%s' "$COMPAT_HTTP"
      }
      replay_telepty() {
        test "$*" = 'list --json' || return 97
        printf '%s' "$COMPAT_LIST"
        return "$COMPAT_RC"
      }
      CURL=replay_curl TELEPTY=replay_telepty
      verdict=$(telepty_listing_verdict)
      telepty_sid_live "$1"
      printf '["%s",%s]' "$verdict" "$?"
    `, [sid], { COMPAT_HTTP: String(reply.status), TELEPTY_PORT: String(port),
      COMPAT_LIST: text(list.stdout), COMPAT_RC: String(list.rc) }));
  }

  function contextSession(reply, sid) {
    return shell('bin/context-compact.sh', ['session_probe'], String.raw`
      telepty_auth_token() { printf fixture; }
      curl() {
        for last; do :; done
        test "$last" = "$api/api/sessions" || return 97
        test "$COMPAT_STATUS" = 200 || return 22
        printf '%s' "$COMPAT_BODY"
      }
      api=http://127.0.0.1:1
      session_probe "$1"
    `, [sid], { COMPAT_STATUS: String(reply.status), COMPAT_BODY: text(reply.bytes) });
  }

  function askInject(result, from, to, prompt) {
    return JSON.parse(shell('bin/ask.sh', ['inject_peer'], String.raw`
      replay() {
        node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@" > "$COMPAT_ARGV"
        printf '%s' "$COMPAT_OUT"
        printf '%s' "$COMPAT_ERR" >&2
        return "$COMPAT_RC"
      }
      TELEPTY=replay from=$1 to=$2
      output=$(inject_peer "$3" 2>"$COMPAT_STDERR")
      exit_code=$?
      jq -nc --arg stdout "$output" --rawfile stderr "$COMPAT_STDERR" \
        --argjson exit "$exit_code" --slurpfile argv "$COMPAT_ARGV" \
        '{stdout:$stdout, stderr:$stderr, rc:$exit, argv:$argv[0]}'
    `, [from, to, prompt], {
      COMPAT_OUT: text(result.stdout), COMPAT_ERR: text(result.stderr), COMPAT_RC: String(result.rc),
      COMPAT_STDERR: path.join(suite.root, 'ask-stderr'), COMPAT_ARGV: path.join(suite.root, 'ask-argv'),
    }));
  }

  function contextRestore(result, sid) {
    return JSON.parse(shell('bin/context-compact.sh', ['restore_line', 'wait_and_restore'], String.raw`
      date() {
        if [ "$1" = '+%s' ] && [ ! -e "$COMPAT_CLOCK" ]; then
          : > "$COMPAT_CLOCK"
          echo 0
        elif [ "$1" = '+%s' ]; then
          echo 200
        else
          echo 'fixture time'
        fi
      }
      session_probe() { return 97; } # Clock is already past the deadline.
      replay() {
        node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@" > "$COMPAT_ARGV"
        return "$COMPAT_RC"
      }
      telepty=replay poll_ms=1
      output=$(wait_and_restore "$1" fixture.snapshot)
      status=$?
      jq -nc --arg stdout "$output" --argjson rc "$status" --slurpfile argv "$COMPAT_ARGV" \
        '{stdout:$stdout, rc:$rc, argv:$argv[0]}'
    `, [sid], {
      COMPAT_RC: String(result.rc), COMPAT_CLOCK: path.join(suite.root, 'clock-' + result.rc),
      COMPAT_ARGV: path.join(suite.root, 'context-argv'),
    }));
  }

  function platformPid(snapshot, sid) {
    return shell('bin/lib/platform-unix.sh', ['platform::session_pid'], String.raw`
      ps() { printf '%s' "$COMPAT_PS"; }
      platform::session_pid "$1"
    `, [sid], { COMPAT_PS: snapshot }, undefined, process.platform === 'win32').trim();
  }

  function hookVersion(result, minimum) {
    return JSON.parse(shell('templates/scaffold/hooks/claude/context-ref.sh', ['parse_semver', 'semver_ge'], String.raw`
      version=$(parse_semver "$1")
      decision=old
      if semver_ge "$version" "$2"; then decision=supported; fi
      printf '["%s","%s"]' "$version" "$decision"
    `, [text(result.stdout), minimum], {}, 'aigentry-devkit'));
  }

  function openSessionFallback(result, sid, cwd, tmux) {
    return JSON.parse(shell('bin/open-session.sh', ['fallback_spawn'], String.raw`
      tmux() { return 97; }
      platform::has_tmux_session() { test "$COMPAT_TMUX" = yes; }
      platform::spawn_tmux_window() {
        node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@" > "$COMPAT_ARGV"
      }
      telepty() {
        node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@" > "$COMPAT_ARGV"
        return "$COMPAT_RC"
      }
      sid=$(fallback_spawn "$1" "$2" /bin/cat 2>/dev/null)
      jq -nc --arg sid "$sid" --slurpfile argv "$COMPAT_ARGV" '{sid:$sid, argv:$argv[0]}'
    `, [sid, cwd], { COMPAT_TMUX: tmux ? 'yes' : 'no', COMPAT_RC: String(result.rc),
      COMPAT_ARGV: path.join(suite.root, 'open-session-argv') }, 'aigentry-devkit'));
  }

  function python(source, adapter, input, diagnoseFailure = false) {
    const executable = consumerInterpreter('python');
    const options = {
      input: JSON.stringify({ source, ...input }), cwd: suite.root, timeout: caseCommandTimeout(6000), killSignal: 'SIGKILL',
      env: consumerEnvironment({ HOME: suite.root, TMPDIR: suite.root, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, suite.root),
      // Request pipes explicitly to keep execFileSync from echoing the diagnostic replay's stderr.
      ...(diagnoseFailure ? { stdio: ['pipe', 'pipe', 'pipe'] } : {}),
    };
    const output = diagnoseFailure
      ? execPythonReplay('CT-I2-37-python-replay', executable, adapter, [], options)
      : execFileSync(executable, ['-I', '-B', '-c', adapter], options);
    return JSON.parse(text(output));
  }

  function atermFallback(result, sender, workspace, prompt) {
    const script = consumerSource('bin/aterm', 'aterm');
    const inject = script.indexOf('\n    inject)');
    const startMarker = "python3 -c '\n";
    const start = script.indexOf(startMarker, inject) + startMarker.length;
    const end = script.indexOf('\n\' "$_force_flag"', start);
    assert(inject >= 0 && start >= inject && end > start, 'Missing aterm Python inject block');
    return python(script.slice(start, end), String.raw`
import ast, json, sys
from types import SimpleNamespace
entry = json.load(sys.stdin)
tree = ast.parse(entry['source'])
tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'telepty_fallback']
assert len(tree.body) == 1
def replay(program, argv):
    assert program == 'telepty'
    print(json.dumps({'argv': argv, 'result': entry['result']}))
    raise SystemExit(0)
entry['os'] = SimpleNamespace(execvp=replay)
exec(compile(tree, 'aterm-fallback', 'exec'), entry)
entry['telepty_fallback']()
`, { result: runnerResult(result), from_sender: sender, workspace, msg: prompt });
  }

  function devkit(help, sessionList, denied, launches, port, diagnoseFailure = false) {
    const file = 'skills/telepty-deliberate/scripts/telepty_deliberation_helper.py';
    const mark = diagnoseFailure && process.platform === 'win32' ? '# compat-stage\n' : '';
    return python(consumerSource(file, 'aigentry-devkit'), String.raw`
import ast, contextlib, io, json, os, re, sys, tempfile, textwrap, urllib.error, urllib.request
from types import SimpleNamespace

${mark}entry = json.load(sys.stdin)
${mark}tree = ast.parse(entry['source'])
names = set('detect_features kickoff_deliberate kickoff_fallback load_sessions load_sessions_from_api '
            'load_sessions_from_cli strip_ansi derive_project normalize_participants build_prompt render_session_map'.split())
tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
assert len(tree.body) == len(names)
calls = []
base = 'http://127.0.0.1:' + str(entry['port'])
def urlopen(request, timeout):
    assert request.full_url == base + '/api/sessions'
    assert entry['denied'] == 401
    raise urllib.error.HTTPError(request.full_url, 401, 'Unauthorized', None, None)
def replay(argv):
    assert argv[0] == 'telepty'
    if argv[1:] == ['list']:
        result = entry['listing']
    elif argv[1] in ('--help', 'inject') or argv[1:] == ['deliberate', '--help']:
        result = entry['help'][' '.join(argv[1:])]
    else:
        assert argv[1] in ('deliberate', 'multicast')
        calls.append(argv)
        result = entry['launches'][argv[1]]['result']
    return SimpleNamespace(stdout=result['stdout'], stderr=result['stderr'], returncode=result['rc'])

scope = dict(globals(), run_command=replay, DEFAULT_API=base)
urllib.request.urlopen = urlopen
os.environ['TELEPTY_SESSION_ID'] = 'orchestrator'
exec(compile(tree, 'deliberation-helper', 'exec'), scope)
${mark}features = scope['detect_features']()
${mark}if entry['launches'] is None:
    print(json.dumps(dict(features=features)))
    raise SystemExit(0)
results = {}
for verb in ('deliberate', 'multicast'):
    case = entry['launches'][verb]
    args = SimpleNamespace(initiator='orchestrator', reply_to=None, thread_id='fixture',
                           topic=case['topic'], context='', participants=case['participants'], dry_run=False)
    fn = 'kickoff_deliberate' if verb == 'deliberate' else 'kickoff_fallback'
    out, err = io.StringIO(), io.StringIO()
    rc = 0
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            scope[fn](args)
        except SystemExit as failure:
            rc = failure.code
    results[verb] = dict(stdout=out.getvalue(), stderr=err.getvalue(), rc=rc)
${mark}print(json.dumps(dict(features=features, launches=calls, results=results)))
${mark}`, { help: Object.fromEntries(Object.entries(help).map(([key, result]) => [key, runnerResult(result)])),
      listing: sessionList ? runnerResult(sessionList) : null, denied: denied.status, port,
      launches: launches && Object.fromEntries(Object.entries(launches).map(([key, spec]) =>
        [key, { ...spec, result: runnerResult(spec.result) }])) }, diagnoseFailure);
  }

  function devkitFeatures(help, denied, port) {
    return devkit(help, null, denied, null, port).features;
  }

  return {
    capabilities, boot, reportPort, controllerNotice, controllerAudit, probeHost, trackerObservation,
    cleanupProcess, bridgeProcess, noticeCaller, gateDecision, sleepDigest, deliberation, listingVerdict, contextSession,
    askInject, contextRestore, platformPid, hookVersion, openSessionFallback, atermFallback, devkit, devkitFeatures,
  };
}
