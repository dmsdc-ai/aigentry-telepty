import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { caseCommandTimeout, execPythonReplay } from './case-scope.mjs';
import { sha256 } from './isolation.mjs';
import { wave2Replay } from './consumer-w0.mjs';
import { consumerEnvironment, consumerInterpreter } from './platform.mjs';

// Keys namespace each pinned path by public repository.
const sources = {
  'aigentry-orchestrator/bin/lib/telepty-auth.sh': '41fa64d72e947b7134d955ea461b48770665deec8f4926c9018dee870d527a2d',
  'aigentry-orchestrator/bin/lib/telepty-listing.sh': 'a74247e13412512860ac1125b4058c4528bf813ed98750702b46bf5e3e2546c7',
  'aigentry-orchestrator/bin/current_screen.py': 'fec0bbf6b022a126211beee603bdbf69fd0127ddac6c6e1d2b1e2ac3232afa4d',
  'aigentry-orchestrator/bin/session-layout.py': 'f955a232d617bd569e69527dd00fd14fd5343d1fe52c9ba93a1160a74a5dca95',
  'aigentry-orchestrator/src/report/pump.ts': '3a2f5c0a2be18bc6f8dc3553ded02dc730f7b6b4f7fc93f42b071a49ade60a39',
  'aigentry-orchestrator/src/controller-link/send.ts': 'e9d0ed5a857dcea3e5b7a90fc3b7b0c7c88c601435d36aef4bf0c9119c94c176',
  'aigentry-orchestrator/src/dispatch/inject-id.ts': '3055de64ab0ac6d2681ff01394f2359e5e1d45f27cee7a475fcdab8c58c645cd',
  'aigentry-orchestrator/src/report/turn-hook.ts': 'acbcd83691846c5d79910ad1e711562f86cde8592aac763b3e505261c79376eb',
  'aigentry-orchestrator/bin/session-probe.py': 'cb7761e977a1a5c2aca5f4ab98d12252828e38c7b063da6258de25771c8d9a17',
  'aigentry-orchestrator/src/bus-bridge/cli.ts': 'b12a06c0317c7f671d8f1776ae2936c8933dfe69952c11c1745edbf812f0975e',
  'aigentry-orchestrator/src/cleanup/cli.ts': '4d6822a3545496d4ffedbfb51b8014ba4df49ace65cca1c618463662b153da13',
  'aigentry-orchestrator/src/tracker/cli.ts': 'd2b392c16f335ab941b626c305843f3f3bfc1c75a5c356554d2bad565f997051',
  'aigentry-orchestrator/src/orchestrator-boot/plan.ts': '98b7d810bd5454d95db842c7715134c2f0cfb6a60a68e1b92b7ca87f3b59cb19',
  'aigentry-orchestrator/src/session/worker-sandbox.ts': 'f5dab4a2418affec7b652bc972adfff88ac79d68a1edb3ab297be571f1db4a9e',
  // Reconciler declarations must stay outside main and the differing import.
  'aigentry-orchestrator/src/reconciler/cli.ts': '9ddeb77de97e1c47dd2a99ccd9b1869387543b985224e2a5be6dbaa1b65c3abf',
  'aigentry-orchestrator/src/orchestrator-boot/cli.ts': 'c0756247c5d810264e801117d3af0d1190869aa770c48b3b4ca1c84f635c4fc1',
  'aigentry-orchestrator/bin/init/cli.mjs': 'c057d25e13727753c0cb8d95c8e5736cb1b3d955caaca86853d25a8bcd96a4b1',
  'aigentry-orchestrator/src/hitl/cli.ts': 'e4d0ab78c5a68a6c00d94a5e99098c2a0856f0727c857d63797c930c67e81c92',
  'aigentry-orchestrator/src/report-target/cli.ts': '98598b0a0a75e0e6678cdfad3fbe5ba70062450368b504a10ac8929a4a3f176f',
  'aigentry-orchestrator/bin/context-compact.sh': '3cec173b7036593527671f14f021d9f1def0ea1f9ea39ce750c8b090d76eb130',
  'aigentry-orchestrator/bin/lib/platform-unix.sh': '0d26886910c30848453789e89acda5e0396d275b973219fd2be8ac29fbdad75f',
  'aigentry-orchestrator/src/bridge-auditor/cli.ts': 'a1508f6bd12b040c803f6c7528dcb84ee7a49c0f93c5259f03aefd965d107f36',
  'aigentry-orchestrator/src/comms-auditor/cli.ts': '81f89164e9a0aa552a98462bf73321d58fa482dcb41774b94dcf7aa474d21c35',
  'aigentry-orchestrator/bin/ask.sh': '669a51842759fa9f2488e057fc3f52c9e82e2d47fd9e35ab05b84c03193c8030',
  'aigentry-orchestrator/src/controller-link/pump.ts': '6bbab6b5b76a8375ef03b57584cb70ea8227105553637e0bd71f6dbc984b8248',
  'aigentry-orchestrator/src/controller-link/cli.ts': '8f2360c7cd306ca82ec24fd7182b16dbec815a6bbc58b214a3b741fdfe114b03',
  // Bind only boundVerbVerdict and its constant, outside the three operating-line differences.
  'aigentry-orchestrator/src/dispatch/cli.ts': '98f0c976e5f053d2ca4d1a13ac998230785f7e214f39e42e08abc8c4b7473a1b',
  'aigentry-devkit/skills/telepty-deliberate/scripts/telepty_deliberation_helper.py': '5c6d02cb2556edac256d93c279e41c82689925ecdf5e6a0143d5d0dad620b4e2',
  'aigentry-devkit/bin/open-session.sh': '667271169a1a3fc7efaec8e0e884fd9828c647e1149ff92933d8dbcf7afdce9a',
  'aigentry-devkit/install.ps1': '1074f57514cbd4c2846dfedcbc83274861dec5a97e1b9b9a087a4c2e8f5eb137',
  'aigentry-devkit/templates/scaffold/hooks/claude/context-ref.sh': 'c5712a3e8ac01cc40271137dfa798ac157bbe94d824bb331635b14ccab72b149',
  'aigentry-deliberation/lib/telepty.js': '9f37f6c6964153a05b7992d2b3b1fcf748618282b29c01531a5c39868909f6b2',
  'aterm/macos/Sources/AppDelegate.swift': '0832e34c795501f00f0b37d34979f3fceadbfcb4b7b95f6aa2a92b9f03c2825b',
  'aterm/bin/aterm': 'f197aac3b6326f0054010daac5961e9e277d2eb3d2a816bb47edc063fe8cdec1',
};

