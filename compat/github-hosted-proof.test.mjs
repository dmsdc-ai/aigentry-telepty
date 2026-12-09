import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  currentJob,
  requireDirectResponse,
  tokenRequestUrl,
  verifyProof,
} from './github-hosted-proof.mjs';

const now = 1_632_493_567;
const sha = 'a'.repeat(40);
const repository = 'dmsdc-ai/aigentry-telepty';
const ref = 'refs/heads/compat/1324-g2-public-surface';
const workflowRef = `${repository}/.github/workflows/compat.yml@${ref}`;
const audience = 'urn:telepty:compat:1324:lifecycle-native';
const env = {
  RUNNER_OS: 'macOS',
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: repository,
  GITHUB_REF: ref,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_WORKFLOW_REF: workflowRef,
  GITHUB_WORKFLOW_SHA: sha,
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '2',
  GITHUB_JOB: 'lifecycle-native',
  COMPAT_JOB_KEY: 'lifecycle-native',
  COMPAT_CHECK_RUN_ID: '456',
};
const job = currentJob(env, 'darwin');
const claims = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: audience,
  iat: now,
  nbf: now - 600,
  exp: now + 300,
  repository,
  ref,
  event_name: 'push',
  workflow_ref: workflowRef,
  workflow_sha: sha,
  sha,
  run_id: '123',
  run_attempt: '2',
  check_run_id: 456,
  runner_environment: 'github-hosted',
};

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }];
const header = { typ: 'JWT', alg: 'RS256', kid: 'fixture', x5t: 'example-thumbprint' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function jwt(payload) {
  const input = `${encode(header)}.${encode(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
}

const invalid = { message: 'github-hosted-proof: invalid signed proof' };
const identity = { message: 'github-hosted-proof: wrong identity' };
const unavailable = { message: 'github-hosted-proof: unavailable' };

test('accepts matching RS256 claims with x5t and GitHub-style nbf backdating', () => {
  assert.doesNotThrow(() => verifyProof(jwt(claims), keys, job, now));
});

test('rejects a corrupted signature and invalid timestamps', () => {
  const [head, body, signature] = jwt(claims).split('.');
  const bytes = Buffer.from(signature, 'base64url');
  bytes[0] ^= 1;
  assert.throws(() => verifyProof(`${head}.${body}.${bytes.toString('base64url')}`,
    keys, job, now), invalid);

  for (const patch of [
    { iat: now - 300, exp: now },
    { iat: now + 31 },
    { nbf: now + 31 },
    { exp: now + 601 },
  ]) {
    assert.throws(() => verifyProof(jwt({ ...claims, ...patch }), keys, job, now), invalid);
  }
});

test('rejects wrong or absent job proof', () => {
  for (const patch of [
    { repository: 'example/other' },
    { run_id: '124' },
    { run_attempt: '3' },
    { check_run_id: '457' },
  ]) {
    assert.throws(() => verifyProof(jwt({ ...claims, ...patch }), keys, job, now), identity);
  }
  assert.throws(() => currentJob({ ...env, COMPAT_JOB_KEY: 'cross' }, 'darwin'), identity);
  assert.throws(() => currentJob({ ...env, COMPAT_CHECK_RUN_ID: '' }, 'darwin'), unavailable);
  assert.throws(() => verifyProof(jwt({ ...claims, check_run_id: undefined }),
    keys, job, now), unavailable);
  assert.throws(() => verifyProof(undefined, keys, job, now), invalid);
  assert.throws(() => tokenRequestUrl(undefined), unavailable);
});

test('pins the bearer destination and rejects redirect responses offline', () => {
  for (const host of [
    'pipelines.actions.githubusercontent.com',
    'pipelinesghubeus13.actions.githubusercontent.com',
  ]) {
    const url = tokenRequestUrl(`https://${host}/oidctoken?audience=other`);
    assert.equal(url.hostname, host);
    assert.deepEqual(url.searchParams.getAll('audience'), [audience]);
  }

  for (const url of [
    'https://pipelines.actions.githubusercontent.com.example.test/oidctoken',
    'https://pipelines.other.actions.githubusercontent.com/oidctoken',
    'https://other.actions.githubusercontent.com/oidctoken',
    'http://pipelines.actions.githubusercontent.com/oidctoken',
    'https://user@pipelines.actions.githubusercontent.com/oidctoken',
    'https://pipelines.actions.githubusercontent.com:8443/oidctoken',
    'https://pipelines.actions.githubusercontent.com/oidctoken#',
  ]) {
    assert.throws(() => tokenRequestUrl(url), unavailable);
  }

  assert.doesNotThrow(() => requireDirectResponse({ statusCode: 200 }));
  for (const statusCode of [301, 302, 303, 307, 308]) {
    let destroyed = false;
    assert.throws(() => requireDirectResponse({
      statusCode,
      get headers() { assert.fail('Redirect headers must not be read'); },
      destroy() { destroyed = true; },
    }), unavailable);
    assert.equal(destroyed, true);
  }
});
