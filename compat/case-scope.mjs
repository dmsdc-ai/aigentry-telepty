import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';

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
    }
    const nested = visit(cause);
    if (nested) fields.cause = nested;
    if (value instanceof AggregateError) fields.errors = value.errors.map(visit).filter(Boolean);
    return fields;
  }
  return visit(error);
}

export function noteRequestFailure(suite, error, phase, child, stderr) {
  const scope = currentCase.getStore();
  if (!scope || scope.finished) return;
  const { exitCode = null, signalCode = null } = child ?? {};
  scope.requests.push({
    phase, error: errorCodes(error),
    daemon: { exited: child?.exited ?? (exitCode !== null || signalCode !== null), exitCode, signal: signalCode },
    stderrTail: stderr === null ? null : suite.scrubText(String(stderr)).slice(-4096),
  });
}

export function assertStampInWindow(capture, caseId, label, value, before, after, ttl, message) {
  const stamped = value - ttl;
  const valid = Number.isSafeInteger(value) && stamped >= before && stamped <= after;
  if (!valid) {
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
    capture('case-diagnostics/' + caseId + '/' + label + '-clock-miss', { bytes: Buffer.from(JSON.stringify({
      fromBeforeMs: stamped - before, toAfterMs: after - stamped, widthMs: after - before,
      smallestClockStepMs: Number.isFinite(smallestStep) ? smallestStep : null,
    })) });
  }
  assert(valid, message);
}

export async function runFixtureCase(action, { seconds, report, countAdditionalChildren }) {
  const controller = new AbortController();
  const deadline = seconds ? performance.now() + seconds * 1000 : Infinity;
  const deadlineError = seconds && Object.assign(new Error('case exceeded ' + seconds + ' seconds'),
    { code: 'ERR_COMPAT_CASE_TIMEOUT' });
  const scope = { signal: controller.signal, deadline, deadlineError, resources: [], requests: [], finished: false };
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
  report({ childrenBeforeTeardown: before, childrenAfterTeardown: after,
    childCountScope: countAdditionalChildren ? 'registered fixture resources and class-D processes' : 'registered fixture resources',
    requestFailures: scope.requests,
    ...(errors.length ? { teardownErrors: errors.map(errorCodes) } : {}) });
  if (after) errors.push(new Error('Fixture children survived case teardown'));
  if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors,
    failure ? failure.message + ' | case teardown failed' : 'case teardown failed', { cause: failure });
  if (failure) throw failure;
  return value;
}
