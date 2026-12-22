// What the gate may believe a run about.
//
// A run names its own `os`, and a word a run writes about itself is not
// evidence of where it ran. The system is taken from `runtime_cell`, the
// key the required set is built on, and a row whose `os` disagrees with its
// own cell is refused rather than counted.
//
// A revision that was never given is not "one revision", and a run with no
// subject beside its rows is not a run of a known revision. Both are
// refusals: a gate that passes when it was told nothing is worse than no
// gate, because it reads as a verdict.
//
// No port, no service, no product module, and nothing here is a real
// revision, host or account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { judge, requiredRows } from './g2-gate.mjs';

// Never read: the refusal comes before anything is opened.
const EVIDENCE = 'evidence-directory-that-is-never-opened';
const REVISION = 'a'.repeat(40);
const DIGEST = 'b'.repeat(64);

const manifest = {
  'CT-ONE': { implementation: 'tag-wire', rows: ['I1-X-1'],
    runtimeCells: ['linux/node20', 'macos/node20', 'windows/node20'] },
  'CT-TWO': { implementation: 'tag-wire', rows: ['I1-X-2'],
    runtimeCells: ['linux/node20', 'macos/node20'] },
};

const row = (test_, cell, over = {}) => ({
  test: test_, runtime_cell: cell, os: cell.split('/')[0],
  subject_sha256: DIGEST, result: 'pass', disposition: 'tag assertion passed',
  ...over,
});

const onePass = (over = () => ({})) =>
  requiredRows(manifest).map(({ test: id, cell }) => row(id, cell, over(cell)));

const runs = (count = 2, over) => Array.from({ length: count }, (_, index) => ({
  id: `run-${index + 1}`, commit: REVISION, sha256: DIGEST, rows: onePass(over),
}));

test('where a run ran is taken from its cell, not from what it says', () => {
  // Two runs on one Linux box, each row writing the system its cell names.
  // Nothing else about them is wrong: every required row, result `pass`.
  const verdict = judge(runs(2, () => ({ os: 'linux' })), manifest, { revision: REVISION });
  assert.equal(verdict.passed, false);
  const mismatched = verdict.reasons.filter(reason => reason.startsWith('system-not-cell:'));
  // Every row whose cell is not the Linux one it claims to have run on.
  assert.equal(mismatched.length, 6, verdict.reasons.join('\n'));
  assert.ok(mismatched.some(reason => reason.includes('macos/node20')));
  assert.ok(mismatched.some(reason => reason.includes('windows/node20')));
  // No system has a complete pass once those rows are refused.
  assert.deepEqual(verdict.systems, []);
});

test('an honest run is judged by its cells, and the word it writes adds nothing', () => {
  const byCell = judge(runs(), manifest, { revision: REVISION });
  assert.deepEqual(byCell.reasons, []);
  assert.deepEqual(byCell.systems, ['linux', 'macos', 'windows']);
  // The same rows with the self-declared word removed entirely: the verdict
  // does not move, because it was never read for the system.
  const withoutWord = runs().map(run => ({
    ...run, rows: run.rows.map(({ os, ...rest }) => rest),
  }));
  assert.deepEqual(judge(withoutWord, manifest, { revision: REVISION }), byCell);
});

test('a revision nobody named is not one revision', () => {
  for (const options of [{}, { revision: null }, { revision: '' }]) {
    const verdict = judge(runs(), manifest, options);
    assert.equal(verdict.passed, false, JSON.stringify(options));
    assert.ok(verdict.reasons.some(reason => reason.startsWith('revision-not-given:')),
      verdict.reasons.join('\n'));
  }
});

test('rows with no subject beside them are rows of no known revision', () => {
  const [first, second] = runs();
  const bare = { id: first.id, rows: first.rows };
  const verdict = judge([bare, second], manifest, { revision: REVISION });
  assert.equal(verdict.passed, false);
  assert.ok(verdict.reasons.some(reason => reason === `subject-missing: ${bare.id} has no subject.json`),
    verdict.reasons.join('\n'));
  // Both absent is still a refusal, never "the runs agree".
  const neither = judge([bare, { id: second.id, rows: second.rows }], manifest,
    { revision: REVISION });
  assert.equal(neither.passed, false);
  assert.equal(neither.reasons.filter(reason => reason.startsWith('subject-missing:')).length, 2);
});

test('the command refuses to judge without a revision, and says so as usage', async () => {
  const { main } = await import('./g2-gate-cli.mjs');
  const written = [];
  const stderr = process.stderr.write;
  process.stderr.write = text => (written.push(text), true);
  try {
    assert.equal(await main([EVIDENCE]), 2);
    assert.equal(await main([]), 2);
  } finally {
    process.stderr.write = stderr;
  }
  for (const text of written) assert.match(text, /^usage: .*<evidence directory> <revision>\n$/);
  assert.equal(written.length, 2);
});

test('the gate job downloads the evidence artifacts it names, not every artifact', () => {
  const workflow = readFileSync(new URL('../.github/workflows/compat.yml', import.meta.url), 'utf8');
  // The gate job alone: from its own key to the next job's.
  const parts = workflow.split(/^  ([a-z0-9-]+):$/m);
  const at = parts.indexOf('g2-gate');
  assert.notEqual(at, -1, 'the workflow has no gate job');
  const job = parts[at + 1];
  const steps = job.split('- uses: actions/download-artifact').slice(1);
  assert.ok(steps.length > 0, 'the gate job downloads nothing');
  const uploaded = [...workflow.matchAll(/^          name: (.+)$/gm)].map(match => match[1].trim());
  for (const step of steps) {
    const pattern = /\n          pattern: (\S+)\n/.exec(step);
    assert.ok(pattern, 'a download with no pattern takes every artifact:\n' + step.slice(0, 200));
    // Every pattern names evidence this run uploads, and nothing wider.
    assert.notEqual(pattern[1], '*');
    const prefix = pattern[1].replace(/\*$/, '');
    assert.ok(uploaded.some(name => name.startsWith(prefix)), pattern[1] + ' names no artifact');
  }
});
