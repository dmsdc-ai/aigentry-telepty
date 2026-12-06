import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { register, until, using } from './isolation.mjs';

export async function scriptedOwner(daemon, id, registration, capture, label, { carrier = 'header' } = {}) {
  assert.match(id, /^[a-z0-9-]+$/);
  const route = `/api/sessions/${id}?owner=1`;
  const { socket, frames, wire } = await daemon.websocket(route, {
    'x-telepty-session-token': registration.session_token,
  }, carrier);
  let closure;
  socket.once('close', (code, reason) => { closure = { code, reason: String(reason) }; });
  let next = 0;
  async function receive(type) {
    const index = await until(() => {
      const found = frames.findIndex((frame, index) => index >= next && frame?.type === type);
      return found < 0 ? null : found + 1;
    }, `${label}: owner frame ${type}`);
    next = index;
    if (type === 'owner_token') {
      const claim = frames[index - 1];
      daemon.registerSecret(claim.token);
      daemon.registerSecret(claim.interaction_binding.owner_generation);
    }
    capture(`${label}/owner-in-${index}`, { frame: wire[index - 1] });
    return frames[index - 1];
  }
  const claim = await receive('owner_token');
  const binding = claim.interaction_binding;
  daemon.registerSecret(registration.session_epoch);
  assert.equal(binding.sid, id);
  assert.equal(binding.session_epoch, registration.session_epoch);
  assert.equal(binding.credential_generation, 1);
  assert.equal(binding.geometry_generation, 0);
  let sent = 0;
  return {
    binding, token: claim.token, frames, receive,
    closed: () => until(() => closure, `${label}: owner socket close`),
    send(frame) {
      assert.equal(socket.readyState, 1);
      const stdout = JSON.stringify(frame);
      capture(`${label}/owner-out-${++sent}`, { stdout, stderr: '', rc: null }, 'constructed');
      socket.send(stdout);
    },
  };
}

export async function readyOwner(daemon, id, registration, capture, label) {
  const owner = await scriptedOwner(daemon, id, registration, capture, label);
  owner.send({ type: 'ready' });
  await until(async () => {
    const response = await daemon.request(`/api/sessions/${id}`);
    if (response.status !== 200) return false;
    const view = response.json();
    return view.ready && view.transport.bootstrap.ready && !view.transport.bootstrap.draining;
  }, `${label}: owner ready`);
  return owner;
}

export async function writtenInteraction(owner, capture, label, observe, act, lookup) {
  const stream = { stream_id: randomUUID(), cols: 140, rows: 24 };
  owner.send({ type: 'interaction_provider', profile: 'claude-2.1.220-captured-color-v1',
    owner_generation: owner.binding.owner_generation, ...stream });
  const rule = '─'.repeat(120);
  owner.send({ type: 'output', stream_id: stream.stream_id, stream_offset: 0,
    data: ['thought for 1s)', 'n65', '90', rule, '☐ Color choice', 'Which color do you prefer?',
      '❯ 1. Red', 'A warm, boldcolor', '2. Blue', 'A cool, calm color', '3.Typesomething.', rule,
      '4.Chataboutthis', 'Entertoselect·↑/↓tonavigate·Esctocancel'].join('\r\n') });
  const frame = await until(async () => {
    const candidate = await observe();
    return candidate.available && candidate;
  }, `${label}: measured VT frame`);
  assert.deepEqual({ available: frame.available, current_frame: frame.current_frame, provenance: frame.provenance,
    provider: frame.provider, mode: frame.mode, routine: frame.routine, operations: frame.supported_operations,
    options: frame.option_ids, native: frame.native_behavior_verified }, {
    available: true, current_frame: true, provenance: 'measured-provider', provider: 'claude-2.1.220-captured-color-v1',
    mode: 'single_select', routine: true, operations: ['select'], options: ['red', 'blue'], native: false,
  });
  const expected = Object.fromEntries(['sid', 'session_epoch', 'credential_generation', 'owner_generation',
    'input_generation', 'geometry_generation', 'prompt_revision', 'frame_digest', 'surface_id', 'cols', 'rows',
    'question_id'].map(field => [field, frame[field]]));
  const request = { schema_version: 1, action_id: 'compat-select-red', interaction_request_id: 'compat-color-request',
    identity: { kind: 'manual', sid: owner.binding.sid }, expected, operation: 'select', value: 'red',
    authority: { provenance: 'controller-policy', reference: 'fixture' }, expires_at: Date.now() + 30000 };
  capture(`${label}/action-request`, { stdout: JSON.stringify(request), stderr: '', rc: null }, 'constructed');
  const reply = async () => {
    const dispatch = await owner.receive('interaction');
    assert.deepEqual(dispatch.request, request);
    assert.match(dispatch.request_digest, /^[a-f0-9]{64}$/);
    assert.equal(dispatch.owner_generation, owner.binding.owner_generation);
    const receipt = { action_id: request.action_id, request_digest: dispatch.request_digest,
      stage: 'written', reason: null, bytes_written: 1 };
    owner.send({ type: 'interaction_receipt', action_id: request.action_id, request_digest: dispatch.request_digest, receipt });
    return dispatch.request_digest;
  };
  const [receipt, digest] = await Promise.all([act(request), reply()]);
  assert(Number.isSafeInteger(receipt.updated_at));
  assert.deepEqual(receipt, { schema_version: 1, action_id: request.action_id, request_digest: digest,
    interaction_request_id: request.interaction_request_id, sid: request.identity.sid, stage: 'written',
    reason: null, terminal: false, bytes_written: 1, receipt_seq: 3, pending_inject_id: null, updated_at: receipt.updated_at });
  assert.deepEqual(await lookup(request.action_id), receipt);
}

