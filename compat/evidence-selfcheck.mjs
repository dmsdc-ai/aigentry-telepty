import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createEvidence } from './evidence.mjs';

const escapePattern = value => value.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');

// The tag-control harness's previous literal matcher, used as the byte-equivalence oracle.
function regexOracle() {
  const replacements = new Map();
  let literalPattern;
  return {
    remember(bytes, replacement) {
      if (replacements.has(bytes)) return;
      replacements.set(bytes, replacement);
      literalPattern = undefined;
    },
    replace(input) {
      if (replacements.size === 0) return input;
      literalPattern ??= new RegExp([...replacements.keys()].sort((a, b) => b.length - a.length)
        .map(escapePattern).join('|'), 'g');
      return input.replace(literalPattern, value => replacements.get(value));
    },
  };
}

function checkEvidence() {
  const root = '/fixture-oracle-root';
  const prefix = root + '/longer-secret';
  const contained = 'outside-' + root;
  const escaped = 'fixture quotes " and \\ newline\n雪 %';
  const pemBody = 'PEM_DUMMY_LINE_1234567';
  const pem = '-----BEGIN TEST KEY-----\r\n' + pemBody + '\r\n-----END TEST KEY-----';
  const bearer = 'opaque-fixture-bearer-q4v';
  const discovered = 'discoveredFixtureToken76543';
  const profile = 'tpc1.123.' + 'x'.repeat(43);
  const lockToken = 'a'.repeat(32);
  const lock = JSON.stringify({ pid: 42, token: lockToken, started_at: 'fixture-time' });
  const spellings = value => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)];
  const registered = [root, prefix, contained, escaped, pem, pemBody, 'Bearer ' + bearer, bearer];
  const prohibited = new Set([...registered, discovered, profile, lockToken].flatMap(spellings));
  const fragments = [
    prefix, root, contained, ...spellings(escaped), pem, ...spellings(pemBody), 'Bearer ' + bearer, bearer,
    prefix + root + bearer, 'authorization="' + discovered + '"', profile, lock,
    Buffer.from([0, 0x1b, 0x80, 0xff, 0xc3, 0x28]), ' | noise | ',
  ].map(fragment => Buffer.from(fragment));
  const actual = createEvidence([root]);
  const oracle = createEvidence([root], { makeMatcher: regexOracle });
  for (const literal of registered) {
    actual.registerSecret(literal);
    oracle.registerSecret(literal);
  }
  function check(payload, label, expected) {
    const scrubbed = actual.scrubBytes(payload);
    assert(scrubbed.equals(oracle.scrubBytes(payload)), 'Scrubber diverged from the oracle for ' + label);
    if (expected !== undefined) assert(scrubbed.equals(Buffer.from(expected)), 'Unexpected bytes for ' + label);
    for (const literal of prohibited) {
      assert(!scrubbed.includes(Buffer.from(literal)), 'Scrubber left a fixture literal in ' + label);
    }
  }
  check(Buffer.from(prefix + root + contained), 'overlapping and adjacent literals', '<redacted><scratch><redacted>');
  check(Buffer.from(lock), 'lock record', '"<redacted>"');
  check(Buffer.from(JSON.stringify({ token: discovered })), 'learned JSON field', '{"token":"<redacted>"}');
  check(Buffer.from(profile), 'learned profile token', '<redacted>');

  const windowsRoot = 'Q:\\Fixture Scratch\\cross-oracle';
  const windowsActual = createEvidence([windowsRoot]);
  const windowsOracle = createEvidence([windowsRoot], { makeMatcher: regexOracle });
  let windowsSpelling = windowsRoot;
  for (let depth = 0; depth <= 3; depth++) {
    const payload = Buffer.concat([Buffer.from([0, 0x1b, 0xff]), Buffer.from(windowsSpelling)]);
    const expected = Buffer.concat([Buffer.from([0, 0x1b, 0xff]), Buffer.from('<scratch>')]);
    assert(windowsActual.scrubBytes(payload).equals(expected), 'Windows scratch spelling at depth ' + depth);
    assert(windowsOracle.scrubBytes(payload).equals(expected), 'Windows oracle spelling at depth ' + depth);
    windowsSpelling = JSON.stringify(windowsSpelling).slice(1, -1);
  }

  let seed = 0x51ab19d3;
  function next() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  }
  for (let i = 0; i < 384; i++) {
    const literal = 'fixture-generated-' + next().toString(16) + '-' + i;
    actual.registerSecret(literal);
    oracle.registerSecret(literal);
    prohibited.add(literal);
    const parts = [Buffer.from(literal), Buffer.from([0, next() & 255, 0xff])];
    const length = 3 + next() % 16;
    for (let j = 0; j < length; j++) parts.push(fragments[next() % fragments.length]);
    check(Buffer.concat(parts), 'seeded payload ' + i);
  }
  for (const roots of [[], ['']]) {
    const payload = Buffer.from([0, 0x80, 0xff]);
    assert(createEvidence(roots).scrubBytes(payload).equals(createEvidence(roots, { makeMatcher: regexOracle }).scrubBytes(payload)),
      'Scrubber diverged for an empty matcher or literal');
  }
  const emptyRegistryPayload = Buffer.from([0, 0x80, 0xff]);
  assert(createEvidence([]).scrubBytes(emptyRegistryPayload).equals(emptyRegistryPayload),
    'An empty matcher must preserve evidence bytes');
  console.log('Evidence scrubber self-check passed (384 seeded payloads plus fixed controls)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkEvidence();
