#!/usr/bin/env node

import { constants, createPublicKey, verify } from 'node:crypto';
import { request } from 'node:https';
import { pathToFileURL } from 'node:url';

const issuer = 'https://token.actions.githubusercontent.com';
const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
const jwksUrl = `${issuer}/.well-known/jwks`;
const runnerTokenHost = /^(?=[a-z0-9-]{1,63}\.)(?:pipelines(?:ghub[a-z]{2,16}[0-9]{1,4})?|run-actions-[0-9]+-azure-[a-z0-9]+)\.actions\.githubusercontent\.com$/;
const repository = 'dmsdc-ai/aigentry-telepty';
const ref = 'refs/heads/compat/1324-g2-public-surface';
const workflowRef = `${repository}/.github/workflows/compat.yml@${ref}`;
const jobKey = 'lifecycle-native';
const audience = 'urn:telepty:compat:1324:lifecycle-native';
const algorithm = 'RS256';
const requestTimeoutMs = 8_000;
const maxResponseBytes = 256 * 1024;
const maxTokenLength = 32 * 1024;
const clockSkewSeconds = 30;
const maxTokenLifetimeSeconds = 600;

const outcomes = Object.freeze({
  accepted: 'github-hosted-proof: accepted',
  unavailable: 'github-hosted-proof: unavailable',
  identity: 'github-hosted-proof: wrong identity',
  invalid: 'github-hosted-proof: invalid signed proof',
});

class ProofFailure extends Error {
  constructor(kind) {
    super(outcomes[kind]);
    this.kind = kind;
  }
}

function requireProof(condition, kind = 'invalid') {
  if (!condition) throw new ProofFailure(kind);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

function signedId(value) {
  // Preserve decimal strings. Only normalize numbers that are safe integers.
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  return isId(value) ? value : null;
}

function isSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

export function currentJob(env, platform) {
  requireProof(
    platform === 'darwin' &&
      env.RUNNER_OS === 'macOS' &&
      env.GITHUB_ACTIONS === 'true' &&
      env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_REF === ref &&
      env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_WORKFLOW_REF === workflowRef &&
      env.GITHUB_JOB === jobKey &&
      env.COMPAT_JOB_KEY === jobKey,
    'identity',
  );
  requireProof(
    isSha(env.GITHUB_SHA) &&
      isId(env.GITHUB_RUN_ID) &&
      isId(env.GITHUB_RUN_ATTEMPT) &&
      isId(env.COMPAT_CHECK_RUN_ID),
    'unavailable',
  );
  return {
    sha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    checkRunId: env.COMPAT_CHECK_RUN_ID,
  };
}

export function tokenRequestUrl(raw) {
  requireProof(
    typeof raw === 'string' && raw.length > 0 && !/[\\#\s\p{Cc}\p{Cf}]/u.test(raw),
    'unavailable',
  );
  const rawHost = /^https:\/\/([a-z0-9.-]+)(?::443)?(?=[/?]|$)/i.exec(raw)?.[1];
  const hostname = rawHost?.toLowerCase();
  requireProof(Boolean(hostname) && runnerTokenHost.test(hostname), 'unavailable');

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ProofFailure('unavailable');
  }
  requireProof(
    url.protocol === 'https:' &&
      url.hostname === hostname &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash,
    'unavailable',
  );

  // Keep GitHub's routing parameters and replace any preexisting audience.
  url.searchParams.set('audience', audience);
  return url;
}

export function tokenRequestConfiguration(env) {
  // HTTP debug output can include request internals.
  if (env.NODE_DEBUG || env.NODE_DEBUG_NATIVE) return { failureCode: 26 };

  const raw = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (raw === undefined || raw === '') return { failureCode: 27 };
  let url;
  try {
    url = tokenRequestUrl(raw);
  } catch (error) {
    if (!(error instanceof ProofFailure)) throw error;
    return { failureCode: 28 };
  }

  const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (bearer === undefined || bearer === '') return { failureCode: 29 };
  if (typeof bearer !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(bearer)) {
    return { failureCode: 30 };
  }
  return { failureCode: 0, url, bearer };
}

export function requireDirectResponse(response) {
  // node:https does not follow redirects. Reject before reading the body.
  if (response.statusCode !== 200) {
    response.destroy();
    throw new ProofFailure('unavailable');
  }
}

async function requestJson(url, headers = {}) {
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request(url, {
        method: 'GET',
        agent: false,
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(requestTimeoutMs),
        headers: { accept: 'application/json', ...headers },
      }, resolve);
      req.once('error', reject);
      req.end();
    });

    requireDirectResponse(response);

    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      requireProof(size <= maxResponseBytes, 'unavailable');
      chunks.push(chunk);
    }
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true })
      .decode(Buffer.concat(chunks, size)));
    requireProof(isObject(value), 'unavailable');
    return value;
  } catch {
    throw new ProofFailure('unavailable');
  }
}

function decodeSegment(segment) {
  requireProof(/^[A-Za-z0-9_-]+$/.test(segment));
  const bytes = Buffer.from(segment, 'base64url');
  requireProof(bytes.toString('base64url') === segment);
  return bytes;
}

