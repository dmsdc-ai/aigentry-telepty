import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { assertWindowsBootRefusal, register, sha256, until, using, usingCliPty, usingWindowsPromptRecovery, version, wrap } from './isolation.mjs';
import { assertPrivateFixtureFile, assertTagFileMode, fixtureTool, windows } from './platform.mjs';

const sessions = '/api/sessions';
const unauthorized = { error: 'Unauthorized: Invalid or missing token.', code: 'PERMISSION_DENIED' };
const originDenied = { error: 'Forbidden: browser origin not allowed.', code: 'ORIGIN_NOT_ALLOWED' };
const jsonLine = value => JSON.stringify(value) + '\n';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const dataRoot = home => path.join(home, '.config', 'aigentry-telepty');
const post = (daemon, route, body) => daemon.request(route, { method: 'POST', body });
const poll = (daemon, id) => register(daemon, id, { delivery_type: 'mailbox', lease_seconds: 300 });

function record(capture, label, value, kind = 'captured') {
  capture('w3h/' + label, { bytes: Buffer.from(jsonLine(value)), transport: 'data' }, kind);
}

function reply(capture, label, result, status = 200) {
  capture('w3h/' + label, result);
  assert.equal(result.status, status, label);
  return result.json();
}

async function cli(daemon, capture, label, args, rc = 0, stderr = '') {
  const result = await daemon.cli(args);
  capture('w3h/' + label, result);
  assert.equal(result.rc, rc, label);
  assert.equal(result.signal, null, label);
  assert.equal(String(result.stderr), stderr, label);
  return String(result.stdout);
}

async function originProbe(daemon, origin) {
  await daemon.verify();
  return new Promise((resolve, reject) => {
    const request = http.get({
      hostname: '127.0.0.1', port: daemon.port, path: sessions, agent: false,
      headers: { Origin: origin, 'x-telepty-token': daemon.token },
      signal: AbortSignal.timeout(5000),
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: response.statusCode, bytes, json: () => JSON.parse(String(bytes)) });
      });
    });
    request.on('error', reject);
  });
}

async function ledgerReady(daemon) {
  await until(async () => {
    const result = await daemon.request('/api/ledger/status');
    assert.equal(result.status, 200);
    const row = result.json();
    return row.healthy === true && row.unavailable_reason === null && row.client.store === 'available';
  }, 'ledger ready');
}

