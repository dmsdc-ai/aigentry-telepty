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
if (caseIds.includes('CT-I2-31')) {
  const index = caseIds.indexOf('CT-FIX-01');
  if (index >= 0) caseIds.splice(index, 1);
  caseIds.unshift('CT-FIX-01');
}
const suite = openSuite(archive, digest, dependencies);
const destination = path.resolve(output);
const sends = [];
let failures = 0;
try {
  fs.mkdirSync(destination, { mode: 0o700 }); // Fresh per-run directory. Never overwrite evidence.
  const parser = consumers(suite, consumer === '-' ? null : consumer);
  function record(id, result, disposition, note) {
    const entry = { test: id, rows: assertions[id].rows, os: process.platform, node: process.version,
      subject_sha256: suite.digest, result, disposition, approval: null, date: new Date().toISOString(), note };
    fs.appendFileSync(path.join(destination, 'results.jsonl'), JSON.stringify(entry) + '\n');
    console.log(`${id} ${result} [${entry.rows.join(', ')}]${note ? ' ' + note : ''}`);
  }
  function capture(label, result, kind = 'captured') {
    assert(/^[\w/-]+$/.test(label) && !label.includes('..'));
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
  for (const id of new Set(caseIds)) {
    const spec = assertions[id];
    if (spec.consumerOnly && !parser.layout) {
      record(id, 'not measured', 'not measured', 'Bound consumer snapshot absent');
      continue;
    }
    try {
      const run = cases[id] ?? { 'CT-I2-30': classifySubmit, 'CT-I2-31': classifySends }[id];
      await run({ suite, capture, ...parser, sends, observeSend: (label, result, expected) => {
        sends.push({ label, result, expected });
      } });
      const gaps = [...(spec.gaps ?? [])];
      if (spec.consumer && !parser.layout) gaps.push('Bound consumer snapshot absent');
      if (gaps.length) record(id, 'not measured', 'not measured', 'Implemented assertions passed. ' + gaps.join(' | '));
      else record(id, 'pass', 'tag assertion passed', '');
    } catch (error) {
      failures++;
      record(id, 'fail', 'baseline fail', error.message);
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
