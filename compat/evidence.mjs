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
function literalTrie() {
  const node = () => ({ children: new Map(), replacement: undefined });
  const root = node();
  return {
    remember(literal, replacement) {
      let current = root;
      for (let i = 0; i < literal.length; i++) {
        const byte = literal.charCodeAt(i);
        let child = current.children.get(byte);
        if (!child) {
          child = node();
          current.children.set(byte, child);
        }
        current = child;
      }
      if (current.replacement !== undefined) return false;
      current.replacement = replacement;
      return true;
    },
    replace(input) {
      // Visit only descendants of the current byte prefix. Keep the deepest match.
      const empty = root.replacement ?? (root.children.size === 0 ? 'undefined' : undefined);
      let chunks, copied = 0;
      for (let start = 0; start <= input.length;) {
        let current = root;
        let replacement = empty, end = start;
        for (let i = start; i < input.length; i++) {
          current = current.children.get(input.charCodeAt(i));
          if (!current) break;
          if (current.replacement !== undefined) {
            replacement = current.replacement;
            end = i + 1;
          }
        }
        if (replacement === undefined) {
          start++;
          continue;
        }
        chunks ??= [];
        chunks.push(input.slice(copied, start), replacement);
        copied = end;
        // The old global expression advances one byte after an empty match.
        start = end === start ? start + 1 : end;
      }
      if (!chunks) return input;
      chunks.push(input.slice(copied));
      return chunks.join('');
    },
  };
}

export function evidenceSecrets(...roots) {
  return createEvidence(roots);
}

export function createEvidence(roots, { makeMatcher = literalTrie, measure = false } = {}) {
  const matcher = makeMatcher();
  const stats = measure ? { literals: 0, scrubCalls: 0, registerMs: 0, buildMs: 0, replaceMs: 0, scrubMs: 0 } : null;
  function updateMatcher(metric, action) {
    if (!stats) return action();
    const started = performance.now();
    try { return action(); }
    finally { stats[metric] += performance.now() - started; }
  }
  const binary = value => Buffer.from(value).toString('latin1');
  function remember(value, replacement) {
    for (const spelling of new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])) {
      const bytes = binary(spelling);
      if (updateMatcher('registerMs', () => matcher.remember(bytes, replacement)) && stats) stats.literals++;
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
    const started = stats ? performance.now() : 0;
    if (stats) stats.scrubCalls++;
    // Latin-1 provides a reversible byte-to-character mapping, including NUL, ANSI and OSC.
    const input = registerOutput(bytes);
    // Drop the lock record as a unit when a daemon diagnostic or structured dump exposes it.
    const withoutLocks = input.replace(/\{\s*["']?pid["']?\s*:\s*\d+\s*,\s*["']?token["']?\s*:\s*["'][0-9a-f]{32}["']\s*,\s*["']?started_at["']?\s*:\s*["'][^"']+["']\s*\}/g,
      '"' + redacted + '"');
    if (matcher.prepare) updateMatcher('buildMs', () => matcher.prepare());
    const replacing = stats ? performance.now() : 0;
    const output = matcher.replace(withoutLocks);
    if (stats) stats.replaceMs += performance.now() - replacing;
    const result = Buffer.from(output, 'latin1');
    if (stats) stats.scrubMs += performance.now() - started;
    return result;
  }
  const scrubText = value => scrubBytes(Buffer.from(value)).toString('utf8');
  return { registerSecret, registerFields, registerJson, registerOutput, scrubBytes, scrubText,
    ...(stats && { evidenceMetrics: () => ({ ...stats }) }) };
}
