// The branch's own count, pinned, and the gate applied to it.
//
// The register beside these cases (`REGISTER-G2.md`) says how many rows are
// open and of what kind. A register that drifts from the manifests is worse
// than none, so the numbers are read from the manifests here and compared
// with the ones written down. Nothing is measured against a product: this
// case counts obligations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, openRows, requiredRows } from './g2-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Every case in every manifest, by id. The main manifest keeps them under
 *  `assertions`; each wave file is the flat map itself. */
function manifests() {
  const cases = {};
  for (const file of fs.readdirSync(HERE).filter(name => /^required.*\.json$/.test(name)).sort()) {
    const parsed = JSON.parse(fs.readFileSync(path.join(HERE, file), 'utf8'));
    const entries = file === 'required.json' ? parsed.assertions : parsed;
    for (const [id, spec] of Object.entries(entries)) {
      if (spec && typeof spec === 'object' && !Array.isArray(spec)) cases[id] ??= spec;
    }
  }
  return cases;
}

function gapsByKind(cases) {
  const kinds = {};
  for (const spec of Object.values(cases)) {
    for (const gap of spec.gaps ?? []) {
      const kind = /^\[([^\]]+)\]/.exec(gap)?.[1] ?? 'unlabelled';
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
  }
  return kinds;
}

test('every manifest entry is a case somebody can act on', () => {
  for (const [id, spec] of Object.entries(manifests())) {
    assert.ok(Array.isArray(spec.rows) && spec.rows.length > 0, `${id} names no rows`);
    assert.ok(Array.isArray(spec.runtimeCells) && spec.runtimeCells.length > 0,
      `${id} names no runtime cell`);
    if (spec.implementation != null) {
      assert.ok(typeof spec.asserts === 'string' && spec.asserts.length > 0,
        `${id} is implemented and says nothing about what it asserts`);
    }
    for (const gap of spec.gaps ?? []) {
      assert.match(gap, /^\[(candidate-only|class-d|non-public|other-os|person|policy|second-machine)\]/,
        `${id} has a gap of no stated kind`);
    }
  }
});

test('the register and the manifests agree, case for case', () => {
  const cases = manifests();
  assert.equal(Object.keys(cases).length, 215);
  assert.deepEqual(gapsByKind(cases), {
    'candidate-only': 9, 'class-d': 8, 'non-public': 5, 'other-os': 3,
    person: 4, policy: 15, 'second-machine': 10,
  });
  assert.deepEqual(openRows(cases), ['CT-I2-47', 'CT-INS-07c', 'CT-INS-07e']);
  const counts = JSON.parse(fs.readFileSync(path.join(HERE, 'required.json'), 'utf8')).counts;
  assert.deepEqual(counts.gaps, gapsByKind(cases), 'the main manifest counts its own gaps');
  assert.equal(counts.pending, openRows(cases).length);
});

test('the three systems each carry required rows, and nothing passes on no evidence', () => {
  const cases = manifests();
  const systems = new Set(requiredRows(cases).map(entry => entry.cell.split('/')[0]));
  assert.deepEqual([...systems].sort(), ['linux', 'macos', 'windows']);
  const verdict = judge([], cases, { revision: 'f'.repeat(40) });
  assert.equal(verdict.passed, false);
  assert.deepEqual(verdict.reasons, ['no-runs: nothing was recorded']);
  // What is open today is named by the gate itself, not only by the register.
  assert.deepEqual(verdict.open, ['CT-I2-47', 'CT-INS-07c', 'CT-INS-07e']);
});

test('the gate reads the evidence a run writes, and an empty upload is not a pass', async () => {
  const { collectRuns } = await import('./g2-gate.mjs');
  const { main } = await import('./g2-gate-cli.mjs');
  const os = await import('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g2-evidence-'));
  const run = path.join(root, 'compat-native-d-run-1', 'run');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'subject.json'),
    JSON.stringify({ commit: 'e'.repeat(40), sha256: 'f'.repeat(64) }));
  fs.writeFileSync(path.join(run, 'results.jsonl'), JSON.stringify({
    test: 'CT-INS-06b', runtime_cell: 'macos/node20', os: 'macos', result: 'pass',
  }) + '\n');
  const runs = await collectRuns(root, { fs, path });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].rows.length, 1);
  assert.equal(runs[0].commit, 'e'.repeat(40));

  // One row of one case on one system is not the gate, and the command says so.
  const quiet = { write: () => {} };
  const stdout = process.stdout.write;
  process.stdout.write = quiet.write;
  let code;
  try {
    code = await main([root, 'e'.repeat(40)]);
  } finally {
    process.stdout.write = stdout;
  }
  assert.equal(code, 1);
  fs.rmSync(root, { recursive: true, force: true });
});
