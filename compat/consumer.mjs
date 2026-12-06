import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { sha256 } from './isolation.mjs';

// Exact file bytes at aigentry-orchestrator acd4c84c5ea2db0f3e68261fb0204ff708a2ac51.
const sources = {
  'bin/lib/telepty-auth.sh': '41fa64d72e947b7134d955ea461b48770665deec8f4926c9018dee870d527a2d',
  'bin/lib/telepty-listing.sh': 'a74247e13412512860ac1125b4058c4528bf813ed98750702b46bf5e3e2546c7',
  'bin/current_screen.py': 'fec0bbf6b022a126211beee603bdbf69fd0127ddac6c6e1d2b1e2ac3232afa4d',
  'bin/session-layout.py': 'f955a232d617bd569e69527dd00fd14fd5343d1fe52c9ba93a1160a74a5dca95',
  'src/report/pump.ts': '3a2f5c0a2be18bc6f8dc3553ded02dc730f7b6b4f7fc93f42b071a49ade60a39',
  'src/controller-link/send.ts': 'e9d0ed5a857dcea3e5b7a90fc3b7b0c7c88c601435d36aef4bf0c9119c94c176',
  'src/dispatch/inject-id.ts': '3055de64ab0ac6d2681ff01394f2359e5e1d45f27cee7a475fcdab8c58c645cd',
  'src/report/turn-hook.ts': 'acbcd83691846c5d79910ad1e711562f86cde8592aac763b3e505261c79376eb',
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

  // Transpile the unmodified declarations and their constants. This avoids executing the
  // orchestrator entry points and loading their services or filesystem-dependent imports.
  function declarations(file, names, imports = {}) {
    const source = ts.createSourceFile(file, verified[file], ts.ScriptTarget.Latest, true);
    const selected = source.statements.filter(node =>
      (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) ||
      (ts.isVariableStatement(node) && node.declarationList.declarations.some(item => names.includes(item.name.getText(source)))));
    assert.equal(selected.length, names.length, `Missing bound declarations in ${file}`);
    const code = ts.transpileModule(selected.map(node => node.getText(source)).join('\n'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    return vm.runInNewContext(code + '\nexports', { exports, ...imports }, { filename: file, timeout: 1000 });
  }

  const { parseInjectId } = declarations('src/dispatch/inject-id.ts', ['parseInjectId']);
  const { submitOutcome, teleptyChildEnv } = declarations('src/report/pump.ts', [
    'submitOutcome', 'TELEPTY_IDENTITY_ENV', 'teleptyChildEnv',
  ]);
  const { classifySend, sendChildEnv } = declarations('src/controller-link/send.ts', [
    'DEFINITE_REFUSAL_CODES', 'RESOLVER_REFUSALS', 'SSH_SUCCESS_RE', 'ANSI_RE', 'INJECT_ID_LINE_RE',
    'stripAnsi', 'classifySend', 'sendChildEnv',
  ], { parseInjectId, submitOutcome, teleptyChildEnv });
  const { matchRefPrompt } = declarations('src/report/turn-hook.ts', [
    'REF_PROMPT_HEAD', 'REF_PROMPT_TAIL', 'matchRefPrompt',
  ], { path });
  function python(file, adapter, input) {
    const verifiedCopy = path.join(suite.root, path.basename(file));
    fs.writeFileSync(verifiedCopy, verified[file]);
    const result = execFileSync('/usr/bin/python3', ['-I', '-B', '-c', adapter, verifiedCopy], {
      input: JSON.stringify(input), env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      cwd: suite.root, timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    return JSON.parse(result.toString('utf8'));
  }
  const layout = (mode, output, rc = 0) => python('bin/session-layout.py', layoutAdapter, { mode, output, rc });
  const bindScreen = (row, id) => python('bin/current_screen.py', String.raw`
import json, runpy, sys
module = runpy.run_path(sys.argv[1])
row, sid = json.load(sys.stdin)
try:
    print(json.dumps(module['session_binding'](row, sid)))
except module['ScreenUnavailable']:
    print('null')
`, [row, id]);

  const listTrust = (id, result, httpStatus) => {
    for (const name of ['telepty-auth.sh', 'telepty-listing.sh']) {
      fs.writeFileSync(path.join(suite.root, name), verified['bin/lib/' + name]);
    }
    const verdict = execFileSync('/bin/bash', ['--noprofile', '--norc', '-c', String.raw`
      . "$1"
      replay_telepty() { printf '%s' "$COMPAT_STDOUT"; return "$COMPAT_EXIT"; }
      replay_curl() { printf '%s' "$COMPAT_HTTP_STATUS"; }
      TELEPTY=replay_telepty
      CURL=replay_curl
      telepty_sid_live "$2"
      printf '%s' "$?"
    `, 'compat-listing', path.join(suite.root, 'telepty-listing.sh'), id], {
      cwd: suite.root, timeout: 6000, env: {
        PATH: '/usr/bin:/bin', HOME: suite.root, TELEPTY_PORT: '1',
        COMPAT_STDOUT: result.stdout.toString('utf8'), COMPAT_EXIT: String(result.rc),
        COMPAT_HTTP_STATUS: String(httpStatus),
      },
    });
    return Number(verdict);
  };
  return { classifySend, submitOutcome, matchRef: matchRefPrompt, layout, bindScreen, listTrust, teleptyChildEnv, sendChildEnv };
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
