import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertStampInWindow, caseCommandTimeout } from './case-scope.mjs';
import { assertWrappedTitles, cases } from './cases.mjs';
import { register, sha256, until, using, wrap } from './isolation.mjs';
import { assertBridgeCommand, fixtureSystemEnvironment, fixtureTool, windows } from './platform.mjs';

const sessions = '/api/sessions';
const session = (id, suffix = '') => `${sessions}/${id}${suffix}`;
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const since = '2020-01-01T00:00:00Z';
const denied = { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' };
const title = id => `\x1b]0;⚡ telepty :: ${id}\x07`;
const text = bytes => bytes.toString('utf8');
const replayResult = result => ({ rc: result.rc, stdout: text(result.stdout), stderr: text(result.stderr) });

function cliOutput(result, rc = 0, stderr = '') {
  assert.equal(result.signal, null, 'CLI termination signal');
  assert.equal(result.rc, rc, 'CLI exit status');
  assert.equal(text(result.stderr), stderr, 'CLI stderr');
  return text(result.stdout);
}

function json(result, status = 200) {
  assert.equal(result.status, status, 'HTTP status');
  return result.json();
}

function running(run) {
  return { stdout: run.stdout, stderr: run.stderr, rc: null, signal: null, running: true };
}

function constructed(capture, label, input) {
  capture(label, { bytes: Buffer.from(JSON.stringify(input)), transport: 'json' }, 'constructed');
}

function mailbox(daemon, id) {
  return register(daemon, id, { delivery_type: 'mailbox', lease_seconds: 300 });
}

async function auditPage(daemon, filters, ids) {
  const route = '/api/injects?' + new URLSearchParams(filters);
  return until(async () => {
    const reply = await daemon.request(route);
    const page = json(reply);
    assert(Array.isArray(page.injects), 'Audit page is missing injects array');
    return ids.every(id => page.injects.some(row => row.inject_id === id)) && reply;
  }, 'expected IDs to appear in the audit page');
}

async function notice(daemon, capture, label, flags, id, prompt, { submit = false, observeSend } = {}) {
  const argv = ['inject', ...flags, id, prompt];
  constructed(capture, `${label}/argv`, argv);
  const reply = await daemon.cli(argv);
  capture(`${label}/sent`, reply);
  const stdout = cliOutput(reply);
  const success = `✅ Context injected successfully into '\x1b[36m${id}\x1b[0m'.\n`;
  const line = new RegExp(`^   inject_id: (${uuid})$`, 'm').exec(stdout);
  assert(line, 'Expected a standalone transport ID on stdout');
  const injectId = line[1];
  const enter = submit
    ? `✅ Enter sent to the session bridge (stage: sent_to_bridge) — the PTY write is reported by the bridge receipt for inject_id ${injectId}; consumption=unknown.\n`
    : '';
  assert.equal(stdout, success + line[0] + '\n' + enter);

  const missing = 'wave-b-missing';
  const refusal = await daemon.cli(['inject', ...flags, missing, prompt]);
  capture(`${label}/missing`, refusal);
  assert.equal(cliOutput(refusal, 1, `❌ Session '${missing}' was not found on any discovered host.\n`), '');
  observeSend?.(`${label}/sent`, reply, 'handed_over');
  observeSend?.(`${label}/missing`, refusal, 'refused_definite');
  return { injectId, reply, refusal };
}

export const casesB = {
  async 'CT-I2-5'({ suite, capture, w0 }) {
    await using(suite, { offline: true }, async daemon => {
      const result = await daemon.cli(['boot-capabilities']);
      capture('I2-5/supported', result);
      assert.equal(cliOutput(result),
        '{"schema":"telepty-boot-capabilities-v1","verbs":["allow-create-v1","inject-bound-v1","clear-strand-v1"],"viewer_detach":"nondeleting-v1"}\n');
      if (w0) {
        const [init, dispatch, refusal] = w0.capabilities(result);
        assert.equal(init.kind, 'ok');
        assert.equal(dispatch.kind, 'ok');
        assert.equal(refusal, null);
        for (const [label, stdout, expectation] of [
          ['malformed', 'telepty help\n', ['inconclusive', 'inconclusive', false]],
          ['missing-verbs', '{"schema":"telepty-boot-capabilities-v1","verbs":[],"viewer_detach":"nondeleting-v1"}\n',
            ['refused', 'lacks', true]],
        ]) {
          const entry = { stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), rc: 0 };
          capture('I2-5/' + label, entry, 'constructed');
          const [initResult, dispatchResult, bootRefusal] = w0.capabilities(entry);
          assert.deepEqual([initResult.kind, dispatchResult.kind, bootRefusal.confirmed], expectation);
        }
      }
      for (const [label, args] of [['help', ['--help']], ['extra', ['extra']], ['separator', ['--']]]) {
        const usage = await daemon.cli(['boot-capabilities', ...args]);
        capture(`I2-5/${label}`, usage);
        assert.equal(cliOutput(usage, 2, 'Usage: telepty boot-capabilities\n'), '');
        if (w0) {
          const [init, dispatch, refusal] = w0.capabilities(usage);
          assert.deepEqual([init.kind, dispatch.kind, refusal.confirmed], ['inconclusive', 'inconclusive', false]);
        }
      }
      assert.equal(fs.existsSync(path.join(daemon.state, 'daemon-state.json')), false, 'Boot created a daemon claim');
    });
  },

  async 'CT-I2-11'({ suite, capture, submitOutcome, parseInjectId, observeSend, w0 }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'report-target');
      const flags = ['--submit', '--no-submit-force', '--submit-retry', '2', '--from', 'orchestrator'];
      const { injectId, reply } = await notice(daemon, capture, 'I2-11', flags,
        'report-target', 'report fixture', { submit: true, observeSend });
      const audit = await auditPage(daemon, { to: 'report-target' }, [injectId]);
      capture('I2-11/audit', audit);
      assert.deepEqual(json(audit).injects.map(row => [row.inject_id, row.claimed_from, row.delivery_result]),
        [[injectId, 'orchestrator', 'success']]);
      if (submitOutcome) assert.equal(submitOutcome({
        rc: reply.rc, stdout: text(reply.stdout), stderr: text(reply.stderr),
      }), 'unknown');
      if (w0) {
        const args = ['inject', ...flags, 'report-target', 'report fixture'];
        const result = w0.reportPort(reply, 'orchestrator', args).inject('report-target', 'report fixture');
        assert.equal(parseInjectId(result.stdout), injectId);
        assert.equal(submitOutcome(result), 'unknown');
        await wrap(daemon, 'orchestrator');
        const prompt = 'controller notice fixture';
        const controllerFlags = ['--submit', '--no-submit-force', '--submit-retry', '2', '--from', 'controller-link'];
        const controller = await notice(daemon, capture, 'I2-11/controller', controllerFlags, 'orchestrator', prompt, { submit: true });
        for (const [wire, sid, expectedOutcome, id] of [
          [controller.reply, 'orchestrator', 'unknown', controller.injectId],
          [controller.refusal, 'wave-b-missing', 'failed', ''],
        ]) {
          const observed = await w0.controllerNotice(wire, ['inject', ...controllerFlags, sid, prompt], sid, prompt);
          assert.equal(parseInjectId(observed.stdout), id);
          assert.equal(submitOutcome(observed), expectedOutcome);
        }
      }
    });
    if (w0) {
      const flags = ['inject', '--submit', '--no-submit-force', '--submit-retry', '2', '--from', 'orchestrator'];
      await using(suite, { prepare: ({ env }) => { env.TELEPTY_SUBMIT_GATE = 'off'; } }, async daemon => {
        const sid = 'legacy-notice';
        const record = await register(daemon, sid);
        const owner = await daemon.websocket(session(sid, '?owner=1'), { 'x-telepty-session-token': record.session_token });
        await until(() => owner.frames.some(frame => frame.type === 'owner_token'), 'legacy report notice owner');
        const prompt = 'legacy report notice';
        const argv = [...flags, sid, prompt];
        const wire = await daemon.cli(argv);
        capture('I2-11/legacy-retries', wire);
        assert.match(cliOutput(wire), /Submitted via pty_cr \(3 attempts\)/);
        const enters = () => owner.frames.filter(frame => frame.type === 'inject' && frame.data === '\r');
        await until(() => enters().length >= 3, 'three legacy Enter frames');
        assert.equal(enters().length, 3);
        const replay = w0.reportPort(wire, 'orchestrator', argv).inject(sid, prompt);
        assert.equal(submitOutcome(replay), 'unknown');
        assert.match(parseInjectId(replay.stdout), new RegExp('^' + uuid + '$'));
      });
      await using(suite, {}, async daemon => {
        const sid = 'bootstrap-notice';
        await register(daemon, sid, { command: 'claude' });
        const prompt = 'bootstrap report notice';
        const argv = [...flags, sid, prompt];
        const wire = await daemon.cli(argv);
        capture('I2-11/bootstrap-timeout', wire);
        assert.match(cliOutput(wire), /Submit gated-timeout \(bootstrap_not_ready, /);
        const replay = w0.reportPort(wire, 'orchestrator', argv).inject(sid, prompt);
        assert.equal(submitOutcome(replay), 'gate_timeout');
        assert.match(parseInjectId(replay.stdout), new RegExp('^' + uuid + '$'));
      });
    }
  },

  async 'CT-I2-12'({ suite, capture, observeSend, w0 }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'orchestrator');
      const sent = await notice(daemon, capture, 'I2-12', ['--submit-force', '--from', 'orchestrator'],
        'orchestrator', 'forced notice fixture', { observeSend });
      if (w0) for (const [wire, target, success] of [
        [sent.reply, 'orchestrator', true], [sent.refusal, 'wave-b-missing', false],
      ]) {
        const hitl = w0.noticeCaller('hitl', wire, target);
        const reconciler = w0.noticeCaller('reconciler', wire, target);
        for (const { calls } of [hitl, reconciler]) {
          assert.equal(calls.length, 1);
          assert.deepEqual(calls[0].slice(0, -1), ['inject', '--submit-force', '--from', 'orchestrator', target]);
        }
        assert.equal(hitl.decision, success);
        assert.match(reconciler.alerts[0], success ? /^SLEEP_RESUME sid=/ : /^SLEEP_RESUME_FAILED sid=/);
        const decided = await w0.gateDecision(wire, target);
        assert.deepEqual(decided.calls, [['inject', '--submit-force', '--from', 'orchestrator', target, '[APPROVED] gate fixture']]);
        assert.equal(decided.status, success ? 0 : 1);
        assert.equal(decided.patches[0].resume_error, success ? '' : 'resume inject to ' + target + ' failed');
      }
      if (w0) for (const [wire, success] of [[sent.reply, true], [sent.refusal, false]]) {
        const digest = w0.sleepDigest(wire);
        assert.deepEqual(digest.calls[0].slice(0, -1), ['inject', '--submit-force', '--from', 'orchestrator', 'orchestrator']);
        assert.equal(digest.removed, success);
        assert.equal(digest.alerts.length, success ? 0 : 1);
      }
      await daemon.verify();
    });
  },

  async 'CT-I2-15'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      const sender = await mailbox(daemon, 'controller-link');
      await mailbox(daemon, 'orchestrator');
      const rows = [];
      for (const [label, from, verified, crossHost] of [
        ['controller', 'controller-link', 'controller-link', false],
        ['other', 'other-sender', null, true],
      ]) {
        const prompt = `audit fixture ${label}`;
        const input = { prompt, from, reply_to: from, claimed_cross_host: crossHost };
        constructed(capture, `I2-15/${label}-request`, input);
        const response = await daemon.request(session('orchestrator', '/inject'), {
          method: 'POST', body: input, headers: verified ? { 'x-telepty-session-token': sender.session_token } : {},
        });
        capture(`I2-15/${label}-inject`, response);
        const { inject_id, queued } = json(response);
        assert.match(inject_id, new RegExp(`^${uuid}$`));
        assert.equal(queued, true);
        rows.unshift({
          inject_id, to: 'orchestrator', claimed_from: from, verified_sender_sid: verified,
          payload_sha256: sha256(prompt), delivery_result: 'queued', claimed_cross_host: crossHost,
        });
      }
      await auditPage(daemon, { to: 'orchestrator' }, rows.map(row => row.inject_id));
      for (const [label, recipient, limit, filters, expected] of [
        ['report', 'orchestrator', '200', [], rows],
        ['controller', 'orchestrator', '3', ['--from', 'controller-link'], [rows[1]]],
        ['empty', 'missing', '200', [], []],
      ]) {
        const argv = ['injects', '--json', '--to', recipient, ...filters, '--since', since, '--limit', limit];
        const result = await daemon.cli(argv);
        capture(`I2-15/${label}-page`, result);
        const page = JSON.parse(cliOutput(result));
        assert.deepEqual(Object.keys(page).sort(), ['injects', 'next_cursor']);
        assert.equal(page.next_cursor, null);
        assert.deepEqual(page.injects.map(row => Object.fromEntries(
          Object.keys(rows[0]).map(key => [key, row[key]]))), expected);
        if (w0) {
          const read = wire => label === 'controller'
            ? w0.controllerAudit(wire, argv, { to: recipient, from: filters[1], since, limit })
            : Promise.resolve(JSON.parse(JSON.stringify(w0.reportPort(wire, undefined, argv).injects(recipient, since))));
          assert.deepEqual(await read(result), label === 'controller' ? { rows: page.injects } : page.injects);
          for (const [kind, malformed] of [
            ['array', { ...result, stdout: Buffer.from('[]\n') }],
            ['nonzero', { ...result, rc: 1 }],
            ['truncated', { ...result, stdout: result.stdout.subarray(0, 8), truncated: true }],
          ]) {
            capture('I2-15/' + label + '-' + kind, malformed, 'constructed');
            assert.equal(await read(malformed), null);
          }
        }
      }
    });
  },

  async 'CT-I2-17'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      const meta = await daemon.request('/api/meta');
      capture('I2-17/authenticated', meta);
      const body = json(meta);
      assert.equal(body.version, '0.11.4');
      assert.equal(body.instance_id, daemon.identity.instance_id);
      for (const required of ['wrapped-sessions', 'register-create-only']) {
        assert.equal(body.capabilities.filter(verb => verb === required).length, 1, required);
      }
      const refusal = await daemon.request('/api/meta', { auth: false });
      capture('I2-17/unauthenticated', refusal);
      assert.deepEqual(json(refusal, 401), denied);
      if (w0) {
        await using(suite, { offline: true }, async offline => {
          const capability = await offline.cli(['boot-capabilities']);
          capture('I2-17/capabilities', capability);
          const missing = await daemon.request(session('boot-target'));
          capture('I2-17/boot-target-missing', missing);
          const sid = 'boot-target';
          assert.equal(w0.boot(capability, { port: daemon.port,
            replies: { '/api/meta': meta, '/api/sessions/boot-target': missing } }).bootPreflight(sid).verdict, 'FRESH');
          assert.equal(w0.boot(capability, { port: daemon.port,
            replies: { '/api/meta': refusal } }).bootPreflight(sid).verdict, 'CREDENTIAL_REFUSED');
        });
        assert.equal(w0.probeHost(refusal.status, daemon.port), 'answered');
        constructed(capture, 'I2-17/curl-silent', { rc: 7, stdout: '000' });
        assert.equal(w0.probeHost(0, daemon.port), 'silent');
      }
    });
  },

  async 'CT-I2-18'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      const empty = await daemon.request(sessions);
      capture('I2-18/empty', empty);
      assert.equal(text(empty.bytes), '[]');
      assert.deepEqual(json(empty), []);
      const emptyCli = w0 && await daemon.cli(['list', '--json']);
      if (emptyCli) capture('I2-18/cli-empty', emptyCli);
      await register(daemon, 'worker', { cwd: path.join(daemon.cwd, 'one') });
      await register(daemon, 'worker-extra', { cwd: path.join(daemon.cwd, 'two'), command: 'fixture-extra' });
      const populated = await daemon.request(sessions);
      capture('I2-18/populated', populated);
      assert.deepEqual(json(populated).map(({ id, cwd }) => [id, cwd]).sort(),
        [['worker', path.join(daemon.cwd, 'one')], ['worker-extra', path.join(daemon.cwd, 'two')]]);
      const refusal = await daemon.request(sessions, { headers: { 'x-telepty-token': 'wrong-fixture-token' } });
      capture('I2-18/bad-header', refusal);
      assert.deepEqual(json(refusal, 401), denied);
      if (w0) {
        const list = await daemon.cli(['list', '--json']);
        capture('I2-18/cli-populated', list);
        assert.deepEqual(w0.listingVerdict(empty, emptyCli, 'worker', daemon.port), ['ok', 1]);
        assert.deepEqual(w0.listingVerdict(populated, list, 'worker', daemon.port), ['ok', 0]);
        assert.deepEqual(w0.listingVerdict(refusal, emptyCli, 'worker', daemon.port), ['unauthorized', 2]);
        constructed(capture, 'I2-18/disagreeing-inputs', { cli: 'cli-empty', http: 'populated' });
        assert.deepEqual(w0.listingVerdict(populated, emptyCli, 'worker', daemon.port), ['ok', 1]);
        assert.equal(w0.contextSession(populated, 'worker-extra').split('\x1f')[0], 'fixture-extra');
        assert.equal(w0.contextSession(populated, 'worker').split('\x1f')[0], 'fixture');
        assert.equal(w0.contextSession(populated, 'missing'), '');
        assert.equal(w0.contextSession(refusal, 'worker'), '');
      }
    });
  },

  async 'CT-I2-21'({ suite, capture, observeSend, w0 }) {
    const route = '/api/inject-observations/';
    const missingId = '00000000-0000-4000-8000-000000000001';
    function unavailable(reason) {
      return {
        type: 'task_completion_unknown', schema_version: 2, inject_id: missingId,
        completion_fact: null, terminal: false, tracking_state: 'unavailable',
        reason,
        observation: { kind: 'tracking_unavailable', trigger: reason },
        consumption: { status: 'not_established', basis: 'no_tracked_inject' },
        capability: {
          turn_boundary: 'unavailable',
          observation_tracking: 'persistent',
          session_authentication: 'unavailable',
          session_authentication_reason: 'no_815_epoch_fact',
          capability_delivery: 'unavailable',
          capability_delivery_reason: '816_not_implemented',
          remote_sender_identity: 'unavailable',
          remote_sender_identity_reason: '817_not_implemented',
          outcome_protocol: 'unavailable',
          outcome_protocol_reason: 'stage_b_deferred_to_0.9.0',
          outcome_authority: 'orchestrator',
        },
      };
    }
    await using(suite, {}, async daemon => {
      await register(daemon, 'parked', { command: 'claude' });
      const sent = await notice(daemon, capture, 'I2-21', ['--from', 'orchestrator'], 'parked', 'parked fixture',
        { observeSend });
      const tracked = await until(async () => {
        const response = await daemon.request(route + sent.injectId);
        return json(response).observation?.kind === 'inject_parked' && response;
      }, 'parked injection observation');
      capture('I2-21/tracked', tracked);
      const body = json(tracked);
      assert.equal(body.schema_version, 2);
      assert.equal(body.session_id, 'parked');
      assert.equal(body.inject_id, sent.injectId);
      assert.equal(body.tracking_state, 'tracked');
      assert.equal(body.observation.trigger, 'bootstrap_queue');
      assert.equal(body.observation.bytes_written, 0);
      assert.equal(body.consumption.status, 'not_established');
      assert.equal(body.completion_fact, null);
      assert.equal(body.terminal, false);

      const missing = await daemon.request(route + missingId);
      capture('I2-21/unavailable', missing);
      assert.deepEqual(json(missing), unavailable('not_observed_by_daemon_epoch'));
      const refusal = await daemon.request(route + sent.injectId, { auth: false });
      capture('I2-21/refused', refusal);
      assert.deepEqual(json(refusal, 401), denied);
      if (w0) {
        const observed = w0.trackerObservation(tracked, daemon.port, 'parked', sent.injectId);
        assert.equal(observed.hold, false);
        assert.equal(observed.observations.length, 1);
        assert(observed.observations[0].includes('inject_parked'));
        assert(observed.observations[0].includes('consumption=not_established'));
        for (const [wire, id, reason] of [
          [missing, missingId, 'not_observed_by_daemon_epoch'],
          [refusal, sent.injectId, 'observation_poll_unauthorized'],
        ]) {
          const outcome = w0.trackerObservation(wire, daemon.port, 'parked', id);
          assert.equal(outcome.hold, true);
          assert(outcome.observations[0].includes('reason=' + reason));
          assert(outcome.alerts[0].includes('reason=' + reason));
        }
      }
    });
    for (const [label, name, seed, reason] of [
      ['locked', 'tracked-injections.lock', '{}\n', 'lock_present'],
      ['malformed', 'ledger', 'not-json\n', 'observation_store_unavailable'],
    ]) {
      constructed(capture, `I2-21/${label}-seed`, { file: name, contents: seed });
      await using(suite, { prepare({ env, state }) {
        env.TELEPTY_TRACKED_INJECTIONS_PATH = path.join(state, 'ledger');
        fs.writeFileSync(path.join(state, name), seed, { mode: 0o600, flag: 'wx' });
      } }, async daemon => {
        const fault = await until(async () => {
          const reply = await daemon.request(route + missingId);
          return json(reply).reason !== 'recovering' && reply;
        }, `observation store ${label} refusal`);
        capture(`I2-21/${label}`, fault);
        assert.deepEqual(json(fault), unavailable(reason));
        if (w0) {
          const outcome = w0.trackerObservation(fault, daemon.port, 'parked', missingId);
          assert.equal(outcome.hold, true);
          assert.equal(outcome.observations.length, 1);
          assert(outcome.observations[0].includes('reason=' + reason));
          assert.equal(outcome.alerts.length, 1);
          assert(outcome.alerts[0].includes('reason=' + reason));
        }
      });
    }
    await using(suite, {}, async daemon => {
      const { readyOwner } = await import('./owner.mjs');
      const id = 'legacy-consumption';
      const label = 'I2-21/consumed';
      const prompt = 'fixture consumption prompt';
      const owner = await readyOwner(daemon, id, await register(daemon, id, { backend: 'pty' }), capture, label);
      await until(async () => json(await daemon.request('/api/ledger/status')).healthy, 'consumption ledger ready');
      owner.send({ type: 'output', data: '\x1b]133;B\x07' });
      const idle = await until(async () => {
        const reply = await daemon.request(session(id));
        return json(reply).activityObservation?.kind === 'osc_133_a_or_b_observed' && reply;
      }, 'legacy owner idle marker');
      capture(`${label}/idle`, idle);
      const inject = { prompt, from: 'orchestrator', no_enter: true };
      constructed(capture, `${label}/inject-input`, inject);
      const delivered = await daemon.request(session(id, '/inject'), { method: 'POST', body: inject });
      capture(`${label}/inject`, delivered);
      const { success, inject_id: injectId } = json(delivered);
      assert.equal(success, true);
      assert.match(injectId, /^[a-f0-9-]{36}$/);
      const bodyFrame = await owner.receive('inject');
      assert.deepEqual([bodyFrame.data, bodyFrame.part, bodyFrame.inject_id], [prompt, 'body', injectId]);
      const submit = { injected_body: prompt, inject_id: injectId, retries: 0,
        prompt_symbol_gate: false, input_settle_gate: false, verify_timeout_ms: 5000 };
      constructed(capture, `${label}/submit-input`, submit);
      const before = Date.now();
      const [submitted] = await Promise.all([
        daemon.request(session(id, '/submit'), { method: 'POST', body: submit }),
        (async () => {
          const frame = await owner.receive('inject');
          assert.deepEqual([frame.data, frame.part, frame.inject_id], ['\r', 'submit', injectId]);
          owner.send({ type: 'output', data: 'fixture turn output\n' });
        })(),
      ]);
      capture(`${label}/submit`, submitted);
      const result = json(submitted);
      assert.deepEqual([result.success, result.strategy, result.attempts, result.gated, result.verify?.reason],
        [true, 'pty_cr', 1, true, 'state_working']);
      const observed = await until(async () => {
        const reply = await daemon.request(route + injectId);
        return json(reply).consumption?.status === 'observed' && reply;
      }, 'fresh busy transition consumption');
      capture(`${label}/observation`, observed);
      const view = json(observed);
      const { transition_at, submit_confirmed_at, ...consumption } = view.consumption;
      assert.deepEqual(consumption, { status: 'observed', basis: 'fresh_busy_transition', submit_confirm_reason: 'state_working',
        transition_from: 'idle', transition_to: 'working', evaluated_at: 'consumption_classification' });
      for (const stamp of [transition_at, submit_confirmed_at]) {
        assertStampInWindow(label, Date.parse(stamp), before, Date.now(), 0, 'consumption stamp');
      }
      assert.deepEqual([view.inject_id, view.session_id, view.terminal, view.completion_fact], [injectId, id, false, null]);
      if (w0) {
        const tracker = w0.trackerObservation(observed, daemon.port, id, injectId);
        assert.equal(tracker.hold, false);
        assert.deepEqual(tracker.alerts, []);
        assert.equal(tracker.observations.length, 1);
        assert(tracker.observations[0].includes('consumption=observed'));
      }
    });
  },

  async 'CT-I2-24'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      const executable = daemon.linkPackedBin();
      for (const [verb, id] of [['allow', 'legacy-fixture'], ['allow-create-v1', 'versioned-fixture']]) {
        const { bytes, argv, pid } = await daemon.captureBridgeCommand(executable, verb, id);
        const flattened = process.platform !== 'linux';
        capture('I2-24/' + verb + '-cmdline', { bytes, transport: flattened ? 'process-table' : 'process-argv' });
        let words;
        if (windows) {
          // The controlled arguments have no embedded quotes or trailing backslashes.
          const line = text(bytes);
          assert.match(line, /^(?:"[^"]+"|[^\s"]+)(?: (?:"[^"]+"|[^\s"]+))*$/);
          words = [...line.matchAll(/"([^"]+)"|([^\s"]+)/g)].map(match => match[1] ?? match[2]);
        } else if (flattened) {
          assert([executable, ...argv].every(word => !/\s/.test(word)), 'Expected unambiguous ps words');
          words = assertBridgeCommand(bytes, [executable, ...argv]);
        } else {
          words = text(bytes).split('\0').slice(0, -1);
        }
        const [node, ...command] = words;
        assert.equal(path.basename(node), windows ? 'node.exe' : 'node');
        if (!flattened) assert.equal(bytes.at(-1), 0, 'Linux argv terminator');
        assert.deepEqual(command, [executable, ...argv]);
        if (w0) {
          const snapshot = 'PID PPID COMMAND\n' + pid + ' ' + process.pid + ' ' + words.join(' ') + '\n';
          capture('I2-24/' + verb + '-ps-input', { bytes: Buffer.from(snapshot), transport: 'process-table' }, 'constructed');
          assert.equal(w0.platformPid(snapshot, id), String(pid));
          // The bound auditor only recognizes the interpreter basenames node and nodejs.
          assert.equal(w0.bridgeProcess(words, id), !windows);
          const versioned = verb === 'allow-create-v1';
          assert.deepEqual(w0.cleanupProcess(snapshot, id), {
            view: versioned && !windows ? 'known-versioned' : 'known-no-versioned',
            signals: versioned ? [] : [['-TERM', String(pid)]],
          });
          assert.equal(w0.platformPid(snapshot, id + '-suffix'), '');
          assert(!w0.bridgeProcess(words, id + '-suffix'));
          assert.deepEqual(w0.cleanupProcess(snapshot, id + '-suffix'), { view: 'known-no-versioned', signals: [] });
        }
      }
      if (w0) {
        assert.deepEqual(w0.cleanupProcess('', 'missing', { status: 1 }), { view: 'unknown:query-failed', signals: [] });
        assert.deepEqual(w0.cleanupProcess('garbage', 'missing'), { view: 'unknown:malformed', signals: [] });
      }
    });
  },

  async 'CT-I2-25'({ suite, capture, layout }) {
    await using(suite, {}, async daemon => {
      for (const id of ['foo-claude', 'foo-claude-extra', 'foo-codex']) {
        const run = await wrap(daemon, id);
        await assertWrappedTitles(run, id, layout, () => capture(`I2-25/${id}`, running(run)));
      }
      if (layout) {
        const first = '⚡ terminal-claude telepty :: preferred-claude';
        const fallback = '⚡ fallback-claude';
        constructed(capture, 'I2-25/priority', first);
        constructed(capture, 'I2-25/fallback', fallback);
        assert.deepEqual(layout('title', first), { 'preferred-claude': 1 });
        assert.deepEqual(layout('title', fallback), { 'fallback-claude': 1 });
      }
    });
  },

  async 'CT-I2-27'({ suite, capture, observeSend }) {
    const target = 'orchestrator';
    for (const [mode, sender] of [['anonymous', null], ['inherited', target]]) {
      await using(suite, { prepare({ env }) { if (sender) env.TELEPTY_SESSION_ID = sender; } }, async daemon => {
        await wrap(daemon, target, 'allow', ['--', fixtureTool('/bin/sh'), '-c',
          'while IFS= read -r line; do printf "received:%s\\n" "$line"; done']);
        for (const [auditor, prompt] of [
          ['bridge', 'HOLD: duplicate bridge fixture'],
          ['comms', 'HOLD: peer-lane out-of-policy inject | from: fixture-sender | to: fixture-target | excerpt: fixture text'],
        ]) {
          const label = mode === 'anonymous' && auditor === 'bridge' ? 'I2-27' : `I2-27/${mode}/${auditor}`;
          const { injectId } = await notice(daemon, capture, label, ['--submit'], target, prompt,
            { submit: true, observeSend });
          const receiver = await until(async () => {
            const reply = await daemon.request(session(target, '/screen?raw=true&lines=30'));
            const lines = json(reply).screen.replace(/\x1b\[20[01]~|\r/g, '').split('\n');
            return lines.includes('received:' + prompt) && reply;
          }, `${auditor} payload read after Enter`);
          capture(`${label}/receiver`, receiver);
          const audit = await auditPage(daemon, { to: target }, [injectId]);
          capture(`${label}/audit`, audit);
          assert.deepEqual(json(audit).injects.filter(row => row.inject_id === injectId).map(row => [
            row.to, row.claimed_from, row.verified_sender_sid, row.payload_sha256,
          ]), [[target, sender, null, sha256(prompt)]]);
        }
      });
    }
  },

  async 'CT-I2-28'({ suite, capture, observeSend, w0 }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'ask-target');
      await wrap(daemon, 'orchestrator', 'allow', ['--', fixtureTool('/bin/sh'), '-c',
        'while IFS= read -r line; do printf "received:%s\\n" "$line"; done']);
      const asked = await notice(daemon, capture, 'I2-28/ask', ['--from', 'orchestrator', '--submit'],
        'ask-target', 'ask fixture', { submit: true, observeSend });
      const self = await notice(daemon, capture, 'I2-28/self', ['--submit', '--from', 'orchestrator'],
        'orchestrator', 'context restore fixture', { submit: true, observeSend });
      await notice(daemon, capture, 'I2-28/compact', ['--submit', '--from', 'orchestrator'],
        'orchestrator', '/compact', { submit: true });
      const receiver = await until(async () => {
        const reply = await daemon.request(session('orchestrator', '/screen?raw=true&lines=30'));
        const lines = json(reply).screen.replace(/\x1b\[20[01]~|\r/g, '').split('\n');
        return lines.includes('received:/compact') && reply;
      }, 'compact command read after Enter');
      capture('I2-28/compact/receiver', receiver);
      if (w0) for (const [wire, target] of [[asked.reply, 'ask-target'], [asked.refusal, 'wave-b-missing']]) {
        const replay = w0.askInject(wire, 'orchestrator', target, 'ask fixture');
        assert.deepEqual(replay, { ...replayResult(wire), stdout: text(wire.stdout).trimEnd(),
          argv: ['inject', '--from', 'orchestrator', '--submit', target, 'ask fixture'] });
      }
      if (w0) for (const [wire, target, status] of [
        [self.reply, 'orchestrator', 0], [self.refusal, 'wave-b-missing', 4],
      ]) {
        const restored = w0.contextRestore(wire, target);
        assert.equal(restored.rc, status);
        assert.match(restored.stdout, status === 0 ? /restore injected$/ : /restore inject failed$/);
        assert.deepEqual(restored.argv.slice(0, -1), ['inject', '--submit', '--from', target, target]);
      }
    });
  },

  async 'CT-I2-29'({ suite, capture, observeSend, w0 }) {
    await using(suite, {}, async daemon => {
      const receiver = "process.stdin.setRawMode(true); let input = ''; " +
        "process.stdout.write('tracker-wire-ready\\n'); process.stdin.on('data', bytes => { " +
        "input += bytes.toString(); const enter = input.indexOf('\\r'); " +
        "if (enter >= 0) process.stdout.write('tracker-wire-enter:' + JSON.stringify(input.slice(0, enter)) + '\\n'); });";
      await wrap(daemon, 'notice-target', 'allow', ['--', process.execPath, '-e', receiver]);
      const read = async marker => until(async () => {
        const screen = await daemon.request(session('notice-target', '/screen?raw=true&lines=30'));
        return json(screen).screen.includes(marker) && screen;
      }, 'tracker receiver output for ' + marker);
      await read('tracker-wire-ready');
      const sent = await notice(daemon, capture, 'I2-29', ['--from', 'orchestrator'], 'notice-target', 'tracker fixture', { observeSend });
      const screen = await read('tracker-wire-enter:');
      capture('I2-29/receiver', screen);
      const marker = /tracker-wire-enter:("[^\r\n]+")/.exec(json(screen).screen);
      assert(marker, 'The fixture receiver did not report what preceded Enter');
      assert.equal(JSON.parse(marker[1]).replace(/\x1b\[20[01]~/g, ''), 'tracker fixture');
      if (w0) for (const [wire, target] of [[sent.reply, 'notice-target'], [sent.refusal, 'wave-b-missing']]) {
        const { calls, decision } = w0.noticeCaller('tracker', wire, target, { prompt: 'tracker fixture' });
        assert.deepEqual(calls, [['inject', '--from', 'orchestrator', target, 'tracker fixture']]);
        assert.equal(decision, undefined); // The forwarding function does not propagate the CLI status.
      }
    });
  },

  async 'CT-I2-33'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      const owner = await wrap(daemon, 'live-owner');
      await register(daemon, 'null-owner');
      const reply = await daemon.cli(['list', '--json']);
      capture('I2-33/listing', reply);
      assert(Number.isSafeInteger(owner.child.pid) && owner.child.pid > 1, 'Expected a live fixture bridge PID');
      const rows = JSON.parse(cliOutput(reply));
      assert.deepEqual(rows.map(({ id, ownerPid, owner_alive }) => [id, ownerPid, owner_alive]).sort(),
        [['live-owner', owner.child.pid, true], ['null-owner', null, null]]);
      if (w0) {
        const row = rows.find(entry => entry.id === 'live-owner');
        const nullOwner = rows.find(entry => entry.id === 'null-owner');
        const supervisor = row.ownerPid + 100000;
        const child = supervisor + 1;
        const snapshot = 'PID PPID COMMAND\n' + row.ownerPid + ' 1 bridge\n' +
          supervisor + ' ' + row.ownerPid + ' supervisor\n' + child + ' ' + supervisor + ' child\n';
        const veto = (listing, view = snapshot) =>
          w0.cleanupProcess(view, row.id, { rows: listing, supervisor, child });
        capture('I2-33/process-input', { bytes: Buffer.from(snapshot), transport: 'process-table' }, 'constructed');
        assert.equal(veto([row]), '');
        assert.equal(veto([row, row]), 'listing-duplicate');
        assert.equal(veto([nullOwner]), 'owner-missing');
        assert.equal(veto([{}]), 'owner-missing');
        assert.equal(veto([{ ownerPid: String(row.ownerPid) }]), 'owner-malformed');
        assert.equal(veto([row], snapshot.replace(child + ' ' + supervisor, child + ' 1')), 'owner-mismatch');
      }
    });
  },

  async 'CT-I2-37'({ suite, capture, w0 }) {
    await using(suite, { prepare: ({ env }) => { env.TELEPTY_SESSION_ID = 'orchestrator'; } }, async daemon => {
      const top = await daemon.cli(['--help']);
      capture('I2-37/help', top);
      const help = cliOutput(top);
      assert(help.includes('  telepty reply '), 'Help lost the reply feature marker');
      assert(help.includes('\x1b[1mHandoff:\x1b[0m\n'
        + '  telepty handoff list [--status=S]              List handoffs\n'
        + '  telepty handoff drop [options]                 Create handoff from synthesis\n'
        + '  telepty handoff claim <id> [--agent=S]         Claim a pending handoff\n'
        + '  telepty handoff status <id> [status]           Get/update handoff status\n'), 'Handoff help block');
      assert(help.includes('  telepty deliberate --topic "..." [--sessions s1,s2]  Start multi-session discussion\n'),
        'Help lost the deliberate topic and participants form');
      const injectHelp = await daemon.cli(['inject', '--help']);
      capture('I2-37/inject-help', injectHelp);
      assert.equal(cliOutput(injectHelp), [
        'Usage: telepty inject [--ref [file]] [--from <id>] [--reply-to <id>] [--submit] [--submit-force] [--submit-retry N] <session_id> "<prompt text>"',
        '',
        'Inject prompt text into a session. Use `--` before the prompt to send a payload',
        'that starts with a hyphen: telepty inject my-session -- --help',
        '',
      ].join('\n'));
      const deliberateHelp = await daemon.cli(['deliberate', '--help']);
      capture('I2-37/deliberate-help', deliberateHelp);
      assert.equal(cliOutput(deliberateHelp), help);
      const inject = await daemon.cli(['inject']);
      capture('I2-37/inject-usage', inject);
      assert.equal(cliOutput(inject, 1,
        '❌ Usage: telepty inject [--ref [file]] [--from <id>] [--reply-to <id>] <session_id> "<prompt text>"\n'), '');
      const bridge = await wrap(daemon, 'orchestrator');
      capture('I2-37/allow', running(bridge));
      const rows = json(await daemon.request(sessions));
      assert.deepEqual(rows.map(({ id, type }) => [id, type]), [['orchestrator', 'wrapped']]);
      await wrap(daemon, 'thread-target');

      const topic = 'compat topic with spaces';
      const threadArgs = ['deliberate', '--topic', topic, '--sessions', 'thread-target'];
      constructed(capture, 'I2-37/thread-argv', threadArgs);
      const opened = await daemon.cli(threadArgs);
      capture('I2-37/thread-open', opened);
      const threads = await daemon.request('/api/threads');
      capture('I2-37/threads', threads);
      const [thread] = json(threads);
      assert.match(thread.id, new RegExp(`^${uuid}$`));
      assert.deepEqual(json(threads).map(row => [row.topic, row.status, row.orchestrator_session_id, row.participant_count]),
        [[topic, 'active', 'orchestrator', 1]]);
      const detail = await daemon.request(`/api/threads/${thread.id}`);
      capture('I2-37/thread-detail', detail);
      assert.deepEqual(json(detail).participant_session_ids, ['thread-target']);
      assert.equal(cliOutput(opened), [
        '', `Starting deliberation thread ${thread.id.slice(0, 8)}...`, `Topic: ${topic}`, 'Participants: 1', '',
        '  ✅ Injected to thread-target', '', 'Deliberation started: 1 injected, 0 failed',
        `Thread ID: ${thread.id}`, `Monitor: telepty deliberate status ${thread.id}`,
        `End: telepty deliberate end ${thread.id}`, '',
      ].join('\n'));

      const first = await mailbox(daemon, 'first-recipient');
      const second = await mailbox(daemon, 'second-recipient');
      const payload = 'multicast fixture';
      const multicastArgs = ['multicast', 'first-recipient,second-recipient', payload];
      constructed(capture, 'I2-37/multicast-argv', multicastArgs);
      const multicast = await daemon.cli(multicastArgs);
      capture('I2-37/multicast', multicast);
      assert.equal(cliOutput(multicast), '✅ Context multicasted successfully to 2 session(s).\n');
      if (w0) {
        const listing = await daemon.cli(['list']);
        const deniedApi = await daemon.request(sessions, { auth: false });
        capture('I2-37/devkit-list', listing);
        capture('I2-37/devkit-api-refusal', deniedApi);
        assert.equal(deniedApi.status, 401);
        const decisions = w0.devkit({
          '--help': top, 'deliberate --help': deliberateHelp, inject,
        }, listing, deniedApi, {
          deliberate: { participants: 'thread-target', topic, result: opened },
          multicast: { participants: multicastArgs[1], topic, result: multicast },
        }, daemon.port, true);
        assert.deepEqual(decisions.features, {
          current_session_id: 'orchestrator', has_sessions_api: false, has_deliberate: true,
          has_reply: true, has_handoff: true, supports_routing_flags: true,
        });
        const [launch, fallback] = decisions.launches;
        assert.deepEqual(launch.slice(0, -1), ['telepty', ...threadArgs, '--context']);
        assert.equal(path.dirname(launch.at(-1)), suite.root);
        assert.deepEqual(fallback.slice(0, -1), ['telepty', ...multicastArgs.slice(0, -1)]);
        assert(fallback.at(-1).includes(topic));
        assert.deepEqual(decisions.results, { deliberate: replayResult(opened), multicast: replayResult(multicast) });
      }
      const missing = await daemon.cli(['multicast', 'first-recipient,missing-recipient', 'must not be queued'],
        { observeIdentityFailure: true });
      capture('I2-37/multicast-missing', missing);
      assert.equal(cliOutput(missing, 0, "❌ Session 'missing-recipient' was not found on any discovered host.\n"), '');
      for (const [id, registration] of [['first-recipient', first], ['second-recipient', second]]) {
        const response = await daemon.request(session(id, '/mailbox'), {
          auth: false, headers: { 'x-telepty-session-token': registration.session_token },
        });
        capture(`I2-37/${id}-mailbox`, response);
        assert.deepEqual(json(response).pending.map(row => row.payload), [payload]);
      }

      const seed = { prompt: 'reply seed', from: 'first-recipient', reply_to: 'first-recipient', no_enter: true };
      constructed(capture, 'I2-37/reply-seed-input', seed);
      const seeded = await daemon.request(session('orchestrator', '/inject'), { method: 'POST', body: seed });
      capture('I2-37/reply-seed', seeded);
      assert.equal(json(seeded).success, true);
      const reply = await daemon.cli(['reply', 'reply fixture']);
      capture('I2-37/reply', reply);
      assert.equal(cliOutput(reply), "✅ Reply sent to claimed return locator '\x1b[36mfirst-recipient\x1b[0m' (unverified).\n");
      const inbox = await daemon.request(session('first-recipient', '/mailbox'), {
        auth: false, headers: { 'x-telepty-session-token': first.session_token },
      });
      capture('I2-37/reply-mailbox', inbox);
      assert.deepEqual(json(inbox).pending.map(row => row.payload), [payload, 'reply fixture']);

    });
    let spawned;
    await cases['CT-I2-9']({ suite, capture: (label, reply) => {
      capture('I2-37/' + label, reply);
      spawned = reply;
    } });
    if (w0) {
      assert.deepEqual(w0.openSessionFallback(spawned, 'fixture', suite.root, false), {
        sid: 'fixture', argv: ['spawn', '--id', 'fixture', '--', 'bash', '-c', "cd '" + suite.root + "' && exec /bin/cat"],
      });
      assert.deepEqual(w0.openSessionFallback(spawned, 'fixture', suite.root, true), {
        sid: 'fixture', argv: ['fixture', suite.root, "telepty allow --id 'fixture' --auto-restart /bin/cat"],
      });
    }
  },

  async 'CT-I2-38'({ suite, capture, w0 }) {
    await using(suite, { offline: true }, async daemon => {
      const reply = await daemon.cli(['--version']);
      capture('I2-38/version', reply);
      assert.equal(cliOutput(reply), '0.11.4\n');
      if (w0) {
        const thresholds = ['0.11.1', '0.12.0'];
        constructed(capture, 'I2-38/version-thresholds', thresholds);
        assert.deepEqual(w0.hookVersion(reply, thresholds[0]), ['0.11.4', 'supported']);
        assert.deepEqual(w0.hookVersion(reply, thresholds[1]), ['0.11.4', 'old']);
      }
    });
  },

  async 'CT-I2-39'({ suite, capture, w0 }) {
    await using(suite, {}, async daemon => {
      await daemon.withBus('query', async frames => {
        const input = { type: 'compat_event', message: 'deliberation fixture' };
        constructed(capture, 'I2-39/publish-input', input);
        const deniedInput = { ...input, message: 'unauthenticated fixture' };
        constructed(capture, 'I2-39/unauthenticated-input', deniedInput);
        const rejected = await daemon.request('/api/bus/publish', { auth: false, method: 'POST', body: deniedInput });
        capture('I2-39/unauthenticated-publish', rejected);
        assert.deepEqual(json(rejected, 401), denied);
        const reply = await daemon.request('/api/bus/publish', { method: 'POST', body: input });
        capture('I2-39/publish', reply);
        assert.deepEqual(json(reply), { success: true, delivered: 1 });
        const frame = await until(() => frames.find(entry => text(entry.bytes) === JSON.stringify(input)),
          'published event through query-only subscription');
        capture('I2-39/frame', { frame: frame.bytes });
        assert.equal(frame.binary, false, 'Publication must be a WebSocket text frame');
        assert.equal(frames.filter(entry => text(entry.bytes) === JSON.stringify(input)).length, 1);
        assert.equal(frames.some(entry => text(entry.bytes) === JSON.stringify(deniedInput)), false,
          'Unauthenticated publication reached the subscriber');
        if (w0) {
          assert.deepEqual(await w0.deliberation(frame.bytes, input, reply, daemon, true),
            { event: input, outcome: { ok: true, delivered: 1 } });
          assert.deepEqual(await w0.deliberation(frame.bytes, deniedInput, rejected, daemon, false),
            { event: input, outcome: { ok: false, status: 401, error: denied.error } });
          constructed(capture, 'I2-39/configured-consumer-address', { host: 'configured.invalid', port: 3850 });
          assert.deepEqual(await w0.deliberation(frame.bytes, input, reply, daemon, true, 'configured.invalid', 3850),
            { event: input, outcome: { ok: true, delivered: 1 } });
        }
      });
    });
  },

  async 'CT-I2-40'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const inbox = await mailbox(daemon, 'telesession-inbox');
      const target = await mailbox(daemon, 'orchestrator');
      const inboxHeaders = { 'x-telepty-session-token': inbox.session_token };
      const targetHeaders = { 'x-telepty-session-token': target.session_token };
      const input = {
        prompt: 'addressed mailbox fixture',
        from: 'telesession-inbox', reply_to: 'telesession-inbox', exact_target: true,
      };
      constructed(capture, 'I2-40/addressed-input', input);
      const response = await daemon.request(session('orchestrator', '/inject'), {
        method: 'POST', headers: inboxHeaders, body: input,
      });
      capture('I2-40/addressed', response);
      const sent = json(response);
      assert.match(sent.inject_id, new RegExp(`^${uuid}$`));
      assert.deepEqual([sent.success, sent.session_id, sent.exact_target, sent.queued, sent.delivered, sent.poll_only],
        [true, 'orchestrator', true, true, false, true]);

      const queued = await daemon.request(session('orchestrator', '/mailbox'), { auth: false, headers: targetHeaders });
      capture('I2-40/target-mailbox', queued);
      assert.deepEqual(json(queued).pending.map(row => [row.msg_id, row.payload]), [[sent.msg_id, input.prompt]]);
      const inbound = { prompt: 'telesession reply fixture', from: 'orchestrator', exact_target: true };
      constructed(capture, 'I2-40/inbound-input', inbound);
      const reply = await daemon.request(session('telesession-inbox', '/inject'), {
        method: 'POST', headers: targetHeaders, body: inbound,
      });
      capture('I2-40/inbound', reply);
      const delivered = json(reply);
      assert.match(delivered.inject_id, new RegExp(`^${uuid}$`));
      assert.deepEqual([delivered.success, delivered.session_id, delivered.queued], [true, 'telesession-inbox', true]);
      const received = await daemon.request(session('telesession-inbox', '/mailbox'), {
        auth: false, headers: inboxHeaders,
      });
      capture('I2-40/inbox-mailbox', received);
      assert.deepEqual(json(received).pending.map(row => [row.msg_id, row.payload]), [[delivered.msg_id, inbound.prompt]]);
      const audit = await auditPage(daemon, { to: 'telesession-inbox', since, limit: '200' }, [delivered.inject_id]);
      capture('I2-40/audit', audit);
      const page = json(audit);
      assert.equal(page.next_cursor, null);
      assert.deepEqual(page.injects.map(row => [row.inject_id, row.to, row.verified_sender_sid, row.payload_sha256]),
        [[delivered.inject_id, 'telesession-inbox', 'orchestrator', sha256(inbound.prompt)]]);

      const route = session('telesession-inbox', '?owned=true');
      const refused = await daemon.request(route, { method: 'DELETE', headers: targetHeaders });
      capture('I2-40/wrong-owner', refused);
      assert.deepEqual(json(refused, 403), {
        success: false, code: 'OWNED_DELETE_FORBIDDEN', error: 'Owned delete requires the current session credential.',
        requested: 'telesession-inbox',
      });
      const owned = await daemon.request(route, { method: 'DELETE', headers: inboxHeaders });
      capture('I2-40/owned-delete', owned);
      assert.deepEqual(json(owned), { success: true, status: 'closing' });
      const remaining = await daemon.request(sessions);
      capture('I2-40/remaining-sessions', remaining);
      assert.deepEqual(json(remaining).map(row => row.id), ['orchestrator']);
    });
  },

  async 'CT-I2-41'({ suite, capture, observeSend, w0 }) {
    await using(suite, {}, async daemon => {
      await wrap(daemon, 'orchestrator');
      const id = 'orchestrator';
      constructed(capture, 'I2-41/attach-argv', ['attach', id]);
      const attached = await daemon.cliStart(['attach', id]);
      const banner = title(id) + `\x1b[32mEntered room '${id}'.\x1b[0m\n\n`;
      await until(() => {
        assert.equal(attached.child.exitCode, null, `Attach exited early: ${text(attached.stderr)}`);
        assert.equal(attached.child.signalCode, null, `Attach was signalled: ${text(attached.stderr)}`);
        return text(attached.stdout).includes(banner);
      }, 'attach banner for selected session');
      capture('I2-41/attach', running(attached));
      const payload = 'aterm fallback fixture';
      const sent = await notice(daemon, capture, 'I2-41/inject', ['--from', 'aterm-sender'], id, payload, { observeSend });
      if (w0) for (const [wire, target] of [[sent.reply, id], [sent.refusal, 'wave-b-missing']]) {
        const { argv, result } = w0.atermFallback(wire, 'aterm-sender', target, payload);
        assert.deepEqual(argv, ['telepty', 'inject', '--from', 'aterm-sender', target, payload]);
        assert.equal(result.rc, wire.rc);
      }
      const status = await daemon.cli(['status', id]);
      capture('I2-41/status', status);
      const statusText = cliOutput(status);
      assert(statusText.startsWith(`\n  Session: \x1b[36m${id}\x1b[0m\n  Activity observation: `), 'Status session header');
      assert(statusText.includes('\n  Completion fact: none observed\n'), 'Status completion line');
      const missing = await daemon.cli(['status', 'missing-aterm-session']);
      capture('I2-41/status-missing', missing);
      assert.equal(cliOutput(missing, 1, "❌ Session 'missing-aterm-session' was not found on any discovered host.\n"), '');
      await daemon.withBus('header', async frames => {
        const event = { type: 'compat_event', source: 'aterm-fixture' };
        constructed(capture, 'I2-41/publish-input', event);
        const reply = await daemon.request('/api/bus/publish', { method: 'POST', body: event });
        capture('I2-41/publish', reply);
        assert.deepEqual(json(reply), { success: true, delivered: 1 });
        const frame = await until(() => frames.find(entry => text(entry.bytes) === JSON.stringify(event)),
          'aterm-style header subscriber to receive publication');
        capture('I2-41/frame', { frame: frame.bytes });
        assert.equal(frame.binary, false, 'Publication must be a WebSocket text frame');
      });
    });
  },

  async 'CT-I2-43'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const id = 'registry-fixture';
      await register(daemon, id);
      const oldRequest = await daemon.request(sessions, { auth: false });
      capture('I2-43/registry-no-credential', oldRequest);
      assert.deepEqual(json(oldRequest, 401), denied);
      const answered = await daemon.request(sessions);
      capture('I2-43/authenticated-control', answered);
      assert.deepEqual(json(answered).map(({ id, type, command, cwd }) => [id, type, command, cwd]),
        [[id, 'wrapped', 'fixture', daemon.cwd]]);
      const idle = await daemon.request(`${sessions}?idle_gt=1000000`);
      capture('I2-43/idle-filter-control', idle);
      assert.deepEqual(json(idle), []);
    });
  },

  async 'CT-I2-44'({ suite, capture, observeSend }) {
    await using(suite, {}, async daemon => {
      await mailbox(daemon, 'orchestrator');
      const prompt = 'delivery audit fixture';
      const { injectId } = await notice(daemon, capture, 'I2-44', ['--from', 'build-worker'], 'orchestrator', prompt,
        { observeSend });
      const audit = await auditPage(daemon, { to: 'orchestrator', from: 'build-worker' }, [injectId]);
      capture('I2-44/audit', audit);
      assert.deepEqual(json(audit).injects.map(row => [
        row.inject_id, row.to, row.claimed_from, row.verified_sender_sid, row.delivery_result, row.payload_sha256,
      ]), [[injectId, 'orchestrator', 'build-worker', null, 'queued', sha256(prompt)]]);
    });
  },

  async 'CT-I2-45'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const empty = await daemon.cli(['list']);
      capture('I2-45/empty', empty);
      assert.equal(cliOutput(empty), 'No active sessions found.\n');
      await register(daemon, 'starter-fixture');
      const listed = await daemon.cli(['list']);
      capture('I2-45/populated', listed);
      assert(cliOutput(listed).startsWith('\x1b[1mActive Sessions:\x1b[0m\n  - ID: \x1b[36mstarter-fixture\x1b[0m\n'),
        'Expected the registered fixture in the human list');
    });
  },

  async 'CT-I2-46'({ suite, capture }) {
    await using(suite, { offline: true }, async daemon => {
      const name = '@dmsdc-ai/aigentry-telepty';
      const spec = `${name}/package.json`;
      const executable = daemon.linkPackedBin();
      for (const [label, hasPackage, hasBin] of [
        ['package-and-bin', true, true], ['package-only', true, false], ['bin-only', false, true],
      ]) {
        const prefix = path.join(daemon.home, label);
        fs.mkdirSync(prefix, { mode: 0o700 });
        const resolver = createRequire(path.join(prefix, 'status-probe.cjs'));
        if (hasPackage) {
          const scope = path.join(prefix, 'node_modules', '@dmsdc-ai');
          fs.mkdirSync(scope, { recursive: true, mode: 0o700 });
          fs.symlinkSync(path.dirname(suite.cli), path.join(scope, 'aigentry-telepty'), windows ? 'junction' : 'dir');
          const manifest = resolver.resolve(spec);
          assert.equal(manifest, path.join(path.dirname(suite.cli), 'package.json'));
          const bytes = fs.readFileSync(manifest);
          if (hasBin) capture('I2-46/packed-manifest', { bytes, transport: 'json' });
          const pkg = JSON.parse(text(bytes));
          assert.deepEqual([pkg.name, pkg.version, pkg.bin.telepty], [name, '0.11.4', 'cli.js']);
        } else {
          assert.throws(() => resolver.resolve(spec), { code: 'MODULE_NOT_FOUND' });
        }
        const { error, signal, status, stdout, stderr } = spawnSync(fixtureTool('/bin/sh'), [
          '-c', 'if command -v telepty; then exit 0; else exit 1; fi',
        ], {
          cwd: prefix, env: { ...fixtureSystemEnvironment, HOME: daemon.home,
            PATH: hasBin ? path.dirname(executable) : prefix }, timeout: caseCommandTimeout(3000), killSignal: 'SIGKILL',
        });
        if (error) throw error;
        const result = { rc: status, signal, stdout, stderr };
        capture(`I2-46/${label}-path-probe`, result);
        const bin = windows ? executable.replace(/^([A-Za-z]):/, (_, drive) => '/' + drive.toLowerCase())
          .replaceAll('\\', '/') : executable;
        assert.equal(cliOutput(result, hasBin ? 0 : 1), hasBin ? `${bin}\n` : '');
      }
      const version = await daemon.cli(['--version']);
      capture('I2-46/version', version);
      assert.equal(cliOutput(version), '0.11.4\n');
    });
  },
};
