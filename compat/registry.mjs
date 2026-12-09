import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const subject = '@dmsdc-ai/aigentry-telepty';
const loopback = '127.0.0.1';

function pins(lockFile) {
  const result = new Map();
  const lock = JSON.parse(fs.readFileSync(lockFile));
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!location || entry.dev) continue;
    const name = location.split('node_modules/').at(-1);
    const { version, resolved, integrity } = entry;
    assert.match(name, /^(?:@[\w.-]+\/)?[\w.-]+$/);
    assert.match(version, /^[\w.-]+$/);
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
    const url = new URL(resolved);
    assert.equal(url.origin, 'https://registry.npmjs.org');
    assert.equal(url.href, `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`);
    const key = `${name}@${version}`;
    if (result.has(key)) assert.equal(result.get(key).integrity, integrity);
    result.set(key, { name, version, resolved, integrity });
  }
  return [...result.values()];
}

function tarball(directory, { integrity }) {
  return path.join(directory, Buffer.from(integrity.slice(7), 'base64').toString('hex') + '.tgz');
}

function verify(bytes, pin) {
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), pin.integrity,
    `Locked tarball integrity for ${pin.name}@${pin.version}`);
}

// Image build only. The runtime image has no need to contact npmjs.
export function prepareRegistry(lockFile, directory) {
  fs.mkdirSync(directory);
  for (const pin of pins(lockFile)) {
    const file = tarball(directory, pin);
    execFileSync('/usr/bin/curl', ['--fail', '--silent', '--show-error', '--proto', '=https',
      '--retry', '3', '--max-time', '60', '--output', file, pin.resolved]);
    verify(fs.readFileSync(file), pin);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.platform, 'linux', 'Registry preparation requires the Linux lifecycle image build');
  assert.equal(process.argv[2], '--prepare');
  prepareRegistry(...process.argv.slice(3, 5));
}

export async function openRegistry(archive, lockFile, directory) {
  const docs = new Map();
  const blobs = new Map();
  function add(file, name, version, integrity) {
    const bytes = fs.readFileSync(file);
    verify(bytes, { name, version, integrity });
    const manifest = JSON.parse(execFileSync('/usr/bin/tar', ['-xzOf', file, 'package/package.json']));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    const versions = docs.get(name) ?? {};
    const route = `/tarballs/${blobs.size}.tgz`;
    blobs.set(route, bytes);
    versions[version] = { ...manifest, dist: { integrity, route } };
    docs.set(name, versions);
  }
  for (const pin of pins(lockFile)) add(tarball(directory, pin), pin.name, pin.version, pin.integrity);
  const version = '0.11.4';
  const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
  add(archive, subject, version, integrity);

  let origin;
  const requests = [];
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.socket.remoteAddress !== loopback ||
        request.headers.host !== new URL(origin).host) {
      response.writeHead(403).end();
      return;
    }
    let route;
    try { route = decodeURIComponent(request.url); } catch { response.writeHead(400).end(); return; }
    if (blobs.has(route)) {
      requests.push(route);
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(blobs.get(route));
      return;
    }
    const name = route.slice(1);
    if (!docs.has(name)) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not in lock"}');
      return;
    }
    requests.push(name);
    const versions = Object.fromEntries(Object.entries(docs.get(name)).map(([version, manifest]) =>
      [version, { ...manifest, dist: { integrity: manifest.dist.integrity, tarball: origin + manifest.dist.route } }]));
    const latest = Object.keys(versions).at(-1);
    response.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ name, 'dist-tags': { latest }, versions }));
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  const { address, port } = server.address();
  assert.equal(address, loopback);
  assert.notEqual(port, 3848);
  origin = `http://${address}:${port}`;
  return { origin, port, requests, async close() {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}
