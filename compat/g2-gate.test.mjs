// The gate: two full passes of one revision on macOS, Linux and Windows,
// with no required row missing.
//
// Every exit model recorded so far reads failures, or a summary somebody
// wrote, and a coverage claim is only as good as what it refuses. These
// cases are the refusals: an empty report, a duplicate standing in for a
// missing row, a row from another revision, one pass instead of two, a row
// that was not measured, a gap or candidate row counted as a pass, and a
// summary that disagrees with its own rows.
//
// No port, no service, no product module: the judgment is a function of the
// rows a run already writes (`results.jsonl`) and the manifest.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, requiredRows } from './g2-gate.mjs';

const REVISION = 'a'.repeat(40);
const DIGEST = 'b'.repeat(64);

/** Two implemented cases over the three systems, and one pending case. */
const manifest = {
  'CT-ONE': { implementation: 'tag-wire', rows: ['I1-X-1'],
    runtimeCells: ['linux/node20', 'macos/node20', 'windows/node20'] },
  'CT-TWO': { implementation: 'tag-wire', rows: ['I1-X-2'],
    runtimeCells: ['linux/node20', 'macos/node20'] },
  'CT-PENDING': { implementation: null, rows: ['I1-X-3'],
    runtimeCells: ['linux/node20'] },
};

const row = (test_, cell, over = {}) => ({
  test: test_, runtime_cell: cell, os: cell.split('/')[0],
  subject_sha256: DIGEST, result: 'pass', disposition: 'tag assertion passed',
  ...over,
});

/** One complete pass: every required row, measured where it belongs. */
const onePass = () => requiredRows(manifest).map(({ test: id, cell }) => row(id, cell));

const runs = (count = 2) => Array.from({ length: count }, (_, index) => ({
  id: `run-${index + 1}`, commit: REVISION, sha256: DIGEST, rows: onePass(),
}));

test('two complete passes of one revision on three systems is the only pass', () => {
  const verdict = judge(runs(), manifest, { revision: REVISION });
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.passed, true);
  assert.equal(verdict.passes, 2);
  assert.deepEqual(verdict.systems, ['linux', 'macos', 'windows']);
});

test('a pending case is not a required row, and is still reported as open', () => {
  assert.deepEqual(requiredRows(manifest).map(entry => entry.test).sort(),
    ['CT-ONE', 'CT-ONE', 'CT-ONE', 'CT-TWO', 'CT-TWO']);
  assert.deepEqual(judge(runs(), manifest, { revision: REVISION }).open, ['CT-PENDING']);
});

test('each way the evidence falls short is refused in its own word', () => {
  const cases = [
    ['no evidence at all', () => [], 'no-runs'],
    ['one pass instead of two', () => runs(1), 'not-two-passes'],
    ['a system missing', () => runs().map(run => ({ ...run,
      rows: run.rows.filter(entry => entry.os !== 'windows') })), 'row-missing'],
    ['a row missing', () => runs().map(run => ({ ...run, rows: run.rows.slice(1) })), 'row-missing'],
    ['a duplicate standing in for a missing row', () => runs().map(run => ({ ...run,
      rows: [run.rows[0], ...run.rows.slice(2)] })), 'row-missing'],
    ['a row from another revision', () => runs().map((run, index) => index === 0 ? run
      : { ...run, sha256: 'c'.repeat(64) }), 'revision-not-one'],
    ['a row that was not measured', () => runs().map(run => ({ ...run,
      rows: [{ ...run.rows[0], result: 'not measured' }, ...run.rows.slice(1)] })), 'row-not-passed'],
    ['a failed row under a clean summary', () => runs().map(run => ({ ...run, summary: 'pass',
      rows: [{ ...run.rows[0], result: 'fail' }, ...run.rows.slice(1)] })), 'row-not-passed'],
    ['a candidate row counted as a pass', () => runs().map(run => ({ ...run,
      rows: [{ ...run.rows[0], kind: 'candidate-only' }, ...run.rows.slice(1)] })), 'row-not-passed'],
    ['a gap row counted as a pass', () => runs().map(run => ({ ...run,
      rows: [{ ...run.rows[0], test: 'CT-ONE#gap1' }, ...run.rows.slice(1)] })), 'row-missing'],
    ['an unknown case nobody asked for', () => runs().map(run => ({ ...run,
      rows: [...run.rows, row('CT-INVENTED', 'linux/node20')] })), 'row-unknown'],
  ];
  for (const [name, build, reason] of cases) {
    const verdict = judge(build(), manifest, { revision: REVISION });
    assert.equal(verdict.passed, false, name);
    assert.ok(verdict.reasons.some(entry => entry.startsWith(reason)),
      `${name}: expected ${reason}, got ${JSON.stringify(verdict.reasons)}`);
  }
});

test('a run of the wrong revision is refused even when it is complete', () => {
  const verdict = judge(runs(), manifest, { revision: 'd'.repeat(40) });
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.some(entry => entry.startsWith('revision-not-asked')));
});

test('the verdict names what is open and never invents a row', () => {
  const verdict = judge(runs(1), manifest, { revision: REVISION });
  assert.doesNotMatch(JSON.stringify(verdict), /undefined|NaN/);
  assert.deepEqual(verdict.open, ['CT-PENDING']);
});

test('a repeated row is not a second measurement', () => {
  const [first, second] = runs();
  const verdict = judge([first, { ...second, rows: [...second.rows, second.rows[0]] }],
    manifest, { revision: REVISION });
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.some(entry => entry.startsWith('row-duplicate')));
});

test('a system with no required row of its own is still a system the gate wants', () => {
  // A manifest that happens to name only two systems does not shrink the
  // gate: the third is reported missing rather than quietly dropped.
  const twoSystems = {
    'CT-ONE': { implementation: 'tag-wire', rows: ['I1-X-1'],
      runtimeCells: ['linux/node20', 'macos/node20'] },
  };
  const rows = requiredRows(twoSystems).map(({ test: id, cell }) => row(id, cell));
  const verdict = judge([
    { id: 'run-1', commit: REVISION, sha256: DIGEST, rows },
    { id: 'run-2', commit: REVISION, sha256: DIGEST, rows },
  ], twoSystems, { revision: REVISION });
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.some(entry => entry === 'system-missing: windows has no complete pass'));
});

test('one good run and one short run is one pass, not two', () => {
  const [first, second] = runs();
  const verdict = judge([first, { ...second, rows: second.rows.slice(1) }],
    manifest, { revision: REVISION });
  assert.equal(verdict.passes, 1);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.some(entry => entry.startsWith('not-two-passes')));
});
