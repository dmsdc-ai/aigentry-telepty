import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';

const currentCase = new AsyncLocalStorage();

export function checkCaseActive() {
  const scope = currentCase.getStore();
  if (!scope) return;
  scope.signal.throwIfAborted();
  if (performance.now() >= scope.deadline) throw scope.deadlineError;
}

export function requestSignal(timeoutMs) {
  checkCaseActive();
  const signal = currentCase.getStore()?.signal;
  if (timeoutMs === undefined) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function caseCommandTimeout(timeoutMs) {
  checkCaseActive();
  const deadline = currentCase.getStore()?.deadline ?? Infinity;
  return Math.max(1, Math.min(timeoutMs, Math.ceil(deadline - performance.now())));
}

const pythonReplayEntry = `
try:
    with open(__import__('os').environ.pop('COMPAT_PYTHON_ENTRY'), 'xb'):
        pass
except (OSError, KeyError):
    pass
`;

// Reserve the first word's high nibble for runtime qualification. This
// keeps seven 8-byte writes. A matching source does not prove calibration.
const qpcTag = 10n << 60n;
const timedEntry = `
_compat_file = None
try:
    _compat_file = open(__import__('os').environ.pop('COMPAT_PYTHON_ENTRY'), 'xb', buffering=0)
    import sys as _compat_sys, time as _compat_time
    _compat_info = _compat_time.get_clock_info('perf_counter')
    if (_compat_sys.platform == 'win32' and _compat_sys.implementation.name == 'cpython'
            and _compat_sys.version_info >= (3, 10)
            and _compat_info.implementation == 'QueryPerformanceCounter()'
            and _compat_info.monotonic and not _compat_info.adjustable):
        _compat_clock = _compat_time.perf_counter_ns
        _compat_tick = _compat_clock()
        if 0 <= _compat_tick < (1 << 60):
            if _compat_file.write((_compat_tick | (10 << 60)).to_bytes(8, 'little')) != 8:
                _compat_file = None
        else:
            _compat_file = None
    else:
        _compat_file = None
except Exception:
    _compat_file = None

def _compat_mark():
    global _compat_file
    if _compat_file is not None:
        try:
            if _compat_file.write(_compat_clock().to_bytes(8, 'little')) != 8:
                _compat_file = None
        except Exception:
            _compat_file = None
`;

const phases = ['startup', 'imports', 'stdin', 'prepare', 'features', 'launches', 'output', 'exit'];
const milliseconds = delta => Math.min(60000, Math.round(Number(delta) / 1e6));

export function replayTiming(bytes, start, end, budgetMs, outcome) {
  const stages = Object.fromEntries(phases.map(name => [name, null]));
  let previous = start;
  let count = 0;
  for (; count < phases.length - 1 && bytes.length >= 8 * (count + 1); count++) {
    let tick = bytes.readBigUInt64LE(count * 8);
    if (count === 0) {
      if ((tick >> 60n) !== (qpcTag >> 60n)) break;
      tick ^= qpcTag;
    }
    if (tick < previous || tick > end) break;
    stages[phases[count]] = milliseconds(tick - previous);
    previous = tick;
  }
  const tailMs = milliseconds(end - previous);
  const complete = count === phases.length - 1 && outcome === 'success';
  if (complete) stages.exit = tailMs;
  return { budgetMs, elapsedMs: milliseconds(end - start), outcome, stages,
    clock: count ? 'qpc-unverified' : 'unavailable',
    progress: complete ? 'done' : count ? phases[count] : 'unknown',
    pendingMs: complete ? 0 : tailMs };
}

function readTiming(marker) {
  if (!marker) return Buffer.alloc(0);
  const bytes = Buffer.alloc(56);
  const fd = fs.openSync(marker, 'r');
  try {
    return bytes.subarray(0, fs.readSync(fd, bytes));
  } finally {
    fs.closeSync(fd);
  }
}

export function execPythonReplay(operation, executable, adapter, trailingArgs, options) {
  const flags = ['-I', '-B', '-c'];
  const scope = currentCase.getStore();
  if (!scope || scope.finished) {
    return execFileSync(executable, [...flags, adapter, ...trailingArgs], options);
  }

  const invocation = ++scope.pythonReplayInvocations;
  const timed = process.platform === 'win32' && operation === 'CT-I2-37-python-replay';
  let marker;
  let source = adapter;
  let spawnOptions = options;
  try {
    const markerName = '.compat-python-entry-' + randomUUID();
    const markerPath = path.join(options.cwd, markerName);
    spawnOptions = { ...options, env: { ...options.env, COMPAT_PYTHON_ENTRY: markerName } };
    source = timed ? timedEntry + adapter.replaceAll('# compat-stage', '_compat_mark()')
      : pythonReplayEntry + adapter;
    marker = markerPath;
  } catch {
    // Run the original adapter if diagnostic setup fails.
    spawnOptions = options;
    source = adapter;
  }

  const args = [...flags, source, ...trailingArgs];
  let outcome = 'success';
  const started = performance.now();
  let start, end;
  if (timed) {
    try { start = process.hrtime.bigint(); } catch { /* keep the original replay */ }
  }
  try {
    return execFileSync(executable, args, spawnOptions);
  } catch (error) {
    try {
      const elapsedMs = performance.now() - started;
      if (timed) {
        outcome = error?.code === 'ETIMEDOUT' ? 'timeout' : 'error';
        try {
          end = process.hrtime.bigint();
        } catch { /* retain failure diagnostics */ }
      }
      let replayEntryObserved = null;
      if (marker) {
        try {
          replayEntryObserved = Boolean(fs.statSync(marker, { throwIfNoEntry: false }));
        } catch {
          // The marker could not be inspected.
        }
      }
      notePythonReplayFailure(error, options.timeout, elapsedMs, operation, invocation, replayEntryObserved);
    } catch {
      // Diagnostics must preserve the subprocess error.
    }
    throw error;
  } finally {
    if (timed) {
      try {
        let markerClockAvailable = true;
        try { end ??= process.hrtime.bigint(); } catch { /* elapsed only */ }
        if (!process.versions.uv || start === undefined || end === undefined || end < start) {
          start = 0n;
          end = BigInt(Math.round((performance.now() - started) * 1e6));
          markerClockAvailable = false;
        }
        let bytes = Buffer.alloc(0);
        try { if (markerClockAvailable) bytes = readTiming(marker); } catch { /* missing or inaccessible */ }
        scope.pythonReplayTiming = replayTiming(bytes, start, end, options.timeout, outcome);
      } catch {
        // Timing must never override a result or prevent marker removal.
      }
    }
    if (marker) {
      try {
        fs.rmSync(marker, { force: true });
      } catch {
        // Fixture teardown can remove the marker with the fixture directory.
      }
    }
  }
}

function notePythonReplayFailure(error, timeoutMs, elapsedMs, operation, invocation, replayEntryObserved) {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  const { status, signal, stdout, stderr } = error;
  scope.pythonReplayFailure = {
    operation,
    invocation,
    timeoutMs,
    elapsedMs: Math.round(elapsedMs),
    replayEntryObserved,
    status: Number.isSafeInteger(status) ? status : null,
    signal: typeof signal === 'string' && Object.hasOwn(constants.signals, signal) ? signal : null,
    stdoutPresent: Buffer.isBuffer(stdout) && stdout.length > 0,
    stderrPresent: Buffer.isBuffer(stderr) && stderr.length > 0,
  };
}

export function notePlatformPidBashFailure(error, timeoutMs, elapsedMs) {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  const code = error?.code;
  scope.platformPidBashFailure = {
    operation: 'platformPid-bash',
    timeoutMs,
    elapsedMs: Math.round(elapsedMs),
    code: ['ETIMEDOUT', 'ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'EAGAIN', 'ENOMEM', 'ENOBUFS'].includes(code)
      ? code : null,
  };
}

export function ownCaseResource(teardown, isAlive, { closeBeforeChildren = false } = {}) {
  const scope = currentCase.getStore();
  if (!scope) return teardown;
  let closing;
  const resource = { isAlive, closeBeforeChildren, before: undefined, close() {
    if (!closing) {
      resource.before ??= isAlive?.() ?? false;
      // Teardown has its own bounds and must still be able to run after cancellation.
      closing = currentCase.exit(() => Promise.resolve().then(teardown));
    }
    return closing;
  } };
  scope.resources.push(resource);
  return resource.close;
}

export function trackCaseSocket(socket) {
  ownCaseResource(() => {
    if (socket.readyState === socket.CLOSED) return;
    return new Promise((resolve, reject) => {
      const closed = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        socket.off('close', closed);
        reject(new Error('Fixture WebSocket did not close during case teardown'));
      }, 5000);
      socket.once('close', closed);
      socket.terminate();
    });
  });
  return socket;
}

