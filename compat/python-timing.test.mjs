import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { caseCommandTimeout, execPythonReplay, replayTiming, runFixtureCase } from './case-scope.mjs';

const phases = ['startup', 'imports', 'stdin', 'prepare', 'features', 'launches', 'output', 'exit'];
const ns = ms => BigInt(ms) * 1000000n;

const qpcTag = 10n << 60n;

function samples(times, qualified = true) {
  const data = Buffer.alloc(times.length * 8);
  times.forEach((time, i) => data.writeBigUInt64LE(ns(time) | (qualified && i === 0 ? qpcTag : 0n), i * 8));
  return data;
}

test('each slow interval is attributed on success and remains pending at timeout', () => {
  for (const [i, phase] of phases.entries()) {
    const times = phases.map((_, j) => 101 + j + (j >= i ? 5000 : 0));
    const result = replayTiming(samples(times.slice(0, 7)), ns(100), ns(times[7]), 6000, 'success');
    assert.equal(result.clock, 'qpc-unverified');
    assert.equal(result.progress, 'done');
    assert.equal(result.elapsedMs, 5008);
    assert.deepEqual(Object.keys(result.stages), phases);
    assert.equal(result.stages[phase], 5001);
    const partial = replayTiming(samples(times.slice(0, i)), ns(100), ns(5100 + i), 5000, 'timeout');
    assert.equal(partial.progress, i ? phase : 'unknown');
    assert.equal(partial.pendingMs, 5000);
    assert.equal(partial.stages[phase], null);
  }
});

test('an in-range legacy counter or unknown tag cannot qualify a timeout', () => {
  for (const tag of [0n, 9n << 60n]) {
    const bytes = samples([110, 120], false);
    bytes.writeBigUInt64LE(ns(110) | tag);
    const timing = replayTiming(bytes, ns(100), ns(200), 100, 'timeout');
    assert.equal(timing.clock, 'unavailable');
    assert.equal(timing.progress, 'unknown');
    assert.equal(timing.pendingMs, 100);
    assert.ok(Object.values(timing.stages).every(value => value === null));
  }
});

test('missing, partial and invalid samples cannot supply invented durations or text', () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from('PRIVATE-CONTENT'), samples([99]), samples([201])]) {
    const result = replayTiming(bytes, ns(100), ns(200), 100, 'error');
    assert.equal(result.progress, 'unknown');
    assert.ok(Object.values(result.stages).every(value => value === null));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  for (const bytes of [samples([120, 119]), samples([120, 150]).subarray(0, 13)]) {
    assert.equal(replayTiming(bytes, ns(100), ns(200), 100, 'timeout').progress, 'imports');
  }
  assert.equal(replayTiming(Buffer.alloc(0), 0n, ns(999999), 6000, 'timeout').elapsedMs, 60000);
});

test('fixture preserves callback, argv, clipped budget, result and exception with no retries', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-timing-'));
  const failure = Object.assign(new Error('PRIVATE'), {
    code: 'ETIMEDOUT', status: null, signal: 'SIGKILL', stdout: Buffer.alloc(0), stderr: Buffer.from('PRIVATE'),
  });
  const output = Buffer.from('PRIVATE');
  let mode, calls = 0, budget;
  try {
    t.mock.method(childProcess, 'execFileSync', (exe, args, options) => {
      calls++;
      assert.equal(exe, 'PRIVATE');
      assert.deepEqual(args.slice(0, 3), ['-I', '-B', '-c']);
      assert.deepEqual(args.slice(4), ['PRIVATE']);
      assert.equal(options.input, 'PRIVATE');
      assert.equal(options.timeout, budget);
      assert.equal(options.killSignal, 'SIGKILL');
      if (process.platform === 'win32' && mode !== 'other') {
        const source = args[3];
        const open = source.indexOf("_compat_file = open(");
        assert.ok(open >= 0 && open < source.indexOf('get_clock_info('));
        assert.ok(open < source.indexOf('perf_counter_ns'));
        assert.ok(source.includes("implementation.name == 'cpython'"));
        assert.ok(source.includes('version_info >= (3, 10)'));
        assert.ok(source.includes("implementation == 'QueryPerformanceCounter()'"));
        assert.equal(source.split('\n').filter(line => line === '_compat_mark()').length, 6);
      }
      if (mode !== 'missing') {
        const tick = process.hrtime.bigint();
        const data = Buffer.alloc(56);
        for (let i = 0; i < 7; i++) data.writeBigUInt64LE(tick | (i === 0 ? qpcTag : 0n), i * 8);
        fs.writeFileSync(path.join(cwd, options.env.COMPAT_PYTHON_ENTRY),
          mode === 'entryOnly' ? Buffer.alloc(0) : mode === 'timeout' ? data.subarray(0, 8) : data);
      }
      if (mode === 'timeout' || mode === 'entryOnly') throw failure;
      return output;
    });
    syncBuiltinESMExports();
    for (mode of ['success', 'timeout', 'missing', 'entryOnly', 'other']) {
      const timeout = mode === 'timeout' || mode === 'entryOnly';
      const reports = [];
      const result = runFixtureCase(() => {
        budget = caseCommandTimeout(6000);
        assert.ok(budget > 0 && budget <= 3000);
        return execPythonReplay(mode === 'other' ? 'other' : 'CT-I2-37-python-replay',
          'PRIVATE', '# compat-stage\n'.repeat(6), ['PRIVATE'],
          { cwd, input: 'PRIVATE', env: {}, timeout: budget, killSignal: 'SIGKILL' });
      }, { seconds: 3, report: data => reports.push(data) });
      if (timeout) await assert.rejects(result, error => error === failure);
      else assert.equal(await result, output);
      assert.equal(reports.length, 1);
      assert.deepEqual(fs.readdirSync(cwd), []);
      const [report] = reports;
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|compat-timing-|COMPAT_PYTHON/);
      if (timeout) {
        assert.equal(report.pythonReplayFailure.replayEntryObserved, true);
        assert.equal(report.pythonReplayFailure.stderrPresent, true);
        assert.equal(report.pythonReplayFailure.timeoutMs, budget);
      } else assert.equal(report.pythonReplayFailure, undefined);
      if (process.platform === 'win32' && mode !== 'other') {
        const timing = report.pythonReplayTiming;
        assert.equal(timing.budgetMs, budget);
        assert.equal(timing.outcome, timeout ? 'timeout' : 'success');
        assert.equal(timing.clock, ['entryOnly', 'missing'].includes(mode) ? 'unavailable' : 'qpc-unverified');
        assert.equal(timing.progress, { entryOnly: 'unknown', success: 'done', timeout: 'imports', missing: 'unknown' }[mode]);
      } else assert.equal(report.pythonReplayTiming, undefined);
    }
    assert.equal(calls, 5);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
