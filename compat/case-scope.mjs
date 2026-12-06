import { AsyncLocalStorage } from 'node:async_hooks';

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

export function ownCaseResource(teardown, isAlive) {
  const scope = currentCase.getStore();
  if (!scope) return teardown;
  let closing;
  const resource = { isAlive, before: false, close() {
    if (!closing) {
      resource.before = isAlive?.() ?? false;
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
    const nested = visit(cause);
    if (nested) fields.cause = nested;
    if (value instanceof AggregateError) fields.errors = value.errors.map(visit).filter(Boolean);
    return fields;
  }
  return visit(error);
}

export function noteRequestFailure(suite, error, phase, child, stderr, network) {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  const { exitCode = null, signalCode = null } = child ?? {};
  scope.requests.push({
    phase, error: errorCodes(error),
    daemon: { exited: child?.exited ?? (exitCode !== null || signalCode !== null), exitCode, signal: signalCode },
    stderrTail: stderr === null ? null : suite.scrubText(String(stderr)).slice(-4096),
    ...(network && { network }),
  });
}

export function noteRequestProgress(completed, snapshot) {
  const scope = currentCase.getStore();
  if (scope?.timings) scope.completedRequests++;
  if (scope?.progress && completed % 25 === 0) scope.progress.push(snapshot());
}

export function freshFixtureConnections() {
  return currentCase.getStore()?.diagnosticVariant === 'B';
}

export function startRequestStep(name) {
  const scope = currentCase.getStore();
  if (!scope?.timings || scope.finished) return;
  const started = performance.now();
  const entry = { name, index: scope.timings.length + 1, completedRequests: scope.completedRequests,
    offsetMs: started - scope.started, elapsedMs: null };
  scope.timings.push(entry);
  return () => { entry.elapsedMs ??= performance.now() - started; };
}

export async function runFixtureCase(action, { seconds, report, countAdditionalChildren, sampleRequestProgress, diagnosticVariant }) {
  const controller = new AbortController();
  const deadline = seconds ? performance.now() + seconds * 1000 : Infinity;
  const deadlineError = seconds && Object.assign(new Error('case exceeded ' + seconds + ' seconds'),
    { code: 'ERR_COMPAT_CASE_TIMEOUT' });
  const scope = { signal: controller.signal, deadline, deadlineError, resources: [], requests: [], finished: false,
    progress: sampleRequestProgress ? [] : null, diagnosticVariant, timings: diagnosticVariant === 'C' ? [] : null,
    completedRequests: 0, started: performance.now() };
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

  const elapsedMs = performance.now() - scope.started;
  const requestTimings = scope.timings?.map(entry => ({ ...entry,
    offsetMs: Math.round(entry.offsetMs), elapsedMs: Math.round(entry.elapsedMs ?? Math.max(0, elapsedMs - entry.offsetMs)),
    ...(entry.elapsedMs === null && { incomplete: true }),
  }));
  const longestRequestSteps = requestTimings?.slice().sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 3);
  controller.abort();
  const additionalBefore = countAdditionalChildren?.() ?? 0;
  const cleanup = await Promise.allSettled(scope.resources.map(resource => resource.close()));
  const errors = cleanup.filter(entry => entry.status === 'rejected').map(entry => entry.reason);
  const before = scope.resources.filter(resource => resource.before).length + additionalBefore;
  const after = scope.resources.filter(resource => resource.isAlive?.()).length + (countAdditionalChildren?.() ?? 0);
  scope.finished = true;
  report({ childrenBeforeTeardown: before, childrenAfterTeardown: after, requestFailures: scope.requests,
    ...(scope.progress && { requestProgress: scope.progress }),
    ...(requestTimings && { requestTimings, longestRequestSteps }),
    ...(errors.length ? { teardownErrors: errors.map(errorCodes) } : {}) });
  if (after) errors.push(new Error('Fixture children survived case teardown'));
  if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors,
    failure ? failure.message + ' | case teardown failed' : 'case teardown failed', { cause: failure });
  if (failure) throw failure;
  return value;
}