export function errorCodes(error) {
  const seen = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    const { name, code, syscall, cause } = value;
    const fields = {};
    if (['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AssertionError',
      'AggregateError', 'AbortError', 'TimeoutError'].includes(name)) fields.name = name;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) fields.code = code;
    if (typeof syscall === 'string' && /^[a-z][a-zA-Z0-9_]{0,31}$/.test(syscall)) fields.syscall = syscall;
    if (['fixture-work', 'fixture-home', 'fixture-temp', 'fixture-root'].includes(value.compatResource)) {
      fields.resource = value.compatResource;
      if (Number.isSafeInteger(value.compatRemovalMs)) fields.removalMs = value.compatRemovalMs;
      if (value.compatHolderCandidates) fields.holderCandidates = value.compatHolderCandidates;
      if (value.compatHolderInspection) fields.holderInspection = value.compatHolderInspection;
    }
    const nested = visit(cause);
    if (nested) fields.cause = nested;
    if (value instanceof AggregateError) fields.errors = value.errors.map(visit).filter(Boolean);
    return fields;
  }
  return visit(error);
}

export function beginCaseRequest() {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  scope.requestsInFlight++;
  return () => {
    scope.requestsInFlight--;
    scope.requestsCompleted++;
  };
}

export function noteRequestFailure(suite, error, phase, child, stderr, tracked, observation) {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  const { exitCode = null, signalCode = null } = child ?? {};
  const otherRequestsInFlight = scope.requestsInFlight - Number(Boolean(tracked));
  scope.requests.push({
    phase, error: errorCodes(error),
    ...(observation ? {
      operation: observation.operation,
      responseHeadersSeen: observation.responseHeadersSeen,
      ...(observation.operation === 'session-register' ? {
        registrationSuccessMarkerObserved: observation.registrationSuccessMarkerObserved,
      } : {}),
    } : {}),
    hadOtherRequestsInFlight: otherRequestsInFlight > 0,
    otherRequestsInFlight,
    completedRequestsBefore: scope.requestsCompleted,
    daemon: { exited: child?.exited ?? (exitCode !== null || signalCode !== null), exitCode, signal: signalCode },
    stderrTail: stderr === null ? null : suite.scrubText(String(stderr)).slice(-4096),
  });
}