export async function exerciseStrandClear(suite, capture, label, clear) {
  const id = 'stranded-owner';
  const store = home => path.join(home, '.config', 'aigentry-telepty', 'sessions.json');
  const strand = { inject_id: 'b5ca93c6-57b8-4e81-905d-6f370a5759b9', reason: 'submit_refused_after_body',
    at: '2026-01-01T00:00:00.000Z' };
  let registration;
  let seeded;
  await using(suite, {}, async daemon => {
    registration = await register(daemon, id);
    const { sessionEpoch, credentialVerifier, credentialGeneration } = JSON.parse(fs.readFileSync(store(daemon.home), 'utf8'))[id];
    assert.equal(sessionEpoch, registration.session_epoch);
    assert.equal(typeof credentialVerifier, 'string');
    daemon.registerSecret(credentialVerifier);
    daemon.registerSecret(sessionEpoch);
    seeded = { type: 'wrapped', command: 'fixture', sessionEpoch, credentialVerifier, credentialGeneration,
      strandedComposer: { ...strand, epoch: sessionEpoch } };
  });
  await using(suite, { prepare({ home }) {
    const file = store(home);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ [id]: seeded }), { mode: 0o600 });
    capture(`${label}/restore-input`, { stdout: JSON.stringify({ [id]: seeded }), stderr: '', rc: null }, 'constructed');
  } }, async daemon => {
    const owner = await scriptedOwner(daemon, id, registration, capture, label);
    const request = { schema: 'telepty.clear-strand/v1', from: 'orchestrator', expected_epoch: registration.session_epoch,
      expected_owner_generation: owner.binding.owner_generation, stranded_inject_id: strand.inject_id,
      basis: 'composer_emptied_by_operator' };
    const refusal = { schema: 'telepty.clear-strand-result/v1', stage: 'refused', reason: null, session_id: id,
      session_epoch: request.expected_epoch, owner_generation: request.expected_owner_generation, cleared_inject_id: null,
      cleared_strand_reason: null, cleared_strand_at: null, basis: request.basis, child_evidence: 'unobservable',
      bridge_strand: 'not_observable_by_daemon', persisted: false, persist_reason: 'not_attempted', pending_bootstrap_ops: 0,
      body_custody: 0 };
    for (const [reason, field, value] of [
      ['epoch_mismatch', 'expected_epoch', 'different-epoch'],
      ['owner_generation_mismatch', 'expected_owner_generation', 'different-owner'],
      ['stranded_inject_id_mismatch', 'stranded_inject_id', null],
    ]) {
      const input = { ...request, [field]: value };
      capture(`${label}/request-${reason}`, { stdout: JSON.stringify(input), stderr: '', rc: null }, 'constructed');
      assert.deepEqual(await clear(daemon, id, reason, input, 409), { ...refusal, reason });
    }
    capture(`${label}/request-clear`, { stdout: JSON.stringify(request), stderr: '', rc: null }, 'constructed');
    assert.deepEqual(await clear(daemon, id, 'cleared', request, 200), { ...refusal, stage: 'cleared',
      cleared_inject_id: strand.inject_id, cleared_strand_reason: strand.reason, cleared_strand_at: strand.at,
      persisted: true, persist_reason: null });
    assert.deepEqual(await clear(daemon, id, 'repeat', request, 409), { ...refusal, reason: 'not_stranded' });
    assert.equal(JSON.parse(fs.readFileSync(store(daemon.home), 'utf8'))[id].strandedComposer, undefined);
    assert.equal(owner.frames.some(frame => frame.type === 'inject'), false);
  });
}
