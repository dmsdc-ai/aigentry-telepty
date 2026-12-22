// Whether the recorded evidence is two full passes of one revision on
// macOS, Linux and Windows, with no required row missing.
//
// The judgment is a function of what a run already writes — the rows of
// `results.jsonl` and the subject it names — and the manifest that says
// which rows are required. Nothing is read from a network, a port or a
// service, and no product module is imported: this file decides whether
// evidence is complete, and nothing else.
//
// Only a pass is a pass. A row that was not measured, a gap row, a
// candidate row, a duplicate standing in for a missing row and a row from
// another revision are each refused in their own word, because a gate that
// cannot say why it refused is a gate nobody can act on.

const SYSTEMS = ['linux', 'macos', 'windows'];
const PASSES = 2;

/** Every row the gate requires: one per implemented case per runtime cell.
 *
 * A case with no implementation is **not** required — nobody can measure a
 * case that does not exist — and is reported as open instead, so it cannot
 * be forgotten by being absent from both lists.
 */
export function requiredRows(manifest) {
  const rows = [];
  for (const [test, spec] of Object.entries(manifest)) {
    if (!spec || spec.implementation == null) continue;
    for (const cell of spec.runtimeCells ?? []) rows.push({ test, cell });
  }
  return rows;
}

/** The cases nobody can measure yet, named rather than dropped. */
export function openRows(manifest) {
  return Object.entries(manifest)
    .filter(([, spec]) => !spec || spec.implementation == null)
    .map(([test]) => test)
    .sort();
}

function keyOf({ test, cell }) {
  return `${test} @ ${cell}`;
}

/** One run's rows against the required set. Returns the reasons it falls
 *  short, each naming the row it is about. */
/** The system a row was measured on: the first segment of its cell.
 *
 * Never the `os` word the row writes about itself. A run is the thing under
 * judgment, so what it says about where it ran is a claim, not evidence; the
 * cell is the key the required set is built on, and two boxes cannot hold
 * the same key.
 */
function systemOf(row) {
  return String(row.runtime_cell ?? '').split('/')[0];
}

function judgeRun(run, required, revision) {
  const reasons = [];
  if (run.commit === undefined && run.sha256 === undefined) {
    reasons.push(`subject-missing: ${run.id} has no subject.json`);
  }
  if (revision && run.commit !== revision && run.sha256 !== revision) {
    reasons.push(`revision-not-asked: ${run.id} is not the revision under judgment`);
  }
  const seen = new Map();
  for (const row of run.rows ?? []) {
    const key = keyOf({ test: row.test, cell: row.runtime_cell });
    if (!required.has(key)) {
      // A row nobody asked for is not evidence of coverage. Gap rows
      // (`CASE#gapN`) and candidate rows arrive here too, which is why
      // neither can ever stand in for the row it is a gap in.
      reasons.push(`row-unknown: ${key} is not a required row`);
      continue;
    }
    if (seen.has(key)) {
      reasons.push(`row-duplicate: ${key} appears more than once`);
      continue;
    }
    seen.set(key, row);
  }
  for (const key of required) {
    const row = seen.get(key);
    if (!row) {
      reasons.push(`row-missing: ${key} is absent from ${run.id}`);
      continue;
    }
    if (row.result !== 'pass' || row.kind) {
      reasons.push(`row-not-passed: ${key} is ${row.kind ?? row.result}`);
    }
    if (row.os !== undefined && row.os !== systemOf(row)) {
      // A row that names a system other than its own cell's is refused, not
      // reconciled: one of the two is wrong and the gate cannot say which.
      reasons.push(`system-not-cell: ${key} says it ran on ${row.os}`);
    }
  }
  return reasons;
}

/**
 * Judge a set of runs.
 *
 * `runs` are objects of `{ id, commit, sha256, rows }`, one per job, with
 * `rows` as written to `results.jsonl`. The verdict is never a bare boolean:
 * it carries the reasons, the number of complete passes and the systems
 * they covered, so a refusal can be acted on without rerunning anything.
 */
export function judge(runs, manifest, { revision = null, systems = SYSTEMS, passes = PASSES } = {}) {
  const required = new Set(requiredRows(manifest).map(keyOf));
  const open = openRows(manifest);
  const reasons = [];
  if (!Array.isArray(runs) || runs.length === 0) {
    return { passed: false, reasons: ['no-runs: nothing was recorded'], passes: 0, systems: [], open };
  }
  if (!revision) {
    // Told nothing, the gate judges nothing. A verdict reached without a
    // revision under judgment reads as "the evidence is complete" when all
    // it means is that nobody said what the evidence should be of.
    reasons.push('revision-not-given: no revision was named to judge against');
  }
  const digests = new Set(runs.map(run => run.sha256));
  const commits = new Set(runs.map(run => run.commit));
  if (digests.size !== 1 || commits.size !== 1) {
    reasons.push('revision-not-one: the runs are not of one revision');
  }
  const complete = [];
  for (const run of runs) {
    const found = judgeRun(run, required, revision);
    if (found.length === 0) complete.push(run);
    reasons.push(...found);
  }
  const covered = [...new Set(complete.flatMap(run =>
    (run.rows ?? []).map(systemOf)))].sort();
  for (const system of systems) {
    if (!covered.includes(system)) reasons.push(`system-missing: ${system} has no complete pass`);
  }
  if (complete.length < passes) {
    reasons.push(`not-two-passes: ${complete.length} complete pass(es), ${passes} required`);
  }
  return {
    passed: reasons.length === 0,
    reasons,
    passes: complete.length,
    systems: covered,
    open,
  };
}

/** Read the runs an evidence directory holds.
 *
 * One run is one directory containing `results.jsonl`, with the subject it
 * was measured against beside it in `subject.json` — the layout the jobs
 * already upload. A directory with no rows is a run that recorded nothing,
 * and it is kept as such rather than skipped: a gate that drops empty runs
 * cannot tell "nothing ran" from "nothing was uploaded".
 */
export async function collectRuns(root, { fs, path }) {
  const runs = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'results.jsonl') {
        const subjectFile = path.join(directory, 'subject.json');
        const subject = fs.existsSync(subjectFile)
          ? JSON.parse(fs.readFileSync(subjectFile, 'utf8')) : {};
        const rows = fs.readFileSync(full, 'utf8').split('\n')
          .filter(line => line.trim()).map(line => JSON.parse(line));
        runs.push({ id: path.relative(root, directory) || '.', commit: subject.commit,
          sha256: subject.sha256, rows });
      }
    }
  };
  walk(root);
  return runs.sort((first, second) => first.id.localeCompare(second.id));
}
