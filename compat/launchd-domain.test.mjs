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
  const wrongScope = read(gui, 'gui/43');
  assert.equal(wrongScope.reason, 'header');
  assert.equal(Object.hasOwn(wrongScope, 'rowKind'), false);
});

test('separates structural indentation from service-table padding', () => {
  const nested = valid.replace('\tdefault environment = {}', [
    '\tresources = {',
    '\t\tgroup = {',
    '\t\t\titem = {}',
    '\t\t}',
    '\t\tsibling = {}',
    '\t}',
    '\tdefault environment = {}',
  ].join('\n')).replace('  -\t -1   example.synthetic.worker', '  42\t -1   example.synthetic.worker');
  for (const width of [2, 4, 8]) {
    const spaces = nested.replace(/^(\t+) */gm, (_, tabs) => ' '.repeat(tabs.length * width));
    assert.deepEqual(read(spaces), read(valid));
  }
  const mixed = nested
    .replace('\tresources = {', '        resources = {')
    .replace('\t\tgroup = {', '\t        group = {')
    .replace('\t\t\titem = {}', '                \titem = {}')
    .replace('\t\t}', '                }')
    .replace('\t\t  42', '\t\t \t\t  42');
  assert.equal(read(nested).parsed, true);
  assert.deepEqual(read(mixed), read(valid));
});

test('rejects partial, ambiguous, or unrecognized structure with fixed reasons', () => {
  for (const [output, reason] of [
    [valid.slice(0, -2), 'footer'],
    [valid.replace('\thandle = 0', 'handle = 0'), 'missing-indent'],
    [valid.replace('\thandle = 0', '  handle = 0'), 'invalid-child-indent'],
    [valid.replace('\thandle = 0', '\t\thandle = 0'), 'invalid-child-indent'],
    [valid.replace('\t\tPATH =>', '\tPATH =>'), 'invalid-child-indent'],
    [valid.replace('\t}\n\tdefault', '\t\t}\n\tdefault'), 'invalid-close-indent'],
    [valid.replace('\t}\n}', '\t}\n\t}\n}'), 'invalid-close-indent'],
    [valid.replace('\tdefault environment = {}', '\t default environment = {}'), 'invalid-block-indent'],
    [valid.replace('\tdefault environment = {}', '\tother = {\n\t\ttype = system\n\t}'), 'nested-row'],
    [valid.replace('\tdefault environment = {}', '\tother = {\n\t\tHOME => /fixture/home\n\t}'), 'nested-row'],
    [valid.replace('\t\t  -\t -1   example.synthetic.worker', '\t\t\tHOME => /fixture/home'), 'service-row'],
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
    if (reason !== 'invalid-child-indent') {
      for (const key of ['stackDepth', 'expectedChildColumn', 'observedColumn', 'rowKind']) {
        assert.equal(Object.hasOwn(result, key), false);
      }
    }
  }
});

test('classifies rejected rows with fixed labels and no input text', () => {
  for (const scope of ['system', 'gui/42']) {
    for (const [row, rowKind] of [
      ['handle = 987654', 'handle'],
      ['properties\t=\tSENTINEL | flag', 'properties-scalar'],
      ['services = {', 'services'],
      ['environment = {}', 'environment'],
      ['inherited environment = {', 'environment'],
      ['default environment = {}', 'environment'],
      ['properties = {', 'other-block'],
      ['SENTINEL environment = {}', 'other-block'],
      ['SENTINEL_KEY => /private/SENTINEL', 'environment-mapping'],
      ['handle =>', 'environment-mapping'],
      ['handle suffix = SENTINEL', 'other-assignment'],
      ['services = SENTINEL', 'other-assignment'],
      ['SENTINEL_KEY =>bad', 'unknown'],
      ['SENTINEL', 'unknown'],
    ]) {
      // A shallower services opener would redefine the top-level column.
      const shallow = rowKind === 'services'
        ? [['\tSENTINEL = {', '\t' + row, '\t}'], 1, 16, 8]
        : [['  ' + row], 0, 8, 2];
      for (const [lines, stackDepth, expectedChildColumn, observedColumn] of [
        shallow,
        [['\t \t' + row], 0, 8, 16],
      ]) {
        const output = [scope + ' = {', ...lines, '\tservices = {}', '}'].join('\n');
        const result = read(output, scope);
        const expected = {
          blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
          reason: 'invalid-child-indent', stackDepth, expectedChildColumn,
          observedColumn, rowKind, registrationPresent: false,
        };
        assert.deepEqual(Reflect.ownKeys(result), Reflect.ownKeys(expected));
        assert.deepEqual(result, expected);
        assert.equal(JSON.stringify(result), JSON.stringify(expected));
        assert.doesNotMatch(JSON.stringify(result), /SENTINEL|987654|private|gui\/42/);
      }
    }
  }
});

test('keeps nested block names private on child-indent failure', () => {
  const output = valid.replace('\thandle = 0', '\tSENTINEL = {\n\tSENTINEL_CHILD = {}');
  assert.deepEqual(read(output), {
    blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
    reason: 'invalid-child-indent', stackDepth: 1, expectedChildColumn: 16,
    observedColumn: 8, rowKind: 'other-block', registrationPresent: false,
  });
});

test('reports fixed child-indent details for a rejected environment row', () => {
  const output = valid.replace('\t\tPATH => /fixture/bin', '\tINVENTED_KEY => invented-value');
  const result = read(output);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    blocks: 2,
    variables: 1,
    services: 1,
    matchingKinds: [],
    parsed: false,
    reason: 'invalid-child-indent',
    stackDepth: 1,
    expectedChildColumn: 16,
    observedColumn: 8,
    rowKind: 'environment-mapping',
    registrationPresent: false,
  });
});

test('retains fixed registration and environment findings', () => {
  const output = valid.replace('example.synthetic.worker', 'com.aigentry.telepty')
    .replace('/fixture/home', 'relative')
    .replace('PATH => /fixture/bin', 'HOST => invented\n\t\tTELEPTY_FIXTURE => a {value}\n\t\tDYLD_FIXTURE =>');
  const result = read(output);
  assert.equal(result.parsed, true);
  assert.equal(result.registrationPresent, true);
  assert.equal(Object.hasOwn(result, 'rowKind'), false);
  assert.deepEqual(result.matchingKinds, ['bind', 'home', 'loader', 'telepty']);
});
