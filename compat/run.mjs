import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { enterNativeScratch, native, prepareConsumerInterpreters, requireEnvironment, runtimeOS,
  windowsRemovalSummary } from './platform.mjs';
import { checkCaseActive, errorCodes, runFixtureCase } from './case-scope.mjs';

const hostedCaseSeconds = 300;
const shutdownSeconds = 10;

const resolveArg = value => native && value && value !== '-' ? path.resolve(value) : value;
const [archiveArg, digest, dependenciesArg, outputArg, consumerArg, ...selection] = process.argv.slice(2);
const [archive, dependencies, output, consumer] = [archiveArg, dependenciesArg, outputArg, consumerArg].map(resolveArg);
const lifecycle = selection[0] === '--class-d';
const runtime = `${runtimeOS}/node${process.versions.node.startsWith('20.') ? '20' : process.versions.node}`;
const selected = lifecycle ? selection.slice(1) : selection;
assert(!lifecycle || !native, 'Class D requires the Linux lifecycle container');
assert(!native || !selected.length, 'Hosted cross runs require the complete class-H suite');
const requireConsumer = native || process.env.TELEPTY_COMPAT_REQUIRE_CONSUMER === '1';
const scratch = native ? enterNativeScratch() : requireEnvironment();
const interpreters = prepareConsumerInterpreters(process.cwd());

const [{ cases }, { casesB }, { casesW1 }, { casesW2H }, { casesW2C }, { casesW3H }, { casesW4 },
  { casesW5A }, { casesW5B }, { consumers, classifySends }, { openSuite }, { openLifecycle }, { casesINS }] = await Promise.all([
  import('./cases.mjs'), import('./cases-b.mjs'), import('./cases-w1.mjs'), import('./cases-w2h.mjs'),
  import('./cases-w2c.mjs'), import('./cases-w3h.mjs'), import('./cases-w4.mjs'), import('./cases-w5a.mjs'),
  import('./cases-w5b.mjs'), import('./consumer.mjs'), import('./isolation.mjs'),
  import('./lifecycle.mjs'), import('./cases-ins.mjs'),
]);

const matrix = JSON.parse(fs.readFileSync(new URL('./required.json', import.meta.url)));
const { assertions, classD, candidateAssertions } = matrix;
const lifecycleManifest = 'required-ins.json';
assert(matrix.packages.includes(lifecycleManifest), 'Missing class-D manifest package');
const lifecycleIds = new Set([...classD, 'CT-I2-47']);
for (const file of matrix.packages) {
  const entries = JSON.parse(fs.readFileSync(new URL(file, import.meta.url)));
  for (const [id, spec] of Object.entries(entries)) {
    assert(!Object.hasOwn(assertions, id), 'Duplicate manifest entry: ' + id);
    assertions[id] = spec;
    if (file === lifecycleManifest) lifecycleIds.add(id);
  }
}
const isClassD = id => lifecycleIds.has(id) || /^CT-(?:INS|LC)-/.test(id);
const implementations = new Map();
for (const caseModule of [cases, casesB, casesW1, casesW2H, casesW2C, casesW3H, casesW4, casesW5A,
  casesW5B, casesINS, { 'CT-I2-31': classifySends }]) {
  for (const [id, run] of Object.entries(caseModule)) {
    assert(!implementations.has(id), 'Duplicate case implementation: ' + id);
    assert(isClassD(id) === (caseModule === casesINS), id + ': implementation registered in the wrong isolation class');
    implementations.set(id, run);
  }
}
for (const id of implementations.keys()) assert(assertions[id]?.implementation, 'Missing implemented manifest entry: ' + id);
function gapEntry(id, spec, gap, index) {
  const kind = /^\[([\w-]+)\]/.exec(gap)?.[1];
  assert(kind, `${id}: unclassified gap`);
  const namedRows = [...new Set(gap.match(/(?<![\w-])(?:I1-[A-Z]+|I2)-\d+[a-z]?(?![\w-])/g))];
  const rows = namedRows.length ? namedRows : spec.rows;
  assert(rows.every(row => spec.rows.includes(row)), `${id}: gap #${index + 1} names inventory rows outside its case`);
  const windowsOnly = gap.startsWith('[fixture] [windows] ');
  const runtimeCells = windowsOnly ? spec.runtimeCells.filter(cell => cell.startsWith('windows/')) : spec.runtimeCells;
  assert(!windowsOnly || runtimeCells.length, `${id}: Windows gap has no Windows runtime cells`);
  return [`${id}#gap${index + 1}`, { kind, rows,
    runtimeCells, windowsOnly, note: gap }];
}
const gaps = new Map(Object.entries(assertions).map(([id, spec]) =>
  [id, (spec.gaps ?? []).map((gap, index) => {
    const entry = gapEntry(id, spec, gap, index);
    assert(Object.hasOwn(matrix.counts.gaps, entry[1].kind), `${id}: unclassified gap`);
    return entry;
  })]));