// One nominal Windows system timer period (15.625 ms at 64 Hz, rounded up).
// Microsoft documents 10–16 ms system timer resolution in GetTickCount64; see WAVE-CROSS.md.
const clockSkewMs = process.platform === 'win32' ? 16 : 0;

export function assertStampInWindow(label, value, before, after, ttl, message,
  { resolutionMs = 1, endpointsOnly = false } = {}) {
  const stamped = Number.isSafeInteger(value) ? value - ttl : NaN;
  const floor = time => Math.floor(time / resolutionMs) * resolutionMs;
  const hasStamp = stamped % resolutionMs === 0;
  const within = (start, end, skew) => stamped >= floor(start - skew) && stamped <= floor(end + skew);
  const matches = skew => hasStamp && (endpointsOnly
    ? within(before, before, skew) || within(after, after, skew)
    : within(before, after, skew));
  const scope = currentCase.getStore();
  if (clockSkewMs && scope && !scope.finished) scope.bracketedAssertions++;
  if (matches(0)) return;

  // A rounded stamp represents a bucket. Measure each side from its nearest possible millisecond.
  const distances = hasStamp ? { fromBeforeMs: stamped + resolutionMs - 1 - before, toAfterMs: after - stamped }
    : { fromBeforeMs: null, toAfterMs: null };
  if (clockSkewMs && after >= before && matches(clockSkewMs)) {
    if (scope && !scope.finished) {
      const { fromBeforeMs, toAfterMs } = distances;
      const outsideMs = Math.max(0, -fromBeforeMs, -toAfterMs);
      const allowance = scope.clockAllowance ??= { count: 0, maxOutsideMs: 0, observations: [] };
      allowance.count++;
      allowance.maxOutsideMs = Math.max(allowance.maxOutsideMs, outsideMs);
      allowance.observations.push({ label, ...distances });
    }
    return;
  }

  if (scope && !scope.finished) {
    const deadline = performance.now() + 25;
    let previous = Date.now();
    let smallestStep = Infinity;
    let steps = 0;
    while (steps < 4 && performance.now() < deadline) {
      const current = Date.now();
      if (current === previous) continue;
      smallestStep = Math.min(smallestStep, Math.abs(current - previous));
      previous = current;
      steps++;
    }
    scope.clockMisses.push({ label, ...distances, widthMs: after - before,
      smallestClockStepMs: Number.isFinite(smallestStep) ? smallestStep : null,
    });
  }
  assert.fail(message);
}

