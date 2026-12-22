// The gate as the workflow runs it.
//
//   node compat/g2-gate-cli.mjs <evidence directory> <revision>
//
// Reads every run under the directory, judges them against the manifests in
// this folder, prints the verdict and exits non-zero unless the evidence is
// two full passes of one revision on macOS, Linux and Windows with no
// required row missing. Reading files and printing: no network, no port, no
// service, and no product module.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectRuns, judge } from './g2-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function manifestCases(directory = HERE) {
  const cases = {};
  for (const file of fs.readdirSync(directory).filter(name => /^required.*\.json$/.test(name)).sort()) {
    const parsed = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    const entries = file === 'required.json' ? parsed.assertions : parsed;
    for (const [id, spec] of Object.entries(entries)) {
      if (spec && typeof spec === 'object' && !Array.isArray(spec)) cases[id] ??= spec;
    }
  }
  return cases;
}

export async function main(argv) {
  const [root, revision] = argv;
  // Both, or nothing is judged: without a revision the gate has not been
  // told what the evidence should be of, and a verdict reached that way
  // would read as completeness.
  if (!root || !revision) {
    process.stderr.write('usage: node compat/g2-gate-cli.mjs <evidence directory> <revision>\n');
    return 2;
  }
  const runs = await collectRuns(root, { fs, path });
  const verdict = judge(runs, manifestCases(), { revision });
  process.stdout.write(JSON.stringify({
    passed: verdict.passed, passes: verdict.passes, systems: verdict.systems,
    open: verdict.open, reasons: verdict.reasons.slice(0, 50),
    reasonCount: verdict.reasons.length,
  }, null, 2) + '\n');
  return verdict.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await main(process.argv.slice(2));
}
