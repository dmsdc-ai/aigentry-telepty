import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLaunchdDomain } from './lifecycle-native.mjs';

const valid = [
  'system\t= {',
  '\t   type\t=\tsystem',
  '\thandle = 0',
  '\tservice count = 1',
  '\tproperties = flag one | flag two',
  '\tservices = {',
  '\t\t  -\t -1   example.synthetic.worker',
  '\t}',
  '\tdefault environment = {}',
  '\tenvironment = {',
  '\t\t  HOME\t=>\t/fixture/home',
  '\t\tPATH => /fixture/bin',
  '\t}',
  '}',
].join('\n');
const read = (output, scope = 'system') =>
  readLaunchdDomain(output, scope, setting => setting === '/fixture/home');

test('reads the complete scoped envelope with padded columns', () => {
  assert.deepEqual(read(valid), {
    blocks: 2, variables: 2, services: 1, matchingKinds: [], parsed: true,
    reason: null, registrationPresent: false,
  });
  const gui = valid.replace('system\t= {', 'gui/42 = {').replace('=\tsystem', '=\tlogin');
  assert.equal(read(gui, 'gui/42').parsed, true);
  assert.equal(read(gui, 'gui/43').reason, 'header');
});

test('rejects partial, ambiguous, or unrecognized structure with fixed reasons', () => {
  for (const [output, reason] of [
    [valid.slice(0, -2), 'footer'],
    [valid.replace('\tservices = {', '  services = {'), 'indentation'],
    [valid.replace('\t}\n}', '}'), 'unclosed-block'],
    [valid.replace('=\tsystem', '=\tgui'), 'type-field'],
    [valid.replace('handle = 0', 'handle = opaque'), 'handle-field'],
    [valid.replace('service count = 1', 'service count = opaque'), 'service-count-field'],
    [valid.replace('service count = 1', 'service count = 0'), 'service-count-mismatch'],
    [valid.replace('services = {', 'other = {'), 'services-block-missing'],
    [valid.replace('-\t -1', 'PID STATUS'), 'service-row'],
    [valid.replace('handle = 0', 'handle = 0\n\thandle = 0'), 'top-level-field'],
    [valid.replace('handle = 0', 'handle = 0\n\thandle = {}'), 'top-level-block'],
    [valid.replace('PATH =>', 'PATH ='), 'environment-row'],
    [valid.replace('\tdefault environment = {}', '\tother = {\n\t\tenvironment = opaque\n\t}'), 'nested-row'],
    [valid.replace('\tdefault environment = {}', '\tother = {\n\t\tenvironment = {}\n\t}'), 'nested-block'],
    [valid.slice(0, valid.indexOf('\tdefault environment')) + '}', 'environment-block-missing'],
  ]) {
    const result = read(output);
    assert.equal(result.parsed, false);
    assert.equal(result.reason, reason);
  }
});

test('retains fixed registration and environment findings', () => {
  const output = valid.replace('example.synthetic.worker', 'com.aigentry.telepty')
    .replace('/fixture/home', 'relative')
    .replace('PATH => /fixture/bin', 'HOST => invented\n\t\tTELEPTY_FIXTURE => a {value}\n\t\tDYLD_FIXTURE =>');
  const result = read(output);
  assert.equal(result.parsed, true);
  assert.equal(result.registrationPresent, true);
  assert.deepEqual(result.matchingKinds, ['bind', 'home', 'loader', 'telepty']);
});