export const casesW3H = {
  async 'CT-W3H-001'({ suite, capture }) {
    await using(suite, { cliFileToken: true }, async daemon => {
      const file = path.join(daemon.state, 'config.json');
      assert.deepEqual(readJson(file), { authToken: daemon.token });
      assertPrivateFixtureFile(file);
      assert.equal(await cli(daemon, capture, 'auth/file-token', ['list', '--json']), '[]\n');
      const other = daemon.registerSecret(randomBytes(32).toString('hex'));
      const seed = { authToken: other, fixtureSetting: 'preserve' };
      fs.writeFileSync(file, jsonLine(seed));
      record(capture, 'auth/replaced-file', seed, 'constructed');
      const result = await daemon.request(sessions, { auth: false, headers: { 'x-telepty-token': other } });
      assert.deepEqual(reply(capture, 'auth/replaced-refused', result, 401), unauthorized);
      assert.deepEqual(reply(capture, 'auth/boot-token', await daemon.request(sessions)), []);
      assert.equal(fs.readFileSync(file, 'utf8'), jsonLine(seed));
    });
    for (const [label, bad] of [['mint', false], ['corrupt', true]]) {
      await using(suite, { cliFileToken: true, prepare({ state }) {
        const file = path.join(state, 'config.json');
        if (bad) fs.writeFileSync(file, '{');
        else fs.unlinkSync(file);
      } }, async daemon => {
        const file = path.join(daemon.state, 'config.json');
        if (!bad) assert.equal(fs.existsSync(file), false);
        const result = await daemon.cli(['mailbox', 'w3-auth', '--json']);
        if (bad) assert.equal(fs.readFileSync(file, 'utf8'), '{');
        else {
          const minted = readJson(file);
          daemon.registerSecret(minted.authToken);
          assert.deepEqual(Object.keys(minted), ['authToken', 'createdAt']);
          assert.match(minted.authToken, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
          assert.match(minted.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
          assertTagFileMode(file);
        }
        capture('w3h/auth/' + label, result);
        assert.deepEqual([result.rc, result.signal, String(result.stdout), String(result.stderr)], [
          1, null, '', bad ? 'Mailbox request failed.\n' : 'Mailbox request failed (401): PERMISSION_DENIED\n',
        ]);
        assert.deepEqual(fs.readdirSync(daemon.state).filter(name => /^\.config\.json\..*\.tmp$/.test(name)), []);
        assert.deepEqual(reply(capture, 'auth/' + label + '-daemon', await daemon.request(sessions)), []);
      });
    }
  },

  async 'CT-W3H-002'({ suite, capture }) {
    const yaml = 'idle_ttl_default: "2m" # first YAML\n';
    const yml = "idle_ttl_default: '3m'\n";
    for (const [label, files, ttl] of [
      ['json', { 'config.json': '{"idle_ttl_default":"1m"}', 'config.yaml': yaml, 'config.yml': yml }, 60000],
      ['yaml', { 'config.yaml': yaml, 'config.yml': yml }, 120000],
      ['yml', { 'config.yml': yml }, 180000],
      ['absent', {}, null],
      ['invalid', { 'config.yaml': 'not a YAML mapping\n', 'config.yml': yml }, null],
    ]) {
      await using(suite, { prepare({ state }) {
        for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(state, name), bytes, { mode: 0o600 });
      } }, async daemon => {
        record(capture, 'ttl/' + label + '-files', files, 'constructed');
        await daemon.websocket(sessions + '/ttl-ws');
        const ws = reply(capture, 'ttl/' + label, await daemon.request(sessions + '/ttl-ws'));
        assert.deepEqual([ws.id, ws.type, ws.idleTtl, ws.idleTtlMs, ws.effectiveIdleTtlMs],
          ['ttl-ws', 'wrapped', null, null, ttl]);
        if (label === 'json') {
          await register(daemon, 'ttl-registered');
          const row = reply(capture, 'ttl/registered', await daemon.request(sessions + '/ttl-registered'));
          assert.deepEqual([row.idleTtl, row.idleTtlMs, row.effectiveIdleTtlMs], [null, null, null]);
        }
      });
    }
  },

  async 'CT-W3H-003'({ suite, capture }) {
    const origin = 'http://w3-browser.invalid';
    for (const [label, enabled] of [['default', false], ['configured', true]]) {
      await using(suite, { prepare({ env }) {
        if (enabled) env.TELEPTY_ALLOWED_ORIGINS = ' http://w3-other.invalid, , ' + origin;
      } }, async daemon => {
        const request = value => originProbe(daemon, value);
        assert.deepEqual(reply(capture, 'origin/' + label, await request(origin), enabled ? 200 : 403), enabled ? [] : originDenied);
        assert.deepEqual(reply(capture, 'origin/' + label + '-suffix', await request(origin + '.invalid'), 403), originDenied);
      });
    }
  },

  async 'CT-W3H-004'({ suite, capture }) {
    const key = suite.registerSecret(randomBytes(32).toString('hex'));
    const makeBearer = claims => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
      const input = header + '.' + payload;
      return suite.registerSecret(input + '.' + createHmac('sha256', key).update(input).digest('base64url'));
    };
    const valid = makeBearer({ sub: 'w3-fixture' });
    const expired = makeBearer({ sub: 'w3-fixture', exp: 1 });
    for (const [label, enabled] of [['disabled', false], ['enabled', true]]) {
      await using(suite, { prepare({ env }) {
        if (enabled) env.TELEPTY_JWT_SECRET = key;
      } }, async daemon => {
        for (const [variant, token, status] of [['valid', valid, enabled ? 200 : 401], ['expired', expired, 401]]) {
          const result = await daemon.request(sessions, { auth: false, headers: { authorization: 'Bearer ' + token } });
          assert.deepEqual(reply(capture, 'jwt/' + label + '-' + variant, result, status), status === 200 ? [] : unauthorized);
        }
      });
    }
  },

  async 'CT-W3H-005'({ suite, capture }) {
    for (const [label, settings, pollMs, cleanup] of [
      ['default', {}, 10000, 300],
      ['floor', { TELEPTY_HEALTH_POLL_MS: '1', TELEPTY_SESSION_STALE_SECONDS: '0', TELEPTY_SESSION_CLEANUP_SECONDS: '0' }, 100, 1],
      ['stale-floor', { TELEPTY_HEALTH_POLL_MS: '450', TELEPTY_SESSION_STALE_SECONDS: '17', TELEPTY_SESSION_CLEANUP_SECONDS: '1' }, 450, 17],
    ]) {
      await using(suite, { prepare({ env }) { Object.assign(env, settings); } }, async daemon => {
        const lines = String(daemon.stdout).split('\n').filter(line => line.startsWith('[HEALTH] session sweep armed'));
        const expected = '[HEALTH] session sweep armed (poll=' + pollMs + 'ms, stale-disconnect cleanup after ' + cleanup + 's)';
        assert.deepEqual(lines, [expected]);
        record(capture, 'health/' + label, lines);
      });
    }
  },

  async 'CT-W3H-006'({ suite, capture }) {
    for (const [label, setting, expected] of [
      ['default', undefined, 'warn'], ['fallback', 'unexpected', 'warn'],
      ['off', ' OFF ', null], ['enforce', ' EnForce ', 'enforce'],
    ]) {
      await using(suite, { prepare({ env }) {
        if (setting !== undefined) env.TELEPTY_IDLE_TTL_MODE = setting;
      } }, async daemon => {
        const lines = String(daemon.stdout).split('\n').filter(line => line.startsWith('[REAPER] idle-TTL sweep armed'));
        if (expected === null) assert.deepEqual(lines, []);
        else {
          assert.equal(lines.length, 1);
          assert.match(lines[0], new RegExp('^\\[REAPER\\] idle-TTL sweep armed \\(mode=' + expected + ', poll=\\d+ms\\)$'));
        }
        record(capture, 'reaper/' + label, lines);
      });
    }
    for (const setting of ['warn', 'enforce']) {
      await using(suite, { prepare({ env }) {
        env.TELEPTY_IDLE_TTL_MODE = setting;
        env.TELEPTY_IDLE_REAPER_POLL_MS = '100';
      } }, async daemon => {
        const id = 'w3-expired';
        const route = sessions + '/' + id;
        await register(daemon, id, { idle_ttl: '1s' });
        const before = reply(capture, 'reaper/' + setting + '-before', await daemon.request(route));
        assert.deepEqual([before.id, before.effectiveIdleTtlMs, before.ownerPid, before.ptyPid], [id, 1000, null, null]);
        const prefix = setting === 'warn' ? '[REAPER] WARN-ONLY: would auto-kill ' : '[REAPER] Auto-killed ';
        const line = await until(() => String(daemon.stdout).split('\n').find(value => value.startsWith(prefix + id + ' ')),
          setting + ' reaper to process its PID-less record');
        const normalized = line.replace(/after \d+s idle/, 'after <seconds>s idle');
        const expected = prefix + id + ' after <seconds>s idle (ttl=1000ms)' + (setting === 'warn'
          ? '. Nothing was killed — set TELEPTY_IDLE_TTL_MODE=enforce to act on this.' : '');
        assert.equal(normalized, expected);
        record(capture, 'reaper/' + setting + '-expired', normalized);
        const after = await daemon.request(route);
        if (setting === 'warn') {
          assert.equal(reply(capture, 'reaper/warn-after', after).effectiveIdleTtlMs, 1000);
          assert.equal(readJson(path.join(dataRoot(daemon.home), 'sessions.json'))[id].idleTtlMs, 1000);
        } else {
          assert.deepEqual(reply(capture, 'reaper/enforce-after', after, 404), { error: 'Session not found' });
          assert.deepEqual(readJson(path.join(dataRoot(daemon.home), 'sessions.json')), {});
        }
      });
    }
  },

  async 'CT-W3H-007'({ suite, capture }) {
    await using(suite, { prepare({ env }) {
      env.TELEPTY_MACHINE_ID = 'w3-test-machine';
      env.HOST = '127.0.0.2';
      env.PORT = '49151';
    } }, async daemon => {
      const meta = await daemon.verify();
      const claim = readJson(path.join(daemon.state, 'daemon-state.json'));
      assert.deepEqual(Object.keys(claim).sort(), ['host', 'pid', 'port', 'startedAt', 'version']);
      assert.match(claim.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.equal(claim.pid, meta.pid);
      assert.equal(meta.port, daemon.port);
      assert.deepEqual([meta.host, meta.version, meta.machine_id], ['127.0.0.1', version, 'w3-test-machine']);
      assert.deepEqual([claim.host, claim.port, claim.version], ['127.0.0.1', 0, version]);
      assert.deepEqual(fs.readdirSync(daemon.state).filter(name => /^daemon-state\.json\..*\.tmp$/.test(name)), []);
      record(capture, 'daemon/claim', { host: claim.host, version: claim.version, requestedEphemeral: claim.port === 0,
        machine_id: meta.machine_id, matchingPid: claim.pid === meta.pid });
    });
    await using(suite, { prepare({ env }) { delete env.TELEPTY_MACHINE_ID; } }, async daemon => {
      assert.equal((await daemon.verify()).machine_id, os.hostname());
      record(capture, 'daemon/default-machine', { matchesHostname: true });
    });
    for (const [launcher, host, hint] of [
      ['legacy-host', '127.1', [
        '   bind: 127.1 — reachable from the network (TELEPTY_BIND/HOST opt-in)',
      ]],
      ['host-precedence', '127.0.0.1', [
        '   bind: 127.0.0.1 (loopback only) — LAN peers cannot connect; opt in with TELEPTY_BIND=0.0.0.0',
        '   cross-machine: zero-config needs Tailscale (auto-binds the tailnet); otherwise set TELEPTY_BIND + TELEPTY_PEER_ALLOWLIST',
      ]],
      ['legacy-port', '127.0.0.1', []],
    ]) {
      if (windows && launcher === 'legacy-host') {
        await assertWindowsBootRefusal(suite, capture, 'w3h/daemon/windows-legacy-host', 'windows-legacy-host', { launcher });
        continue;
      }
      await using(suite, { launcher }, async daemon => {
        const meta = await daemon.verify();
        const claim = readJson(path.join(daemon.state, 'daemon-state.json'));
        const expectedPort = launcher === 'legacy-port' ? daemon.port : 0;
        assert.deepEqual([claim.host, claim.port, claim.version, claim.pid],
          [host, expectedPort, version, meta.pid]);
        assert.equal(meta.host, host);
        const lines = String(daemon.stdout).split('\n');
        const bannerIndex = lines.findIndex(line => line.includes('daemon listening on'));
        const banner = lines[bannerIndex];
        assert.equal(banner, '🚀 aigentry-telepty daemon listening on http://' + host + ':' + daemon.port);
        const bindHint = lines.slice(bannerIndex + 1, bannerIndex + 1 + hint.length);
        assert.deepEqual(bindHint, hint);
        record(capture, 'daemon/' + launcher, { host: meta.host, claimHost: claim.host, version: meta.version,
          banner: banner.replace(':' + daemon.port, ':<port>'), bindHint,
          requestedEphemeral: claim.port === 0, claimMatchesListener: claim.port === meta.port });
      });
    }
  },

  async 'CT-W3H-008'({ suite, capture }) {
    for (const custom of [false, true]) {
      const label = custom ? 'override' : 'default';
      await using(suite, { prepare({ env, home }) {
        if (custom) env.AIGENTRY_MAILBOX_DIR = path.join(home, 'alternate-mailbox');
      } }, async daemon => {
        const sid = 'w3-mailbox';
        const registered = await poll(daemon, sid);
        const auth = { auth: false, headers: { 'x-telepty-session-token': registered.session_token } };
        const route = sessions + '/' + sid;
        const prompt = 'w3 data ' + label;
        const sent = reply(capture, 'mailbox/' + label + '-send', await post(daemon, route + '/inject', { prompt }));
        assert.deepEqual([sent.success, sent.strategy, sent.queued, sent.delivered], [true, 'mailbox', true, false]);
        const root = custom ? path.join(daemon.home, 'alternate-mailbox') : path.join(daemon.home, '.aigentry', 'mailbox');
        const dir = path.join(root, sid);
        const inbox = fs.readFileSync(path.join(dir, 'inbox.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(inbox.map(row => [row.msg_id, row.payload]), [[sent.msg_id, prompt]]);
        if (custom) assert.equal(fs.existsSync(path.join(daemon.home, '.aigentry', 'mailbox', sid)), false);
        const before = reply(capture, 'mailbox/' + label + '-pending', await daemon.request(route + '/mailbox', auth));
        assert.deepEqual(before.pending.map(row => [row.msg_id, row.payload]), [[sent.msg_id, prompt]]);
        const ack = await daemon.request(route + '/mailbox/ack', { ...auth, method: 'POST', body: { msg_id: sent.msg_id } });
        assert.deepEqual(reply(capture, 'mailbox/' + label + '-ack', ack), { success: true, msg_id: sent.msg_id });
        const journal = fs.readFileSync(path.join(dir, 'state.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(journal.map(row => [row.msg_id, row.state]), [[sent.msg_id, 'pending'], [sent.msg_id, 'acked']]);
        assert.deepEqual(reply(capture, 'mailbox/' + label + '-drained', await daemon.request(route + '/mailbox', auth)).pending, []);
        if (custom) {
          const { setTimeout: sleep } = await import('node:timers/promises');
          const lock = path.join(dir, '.lock');
          assert.deepEqual(fs.readdirSync(lock), []);
          const owner = daemon.identity.pid;
          const competing = process.pid + '-' + '0'.repeat(32);
          const ticket = path.join(lock, competing);
          fs.mkdirSync(ticket, { mode: 0o700 });
          fs.writeFileSync(path.join(ticket, 'draft'), '1', { mode: 0o600, flag: 'wx' });
          try {
            for (const [state, ownNumber] of [['choosing', '1'], ['published', '2']]) {
              if (state === 'published') fs.renameSync(path.join(ticket, 'draft'), path.join(ticket, 'number'));
              record(capture, 'mailbox/lock-' + state + '/input', { fixture_ticket: state, number: state === 'published' ? 1 : null },
                'constructed');
              let settled = false;
              const deadline = performance.now() + 2000;
              const call = post(daemon, route + '/inject', { prompt: 'fixture contended ' + state })
                .finally(() => { settled = true; });
              void call.catch(() => {});
              try {
                let number;
                while (number === undefined && !settled && performance.now() < deadline) {
                  for (const name of fs.readdirSync(lock)) {
                    if (name === competing) continue;
                    assert.match(name, new RegExp('^' + owner + '-[a-f0-9]{32}$'));
                    try { number = fs.readFileSync(path.join(lock, name, 'number'), 'utf8'); }
                    catch (error) { if (error.code !== 'ENOENT') throw error; }
                  }
                  if (number === undefined && !settled) await sleep(5);
                }
                assert(number !== undefined, 'precondition: lock-ticket window missed for ' + state);
                assert.equal(number, ownNumber);
                const result = await call;
                const injectId = result.json().inject_id;
                assert.match(injectId, /^[a-f0-9-]{36}$/);
                daemon.registerSecret(injectId);
                assert.deepEqual(reply(capture, 'mailbox/lock-' + state + '/refusal', result, 503),
                  { success: false, code: 'MAILBOX_ENQUEUE_FAILED', error: 'Mailbox enqueue failed.',
                    tracking_state: 'unavailable', inject_id: injectId });
                assert.deepEqual(fs.readdirSync(lock), [competing]);
                record(capture, 'mailbox/lock-' + state + '/tag-ticket', { published_number: number, retired_after_refusal: true });
              } finally {
                await call.catch(() => {});
              }
            }
          } finally {
            fs.rmSync(ticket, { recursive: true });
          }
          const recovered = reply(capture, 'mailbox/lock-recovered', await post(daemon, route + '/inject',
            { prompt: 'fixture after contention' }));
          assert.deepEqual([recovered.success, recovered.strategy, recovered.queued, recovered.delivered],
            [true, 'mailbox', true, false]);
          assert.deepEqual(fs.readdirSync(lock), []);
          const mailbox = await daemon.request(route + '/mailbox', auth);
          assert.equal(mailbox.status, 200);
          assert.deepEqual(mailbox.json().pending.map(row => row.payload), ['fixture after contention']);
        }
      });
    }
    const { measureHandoff } = await import('./strict-fixture.mjs');
    await measureHandoff(suite, capture, 'w3h/pending-handoff', true);
  },

  async 'CT-W3H-009'({ suite, capture }) {
    for (const preview of [false, true]) {
      const label = preview ? 'preview' : 'hash';
      await using(suite, { prepare({ env }) {
        if (preview) env.TELEPTY_AUDIT_PREVIEW = '1';
        env.TELEPTY_AUDIT_PREVIEW_BYTES = '4';
        env.TELEPTY_AUDIT_MAX_BYTES = '1';
      } }, async daemon => {
        await poll(daemon, 'w3-audit');
        const file = path.join(daemon.state, 'logs', 'injects.jsonl');
        const rows = [];
        for (const prompt of ['first audit message', 'second audit message']) {
          const result = await post(daemon, sessions + '/w3-audit/inject', { prompt });
          assert.equal(result.status, 200);
          const sent = result.json();
          await until(async () => {
            const meta = await daemon.verify();
            return meta.audit_writer.written_lines === rows.length + 1 && meta.audit_writer.writing_stage === null;
          }, 'audit write to finish');
          const row = readJson(file);
          assert.deepEqual([row.v, row.inject_id, row.kind, row.to, row.payload_sha256, row.payload_bytes, row.payload_preview, row.delivery_result],
            [1, sent.inject_id, 'inject', 'w3-audit', sha256(prompt), Buffer.byteLength(prompt), preview ? prompt.slice(0, 4) : null, 'queued']);
          assertTagFileMode(file);
          rows.push(row);
        }
        assert.deepEqual(readJson(file + '.1'), rows[0]);
        assertTagFileMode(file + '.1');
        const page = reply(capture, 'audit/' + label, await daemon.request('/api/injects?to=w3-audit'));
        assert.deepEqual(page, { injects: [rows[1]], next_cursor: null });
      });
    }
    await using(suite, {}, async daemon => {
      const sid = 'w3-viewer-audit';
      const route = sessions + '/' + sid;
      const owner = await daemon.websocket(route + '?owner=1');
      await until(() => owner.frames.some(frame => frame?.type === 'owner_token'), 'viewer audit owner claimed');
      const viewer = await daemon.websocket(route);
      const data = 'viewer fixture bytes';
      viewer.socket.send(JSON.stringify({ type: 'input', data }));
      const input = await until(() => owner.frames.find(frame => frame?.type === 'inject'), 'viewer bytes at fixture owner');
      assert.deepEqual(input, { type: 'inject', data });
      const log = path.join(daemon.state, 'logs', 'injects.jsonl');
      const rows = await until(() => {
        if (!fs.existsSync(log)) return false;
        const text = fs.readFileSync(log, 'utf8');
        const lines = text.split('\n').slice(0, -1);
        return lines.length >= 2 && lines.map(line => JSON.parse(line));
      }, 'viewer audit batch persisted');
      assert.equal(rows.length, 2);
      assert.match(rows[0].inject_id, /^[a-f0-9-]{36}$/);
      assert.equal(rows[0].inject_id, rows[1].inject_id);
      const view = rows.map(row => ({
        source: row.source, result: row.delivery_result, kind: row.kind, to: row.to, origin: row.origin,
        digest: row.payload_sha256, size: row.payload_bytes, preview: row.payload_preview,
      })).sort((a, b) => a.source.localeCompare(b.source));
      const common = { kind: 'inject', to: sid, origin: 'trusted-local', digest: sha256(data), size: Buffer.byteLength(data), preview: null };
      assert.deepEqual(view, [
        { source: 'ws-viewer', result: 'forwarded', ...common },
        { source: 'ws-viewer-admission', result: 'authorized', ...common },
      ]);
      record(capture, 'audit/viewer', view);
    });
  },

  async 'CT-W3H-010'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const file = path.join(daemon.state, 'peers.json');
      const read = async label => reply(capture, 'peers/' + label, await daemon.request('/api/peers'));
      assert.deepEqual(await read('absent'), { active: [], known: {} });
      const token = daemon.registerSecret(randomBytes(32).toString('hex'));
      const http = { transport: 'http', host: '127.0.0.1', port: daemon.port, machineId: 'known-machine',
        lastConnected: '2020-01-01T00:00:00Z', label: 'known peer' };
      const seed = { peers: { demo: { ...http, token }, broker: { transport: 'broker', machineId: 'broker-machine',
        node: 'fixture-node', url: 'ws://127.0.0.1:1' }, ssh: { target: 'fixture.invalid', machineId: 'ssh-machine' } } };
      record(capture, 'peers/seed', seed, 'constructed');
      fs.writeFileSync(file, jsonLine(seed), { mode: 0o600 });
      assert.deepEqual(await read('configured'), { active: [], known: { demo: { ...http, has_token: true },
        broker: { transport: 'broker', machineId: 'broker-machine', has_token: false },
        ssh: { target: 'fixture.invalid', machineId: 'ssh-machine', has_token: false } } });
      assert.equal(fs.readFileSync(file, 'utf8'), jsonLine(seed));
      fs.writeFileSync(file, '{');
      assert.deepEqual(await read('malformed'), { active: [], known: {} });
      assert.equal(fs.readFileSync(file, 'utf8'), '{');
    });
  },

  async 'CT-W3H-011'({ suite, capture }) {
    for (const [label, ttl, survivors] of [
      ['default', undefined, ['young.md']], ['disabled', '0', ['old.md', 'young.md']], ['fractional', '0.5', []],
    ]) {
      await using(suite, { prepare({ env }) {
        if (ttl !== undefined) env.TELEPTY_SHARED_REF_TTL_DAYS = ttl;
      } }, async daemon => {
        await poll(daemon, 'w3-ref');
        const dir = path.join(daemon.state, 'shared');
        fs.mkdirSync(dir, { recursive: true });
        for (const [name, days] of [['old.md', 8], ['young.md', 2], ['keep.txt', 8]]) {
          const file = path.join(dir, name);
          fs.writeFileSync(file, name);
          const time = new Date(Date.now() - days * 86400000);
          fs.utimesSync(file, time, time);
        }
        const source = path.join(daemon.home, 'chosen-reference.md');
        const bytes = 'Line one\nLine two\n';
        fs.writeFileSync(source, bytes);
        record(capture, 'ref/' + label + '-source', bytes, 'constructed');
        const hashName = sha256(bytes) + '.md';
        const ref = '~/.telepty/shared/' + hashName;
        const out = await cli(daemon, capture, 'ref/' + label, ['broadcast', '--ref', source, 'follow this']);
        assert.equal(out, '✅ Context broadcasted successfully to 1 active session(s). (ref: ' + ref + ')\n');
        assert.equal(fs.readFileSync(source, 'utf8'), bytes);
        assert.equal(fs.readFileSync(path.join(dir, hashName), 'utf8'), bytes);
        assertTagFileMode(path.join(dir, hashName));
        assert.deepEqual(fs.readdirSync(dir).sort(), [hashName, 'keep.txt', ...survivors].sort());
        const received = reply(capture, 'ref/' + label + '-receiver', await daemon.request(sessions + '/w3-ref/mailbox'));
        assert.deepEqual(received.pending.map(row => row.payload),
          ['[context-ref] Read ' + ref + ' and use it as the source of truth for this task. follow this']);
      });
    }
    await using(suite, {}, async daemon => {
      const sid = 'w3-context';
      const source = path.join(daemon.home, 'thread-context.md');
      const args = ['deliberate', '--topic', 'W3 context', '--sessions', sid, '--context', source];
      assert.equal(await cli(daemon, capture, 'ref/context-missing', args, 1,
        "Failed to read context file: ENOENT: no such file or directory, open '" + source + "'\n"), '');
      await poll(daemon, sid);
      const context = 'Fixture deliberation context.\n';
      fs.writeFileSync(source, context);
      record(capture, 'ref/context-seed', context, 'constructed');
      const out = await cli(daemon, capture, 'ref/context-open', args);
      const id = /^Thread ID: ([a-f0-9-]{36})$/m.exec(out)?.[1];
      assert.match(id, /^[a-f0-9-]{36}$/);
      assert.equal(out, '\nStarting deliberation thread ' + id.slice(0, 8) + '...\nTopic: W3 context\nParticipants: 1\n\n'
        + '  ✅ Injected to ' + sid + '\n\nDeliberation started: 1 injected, 0 failed\nThread ID: ' + id
        + '\nMonitor: telepty deliberate status ' + id + '\nEnd: telepty deliberate end ' + id + '\n');
      const thread = reply(capture, 'ref/context-thread', await daemon.request('/api/threads/' + id));
      assert.deepEqual([thread.id, thread.topic, thread.context, thread.participant_session_ids], [id, 'W3 context', context, [sid]]);
      const box = reply(capture, 'ref/context-receiver', await daemon.request(sessions + '/' + sid + '/mailbox'));
      assert.equal(box.pending.length, 1);
      assert(box.pending[0].payload.includes('### Context\n' + context.trimEnd() + '\n\n'));
      assert.equal(fs.readFileSync(source, 'utf8'), context);

      const synthesis = { summary: 'Fixture piped synthesis', tasks: [{ task: 'Inspect the fixture context', files: ['thread-context.md'] }] };
      record(capture, 'ref/handoff-stdin', synthesis, 'constructed');
      const run = await daemon.cliStart(['handoff', 'drop']);
      run.child.stdin.end(jsonLine(synthesis));
      await until(() => run.closed, 'stdin handoff command to close');
      const status = await run.done;
      capture('w3h/ref/handoff-drop', { ...status, stdout: run.stdout, stderr: run.stderr });
      assert.deepEqual(status, { rc: 0, signal: null });
      assert.equal(String(run.stderr), '');
      const handoffId = /^Handoff created: ([a-f0-9-]{36})\n$/.exec(String(run.stdout))?.[1];
      assert.match(handoffId, /^[a-f0-9-]{36}$/);
      const handoff = reply(capture, 'ref/handoff', await daemon.request('/api/handoff/' + handoffId));
      assert.deepEqual([handoff.id, handoff.synthesis, handoff.source_session_id, handoff.status, handoff.auto_execute],
        [handoffId, synthesis, null, 'pending', false]);
    });
  },

  async 'CT-W3H-012'({ suite, capture }) {
    for (const [label, setting, cap] of [['default', undefined, 100], ['floor', '0', 1], ['configured', '2', 2]]) {
      await using(suite, { prepare({ env }) {
        if (setting !== undefined) env.TELEPTY_FANOUT_MAX_TARGETS = setting;
      } }, async daemon => {
        const route = sessions + '/multicast/inject';
        const body = { session_ids: Array(cap + 1).fill('w3-cap'), prompt: 'fixture fanout' };
        assert.deepEqual(reply(capture, 'fanout/' + label, await post(daemon, route, body), 429),
          { success: false, code: 'FANOUT_TARGET_CAP', error: 'multicast target count ' + (cap + 1) + ' exceeds cap ' + cap,
            cap, requested: cap + 1 });
        assert.deepEqual(reply(capture, 'fanout/' + label + '-empty', await post(daemon, route, { ...body, session_ids: [] })),
          { success: true, results: { successful: [], failed: [] } });
      });
    }
  },

  async 'CT-W3H-013'({ suite, capture }) {
    const id = 'b6558ff0-46f4-4b22-8f1e-00b47b12cc21';
    const injection = { inject_id: id, session_id: 'w3-legacy', session_epoch: null, session_epoch_reason: 'no_815_epoch_fact',
      transport_source: 'orchestrator', created_at: '2020-01-01T00:00:00.000Z', tracking_state: 'tracked',
      observation_seq: 0, observations: [], last_observation: null, capability: { stage: 'A' } };
    const seed = { schema_version: 3, generation: 23, injections: { [id]: injection }, interactions: { actions: {}, pending: {} } };
    let file;
    await using(suite, { prepare({ env, home }) {
      const dir = path.join(home, 'alternate-ledger');
      fs.mkdirSync(dir, { mode: 0o700 });
      file = path.join(dir, 'ledger.json');
      fs.writeFileSync(file, jsonLine(seed), { mode: 0o600 });
      env.TELEPTY_TRACKED_INJECTIONS_PATH = file;
    } }, async daemon => {
      record(capture, 'ledger/legacy-seed', seed, 'constructed');
      await ledgerReady(daemon);
      await until(() => String(daemon.stdout).includes('[OBSERVE] restored 0 hot + 1 cold tracked injection(s)'),
        'ledger startup fact committed');
      const lockPath = path.join(path.dirname(file), 'tracked-injections.lock');
      const lock = readJson(lockPath);
      daemon.registerSecret(lock.token);
      assert.equal(lock.pid, daemon.identity.pid);
      assert.match(lock.token, /^[a-f0-9]{32}$/);
      assertTagFileMode(lockPath);
      assert.equal(fs.existsSync(path.join(dataRoot(daemon.home), 'tracked-injections.lock')), false);
      assert.equal(fs.existsSync(path.join(dataRoot(daemon.home), 'tracked-injections.json')), false);
      const manifest = readJson(path.join(file, 'MANIFEST.json'));
      daemon.registerSecret(manifest.token);
      assert.deepEqual([manifest.format, manifest.published, manifest.legacy], [4, true,
        { sha256: sha256(jsonLine(seed)), bytes: Buffer.byteLength(jsonLine(seed)), generation: 23 }]);
      const parent = path.dirname(file);
      const aside = fs.readdirSync(parent).filter(name => name.startsWith('tracked-injections.json.pre-0.10.'));
      assert.equal(aside.length, 1);
      for (const original of [path.join(parent, aside[0]), path.join(file, 'legacy', 'tracked-injections.v3.json')]) {
        assert.equal(fs.readFileSync(original, 'utf8'), jsonLine(seed));
      }
      assert.deepEqual(fs.readdirSync(parent).filter(name => name.startsWith('tracked-injections.json.migrating.')), []);
      assert.deepEqual(fs.readdirSync(file).filter(name => name === 'MIGRATION.json' || /^MANIFEST\.json\..*\.tmp$/.test(name)), []);
      assert.deepEqual(fs.readdirSync(path.join(file, 'cold')).sort(), ['1.id.idx', '1.jsonl', '1.sid.idx']);
      const coldLine = jsonLine({ ...injection, materialized_through: { epoch: 0, seq: 0 } });
      assert.equal(fs.readFileSync(path.join(file, 'cold', '1.jsonl'), 'utf8'), coldLine);
      for (const [key, leaf, flags] of [[id, '1.id.idx', 1], [injection.session_id, '1.sid.idx', 0]]) {
        const index = fs.readFileSync(path.join(file, 'cold', leaf));
        assert.equal(index.length, 32);
        assert.equal(index.subarray(0, 16).toString('hex'), sha256(key).slice(0, 32));
        assert.deepEqual([index.readUInt16BE(16), index.readUIntBE(18, 6), index.readUInt32BE(24), index.readUInt32BE(28)],
          [1, 0, Buffer.byteLength(coldLine) - 1, flags]);
      }
      for (const leaf of ['hot/1.jsonl', 'hot/1.receipts.jsonl', 'facts/1.jsonl']) {
        assert.equal(fs.readFileSync(path.join(file, leaf), 'utf8'), '');
      }
      assert.deepEqual(fs.readdirSync(path.join(file, 'segments')), ['1-1.jsonl']);
      assertTagFileMode(path.join(file, 'segments', '1-1.jsonl'));
      const exports = path.join(dataRoot(daemon.home), 'exports');
      const out = path.join(exports, 'copy.json');
      const route = '/api/ledger/export';
      assert.deepEqual(reply(capture, 'ledger/path-refused', await post(daemon, route, { out: '../copy.json' }), 400),
        { success: false, code: 'EXPORT_PATH_REFUSED', error: 'out must name a file under ' + exports, exports_root: exports });
      assert.equal(fs.existsSync(exports), false);
      assert.deepEqual(reply(capture, 'ledger/export', await post(daemon, route, { out: 'copy.json' })),
        { success: true, ok: true, out, records: 1, offline_cold_files: 0 });
      const exported = readJson(out);
      const { last_observation: observation } = exported.injections[id];
      assert.match(observation.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.deepEqual(observation, { kind: 'daemon_restart_observed', trigger: 'daemon_restart', seq: 1, at: observation.at });
      assert.deepEqual(exported, { ...seed, generation: 24, injections: {
        [id]: { ...injection, observation_seq: 1, observations: [observation], last_observation: observation },
      } });
      assertTagFileMode(out);
      assert.deepEqual(fs.readdirSync(exports), ['copy.json']);
      if (windows) await daemon.stopDaemonGracefully();
      else await daemon.stopDaemon();
      const closed = readJson(path.join(file, 'MANIFEST.json'));
      assert.deepEqual([closed.clean_close, closed.last_checkpoint.n, closed.last_checkpoint.reason, closed.facts],
        [true, 2, 'close', { n: 2, count: 1 }]);
      const fact = readJson(path.join(file, 'facts', '2.jsonl'));
      assert.deepEqual(fact, { pos: { epoch: 1, seq: 1 }, scope: 'global', sid: null,
        observation: { kind: observation.kind, trigger: observation.trigger, at: observation.at } });
      const factIndex = fs.readFileSync(path.join(file, 'facts', '2.sid.idx'));
      assert.equal(factIndex.length, 32);
      assert.equal(factIndex.subarray(0, 16).toString('hex'), sha256('*global*').slice(0, 32));
      assert.deepEqual([factIndex.readUInt16BE(16), factIndex.readUIntBE(18, 6), factIndex.readUInt32BE(24), factIndex.readUInt32BE(28)],
        [2, 0, 0, 1]);
      record(capture, 'ledger/close-checkpoint', { generation: closed.last_checkpoint.n, count: closed.facts.count, clean: closed.clean_close });
    });
    let migrating;
    let journal;
    await using(suite, { prepare({ home, registerSecret }) {
      const token = registerSecret(randomBytes(16).toString('hex'));
      const root = dataRoot(home);
      migrating = path.join(root, 'tracked-injections.json.migrating.' + token);
      fs.mkdirSync(migrating, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(root, 'tracked-injections.json'), jsonLine(seed), { mode: 0o600 });
      journal = jsonLine({ tok: token, step: '6a' });
      fs.writeFileSync(path.join(migrating, 'MIGRATION.json'), journal, { mode: 0o600 });
    } }, async daemon => {
      const route = '/api/ledger/status';
      const status = await until(async () => {
        const result = await daemon.request(route);
        assert.equal(result.status, 200);
        assert.notEqual(result.json().healthy, true);
        return result.json().unavailable_reason === 'migration_conflict' && result;
      }, 'interrupted migration refused');
      const row = reply(capture, 'ledger/conflict', status);
      assert.deepEqual([row.healthy, row.unavailable_reason, row.client.store, row.client.detail.detail, row.owner],
        [false, 'migration_conflict', 'unavailable', 'legacy_recreated', null]);
      assert.equal(fs.readFileSync(path.join(migrating, 'MIGRATION.json'), 'utf8'), journal);
      assert.equal(fs.readFileSync(path.join(dataRoot(daemon.home), 'tracked-injections.json'), 'utf8'), jsonLine(seed));
    });
    const txn = 'w3-recovered-txn';
    const pos = { epoch: 1, seq: 3 };
    let publicationToken;
    await using(suite, { prepare({ home, registerSecret }) {
      publicationToken = registerSecret(randomBytes(16).toString('hex'));
      const root = path.join(dataRoot(home), 'tracked-injections.json');
      for (const sub of ['legacy', 'cold', 'hot', 'facts', 'segments']) {
        fs.mkdirSync(path.join(root, sub), { recursive: true, mode: 0o700 });
      }
      const manifest = { format: 4, published: false, token: publicationToken, epoch: 1, seq_committed: 3,
        checkpoint: pos, hot: { n: 1 }, receipts: { n: 1 }, cold: [], facts: { n: 1 }, segments: [], legacy: null };
      fs.writeFileSync(path.join(root, 'MANIFEST.json'), jsonLine(manifest), { mode: 0o600 });
      fs.writeFileSync(path.join(root, 'hot', '1.jsonl'),
        jsonLine({ t: 'rec', record: { ...injection, materialized_through: pos } }), { mode: 0o600 });
      fs.writeFileSync(path.join(root, 'hot', '1.receipts.jsonl'), jsonLine({ txn, pos, kind: 'begin', id }), { mode: 0o600 });
    } }, async daemon => {
      await ledgerReady(daemon);
      const recovered = reply(capture, 'ledger/resumed', await daemon.request('/api/ledger/status?txn=' + txn));
      assert.deepEqual(recovered.txn, { txn, outcome: 'committed', pos, kind: 'begin', id });
      assert.equal(recovered.owner.counts.hot, 1);
      const manifest = readJson(path.join(dataRoot(daemon.home), 'tracked-injections.json', 'MANIFEST.json'));
      daemon.registerSecret(manifest.token);
      assert.deepEqual([manifest.published, manifest.token, manifest.epoch, manifest.checkpoint],
        [true, publicationToken, 2, pos]);
    });
  },

  async 'CT-W3H-014'({ suite, capture }) {
    const sid = 'w3-restored';
    const date = new Date().toISOString();
    const seed = { id: sid, type: 'wrapped', command: 'fixture-restore', createdAt: date,
      lastActivityAt: date, lastDisconnectedAt: date, idleTtl: '11m', idleTtlMs: 660000 };
    let file;
    await using(suite, { prepare({ home }) {
      const dir = dataRoot(home);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      file = path.join(dir, 'sessions.json');
      fs.writeFileSync(file, jsonLine({ [sid]: seed }), { mode: 0o600 });
    } }, async daemon => {
      record(capture, 'sessions/seed', { ...seed, createdAt: '<date>', lastActivityAt: '<date>', lastDisconnectedAt: '<date>' }, 'constructed');
      const restored = reply(capture, 'sessions/restored', await daemon.request(sessions + '/' + sid));
      assert.deepEqual([restored.id, restored.type, restored.command, restored.idleTtl, restored.idleTtlMs, restored.effectiveIdleTtlMs],
        [sid, 'wrapped', 'fixture-restore', '11m', 660000, 660000]);
      const fresh = await register(daemon, 'w3-fresh', { idle_ttl: '3m' });
      const after = readJson(file);
      assert.deepEqual(Object.keys(after).sort(), ['w3-fresh', sid]);
      assert.deepEqual(Object.fromEntries(Object.keys(seed).map(key => [key, after[sid][key]])), seed);
      assert.deepEqual([after['w3-fresh'].sessionEpoch, after['w3-fresh'].idleTtlMs], [fresh.session_epoch, 180000]);
      assert(!fs.readFileSync(file, 'utf8').includes(fresh.session_token));
      assertTagFileMode(file);
      assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.startsWith('.sessions.')), []);
    });
  },

  async 'CT-W3H-015'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const dir = path.join(daemon.home, '.aigentry');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(daemon.state, 'peers.json'), jsonLine({ peers: { licensepeer: {
        transport: 'ssh', target: '-invalid',
      } } }), { mode: 0o600 });
      const file = path.join(dir, 'license.json');
      const graceExpiry = new Date(Date.now() - 15 * 86400000).toISOString();
      const denial = '⚠️  Requires Pro tier\n   Upgrade: https://aigentry.dev/upgrade\n';
      for (const [label, bytes, allowed] of [
        ['absent', null, false], ['malformed', '{', false], ['expired', jsonLine({ tier: 'pro', expires_at: '2000-01-01T00:00:00Z' }), false],
        ['grace', jsonLine({ tier: 'pro', expires_at: graceExpiry }), true], ['team', jsonLine({ tier: 'team' }), true],
      ]) {
        if (bytes !== null) fs.writeFileSync(file, bytes, { mode: 0o600 });
        const out = await cli(daemon, capture, 'license/' + label, ['enter', 'unused@licensepeer'],
          allowed ? 0 : 1, allowed ? '❌ Invalid SSH target.\n' : denial);
        assert.equal(out, '');
        if (bytes !== null) assert.equal(fs.readFileSync(file, 'utf8'), bytes);
      }
    });
  },

  async 'CT-W3H-016'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const out = await cli(daemon, capture, 'snippets/all', ['init', '--print-snippet', '--target=all', '--format=json']);
      const rows = out.trimEnd().split('\n').map(line => JSON.parse(line));
      const expected = [
        ['claude', 'c72ee7c895541202280cafbea850e2d9d1166429'],
        ['agents', 'ad706d462f2208cd73271a53d3a90084cd2e4e17'],
        ['gemini', '1f81af13046da1e23033365665fb155d2878b2fd'],
      ];
      assert.deepEqual(rows.map(row => row.target), expected.map(([target]) => target));
      for (const [i, [target, blob]] of expected.entries()) {
        const { body } = rows[i];
        assert.deepEqual(rows[i], { version: 'telepty-snippet/v1', target, sha256: sha256(body), body });
        assert.equal(createHash('sha1').update('blob ' + Buffer.byteLength(body) + '\0').update(body).digest('hex'), blob);
      }
      assert.equal(out, rows.map(jsonLine).join(''));
    });
  },

  async 'CT-W3H-017'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const sid = 'w3-child-env';
      await wrap(daemon, sid, 'allow', ['--', fixtureTool('/bin/sh'), '-c',
        'origin=other; if [ "$TELEPTY_SESSION_ORIGIN" = "$1" ]; then origin=local; fi; ' +
          'printf "marker=%s; id=%s; origin=%s\\n" "$TELEPTY_AVAILABLE" "$TELEPTY_SESSION_ID" "$origin"; exec /bin/cat',
        '_', 'http://127.0.0.1:' + daemon.port]);
      const response = await until(async () => {
        const result = await daemon.request(sessions + '/' + sid + '/screen');
        assert.equal(result.status, 200);
        return result.json().screen.includes('marker=') && result;
      }, 'wrapped child environment on screen');
      assert.equal(reply(capture, 'child/env', response).screen, 'marker=true; id=w3-child-env; origin=local');
    });
    await using(suite, {}, async peer => {
      const peerMeta = await peer.verify();
      let setCredential;
      await using(suite, { prepare({ env }) {
        setCredential = (token, origin) => {
          env.TELEPTY_SESSION_TOKEN = token;
          if (origin === undefined) delete env.TELEPTY_SESSION_ORIGIN;
          else env.TELEPTY_SESSION_ORIGIN = origin;
        };
      } }, async daemon => {
        const local = await daemon.verify();
        assert.notEqual(peerMeta.port, local.port);
        assert.notEqual(peerMeta.instance_id, local.instance_id);
        const sid = 'w3-origin-mailbox';
        const { session_token: bearer } = await poll(daemon, sid);
        daemon.registerSecret(bearer);
        const args = ['mailbox', sid, '--json'];
        for (const [label, origin] of [
          ['mismatch', 'http://127.0.0.1:' + peerMeta.port],
          ['absent', undefined],
        ]) {
          setCredential(bearer, origin);
          const out = label === 'mismatch'
            ? await cli(daemon, capture, 'child/origin-' + label, args, 1, 'Mailbox request failed.\n')
            : await cli(daemon, capture, 'child/origin-' + label, args);
          assert.equal(out, label === 'mismatch' ? '' :
            JSON.stringify({ session_id: sid, pending: [], dead_letter: [] }, null, 2) + '\n');
        }
        await daemon.verify();
        await peer.verify();
      });
    });
  },

  async 'CT-W3H-018'({ suite, capture }) {
    for (const [label, setting] of [['default', undefined], ['off', 'off']]) {
      await using(suite, { prepare({ env }) {
        if (setting) env.TELEPTY_SUBMIT_GATE = setting;
      } }, async daemon => {
        await poll(daemon, 'w3-submit');
        const result = await post(daemon, sessions + '/w3-submit/submit', { force: true });
        assert.equal(result.status, 500);
        assert.match(result.headers.get('content-type'), /^text\/html\b/);
        assert.throws(result.json, SyntaxError);
        assert.match(String(result.bytes), /<title>Error<\/title>/);
        const line = '[SUBMIT] Session w3-submit (fixture)' + (setting ? ' [gate=off]' : '');
        await until(() => String(daemon.stdout).includes(line + '\n'), 'forced mailbox submit log');
        assert.deepEqual(String(daemon.stdout).split('\n').filter(value => value.startsWith('[SUBMIT] Session w3-submit')), [line]);
        assert.equal((await daemon.verify()).instance_id, daemon.identity.instance_id);
        record(capture, 'submit/' + label, { status: result.status, json: false, log: line, sameInstance: true });

        const sid = 'w3-legacy-submit';
        const registered = await register(daemon, sid, { command: 'claude' });
        const owner = await daemon.websocket(sessions + '/' + sid + '?owner=1&command=claude',
          { 'x-telepty-session-token': registered.session_token });
        const claim = await until(() => owner.frames.find(frame => frame.type === 'owner_token'), 'legacy submit owner claim');
        if (claim.readiness_nonce) daemon.registerSecret(claim.readiness_nonce);
        owner.socket.send(JSON.stringify({ type: 'output', data: '\u001b]133;A\u0007' }));
        owner.socket.send(JSON.stringify({ type: 'ready', ready_kind: 'composer_surface_observed', detector: 'compat', cli_key: 'claude' }));
        await until(async () => {
          const view = await daemon.request(sessions + '/' + sid);
          assert.equal(view.status, 200);
          return view.json().transport?.bootstrap?.ready === true;
        }, 'legacy owner bootstrap');
        const submitted = await post(daemon, sessions + '/' + sid + '/submit', { gate_timeout_ms: 3000, retries: 0 });
        const { gate_wait_ms: wait, ...body } = reply(capture, 'submit/' + label + '-legacy', submitted);
        if (setting) {
          assert.equal(wait, undefined);
          assert.deepEqual(body, { success: true, strategy: 'pty_cr', attempts: 1, gated: false });
        } else {
          assert(Number.isInteger(wait) && wait >= 0);
          assert.deepEqual(body, { success: true, strategy: 'pty_cr', attempts: 1, gated: true, verify: null,
            confirm: null, prompt_symbol: { found: false, waited_ms: 0, reason: 'no_screen_primitive' } });
        }
        const received = await until(() => owner.frames.find(frame => frame?.type === 'inject' && frame.part === 'submit'),
          'legacy submit byte received');
        const { daemon_msg_id: id, ...frame } = received;
        assert.match(id, /^submit:[0-9a-f-]{36}$/);
        assert.deepEqual(frame, { type: 'inject', data: '\r', part: 'submit',
          owner_generation: claim.interaction_binding.owner_generation });
        capture('w3h/submit/' + label + '-owner', { frame: owner.wire[owner.frames.indexOf(received)] });
      });
    }
  },

  async 'CT-W3H-019'({ suite, capture }) {
    for (const [label, setting, allowed] of [
      ['default', undefined, false], ['custom', ' other  w3-sender ', true], ['whitespace', '   ', true],
    ]) {
      await using(suite, { prepare({ env }) {
        if (setting !== undefined) env.AIGENTRY_ORCHESTRATOR_SIDS = setting;
      } }, async daemon => {
        await poll(daemon, 'w3-recipient');
        await until(async () => {
          const status = await daemon.request('/api/ledger/status');
          assert.equal(status.status, 200);
          return status.json().healthy === true;
        }, 'ledger ready for named send');
        const route = sessions + '/w3-recipient';
        const prompt = 'w3 constructed send';
        const result = await post(daemon, route + '/inject', { from: 'w3-sender', prompt });
        const send = reply(capture, 'orchestrator/' + label, result, allowed ? 200 : 403);
        if (allowed) {
          assert.deepEqual([send.success, send.strategy, send.queued, send.delivered], [true, 'mailbox', true, false]);
        } else {
          assert.deepEqual(send, { success: false, code: 'PEER_INJECT_BLOCKED',
            error: 'Peer-lane inject blocked: not a sanctioned ask-request/ask-reply envelope. Use bin/ask.sh.',
            reason: 'malformed-envelope', sanctioned_channel: 'bin/ask.sh' });
        }
        const mailbox = reply(capture, 'orchestrator/' + label + '-receiver', await daemon.request(route + '/mailbox'));
        assert.deepEqual(mailbox.pending.map(row => [row.msg_id, row.payload, row.from]),
          allowed ? [[send.msg_id, prompt, 'w3-sender']] : []);
      });
    }
  },

  async 'CT-W3H-020'({ suite, capture }) {
    const sid = 'w3-bridge';
    await using(suite, {}, async daemon => {
      const root = path.join(daemon.home, '.aigentry', 'mailbox');
      const dir = path.join(root, 'bridge', sid);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const pending = { msg_id: 'w3-old-bridge-message', from: 'daemon', to: sid, payload: 'older bridge message',
        created_at: Math.floor(Date.now() / 1000), attempt: 0 };
      fs.writeFileSync(path.join(dir, 'inbox.jsonl'), jsonLine(pending), { mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'state.jsonl'),
        jsonLine({ msg_id: pending.msg_id, state: 'pending', ts: pending.created_at }), { mode: 0o600 });
      record(capture, 'bridge/seed', { ...pending, created_at: '<epoch seconds>' }, 'constructed');
      await wrap(daemon, sid);
      const file = path.join(dir, 'dead-letter.jsonl');
      const quarantined = await until(() => {
        if (!fs.existsSync(file)) return false;
        const bytes = fs.readFileSync(file, 'utf8');
        return bytes.endsWith('\n') && JSON.parse(bytes);
      }, 'complete dead-letter record');
      const { failed_at: failedAt, ...row } = quarantined;
      assert(Number.isInteger(failedAt) && failedAt >= pending.created_at);
      assert.deepEqual(row, { msg_id: pending.msg_id, from: 'daemon', to: sid, payload: pending.payload,
        reason: 'recovered_previous_bridge', attempts: 0 });
      record(capture, 'bridge/quarantined', row);
      const read = reply(capture, 'bridge/daemon-mailbox', await daemon.request(sessions + '/' + sid + '/mailbox'));
      assert.deepEqual(read, { session_id: sid, pending: [], dead_letter: [] });
    });
  },

  async 'CT-W3H-021'({ suite, capture }) {
    for (const [label, stale, cleanup, health] of [['short', '1', '60', 'STALE'], ['long', '60', '1', 'DISCONNECTED'],
      ['cleanup', '1', '1', null]]) {
      const sid = 'w3-disconnected';
      await using(suite, { prepare({ env, home }) {
        env.TELEPTY_SESSION_STALE_SECONDS = stale;
        env.TELEPTY_SESSION_CLEANUP_SECONDS = cleanup;
        env.TELEPTY_HEALTH_POLL_MS = '100';
        const date = new Date(Date.now() - 5000).toISOString();
        fs.mkdirSync(dataRoot(home), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dataRoot(home), 'sessions.json'),
          jsonLine({ [sid]: { id: sid, type: 'wrapped', command: 'fixture', lastActivityAt: date, lastDisconnectedAt: date } }),
          { mode: 0o600 });
      } }, async daemon => {
        const route = sessions + '/' + sid;
        if (health === null) {
          const result = await until(async () => {
            const response = await daemon.request(route);
            if (response.status === 404) return response;
            assert.equal(response.status, 200);
          }, 'disconnected record collected');
          assert.deepEqual(reply(capture, 'health/cleanup-record', result, 404), { error: 'Session not found' });
          assert.deepEqual(readJson(path.join(dataRoot(daemon.home), 'sessions.json')), {});
        } else {
          const result = reply(capture, 'health/' + label + '-record', await daemon.request(route));
          assert.deepEqual([result.id, result.type, result.healthStatus, result.healthReason], [sid, 'wrapped', health,
            health === 'STALE' ? 'OWNER_DISCONNECTED_STALE' : 'OWNER_DISCONNECTED']);
        }
      });
    }
  },

  async 'CT-W3H-022'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await using(suite, {}, async peer => {
        const sid = 'w3-forward-box';
        const registered = await poll(peer, sid);
        await peer.verify();
        const token = daemon.registerSecret(peer.token);
        const config = { peers: { beta: { transport: 'http', host: '127.0.0.1', port: peer.port, token, machineId: 'beta',
          forwarding: { enabled: true, operations: ['inject'], sessions: [sid], hop_limit: 1,
            max_payload_bytes: 65536, max_requests: 100, window_ms: 60000, timeout_ms: 5000 } } } };
        fs.writeFileSync(path.join(daemon.state, 'peers.json'), jsonLine(config), { mode: 0o600 });
        record(capture, 'receipts/peer-config', config, 'constructed');
        const key = daemon.registerSecret(randomBytes(16).toString('hex'));
        const body = { prompt: 'w3 forwarded bytes', idempotency_key: key, expected_epoch: registered.session_epoch };
        const lookup = '/api/peers/forward-receipts/' + key;
        assert.deepEqual(reply(capture, 'receipts/absent', await daemon.request(lookup), 404),
          { success: false, code: 'RECEIPT_NOT_FOUND' });
        const received = reply(capture, 'receipts/sent', await post(daemon, '/api/peers/beta/sessions/' + sid + '/inject', body));
        const receiptId = sha256('outbound:' + key);
        const endpoint = 'http://127.0.0.1:' + peer.port;
        const normalized = { prompt: body.prompt, no_enter: false, expected_epoch: body.expected_epoch };
        const fingerprint = sha256(JSON.stringify({ peer: 'beta', endpoint, sid, body: normalized }));
        assert.match(received.remote_inject_id, /^[a-f0-9-]{36}$/);
        assert(Number.isSafeInteger(received.created_at));
        const stored = { receipt_id: receiptId, fingerprint, created_at: received.created_at, state: 'accepted',
          direction: 'outbound', peer: 'beta', session: sid, expected_epoch: registered.session_epoch, remote_status: 200,
          remote_inject_id: received.remote_inject_id, remote_queued: true };
        assert.deepEqual(received, { ...stored, verified_foreign_identity: false, success: true, inject_id: stored.remote_inject_id,
          routing_receipt: { peer: 'beta', session: sid, remote_inject_id: stored.remote_inject_id, verified_foreign_identity: false } });
        const dir = path.join(daemon.state, 'forward-receipts');
        assert.deepEqual(fs.readdirSync(dir), [receiptId + '.json']);
        const file = path.join(dir, receiptId + '.json');
        assert.deepEqual(readJson(file), stored);
        assertTagFileMode(file);
        assert.deepEqual(reply(capture, 'receipts/read-back', await daemon.request(lookup)), received);
      });
    });
    const { measureBroker, measureStrictEffects } = await import('./strict-fixture.mjs');
    await measureStrictEffects(suite, capture, 'w3h/strict-effect-receipts');
    await measureBroker(suite, capture, 'w3h/broker-receipts', 'storage');
  },

  async 'CT-W3H-023'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      const result = await daemon.cli(['allow', '--id', 'w3-death', '--', fixtureTool('/bin/sh'), '-c', 'exit 7']);
      capture('w3h/death/wrapper', result);
      assert.equal(result.rc, 7);
      assert.equal(result.signal, null);
      assert.match(String(result.stdout), /Session 'w3-death' exited \(code 7, \d+s\)\./);
      const file = path.join(daemon.state, 'logs', 'session-deaths.log');
      const line = fs.readFileSync(file, 'utf8');
      const expected = /^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] session=w3-death command=\/bin\/sh exit=7 signal=none duration=\d+s crashes=0\n$/;
      if (windows) {
        const command = fixtureTool('/bin/sh');
        assert(line.includes(' command=' + command + ' exit=7 '));
        assert.match(line.replace(' command=' + command + ' ', ' command=/bin/sh '), expected);
      } else {
        assert.match(line, expected);
      }
      record(capture, 'death/log', line.replace(/^\[[^\]]+\]/, '[<date>]').replace(/duration=\d+s/, 'duration=<seconds>'));
      assert.deepEqual(reply(capture, 'death/removed', await daemon.request(sessions + '/w3-death'), 404),
        { error: 'Session not found' });
    });
  },

  async 'CT-W3H-024'({ suite, capture }) {
    let baseline;
    let baselineStderr;
    const warning = '[CONFIG] reportTimeoutSecs is deprecated (removed in 0.2.0) — ignored\n';
    for (const [label, value] of [['unset', undefined], ['empty', ''], ['nonempty', '7']]) {
      await using(suite, { prepare({ env }) {
        if (value !== undefined) env.reportTimeoutSecs = value;
      } }, async daemon => {
        const finalLine = '   cross-machine: zero-config needs Tailscale (auto-binds the tailnet); otherwise set TELEPTY_BIND + TELEPTY_PEER_ALLOWLIST';
        const startup = await until(() => {
          const output = String(daemon.stdout);
          const end = output.indexOf(finalLine + '\n');
          return end >= 0 && output.slice(0, end + finalLine.length + 1);
        }, 'startup banner complete');
        const normalized = startup.replace('http://127.0.0.1:' + daemon.port, 'http://127.0.0.1:<port>');
        assert.match(normalized, /daemon listening on http:\/\/127\.0\.0\.1:<port>\n/);
        if (label === 'unset') baseline = normalized;
        else assert.equal(normalized, baseline);
        record(capture, 'report-timeout/' + label + '-startup', normalized);
        assert.equal(await cli(daemon, capture, 'report-timeout/' + label + '-ready', ['list', '--json']), '[]\n');
        const meta = await daemon.verify();
        assert.deepEqual([meta.version, meta.host, meta.port], [version, '127.0.0.1', daemon.port]);
        if (label === 'nonempty') await until(() => String(daemon.stderr).includes(warning), 'deprecation warning');
        if (windows) await daemon.stopDaemonGracefully();
        else await daemon.stopDaemon();
        const stderr = String(daemon.stderr);
        const matching = (stderr.match(/[^\n]*\n/g) ?? []).filter(line => line.includes('reportTimeoutSecs'));
        assert.deepEqual(matching, label === 'nonempty' ? [warning] : []);
        const remainder = stderr.replace(warning, '').replaceAll(String(daemon.port), '<port>')
          .replaceAll(String(meta.pid), '<pid>').replaceAll(meta.instance_id, '<instance>')
          .replace(/<scratch>\/fixture-[A-Za-z0-9]+/g, '<fixture>');
        if (label === 'unset') baselineStderr = remainder;
        else assert.equal(remainder, baselineStderr);
        capture('w3h/report-timeout/' + label + '-stderr', { stdout: '', stderr, rc: null });
      });
    }
  },

  async 'CT-W3H-028'({ suite, capture }) {
    await using(suite, {}, async daemon => {
      await usingCliPty(suite, daemon, [], async terminal => {
        const warning = 'Terminal input was interrupted. Returning to the telepty menu...';
        const banner = 'Telepty Agent Manager';
        await until(() => {
          assert.equal(terminal.exit, undefined, 'Interactive menu exited instead of recovering');
          return terminal.stdout.includes('What would you like to do?');
        }, 'interactive menu after simulated EIO', 5000);
        const result = { stdout: terminal.stdout, stderr: '', rc: null, running: true };
        if (windows) {
          capture('w3h/prompt-eio-windows', result);
          // ConPTY exposes the recovered render after the second console.clear() (cli.js:1075).
          assert(terminal.stdout.includes(banner), 'Interactive menu banner');
        } else {
          assert.deepEqual(terminal.stdout.split(warning).map(part => part.split(banner).length - 1), [1, 1]);
          capture('w3h/prompt-eio', result);
        }
      });
      if (windows) await usingWindowsPromptRecovery(suite, daemon, async run => {
        await until(() => {
          assert(run.running, 'Piped interactive menu exited before rendering');
          return run.stdout.includes('What would you like to do?');
        }, 'piped Windows menu after simulated EIO', 5000);
        const warning = '\n\x1b[33m⚠️ Terminal input was interrupted. Returning to the telepty menu...\x1b[0m\n\n';
        const [before, after, extra] = String(run.stdout).split(warning);
        assert.equal(extra, undefined, 'Prompt recovery emitted multiple warnings');
        assert(before.includes('Telepty Agent Manager') && after?.includes('Telepty Agent Manager'),
          'Expected one warning between the initial menu and its redraw');
        assert.equal(String(run.stderr), '');
        capture('w3h/prompt-eio-windows-pipe', { stdout: run.stdout, stderr: run.stderr, rc: null, signal: null, running: true });
      });
      await daemon.verify();
    });
  },

  async 'CT-W3H-025'({ suite, capture }) {
    const lines = Array.from({ length: 40 }, (_, i) => 'line ' + i);
    lines.push('z'.repeat(4300));
    const output = lines.join('\n');
    for (const [label, settings, expected] of [
      ['default', {}, lines.slice(1).join('\n').slice(0, 4096)],
      ['floors', { DELIBERATION_REPORT_AUTO_SUMMARY_LINES: '0', DELIBERATION_REPORT_AUTO_SUMMARY_MAX_BYTES: '0' }, 'z'.repeat(256)],
      ['configured', { DELIBERATION_REPORT_AUTO_SUMMARY_LINES: '2', DELIBERATION_REPORT_AUTO_SUMMARY_MAX_BYTES: '512' },
        'line 39\n' + 'z'.repeat(504)],
      ['disabled', { DELIBERATION_REPORT_AUTO_SUMMARY_ON_QUERY: 'FaLsE' }, null],
    ]) {
      await using(suite, { prepare({ env }) { Object.assign(env, settings); } }, async daemon => {
        const sid = 'w3-summary';
        const route = sessions + '/' + sid;
        const owner = await daemon.websocket(route + '?owner=1');
        await until(() => owner.frames.some(frame => frame?.type === 'owner_token'), 'summary owner accepted');
        const viewer = await daemon.websocket(route);
        owner.socket.send(JSON.stringify({ type: 'output', data: output }));
        const frame = await until(() => viewer.frames.find(message => message?.type === 'output'), 'summary output relayed');
        assert.deepEqual(frame, { type: 'output', data: output });
        await ledgerReady(daemon);
        const sent = reply(capture, 'summary/' + label + '-inject', await post(daemon, route + '/inject',
          { from: 'orchestrator', prompt: 'fixture summary', no_enter: true }));
        assert.equal(sent.success, true);
        const report = reply(capture, 'summary/' + label, await daemon.request('/api/pendingReports/' + sid));
        assert.deepEqual([report.session_id, report.source, report.inject_id, report.terminal, report.completion_fact, report.auto_summary],
          [sid, 'orchestrator', sent.inject_id, false, null, expected]);
      });
    }
  },

  async 'CT-W3H-026'({ suite, capture }) {
    for (const [label, delay, enabled] of [['default', undefined, false], ['fast', '1', true]]) {
      await using(suite, { prepare({ env }) {
        env.TELEPTY_HEALTH_POLL_MS = '100';
        env.TELEPTY_IDLE_UNCONFIRMED_SETTLE_SECONDS = '0.05';
        if (delay) env.TELEPTY_AUTO_REPORT_IDLE_SECONDS = delay;
        if (enabled) env.TELEPTY_COMPLETION_UNKNOWN_PUSH = '1';
      } }, async daemon => {
        await poll(daemon, 'orchestrator');
        await poll(daemon, 'w3-quiet');
        await ledgerReady(daemon);
        const bus = await daemon.websocket('/api/bus');
        const sent = reply(capture, 'quiet/' + label + '-inject', await post(daemon, sessions + '/w3-quiet/inject',
          { from: 'orchestrator', prompt: 'fixture quiet report' }));
        assert.deepEqual([sent.success, sent.strategy, sent.queued], [true, 'mailbox', true]);
        const event = await until(() => bus.frames.find(frame => frame?.type === 'task_completion_unknown'
          && frame.inject_id === sent.inject_id && frame.observation?.emitted_via === 'silence-timeout'
          && frame.tracking_result === 'observation_emitted'), 'durable quiet observation', 19000);
        const { silence_ms: silence, elapsed_ms: elapsed, kind, trigger } = event.observation;
        const minimum = delay ? 1000 : 10000;
        assert(Number.isInteger(silence) && silence >= minimum && silence < minimum + 4000);
        assert(Number.isInteger(elapsed) && elapsed >= minimum);
        assert.deepEqual([event.session_id, event.source, event.completion_fact, event.terminal, kind, trigger],
          ['w3-quiet', 'orchestrator', null, false, 'pty_quiet', 'silence_timeout']);
        capture('w3h/quiet/' + label + '-event', { frame: bus.wire[bus.frames.indexOf(event)] });
        const route = sessions + '/orchestrator/mailbox';
        if (enabled) {
          const response = await until(async () => {
            const result = await daemon.request(route);
            assert.equal(result.status, 200);
            return result.json().pending.length > 0 && result;
          }, 'quiet observation delivered to source');
          const text = 'TASK_COMPLETION_UNKNOWN: w3-quiet inject=' + sent.inject_id + ' — no completion fact observed; pty_quiet='
            + (silence / 1000).toFixed(1) + 's; elapsed_since_inject=' + (elapsed / 1000).toFixed(1) + 's; consumption='
            + event.consumption.status + '; outcome protocol unavailable';
          assert.deepEqual(reply(capture, 'quiet/fast-pushed', response).pending.map(row => row.payload), [text]);
        } else {
          await until(() => String(daemon.stdout).includes('[OBSERVE] w3-quiet: pty_quiet NOT pushed to orchestrator'),
            'quiet observation suppressed for source');
          assert.deepEqual(reply(capture, 'quiet/default-source', await daemon.request(route)).pending, []);
        }
      });
    }
  },

  async 'CT-W3H-027'({ suite, capture }) {
    for (const [label, configured, floor] of [['default', undefined, 1000], ['extended', '2.5', 2500]]) {
      await using(suite, { prepare({ env }) {
        env.TELEPTY_IDLE_UNCONFIRMED_SETTLE_SECONDS = '0.05';
        if (configured !== undefined) env.TELEPTY_AUTO_REPORT_MIN_REAL_SECONDS = configured;
      } }, async daemon => {
        await ledgerReady(daemon);
        const sid = 'w3-ready-dwell';
        const route = sessions + '/' + sid;
        const owner = await daemon.websocket(route + '?owner=1');
        await until(() => owner.frames.some(frame => frame?.type === 'owner_token'), 'ready dwell owner accepted');
        const bus = await daemon.websocket('/api/bus');
        const injected = reply(capture, 'dwell/' + label + '-inject', await post(daemon, route + '/inject',
          { from: 'orchestrator', prompt: 'fixture ready dwell', no_enter: true }));
        assert.equal(injected.success, true);
        owner.socket.send(JSON.stringify({ type: 'ready' }));
        await until(() => String(daemon.stdout).includes('[OBSERVE] ' + sid + ' ready-frame observation deferred; awaiting submit verdict\n'),
          'ready frame defers until the submit dwell floor');
        const event = await until(() => bus.frames.find(frame => frame?.type === 'task_completion_unknown'
          && frame.inject_id === injected.inject_id && frame.observation?.emitted_via === 'ready-signal'
          && frame.tracking_result === 'observation_emitted'), 'deferred ready observation');
        assert.deepEqual([event.session_id, event.observation.kind, event.observation.trigger, event.completion_fact, event.terminal],
          [sid, 'legacy_ready_observed', 'ready_frame_legacy_unqualified', null, false]);
        assert(Number.isInteger(event.observation.elapsed_ms) && event.observation.elapsed_ms >= floor
          && event.observation.elapsed_ms < floor + 3000);
        capture('w3h/dwell/' + label + '-event', { frame: bus.wire[bus.frames.indexOf(event)] });
      });
    }
  },
};