export async function runFixtureCase(action, { seconds, report, countAdditionalChildren }) {
  const controller = new AbortController();
  const deadline = seconds ? performance.now() + seconds * 1000 : Infinity;
  const deadlineError = seconds && Object.assign(new Error('case exceeded ' + seconds + ' seconds'),
    { code: 'ERR_COMPAT_CASE_TIMEOUT' });
  const scope = { signal: controller.signal, deadline, deadlineError, resources: [], requests: [],
    requestsInFlight: 0, requestsCompleted: 0, pythonReplayInvocations: 0,
    clockMisses: [], bracketedAssertions: 0, finished: false };
  let timer, failure, value;
  const elapsed = seconds && new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(deadlineError);
      controller.abort(deadlineError);
    }, seconds * 1000);
  });
  const result = currentCase.run(scope, async () => {
    const outcome = await action();
    checkCaseActive();
    return outcome;
  });
  try { value = await (elapsed ? Promise.race([result, elapsed]) : result); }
  catch (error) { failure = performance.now() >= deadline ? deadlineError : error; }
  finally { clearTimeout(timer); }

  controller.abort();
  const additionalBefore = countAdditionalChildren?.() ?? 0;
  // Windows fixtures already close their children in dependency order. Give those owners
  // the first pass so individual resource fallbacks cannot start the same closes out of order.
  const fixtures = scope.resources.filter(resource => resource.closeBeforeChildren);
  if (fixtures.length) {
    for (const resource of scope.resources) resource.before ??= resource.isAlive?.() ?? false;
  }
  const ordered = fixtures.length ? await Promise.allSettled(fixtures.map(resource => resource.close())) : [];
  const cleanup = [...ordered,
    ...await Promise.allSettled(scope.resources.filter(resource => !resource.closeBeforeChildren).map(resource => resource.close()))];
  const errors = cleanup.filter(entry => entry.status === 'rejected').map(entry => entry.reason);
  const before = scope.resources.filter(resource => resource.before).length + additionalBefore;
  const after = scope.resources.filter(resource => resource.isAlive?.()).length + (countAdditionalChildren?.() ?? 0);
  scope.finished = true;
  if (after) errors.push(new Error('Fixture children survived case teardown'));
  try {
    report({ childrenBeforeTeardown: before, childrenAfterTeardown: after,
      childCountScope: countAdditionalChildren ? 'registered fixture resources and class-D processes' : 'registered fixture resources',
      requestFailures: scope.requests,
      ...(scope.platformPidBashFailure ? { platformPidBashFailure: scope.platformPidBashFailure } : {}),
      ...(scope.pythonReplayTiming ? { pythonReplayTiming: scope.pythonReplayTiming } : {}),
      ...(scope.pythonReplayFailure ? { pythonReplayFailure: scope.pythonReplayFailure } : {}),
      ...(scope.bracketedAssertions ? { bracketedAssertions: scope.bracketedAssertions } : {}),
      ...(scope.clockMisses.length ? { clockMisses: scope.clockMisses } : {}),
      ...(scope.clockAllowance ? { clockAllowance: scope.clockAllowance } : {}),
      ...(errors.length ? { teardownErrors: errors.map(errorCodes) } : {}) });
  } catch (error) {
    if (!failure && !errors.length) throw error;
    console.error('Case diagnostics could not be written', JSON.stringify(errorCodes(error)));
  }
  if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors,
    failure ? failure.message + ' | case teardown failed' : 'case teardown failed', { cause: failure });
  if (failure) throw failure;
  return value;
}
