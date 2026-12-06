import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cases } from './cases.mjs';
import { consumers, classifySends, classifySubmit } from './consumer.mjs';
import { openSuite } from './isolation.mjs';

const matrix = JSON.parse(fs.readFileSync(new URL('./required.json', import.meta.url)));
const { assertions, classD } = matrix;
const [archive, digest, dependencies, output, consumer, ...selected] = process.argv.slice(2);
const caseIds = selected.length ? selected : Object.keys(assertions).filter(id => assertions[id].implementation);
for (const id of caseIds) {
  if (classD.includes(id)) throw new Error(`${id}: disposable OS instance only; class D is disabled in this runner`);
  assert(assertions[id]?.implementation, `${id}: no executable assertion in this package`);
}
const ordered = [...new Set(caseIds.flatMap(id => [
  ...Object.keys(assertions[id].sendCapturesFrom ?? {}), id,
]))];
const runtime = `linux/node${process.versions.node.startsWith('20.') ? '20' : process.versions.node}`;
const suite = openSuite(archive, digest, dependencies);
const destination = path.resolve(output);
const sends = new Map();
const passedAssertions = new Set();
let failures = 0;
try {
  fs.mkdirSync(destination, { mode: 0o700 }); // Fresh per-run directory. Never overwrite evidence.
  const parser = consumers(suite, consumer === '-' ? null : consumer);
  function record(id, result, disposition, note) {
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
    assert(/^[\w/-]+$/.test(label) && !label.includes('..'), `Invalid capture label: ${label}`);
    const dir = path.join(destination, 'wire', label);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if ('stdout' in result) {
      fs.writeFileSync(path.join(dir, 'stdout'), result.stdout);
      fs.writeFileSync(path.join(dir, 'stderr'), result.stderr);
      fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({
        kind, exit: result.rc, signal: result.signal ?? null, running: result.running ?? false,
      }) + '\n');
    } else {
      fs.writeFileSync(path.join(dir, 'body'), result.bytes);
      fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ kind, http_status: result.status }) + '\n');
    }
  }
  fs.writeFileSync(path.join(destination, 'subject.json'), JSON.stringify({
    commit: matrix.tagCommit, version: matrix.version, sha256: digest,
  }, null, 2) + '\n');
  for (const id of ordered) {
    const spec = assertions[id];
    const sources = Object.entries(spec.sendCapturesFrom ?? {});
    const captured = sources.flatMap(([source]) => sends.get(source) ?? []);
    const observed = captured.map(entry => entry.label);
    const evidence = sources.length ? `Live send captures: ${observed.join(', ') || '(none)'}` : '';
    try {
      for (const [source, labels] of sources) {
        const found = (sends.get(source) ?? []).map(entry => entry.label).sort();
        assert.deepEqual(found, [...labels].sort(), `Incomplete live send captures from ${source}. Observed: ${found.join(', ')}`);
        assert(passedAssertions.has(source), `Live send capture source failed: ${source}`);
      }
      if (spec.consumerOnly && !parser.layout) {
        record(id, 'not measured', 'not measured', ['Bound consumer snapshot absent', evidence].filter(Boolean).join(' | '));
        continue;
      }
      const run = cases[id] ?? { 'CT-I2-30': classifySubmit, 'CT-I2-31': classifySends }[id];
      const produced = [];
      sends.set(id, produced);
      await run({ suite, capture, ...parser, sends: captured, observeSend: (label, result, expected) => {
        produced.push({ label, result, expected });
      } });
      passedAssertions.add(id);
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
      console.error(error.stack);
    }
  }
  if (!selected.length) for (const [id, spec] of Object.entries(assertions)) {
    if (!spec.implementation) record(id, 'not measured', 'not measured', 'Case pending');
  }
} finally {
  suite.close();
}
process.exitCode = failures ? 1 : 0;
