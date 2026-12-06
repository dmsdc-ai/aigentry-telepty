import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cases } from './cases.mjs';
import { casesB } from './cases-b.mjs';
import { consumers, classifySends } from './consumer.mjs';
import { openSuite } from './isolation.mjs';

const matrix = JSON.parse(fs.readFileSync(new URL('./required.json', import.meta.url)));
const { assertions, classD } = matrix;
const implementations = new Map();
for (const module of [cases, casesB, { 'CT-I2-31': classifySends }]) {
  for (const [id, run] of Object.entries(module)) {
    assert(!implementations.has(id), 'Duplicate case implementation: ' + id);
    implementations.set(id, run);
  }
}
for (const [id, spec] of Object.entries(assertions)) {
  if (spec.implementation) assert(typeof implementations.get(id) === 'function', 'Missing case implementation: ' + id);
}
for (const [id, candidate] of Object.entries(matrix.candidateAssertions)) {
  const control = assertions[candidate.tagControl];
  assert(control?.implementation, `${id}: missing executable tag control`);
  assert.deepEqual(candidate.rows, control.rows, `${id}: rows differ from tag control`);
  assert.deepEqual(candidate.runtimeCells, control.runtimeCells, `${id}: runtime cells differ from tag control`);
}
const [archive, digest, dependencies, output, consumer, ...selected] = process.argv.slice(2);
if (process.env.TELEPTY_COMPAT_REQUIRE_CONSUMER === '1') {
  assert(consumer && consumer !== '-', 'CI requires the pinned consumer snapshot');
}
const caseIds = selected.length ? selected : Object.keys(assertions).filter(id => assertions[id].implementation);
for (const id of caseIds) {
  if (classD.includes(id)) throw new Error(`${id}: disposable OS instance only; class D is disabled in this runner`);
  assert(assertions[id]?.implementation, `${id}: no executable assertion in this package`);
}
const ordered = [...new Set(caseIds.flatMap(id => [
  ...Object.keys(assertions[id].sendCapturesFrom ?? {}), id,
]))];
const runtime = `linux/node${process.versions.node.startsWith('20.') ? '20' : process.versions.node}`;
let suite;
try {
  suite = openSuite(archive, digest, dependencies);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const destination = path.resolve(output);
const sends = new Map();
let failures = 0;
const { scrubText, scrubBytes } = suite;
function writeText(file, value) {
  fs.writeFileSync(file, scrubText(value));
}
try {
  fs.mkdirSync(destination, { mode: 0o700 }); // Fresh per-run directory. Never overwrite evidence.
  const parser = consumers(suite, consumer === '-' ? null : consumer);
  function record(id, result, disposition, note) {
    note = scrubText(note ?? '');
    const spec = assertions[id];
    for (const cell of new Set([...spec.runtimeCells, runtime])) {
      const measuredHere = cell === runtime;
      const [os, nodeTarget] = cell.split('/');
      const entry = {
        test: id, rows: spec.rows, runtime_cell: cell, os,
        node: measuredHere ? process.version : nodeTarget.slice('node'.length),
        subject_sha256: suite.digest, result: measuredHere ? result : 'not measured',
        disposition: measuredHere ? disposition : 'not measured', approval: null,
        date: new Date().toISOString(), note: measuredHere ? note : 'Cell was outside this run',
      };
      fs.appendFileSync(path.join(destination, 'results.jsonl'), JSON.stringify(entry) + '\n');
    }
    console.log(`${id} ${result} [${spec.rows.join(', ')}]${note ? ' ' + note : ''}`);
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
  writeText(path.join(destination, 'subject.json'), JSON.stringify({
    commit: matrix.tagCommit, version: matrix.version, sha256: digest,
  }, null, 2) + '\n');
  for (const id of ordered) {
    const spec = assertions[id];
    const sources = Object.entries(spec.sendCapturesFrom ?? {});
    const captured = sources.flatMap(([source, labels]) =>
      (sends.get(source) ?? []).filter(entry => labels.includes(entry.label)));
    const observed = captured.map(entry => entry.label);
    const evidence = sources.length ? `Live send captures: ${observed.join(', ') || '(none)'}` : '';
    try {
      for (const [source, labels] of sources) {
        const found = (sends.get(source) ?? []).map(entry => entry.label).filter(label => labels.includes(label)).sort();
        assert.deepEqual(found, [...labels].sort(), `Incomplete live send captures from ${source}. Observed: ${found.join(', ')}`);
      }
      if (spec.consumerOnly && !parser.layout) {
        record(id, 'not measured', 'not measured', ['Bound consumer snapshot absent', evidence].filter(Boolean).join(' | '));
        continue;
      }
      const run = implementations.get(id);
      const produced = [];
      sends.set(id, produced);
      await run({ suite, capture, ...parser, sends: captured, observeSend: (label, result, expected) => {
        produced.push({ label, result, expected });
      } });
      const gaps = [...(spec.gaps ?? [])];
      if (spec.consumer && !parser.layout) gaps.push('Bound consumer snapshot absent');
      if (gaps.length) {
        record(id, 'not measured', 'not measured', ['Implemented assertions passed.', ...gaps, evidence].filter(Boolean).join(' | '));
      } else {
        record(id, 'pass', 'tag assertion passed', evidence);
      }
    } catch (error) {
      failures++;
      record(id, 'fail', 'baseline fail', [error.message, evidence].filter(Boolean).join(' | '));
      console.error(scrubText(error.stack ?? String(error)));
    }
  }
  if (!selected.length) for (const [id, spec] of Object.entries(assertions)) {
    if (!spec.implementation) record(id, 'not measured', 'not measured', 'Case pending');
  }
} catch (error) {
  failures++;
  console.error(scrubText(error.stack ?? String(error)));
} finally {
  try { suite.close(); } catch (error) {
    failures++;
    console.error(scrubText(error.stack ?? String(error)));
  }
}
process.exitCode = failures ? 1 : 0;
