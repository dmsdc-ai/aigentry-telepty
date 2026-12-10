import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenRequestConfiguration } from './github-hosted-proof.mjs';
import { hostedProofFailureMessage } from './lifecycle-native.mjs';

const urlKey = 'ACTIONS_ID_TOKEN_REQUEST_URL';
const bearerKey = 'ACTIONS_ID_TOKEN_REQUEST_TOKEN';
const valid = {
  [urlKey]: 'https://pipelines.actions.githubusercontent.com/oidctoken?audience=fixture',
  [bearerKey]: 'synthetic.fixture',
};

test('classifies request configuration without making requests', () => {
  const cases = [
    [{ NODE_DEBUG: 'http' }, 26],
    [{ NODE_DEBUG_NATIVE: 'http' }, 26],
    [{ [urlKey]: undefined }, 27],
    [{ [urlKey]: '' }, 27],
    [{ [urlKey]: 'not a URL' }, 28],
    [{ [urlKey]: 'https://pipelines.actions.githubusercontent.com.example.invalid/oidctoken' }, 28],
    [{ [urlKey]: 'http://pipelines.actions.githubusercontent.com/oidctoken' }, 28],
    [{ [bearerKey]: undefined }, 29],
    [{ [bearerKey]: '' }, 29],
    [{ [bearerKey]: 'synthetic fixture' }, 30],
    [{ [bearerKey]: 'synthetic\r\nfixture' }, 30],
  ];
  for (const [overrides, failureCode] of cases) {
    const result = tokenRequestConfiguration({ ...valid, ...overrides });
    assert.deepEqual(Object.keys(result), ['failureCode']);
    assert.equal(result.failureCode, failureCode);
  }
  const result = tokenRequestConfiguration(valid);
  assert.equal(result.failureCode, 0);
  assert.ok(result.url.searchParams.get('audience') === 'urn:telepty:compat:1324:lifecycle-native');
  assert.ok(result.bearer === valid[bearerKey]);
});

test('accepts only the intended raw HTTPS runner token authorities', () => {
  const suffix = 'actions.githubusercontent.com';
  const modern = `run-actions-42-azure-fixture9.${suffix}`;

  for (const authority of [
    `pipelines.${suffix}`,
    `pipelinesghubeus13.${suffix}`,
    modern,
    `${modern.toUpperCase()}:443`,
  ]) {
    const result = tokenRequestConfiguration({
      ...valid,
      [urlKey]: `https://${authority}/oidctoken?route=fixture&audience=other`,
    });
    assert.equal(result.failureCode, 0);
    assert.ok(result.url.hostname === authority.toLowerCase().replace(/:443$/, ''));
    assert.ok(result.url.searchParams.get('route') === 'fixture');
    assert.deepEqual(result.url.searchParams.getAll('audience'), [
      'urn:telepty:compat:1324:lifecycle-native',
    ]);
  }

  for (const raw of [
    `http://${modern}/oidctoken`,
    `https://${modern}:8443/oidctoken`,
    `https://${modern}:/oidctoken`,
    `https://@${modern}/oidctoken`,
    `https://user:fixture@${modern}/oidctoken`,
    `https://${modern}/oidctoken#`,
    `https:///${modern}/oidctoken`,
    `https://${modern}\\oidctoken`,
    `https://run-actions-4\t2-azure-fixture9.${suffix}/oidctoken`,
    ` https://${modern}/oidctoken`,
    `https://${modern}/oidctoken\u200b`,
    `https://%72un-actions-42-azure-fixture9.${suffix}/oidctoken`,
    `https://run-actions-aa-azure-fixture9.${suffix}/oidctoken`,
    `https://run-actions-42-azure-fixture-9.${suffix}/oidctoken`,
    `https://run-actions-42-azure-${'a'.repeat(64)}.${suffix}/oidctoken`,
    `https://run-actions-42-azure-fixture9.extra.${suffix}/oidctoken`,
    `https://${modern}.example.invalid/oidctoken`,
    `https://${modern}./oidctoken`,
    `https://unrelated.${suffix}/oidctoken`,
  ]) {
    const result = tokenRequestConfiguration({ ...valid, [urlKey]: raw });
    assert.deepEqual(Object.keys(result), ['failureCode']);
    assert.equal(result.failureCode, 28);
  }
});

test('maps known exits to static messages and preserves the generic fallback', () => {
  const prefix = 'Precondition: provider-authenticated hosted macOS job proof failed';
  const suffixes = new Map([
    [20, ' during local job context validation'],
    [21, ' during token request configuration'],
    [22, ' during issuer discovery'],
    [23, ' during signing key retrieval'],
    [24, ' during the token request'],
    [25, ' during signature and claim verification'],
    [26, ': debug flags are enabled'],
    [27, ': token request URL is missing'],
    [28, ': token request URL was rejected'],
    [29, ': token request bearer is missing'],
    [30, ': token request bearer format was rejected'],
  ]);
  for (const [code, suffix] of suffixes) {
    assert.equal(hostedProofFailureMessage(code), `${prefix}${suffix}`);
  }
  for (const code of [0, 1, 31, 255, null, undefined, '26']) {
    assert.equal(hostedProofFailureMessage(code), prefix);
  }
});