for (const [id, spec] of Object.entries(assertions)) {
  if (spec.implementation) assert(typeof implementations.get(id) === 'function', 'Missing case implementation: ' + id);
  for (const source of Object.keys(spec.sendCapturesFrom ?? {})) {
    assert(implementations.has(source) && isClassD(source) === isClassD(id),
      id + ': capture source must be executable in the same isolation class: ' + source);
    assert(!isClassD(id), id + ': class D requires a separate instance for each case');
  }
}
const holds = JSON.parse(fs.readFileSync(new URL('./holds.json', import.meta.url)));
const gapCounts = {};
for (const entries of gaps.values()) {
  for (const [, { kind }] of entries) gapCounts[kind] = (gapCounts[kind] ?? 0) + 1;
}
assert.deepEqual(matrix.counts, {
  implemented: implementations.size, gaps: gapCounts,
  pending: Object.keys(assertions).length - implementations.size,
  holds: holds.holds.length, partialHolds: holds.partialHolds.length,
}, 'Manifest counts');
for (const [id, candidate] of Object.entries(matrix.candidateAssertions)) {
  const control = assertions[candidate.tagControl];
  assert(control?.implementation, `${id}: missing executable tag control`);
  assert.deepEqual(candidate.rows, control.rows, `${id}: rows differ from tag control`);
  assert.deepEqual(candidate.runtimeCells, control.runtimeCells, `${id}: runtime cells differ from tag control`);
}
for (const [tagControl, entries] of gaps) {
  for (const [id, gap] of entries) {
    if (gap.kind !== 'candidate-only') continue;
    assert(!Object.hasOwn(candidateAssertions, id), 'Duplicate candidate entry: ' + id);
    candidateAssertions[id] = { ...gap, tagControl };
  }
}
if (lifecycle) {
  assert(selected.length === 1 && isClassD(selected[0]), 'Class D requires exactly one lifecycle case');
  assert(consumer === '-', 'Class D does not accept a consumer mount');
}
if (requireConsumer) {
  assert(consumer && consumer !== '-', 'CI requires the pinned consumer snapshot');
}
const caseIds = selected.length ? selected : Object.keys(assertions).filter(id => assertions[id].implementation && !isClassD(id));
for (const id of caseIds) {
  assert(lifecycle === isClassD(id), `${id}: disposable OS instance only`);
  assert(assertions[id]?.implementation, `${id}: no executable assertion in this package`);
}
const ordered = lifecycle ? caseIds : [...new Set(caseIds.flatMap(id => [
  ...Object.keys(assertions[id].sendCapturesFrom ?? {}), id,
]))];
let suite;
try {
  suite = lifecycle ? await openLifecycle(archive, digest, dependencies)
    : openSuite(archive, digest, dependencies, scratch);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const destination = path.resolve(output);
const sends = new Map();
const clockSummary = { bracketedAssertions: 0, neededAllowance: 0 };
let failures = 0;
const { scrubText, scrubBytes } = suite;
function writeText(file, value) {
  fs.writeFileSync(file, scrubText(value));
}
try {
  fs.mkdirSync(destination, { mode: 0o700 }); // Fresh per-run directory. Never overwrite evidence.
  const parser = lifecycle ? {} : consumers(suite, consumer === '-' ? null : consumer);
  function record(id, spec, result, disposition, note, failureCodes) {
    note = scrubText(note ?? '');
    const ownsCell = cell => cell === runtime || (lifecycle && runtime === 'linux/node20' && !cell.startsWith('linux/'));
    const cells = !native && !lifecycle && selected.length
      ? new Set([...spec.runtimeCells, runtime])
      : spec.runtimeCells.filter(ownsCell);
    for (const cell of cells) {
      const measuredHere = cell === runtime;
      const applies = measuredHere || result === 'candidate-only';
      const [os, nodeTarget] = cell.split('/');
      const entry = {
        test: id, rows: spec.rows, runtime_cell: cell, os,
        node: measuredHere ? process.version : nodeTarget.slice('node'.length),
        subject_sha256: suite.digest, result: applies ? result : 'not measured',
        disposition: applies ? disposition : 'not measured', approval: null,
        ...(spec.kind ? { kind: spec.kind } : {}),
        ...(measuredHere && failureCodes ? { error_codes: failureCodes } : {}),
        ...(measuredHere && (failureCodes?.code === 'ERR_COMPAT_CASE_TIMEOUT' ||
          failureCodes?.cause?.code === 'ERR_COMPAT_CASE_TIMEOUT') ? { failure_kind: 'case-timeout' } : {}),
        date: new Date().toISOString(), note: applies || spec.kind ? note : 'Cell was outside this run',
      };
      fs.appendFileSync(path.join(destination, 'results.jsonl'), JSON.stringify(entry) + '\n');
    }
    console.log(`${id} ${result} [${spec.rows.join(', ')}]${note ? ' ' + note : ''}`);
  }
  function recordGaps(id, entries = gaps.get(id)) {
    for (const [gapId, gap] of entries) {
      if (gap.kind === 'candidate-only') continue;
      if (gap.windowsOnly && runtimeOS !== 'windows') continue;
      const spec = lifecycle && gap.kind === 'other-os'
        ? { ...gap, runtimeCells: gap.runtimeCells.filter(cell => !cell.startsWith('linux/')) }
        : gap;
      record(gapId, spec, 'not measured', 'not measured', gap.note);
    }
  }
  function capture(label, result, kind = 'captured') {
    assert(/^[\w][\w/-]*$/.test(label) && scrubText(label) === label, 'Invalid capture label');
    const dir = path.join(destination, 'wire', label);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let status = { kind };
    if ('frame' in result) {
      fs.writeFileSync(path.join(dir, 'frame'), scrubBytes(result.frame));
      status.transport = 'websocket';
    } else if ('stdout' in result) {
      suite.registerOutput(result.stderr);
      fs.writeFileSync(path.join(dir, 'stdout'), scrubBytes(result.stdout));
      fs.writeFileSync(path.join(dir, 'stderr'), scrubBytes(result.stderr));
      status = { kind, exit: result.rc, signal: result.signal ?? null, running: result.running ?? false };
    } else {
      fs.writeFileSync(path.join(dir, 'body'), scrubBytes(result.bytes));
      if (result.transport) status.transport = result.transport;
      else status.http_status = result.status;
    }
    writeText(path.join(dir, 'status.json'), JSON.stringify(status) + '\n');
  }
  if (lifecycle) {
    capture('class-d/production-exclusion', {
      transport: 'json', bytes: Buffer.from(JSON.stringify(suite.scan, null, 2) + '\n'),
    });
  }
  writeText(path.join(destination, 'subject.json'), JSON.stringify({
    commit: matrix.tagCommit, version: matrix.version, sha256: digest,
    ...(interpreters ? { interpreters } : {}),
  }, null, 2) + '\n');
  for (const id of ordered) {
    const spec = assertions[id];
    if ((native || lifecycle || !selected.length) && !spec.runtimeCells.includes(runtime)) {
      record(id, spec, 'not measured', 'not measured', 'Cell was outside this run');
      recordGaps(id);
      continue;
    }
    const sources = Object.entries(spec.sendCapturesFrom ?? {});
    const captured = sources.flatMap(([source, labels]) =>
      (sends.get(source) ?? []).filter(entry => labels.includes(entry.label)));
    const observed = captured.map(entry => entry.label);
    const evidence = sources.length ? `Live send captures: ${observed.join(', ') || '(none)'}` : '';
    const report = diagnostics => {
      capture('case-diagnostics/' + id, {
        transport: 'json', bytes: Buffer.from(JSON.stringify(diagnostics, null, 2) + '\n'),
      });
      if (runtimeOS === 'windows') {
        clockSummary.bracketedAssertions += diagnostics.bracketedAssertions ?? 0;
        clockSummary.neededAllowance += diagnostics.clockAllowance?.count ?? 0;
      }
    };
    const started = performance.now();
    try {
      const measured = await runFixtureCase(async () => {
        for (const [source, labels] of sources) {
          const found = (sends.get(source) ?? []).map(entry => entry.label).filter(label => labels.includes(label)).sort();
          assert.deepEqual(found, [...labels].sort(), `Incomplete live send captures from ${source}. Observed: ${found.join(', ')}`);
        }
        if (spec.consumerOnly && !parser.layout) return false;
        const produced = [];
        sends.set(id, produced);
        await implementations.get(id)({
          suite, ...parser, sends: captured,
          capture: (...args) => { checkCaseActive(); capture(...args); },
          observeSend: (label, result, expected) => {
            checkCaseActive();
            produced.push({ label, result, expected });
          },
        });
        return true;
      }, { seconds: lifecycle ? undefined : hostedCaseSeconds, report, countAdditionalChildren: suite.countDetachedChildren });
      if (!measured) {
        record(id, spec, 'not measured', 'not measured', ['Bound consumer snapshot absent', evidence].filter(Boolean).join(' | '));
        continue;
      }
      record(id, spec, 'pass', 'tag assertion passed', evidence);
    } catch (error) {
      failures++;
      const codes = errorCodes(error);
      record(id, spec, 'fail', 'baseline fail', [error.message, evidence].filter(Boolean).join(' | '), codes);
      if (codes) console.error(JSON.stringify(codes));
      console.error(scrubText(error.stack ?? String(error)));
    } finally {
      console.log(id + ' duration ' + Math.round(performance.now() - started) + ' ms');
      recordGaps(id);
      if ((spec.consumer || spec.consumerOnly) && !parser.layout) {
        recordGaps(id, [gapEntry(id, spec, '[fixture] Bound consumer snapshot absent', gaps.get(id).length)]);
      }
    }
  }
  if (!selected.length) {
    for (const [id, spec] of Object.entries(assertions)) {
      if (!spec.implementation) {
        record(id, spec, 'not measured', 'not measured', 'Case pending');
        recordGaps(id);
      }
    }
  }
  for (const [id, spec] of Object.entries(candidateAssertions)) {
    if (lifecycle === isClassD(spec.tagControl) && (!selected.length || ordered.includes(spec.tagControl))) {
      record(id, { ...spec, kind: 'candidate-only' }, 'candidate-only', 'candidate-only', spec.note ?? spec.asserts);
    }
  }
  if (runtimeOS === 'windows') {
    const summary = JSON.stringify({ ...clockSummary, fixtureRemoval: windowsRemovalSummary() });
    writeText(path.join(destination, 'clock-summary.json'), summary + '\n');
    console.log('Windows clock brackets ' + summary);
  }
} catch (error) {
  failures++;
  console.error(scrubText(error.stack ?? String(error)));
} finally {
  // Result rows have already been synchronously written and closed.
  const deadline = setTimeout(() => {
    const counts = values => {
      const result = Object.create(null);
      for (const kind of values) result[kind] = (result[kind] ?? 0) + 1;
      return result;
    };
    const kinds = values => counts(values.map(value => value.constructor?.name ?? 'Unknown'));
    const remaining = {
      handles: kinds(process._getActiveHandles()),
      requests: kinds(process._getActiveRequests()),
      resources: counts(process.getActiveResourcesInfo()),
    };
    fs.writeSync(2, `Compatibility runner did not exit within ${shutdownSeconds} seconds after recording results. ` +
      JSON.stringify(remaining) + '\n');
    process.exit(1);
  }, shutdownSeconds * 1000);
  deadline.unref();
  try { await suite.close(); } catch (error) {
    failures++;
    console.error(scrubText(error.stack ?? String(error)));
  }
}
process.exitCode = failures ? 1 : 0;