const layoutAdapter = String.raw`
import json
import runpy
import sys
from types import SimpleNamespace

namespace = runpy.run_path(sys.argv[1])
entry = json.load(sys.stdin)
name = 'get_kitty_window_names' if entry['mode'] == 'title' else 'get_telepty_sessions'
consumer = namespace[name]
consumer.__globals__['run'] = lambda *args, **kwargs: SimpleNamespace(
    stdout=entry['output'], stderr='', returncode=entry['rc'])
try:
    result = consumer()
    if entry['mode'] == 'title':
        result = result[0]
except SystemExit as e:
    result = e.code
print(json.dumps(result))
`;

export function consumers(suite, root) {
  if (!root) return {};
  const ts = suite.dependency('typescript');
  const verified = {};
  for (const [file, expected] of Object.entries(sources)) {
    const bytes = fs.readFileSync(path.join(root, file));
    assert.equal(sha256(bytes), expected, `Wrong bound consumer bytes for ${file}`);
    verified[file] = bytes.toString('utf8');
  }
  const consumerSource = (file, repository = 'aigentry-orchestrator') => {
    const source = verified[repository + '/' + file];
    assert(source, 'Missing verified source: ' + repository + '/' + file);
    return source;
  };

  // Transpile the unmodified declarations and their constants. This avoids executing the
  // orchestrator entry points and loading their services or filesystem-dependent imports.
  function declarations(file, names, imports = {}, localExports = [], repository) {
    const source = ts.createSourceFile(file, consumerSource(file, repository), ts.ScriptTarget.Latest, true);
    const selected = source.statements.filter(node =>
      (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) ||
      (ts.isVariableStatement(node) && node.declarationList.declarations.some(item => names.includes(item.name.getText(source)))));
    assert.equal(selected.length, names.length, `Missing bound declarations in ${file}`);
    const code = ts.transpileModule(selected.map(node => node.getText(source)).join('\n'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    return vm.runInNewContext(code + '\nObject.assign(exports, {' + localExports.join(', ') + '})',
      { exports, ...imports }, { filename: file, timeout: 1000 });
  }

  const { parseInjectId } = declarations('src/dispatch/inject-id.ts', ['parseInjectId']);
  const { submitOutcome, teleptyChildEnv, SID_RE } = declarations('src/report/pump.ts', [
    'submitOutcome', 'TELEPTY_IDENTITY_ENV', 'teleptyChildEnv', 'SID_RE',
  ], { process: { env: {} } });
  const { classifySend, sendChildEnv, SEND_FROM } = declarations('src/controller-link/send.ts', [
    'DEFINITE_REFUSAL_CODES', 'RESOLVER_REFUSALS', 'SSH_SUCCESS_RE', 'ANSI_RE', 'INJECT_ID_LINE_RE',
    'stripAnsi', 'classifySend', 'sendChildEnv', 'SEND_FROM',
  ], { parseInjectId, submitOutcome, teleptyChildEnv, process: { env: {} } });
  const { matchRefPrompt, bindPrompt } = declarations('src/report/turn-hook.ts', [
    'REF_PROMPT_HEAD', 'REF_PROMPT_TAIL', 'matchRefPrompt', 'bindPrompt', 'readBounded', 'REF_MAX_BYTES',
    'sha256Hex', 'parseTrailer', 'TRAILER_MARKER', 'TRAILER_RE', 'UUID_RE',
    'formalNames', 'FORMAL_RE', 'FORMAL_LIST_MAX',
  ], { path, createHash, Buffer }, ['bindPrompt']);
  const { stageWorkerRef } = declarations('src/session/worker-sandbox.ts', [
    'stageWorkerRef', 'assertConfinedTarget', 'identity', 'digest', 'writePrivate',
  ], { fs, path, createHash, process: { kill(pid, signal) {
    // The synthetic manifest names only the runner. No consumer may signal a process.
    assert.equal(pid, process.pid);
    assert.equal(signal, 0);
  } } });
  const { INPUT_POLICY_CLIENT_ENV } = declarations('src/orchestrator-boot/plan.ts', ['INPUT_POLICY_CLIENT_ENV']);

  function trackerCaller(env) {
    let claimed;
    const { cmdReportAck } = declarations('src/tracker/cli.ts', ['cmdReportAck'], {
      env, SID_RE, reportPumpDeps: () => ({}),
      reportUsage(cmd) { assert.fail(`Unexpected tracker usage for ${cmd}`); },
      reportAck: args => { claimed = args.byClaimed; return { stdout: '', status: 0 }; },
      process: { stdout: { write() {} }, stderr: { write() {} } },
    }, ['cmdReportAck']);
    cmdReportAck(['--dispatch-id', 'fixture', '--item', 'fixture', '--sha256', 'fixture', '--verdict', 'fixture']);
    return claimed;
  }

  function bootTarget(env) {
    const { preflightTarget } = declarations('src/orchestrator-boot/cli.ts', [
      'TELEPTY_PORT', 'preflightTarget', 'shown',
    ], { env }, ['preflightTarget']);
    return { ...preflightTarget() };
  }

  function bootInputPolicy(env, result) {
    const { INPUT_POLICY } = declarations('src/orchestrator-boot/cli.ts', [
      'INPUT_POLICY', 'inputPolicyRefusal', 'hasControlChar', 'refuseUnlessAdmitted',
      'allowCheckRefusal', 'allowCheckRelay', 'ALLOW_CHECK_ARGV', 'ALLOW_CHECK_SCHEMA',
      'ALLOW_CHECK_TIMEOUT_MS', 'ALLOW_CHECK_RELAY_BYTES',
    ], { env, INPUT_POLICY_CLIENT_ENV, MODE: 'boot', path, Buffer,
      writeOut(fd, message) { assert.fail(`Unexpected boot refusal on fd ${fd}: ${message}`); },
      process: { exit(rc) { assert.fail(`Unexpected boot exit ${rc}`); } },
      spawnSync(cmd, args) {
        assert.equal(cmd, 'telepty');
        assert.deepEqual(Array.from(args), ['allow-check', '--input-policy', 'user-supervised']);
        assert(result, 'Unexpected allow-check call');
        return { status: result.rc, signal: result.signal, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
      },
    }, ['INPUT_POLICY']);
    return INPUT_POLICY;
  }

  function python(file, adapter, input, extraFiles = [], replayOperation) {
    const verifiedCopy = path.join(suite.root, path.basename(file));
    fs.writeFileSync(verifiedCopy, consumerSource(file));
    const extraCopies = extraFiles.map(name => {
      const copy = path.join(suite.root, path.basename(name));
      fs.writeFileSync(copy, consumerSource(name));
      return copy;
    });
    const executable = consumerInterpreter('python');
    const trailingArgs = [verifiedCopy, ...extraCopies];
    const options = {
      input: JSON.stringify(input), env: consumerEnvironment({ PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, suite.root),
      cwd: suite.root, timeout: caseCommandTimeout(5000), killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'],
    };
    const result = replayOperation
      ? execPythonReplay(replayOperation, executable, adapter, trailingArgs, options)
      : execFileSync(executable, ['-I', '-B', '-c', adapter, ...trailingArgs], options);
    return JSON.parse(result.toString('utf8'));
  }
  const probeKind = (result) => python('bin/session-probe.py', String.raw`
import ast, json, os, re, runpy, subprocess, sys
from types import SimpleNamespace
from typing import Any

output, rc = json.load(sys.stdin)
adapter = runpy.run_path(sys.argv[2])
subprocess.run = lambda *args, **kwargs: SimpleNamespace(stdout=output.encode(), returncode=rc)
try:
    row = adapter['capture_object'](['telepty', 'session', 'info', 'fixture', '--json'])
except adapter['ScreenUnavailable'] as error:
    print(json.dumps({'error': str(error)}))
else:
    with open(sys.argv[1], encoding='utf-8') as source:
        tree = ast.parse(source.read())
    names = {'field', 'cli_kind_of', 'cli_from_info_or_screen'}
    tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    assert len(tree.body) == len(names)
    scope = {'os': os, 're': re, 'Any': Any}
    exec(compile(tree, sys.argv[1], 'exec'), scope)
    print(json.dumps({'kind': scope['cli_from_info_or_screen'](row, '')}))
`, [result.stdout.toString(), result.rc], ['bin/current_screen.py']);
  const layout = (mode, output, rc = 0, replayOperation) =>
    python('bin/session-layout.py', layoutAdapter, { mode, output, rc }, [], replayOperation);
  const bindScreen = (row, id) => python('bin/current_screen.py', String.raw`
import json, runpy, sys
module = runpy.run_path(sys.argv[1])
row, sid = json.load(sys.stdin)
try:
    print(json.dumps(module['session_binding'](row, sid)))
except module['ScreenUnavailable']:
    print('null')
`, [row, id]);
  const readViewport = (row, id) => python('bin/current_screen.py', String.raw`
import json, runpy, sys
module = runpy.run_path(sys.argv[1])
row, sid = json.load(sys.stdin)
try:
    print(json.dumps(module['read_current_screen'](sid, row, lambda: row)))
except module['ScreenUnavailable'] as error:
    print(json.dumps(str(error)))
`, [row, id]);

  function listingScript() {
    for (const name of ['telepty-auth.sh', 'telepty-listing.sh']) {
      fs.writeFileSync(path.join(suite.root, name), consumerSource('bin/lib/' + name));
    }
    return path.join(suite.root, 'telepty-listing.sh');
  }
  const listTrust = (id, result, httpStatus) => {
    const verdict = execFileSync(consumerInterpreter('bash'), ['--noprofile', '--norc', '-c', String.raw`
      . "$1"
      replay_telepty() { printf '%s' "$COMPAT_STDOUT"; return "$COMPAT_EXIT"; }
      replay_curl() { printf '%s' "$COMPAT_HTTP_STATUS"; }
      TELEPTY=replay_telepty
      CURL=replay_curl
      telepty_sid_live "$2"
      printf '%s' "$?"
    `, 'compat-listing', listingScript(), id], {
      cwd: suite.root, timeout: caseCommandTimeout(6000), killSignal: 'SIGKILL', env: consumerEnvironment({
        PATH: '/usr/bin:/bin', HOME: suite.root, TELEPTY_PORT: '1',
        COMPAT_STDOUT: result.stdout.toString('utf8'), COMPAT_EXIT: String(result.rc),
        COMPAT_HTTP_STATUS: String(httpStatus),
      }, suite.root),
    });
    return Number(verdict);
  };
  function registryList(reader, result, httpStatus) {
    const script = listingScript();
    function replay(cmd, args) {
      if (cmd === 'telepty') {
        assert.deepEqual(Array.from(args), ['list', '--json']);
        return { status: result.rc, stdout: result.stdout.toString() };
      }
      assert.equal(cmd, 'bash');
      assert.deepEqual(Array.from(args).slice(0, 4), ['-c', '. "$1"; telepty_listing_trusted "$2"', '_', script]);
      const listing = args[4];
      // Native Windows argv quoting can change embedded quotes in the JSON document.
      // Transport the same input as data, as listTrust does for its Bash replay.
      const run = spawnSync(consumerInterpreter('bash'), ['--noprofile', '--norc', '-c', String.raw`
        . "$1"
        replay_curl() { printf '%s' "$COMPAT_HTTP_STATUS"; }
        CURL=replay_curl
        telepty_listing_trusted "${process.platform === 'win32' ? '$COMPAT_LISTING' : '$2'}"
      `, '_', script, ...(process.platform === 'win32' ? [] : [listing])], {
        cwd: suite.root, timeout: caseCommandTimeout(6000), killSignal: 'SIGKILL', encoding: 'utf8',
        env: consumerEnvironment({
          PATH: '/usr/bin:/bin', HOME: suite.root, TELEPTY_PORT: '1', COMPAT_HTTP_STATUS: String(httpStatus),
          ...(process.platform === 'win32' ? { COMPAT_LISTING: listing } : {}),
        }, suite.root),
      });
      if (run.error) throw run.error;
      assert([0, 1].includes(run.status), 'Unexpected listing adapter status');
      return run;
    }
    const exit = new Error('cleanup replay exited');
    const diagnostics = [];
    const log = line => diagnostics.push(line);
    const processStub = { exit(code) { assert.equal(code, 3); throw exit; }, stderr: { write() {} } };
    const common = { TELEPTY: 'telepty', TELEPTY_LISTING_SH: script, log };
    const cleanup = reader === 'cleanup';
    const { teleptyListJson } = declarations('src/' + reader + '/cli.ts', [
      'teleptyListJson', 'listingTrusted', 'chomp',
      ...(cleanup ? ['isJson', 'capture'] : ['jqTruthyJson']),
    ], cleanup ? {
      ...common, spawnSync: replay, err: log, process: processStub, Buffer,
      env: {}, whichTelepty: () => 'fixture-telepty',
    } : { ...common, run: replay }, ['teleptyListJson']);
    try {
      return { listing: teleptyListJson(), diagnostics };
    } catch (error) {
      if (error !== exit) throw error;
      return { listing: null, diagnostics };
    }
  }

  function cleanupDelete(sid, port, httpStatus) {
    const logs = [], errors = [];
    const { deleteSessionRegistry } = declarations('src/cleanup/cli.ts', [
      'deleteSessionRegistry', 'capture', 'chomp',
    ], {
      env: { TELEPTY_PORT: String(port) }, teleptyAuthToken: () => 'fixture-token',
      log: line => logs.push(line), err: line => errors.push(line),
      spawnSync(cmd, args) {
        assert.equal(cmd, 'curl');
        assert.deepEqual(Array.from(args), ['-s', '-o', '/dev/null', '-w', '%{http_code}',
          '-H', 'x-telepty-token: fixture-token', '-X', 'DELETE', 'http://127.0.0.1:' + port + '/api/sessions/' + sid]);
        return { stdout: String(httpStatus), status: httpStatus === '000' ? 7 : 0 };
      },
    }, ['deleteSessionRegistry']);
    deleteSessionRegistry(sid);
    return { logs, errors };
  }

  async function bridgeListen(output) {
    const events = [];
    const { subscribe } = declarations('src/bus-bridge/cli.ts', [
      'PROJECTION', 'bridgeLine', 'subscribe', 'SURFACE_ORPHANED_SRC', 'SURFACE_MISMATCHED_SRC',
      'ERRLOG_MAX_BYTES', 'numEnv',
    ], {
      env: {}, STATE_DIR: suite.root, path, TELEPTY: 'telepty', ERRLOG: 'fixture-error-log',
      exists: () => false, fs: { openSync: () => 3, closeSync() {} },
      spawn(cmd, args, opts) {
        assert.equal(cmd, 'telepty');
        assert.deepEqual(Array.from(args), ['listen']);
        assert.deepEqual(Array.from(opts.stdio), ['ignore', 'pipe', 3]);
        const child = new EventEmitter();
        child.stdout = Readable.from([output]);
        child.stdout.once('end', () => child.emit('exit', 0));
        return child;
      },
      listenChild: null, READ_TIMEOUT: 1, setTimeout, clearTimeout,
      healthUpdate() {}, nowIso: () => 'fixture', bridgeTick() {},
      spoolAppend: (file, payload) => events.push({ file: path.basename(file), payload }),
    }, ['subscribe']);
    await subscribe();
    return events;
  }

  return { classifySend, submitOutcome, parseInjectId, matchRef: matchRefPrompt, bindPrompt: (args, prompt) => bindPrompt(fs, args, prompt),
    layout, bindScreen, readViewport, listTrust, teleptyChildEnv, sendChildEnv,
    probeKind, stageWorkerRef, trackerCaller, bootTarget, bootInputPolicy, bridgeListen, registryList, cleanupDelete,
    w0: wave2Replay({ suite, declarations, consumerSource, teleptyChildEnv, sendChildEnv, SEND_FROM }) };
}

export function classifySubmit({ submitOutcome, capture }) {
  for (const [label, rc, stdout, stderr, expected] of [
    ['queued', 0, '⚠️  Submitted via pty_cr, but recipient is BUSY — text QUEUED, NOT consumed as a new turn.\n', '', 'queued'],
    ['consumed', 0, '✅ Submitted via pty_cr — consumed as a new turn.\n', '', 'consumed'],
    ['unobservable', 0, '✅ Submitted via pty_cr (consumption=unknown — delivered to PTY; turn-consumption not observable).\n', '', 'unknown'],
    ['timeout', 0, '⚠️  Submit gated-timeout (gate_timeout, last_state=working).\n', '', 'gate_timeout'],
    ['http-refusal', 1, '', '⚠️  Submit failed: [POLL_ONLY] Mailbox sessions accept queued text only.\n', 'failed'],
    ['transport-error', 1, '', '⚠️  Submit failed: fetch failed\n', 'failed'],
    ['plain', 0, '✅ Submitted via pty_cr\n', '', 'unknown'],
    ['killed', null, 'QUEUED, NOT consumed\n', '', 'unknown'],
  ]) {
    capture(`consumer/submit-${label}`, { stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), rc }, 'constructed');
    assert.equal(submitOutcome({ rc, stdout, stderr }), expected, label);
  }
}

export function classifySends({ classifySend, sends, capture }) {
  for (const { label, result, expected } of sends) {
    const { rc, stdout, stderr } = result;
    const actual = classifySend({ rc, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8') });
    assert.equal(actual.result, expected, label);
    if (expected === 'handed_over') assert.match(actual.inject_id, /^[0-9a-f-]{36}$/);
  }
  const id = '9bbfcb42-a449-41cf-a401-97dccbff4ad9';
  const idLine = `   inject_id: ${id}\n`;
  const ssh = "✅ Context injected successfully into 'fixture' @ peer.\n";
  const refusal = '❌ [SESSION_NOT_FOUND] Session not found\n';
  for (const [label, rc, stdout, stderr, expected, injectId] of [
    ['ssh-id', 0, ssh + idLine, '', 'handed_over', id],
    ['ssh-no-id', 0, ssh, '', 'handed_over', null],
    ['ssh-reference', 0, ssh.trimEnd() + ' (ref: file)\n', '', 'unknown', null],
    ['two-id-lines', 0, idLine.repeat(2), '', 'unknown', null],
    ['two-id-lines-plus-ssh', 0, idLine.repeat(2) + ssh, '', 'handed_over', null],
    ['wrong-stream', 0, '', idLine, 'unknown', null],
    ['nonzero-id', 1, idLine, refusal, 'unknown', null],
    ['echoed-envelope', 1, '⟦aigentry-ctl\n', refusal, 'unknown', null],
    ['unrelated-error', 1, '', 'connection reset\n', 'unknown', null],
    ['no-status', null, idLine, refusal, 'unknown', null],
  ]) {
    capture(`consumer/send-${label}`, { stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), rc }, 'constructed');
    const actual = classifySend({ rc, stdout, stderr });
    assert.equal(actual.result, expected, label);
    assert.equal(actual.inject_id, injectId, label);
  }
}