function decodeObject(segment) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true })
    .decode(decodeSegment(segment)));
  requireProof(isObject(value));
  return value;
}

function authenticatedClaims(token, keys) {
  try {
    requireProof(typeof token === 'string' && token.length <= maxTokenLength);
    const segments = token.split('.');
    requireProof(segments.length === 3);
    const [headerSegment, payloadSegment, signatureSegment] = segments;
    const header = decodeObject(headerSegment);
    requireProof(
      header.alg === algorithm &&
        typeof header.kid === 'string' &&
        header.kid.length > 0 &&
        Object.keys(header).every(name => ['alg', 'kid', 'typ', 'x5t'].includes(name)) &&
        (header.typ === undefined || header.typ === 'JWT') &&
        // Accept GitHub's protected thumbprint metadata. Select the key by kid from the pinned JWKS.
        (header.x5t === undefined ||
          (typeof header.x5t === 'string' && header.x5t.length > 0)),
    );

    requireProof(Array.isArray(keys), 'unavailable');
    const matchingKeys = keys.filter(key => isObject(key) && key.kid === header.kid);
    requireProof(matchingKeys.length === 1);
    const [jwk] = matchingKeys;
    requireProof(
      jwk.kty === 'RSA' &&
        (jwk.use === undefined || jwk.use === 'sig') &&
        (jwk.alg === undefined || jwk.alg === algorithm) &&
        (jwk.key_ops === undefined ||
          (Array.isArray(jwk.key_ops) && jwk.key_ops.includes('verify'))) &&
        typeof jwk.n === 'string' &&
        typeof jwk.e === 'string',
    );
    const publicKey = createPublicKey({
      key: { kty: 'RSA', n: jwk.n, e: jwk.e },
      format: 'jwk',
    });
    requireProof(publicKey.asymmetricKeyDetails?.modulusLength >= 2048);
    requireProof(verify(
      'sha256',
      Buffer.from(`${headerSegment}.${payloadSegment}`, 'ascii'),
      { key: publicKey, padding: constants.RSA_PKCS1_PADDING },
      decodeSegment(signatureSegment),
    ));
    return decodeObject(payloadSegment);
  } catch (error) {
    if (error instanceof ProofFailure) throw error;
    throw new ProofFailure('invalid');
  }
}

export function verifyProof(token, keys, job, now) {
  const claims = authenticatedClaims(token, keys);
  const { iat, nbf, exp, aud } = claims;

  requireProof(
    claims.iss === issuer &&
      (aud === audience || (Array.isArray(aud) && aud.length === 1 && aud[0] === audience)),
  );
  requireProof(
    [now, iat, nbf, exp].every(value => Number.isSafeInteger(value) && value > 0) &&
      iat <= now + clockSkewSeconds &&
      nbf <= now + clockSkewSeconds &&
      exp > now &&
      exp > iat &&
      exp > nbf &&
      exp - iat <= maxTokenLifetimeSeconds,
  );
  requireProof(Object.hasOwn(claims, 'check_run_id'), 'unavailable');
  requireProof(
    isSha(job.sha) &&
      isId(job.runId) &&
      isId(job.runAttempt) &&
      isId(job.checkRunId) &&
      claims.repository === repository &&
      claims.ref === ref &&
      claims.event_name === 'push' &&
      claims.workflow_ref === workflowRef &&
      claims.sha === job.sha &&
      claims.workflow_sha === job.sha &&
      signedId(claims.run_id) === job.runId &&
      signedId(claims.run_attempt) === job.runAttempt &&
      signedId(claims.check_run_id) === job.checkRunId &&
      claims.runner_environment === 'github-hosted',
    'identity',
  );
}

async function main() {
  let failureCode = 20; // Local job context
  try {
    requireProof(process.argv.length === 2, 'identity');
    const env = process.env;
    const job = currentJob(env, process.platform);

    failureCode = 21; // Unexpected token request configuration failure
    const configuration = tokenRequestConfiguration(env);
    if (configuration.failureCode !== 0) {
      process.exitCode = configuration.failureCode;
      return;
    }
    const { url, bearer } = configuration;

    failureCode = 22; // Issuer discovery
    const discovery = await requestJson(discoveryUrl);
    requireProof(
      discovery.issuer === issuer && discovery.jwks_uri === jwksUrl,
      'unavailable',
    );
    failureCode = 23; // Signing key retrieval
    const { keys } = await requestJson(jwksUrl);
    requireProof(Array.isArray(keys) && keys.length > 0, 'unavailable');

    failureCode = 24; // Token request
    const result = await requestJson(url, { authorization: `Bearer ${bearer}` });
    requireProof(typeof result.value === 'string' && result.value.length > 0, 'unavailable');
    failureCode = 25; // Signature and claim verification
    verifyProof(result.value, keys, job, Math.floor(Date.now() / 1000));
    process.stdout.write(`${outcomes.accepted}\n`);
  } catch {
    process.exitCode = failureCode;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
