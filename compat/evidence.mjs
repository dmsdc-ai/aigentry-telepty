import assert from 'node:assert/strict';

const redacted = '<redacted>';
const scratch = '<scratch>';
const credentialFields = new Set([
  'authorization', 'token', 'authtoken', 'hosttoken', 'sessiontoken', 'mailboxtoken', 'ownertoken',
  'bearer', 'jwt', 'challenge', 'daemonchallenge', 'streamchallenge', 'nonce', 'sessionnonce', 'provenancenonce',
  'readinessnonce', 'tokenverifier', 'endpointkey', 'wrapperinstance',
  'signature', 'assertion', 'principalproof', 'inputpolicycapability',
  'publickeyspki', 'privatekey', 'privatekeypkcs8',
  'xteleptyprincipal', 'xteleptyinputpolicycapability',
  'xteleptytoken', 'xteleptysessiontoken', 'xteleptyownertoken', 'xteleptyclienttoken',
  'teleptysessiontoken', 'teleptysessionnonce', 'teleptyauthtoken',
]);
const escapePattern = value => value.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');

export function evidenceSecrets(...roots) {
  const replacements = new Map();
  let literalPattern;
  const binary = value => Buffer.from(value).toString('latin1');
  function remember(value, replacement) {
    for (const spelling of new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])) {
      const bytes = binary(spelling);
      if (!replacements.has(bytes)) {
        replacements.set(bytes, replacement);
        literalPattern = undefined;
      }
    }
  }
  for (const root of roots) remember(root, scratch);

  function registerSecret(value) {
    assert(typeof value === 'string' || Buffer.isBuffer(value), 'Expected a string or Buffer credential');
    const secret = value.toString();
    if (!secret || secret === redacted) return value;
    remember(secret, redacted);
    if (secret.startsWith('-----BEGIN ')) {
      for (const line of secret.split(/\r?\n/)) {
        if (line && !line.startsWith('-----')) remember(line, redacted);
      }
    }
    if (secret.startsWith('Bearer ')) remember(secret.slice(7), redacted);
    return value;
  }

  function registerFields(object) {
    if (!object || typeof object !== 'object') return;
    for (const [name, value] of Object.entries(object)) {
      if (name === 'lock' && value?.contents && typeof value.contents === 'object') {
        registerSecret(JSON.stringify(value.contents));
      }
      if (typeof value === 'string' && credentialFields.has(name.toLowerCase().replace(/[-_]/g, ''))) {
        registerSecret(value);
      } else if (value && typeof value === 'object') {
        registerFields(value);
      }
    }
  }
  function registerJson(bytes) {
    let value;
    try { value = JSON.parse(bytes.toString('utf8')); } catch { return; }
    registerFields(value);
  }

  function registerOutput(bytes) {
    registerJson(bytes);
    const input = Buffer.from(bytes).toString('latin1');
    // CLI-owned registration and signing can keep credentials entirely in a child. Learn
    // those if they surface in a dump, including an error that never produced JSON at ingress.
    for (const match of input.matchAll(/(?<![\w-])([\w-]{1,48})\\?["']?\s*[:=]\s*\\?["']?(?:Bearer )?([A-Za-z0-9_.-]{16,})/g)) {
      if (credentialFields.has(match[1].toLowerCase().replace(/[-_]/g, ''))) registerSecret(match[2]);
    }
    // The tag's session bearer, profile token, and signed assertion are recognizable even without field names.
    for (const match of input.matchAll(/(?<![\w.-])(?:[\w-]{22}\.[\w-]{43}|tpc1\.\d+\.[\w-]{43}|v1\.[\w-]{40,}\.[\w-]{86})(?![\w.-])/g)) {
      registerSecret(match[0]);
    }
    return input;
  }

  function scrubBytes(bytes) {
    // Latin-1 provides a reversible byte-to-character mapping, including NUL, ANSI and OSC.
    const input = registerOutput(bytes);
    // Drop the lock record as a unit when a daemon diagnostic or structured dump exposes it.
    const withoutLocks = input.replace(/\{\s*["']?pid["']?\s*:\s*\d+\s*,\s*["']?token["']?\s*:\s*["'][0-9a-f]{32}["']\s*,\s*["']?started_at["']?\s*:\s*["'][^"']+["']\s*\}/g,
      '"' + redacted + '"');
    literalPattern ??= new RegExp([...replacements.keys()].sort((a, b) => b.length - a.length)
      .map(escapePattern).join('|'), 'g');
    return Buffer.from(withoutLocks.replace(literalPattern, value => replacements.get(value)), 'latin1');
  }
  const scrubText = value => scrubBytes(Buffer.from(value)).toString('utf8');
  return { registerSecret, registerFields, registerJson, registerOutput, scrubBytes, scrubText };
}
