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
      for (const key of ['stackDepth', 'expectedChildColumn', 'observedColumn', 'rowKind', 'assignment']) {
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
        if (scope === 'system' && observedColumn === 16 && rowKind === 'other-assignment') {
          const reserved = row.startsWith('services');
          expected.assignment = {
            role: reserved ? 'reserved' : 'optional', duplicate: false, blockConflict: reserved,
            pattern: 'mixed-tab-stop',
            alignment: 'next-level',
            widthSource: 'services-opener', corrected: reserved ? 'top-level-block' : 'type-field',
          };
        }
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

test('distinguishes ten scalar collisions across three column-16 prefixes without accepting them', () => {
  const required = ['type = system', 'handle = 0', 'service count = 0', 'services = {}', 'environment = {}'];
  for (const [row, replaces, role, corrected, duplicate = false, blockConflict = false] of [
    [required[0], 0, 'required-type', 'valid'],
    [required[2], 2, 'required-count', 'valid'],
    ['state = active', -1, 'optional', 'valid'],
    ['bad_key = x', -1, 'invalid', 'top-level-field'],
    ['environment = x', -1, 'reserved', 'top-level-field', false, true],
    ['type = gui', 0, 'required-type', 'type-field'],
    ['service count = x', 2, 'required-count', 'service-count-field'],
    ['service count = 1', 2, 'required-count', 'service-count-mismatch'],
    [required[0], -1, 'required-type', 'top-level-field', true],
    ['services = x', -1, 'reserved', 'top-level-block', false, true],
  ]) {
    const rest = required.filter((_, index) => index !== replaces).map(line => '\t' + line);
    const fixture = indent => ['system = {', indent + row, ...rest, '}'].join('\n');
    for (const column of [8, 15]) {
      const control = read(fixture(' '.repeat(column)));
      assert.equal(control.parsed, corrected === 'valid');
      assert.equal(control.reason, corrected === 'valid' ? null : corrected);
      assert.equal(Object.hasOwn(control, 'assignment'), false);
    }
    for (const [indent, pattern] of [
      ['\t\t', 'tabs'], ['\t \t', 'mixed-tab-stop'], [' '.repeat(16), 'spaces'],
    ]) {
      assert.deepEqual(read(fixture(indent)), {
        blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
        reason: 'invalid-child-indent', stackDepth: 0, expectedChildColumn: 8,
        observedColumn: 16, rowKind: 'other-assignment', registrationPresent: false,
        assignment: { role, duplicate, blockConflict, pattern, alignment: 'next-level',
          widthSource: 'services-opener', corrected },
      });
    }
  }
});

test('isolates replay callbacks, findings and subsequent malformed rows', () => {
  const prefix = ['system = {', '\ttype = system', '\thandle = 0', '\tservice count = 1',
    '\tenvironment = {', '\t\tHOME => /SENTINEL/before', '\t}',
    '\t\t secret label = SENTINEL', '\tservices = {', '\t\t- - sentinel.worker', '\t}',
    '\tdefault environment = {', '\t\tHOME => /SENTINEL/after', '\t\tPORT => SENTINEL', '\t}'];
  for (const [tail, corrected, extra] of [
    [[], 'valid', {}],
    [['\tSENTINEL = {', '\t\tsecret label = SENTINEL', '\t}'], 'valid', {}],
    [['\t\tSENTINEL_KEY = /SENTINEL'], 'invalid-child-indent', { nextRowKind: 'other-assignment' }],
    [['\tSENTINEL = {', '\tSENTINEL => hidden'], 'invalid-child-indent', { nextRowKind: 'environment-mapping' }],
    [['\tSENTINEL => hidden'], 'top-level-field', {}],
  ]) {
    for (const observedColumn of [16, 17]) {
      let calls = 0;
      const output = [...prefix, ...tail, '}'].join('\n');
      const fixture = observedColumn === 17 ? output : output.replace('\t\t secret', '\t\tsecret');
      const result = readLaunchdDomain(fixture, 'system', () => {
        calls++;
        return false;
      });
      assert.equal(calls, 1);
      assert.doesNotMatch(JSON.stringify(result), /SENTINEL|sentinel|secret|hidden|worker|HOME|PORT/);
      const expected = {
        blocks: 1, variables: 1, services: 0, matchingKinds: ['home'], parsed: false,
        reason: 'invalid-child-indent', stackDepth: 0, expectedChildColumn: 8,
        observedColumn, rowKind: 'other-assignment', registrationPresent: false,
      };
      if (observedColumn === 16) {
        expected.assignment = { role: 'optional', duplicate: false, blockConflict: false,
          pattern: 'tabs', alignment: 'next-level', widthSource: 'services-opener',
          corrected, ...extra };
      }
      assert.deepEqual(result, expected);
      assert.equal(JSON.stringify(result), JSON.stringify(expected));
    }
  }
});

test('reports earlier collisions and fallback width without exposing names', () => {
  for (const prior of ['x', '{}']) {
    const result = read('system = {\n\tprivate key = ' + prior + '\n                private key = SENTINEL\n}');
    assert.deepEqual(result.assignment, {
      role: 'optional', duplicate: prior === 'x', blockConflict: prior === '{}',
      pattern: 'spaces', alignment: 'next-level', widthSource: 'minimum-indent',
      corrected: 'top-level-field',
    });
    assert.doesNotMatch(JSON.stringify(result), /private|SENTINEL/);
  }
});

test('keeps the original serialized refusal for other widths and columns', () => {
  for (const [expectedChildColumn, observedColumn] of [[2, 6], [4, 16], [8, 17], [8, 24], [16, 8]]) {
    for (const anchor of ['services = {}', 'private key = x', 'private key = {}']) {
      if (observedColumn < expectedChildColumn && anchor !== 'services = {}') continue;
      const output = ['system = {', ' '.repeat(expectedChildColumn) + anchor,
        ' '.repeat(observedColumn) + 'private key = SENTINEL', '}'].join('\n');
      assert.equal(JSON.stringify(read(output)), JSON.stringify({
        blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
        reason: 'invalid-child-indent', stackDepth: 0, expectedChildColumn, observedColumn,
        rowKind: 'other-assignment', registrationPresent: false,
      }));
    }
  }
});

test('labels every other column-16 mixture as other', () => {
  for (const indent of ['\t  \t', ' \t\t', '\t        ', '        \t']) {
    const result = read(valid.replace('\thandle', indent + 'state = SENTINEL\n\thandle'));
    assert.equal(result.parsed, false);
    assert.deepEqual(result.assignment, {
      role: 'optional', duplicate: false, blockConflict: false, pattern: 'other',
      alignment: 'next-level', widthSource: 'services-opener', corrected: 'valid',
    });
  }
});

test('tracks root collisions past service and environment data and nested sections', () => {
  const body = valid.replace('example.synthetic.worker', 'SENTINEL = {')
    .replace('/fixture/bin', 'SENTINEL = {')
    .replace('\tdefault environment = {}', [
      '\tresources = {', '\t\tgroup = {', '\t\t\tstate = inner', '\t\t}', '\t}',
      '\tdefault environment = {}',
    ].join('\n'));
  assert.equal(read(body).parsed, true);
  for (const [tail, duplicate, blockConflict, corrected] of [
    ['', false, false, 'valid'],
    ['\tstate = later\n', true, false, 'top-level-field'],
    ['\tstate = {}\n', false, true, 'top-level-block'],
  ]) {
    const output = body.replace('\thandle', '\t\tstate = SENTINEL\n\thandle')
      .replace(/\n}$/, '\n' + tail + '}');
    const result = read(output);
    assert.equal(result.parsed, false);
    assert.equal(result.reason, 'invalid-child-indent');
    assert.doesNotMatch(JSON.stringify(result), /SENTINEL|state|inner|later/);
    assert.deepEqual(result.assignment, {
      role: 'optional', duplicate, blockConflict, pattern: 'tabs',
      alignment: 'next-level', widthSource: 'services-opener', corrected,
    });
  }
});

const padded = '\t\tprivate label = /SENTINEL';
const envelope = rows => ['system = {', ...rows, '}'].join('\n');

test('separates the four unknown replay shapes without changing the primary refusal', () => {
  const first = { parent: 'root', role: 'optional', depth: 0, expected: 8, observed: 16,
    whitespace: 'tabs', syntax: 'scalar', start: true, stop: false,
    before: ['scalar', 'scalar', 'scalar'] };
  for (const [parent, role, depth, expected, observed, syntax, rows] of [
    ['root', 'field', 0, 8, 16, 'bare-token', ['\t\tSENTINEL']],
    ['map', 'nested', 1, 16, 8, 'no-separator', ['\tSENTINEL = {', '\tSENTINEL text', '\t}']],
    ['services', 'record', 1, 16, 8, 'service-record', ['\tservices = {', '\t- - SENTINEL', '\t}']],
    ['environment', 'record', 1, 16, 24, 'environment-fragment',
      ['\tenvironment = {', '\t\t\tSENTINEL', '\t}']],
  ]) {
    const body = ['\ttype = system', '\thandle = 0', '\tservice count = 0', padded, ...rows];
    if (parent !== 'services') body.push('\tservices = {}');
    body.push('\tlast = x', '\tend = x');
    const result = read(envelope(body));
    const { trace, ...assignment } = result.assignment;
    assert.deepEqual({ ...result, assignment }, {
      blocks: 0, variables: 0, services: 0, matchingKinds: [], parsed: false,
      reason: 'invalid-child-indent', stackDepth: 0, expectedChildColumn: 8,
      observedColumn: 16, rowKind: 'other-assignment', registrationPresent: false,
      assignment: { role: 'optional', duplicate: false, blockConflict: false, pattern: 'tabs',
        alignment: 'next-level', widthSource: 'services-opener',
        corrected: 'invalid-child-indent', nextRowKind: 'unknown' },
    });
    assert.deepEqual(trace.first, { ...first, after: depth ? [parent + '-open', syntax, 'close']
      : [syntax, 'services-empty', 'scalar'] });
    assert.deepEqual(trace.second, { parent, role, depth, expected, observed, syntax, whitespace: 'tabs',
      before: depth ? ['scalar', 'scalar', parent + '-open'] : ['scalar', 'scalar', 'scalar'],
      after: parent === 'root' ? ['services-empty', 'scalar', 'scalar']
        : parent === 'services' ? ['close', 'scalar', 'scalar'] : ['close', 'services-empty', 'scalar'],
      start: false, stop: parent === 'root' || parent === 'services' });
    assert.equal(trace.distance, depth ? 'near' : 'adjacent');
    assert.equal(trace.balance, 'balanced');
    assert.doesNotMatch(JSON.stringify(result), /SENTINEL|private|label|last|text/);
  }
});

test('distinguishes service records from fragments in both windows before alignment', () => {
  const fixture = (row, aligned) => envelope([
    (aligned ? '\t' : '\t\t') + 'extra = ok', '\tservices = {',
    (aligned ? '\t\t' : '\t') + row, '\t}', '\ttype = system', '\thandle = 1',
    '\tservice count = 1', '\tenvironment = {}',
  ]);
  let baseline;
  for (const [row, syntax, reason] of [
    ['1 - item', 'service-record', null],
    ['fragment', 'service-fragment', 'service-row'],
    ['-\t-2 SENTINEL with spaces', 'service-record', null],
    ['1 -', 'service-fragment', 'service-row'],
  ]) {
    const result = read(fixture(row, false));
    const { trace, ...assignment } = result.assignment;
    const refusal = { ...result, assignment };
    baseline ??= refusal;
    assert.deepEqual(refusal, baseline);
    assert.equal(result.parsed, false);
    assert.equal(result.reason, 'invalid-child-indent');
    assert.equal(assignment.corrected, 'invalid-child-indent');
    assert.equal(assignment.nextRowKind, 'unknown');
    assert.deepEqual(trace.first.after, ['services-open', syntax, 'close']);
    assert.equal(trace.second.parent, 'services');
    assert.equal(trace.second.syntax, syntax);
    assert.doesNotMatch(JSON.stringify(result), /SENTINEL|item|extra|"fragment"/);
    const aligned = read(fixture(row, true));
    assert.equal(aligned.reason, reason);
    assert.equal(aligned.parsed, reason === null);
  }
});

test('keeps overlapping environment mappings and fragments consistent and private', () => {
  const result = read(envelope([padded, '\tenvironment = {', '\t\tKEY => SENTINEL',
    '\t\t\tBROKEN', '\t}', '\tservices = {}']));
  assert.equal(result.reason, 'invalid-child-indent');
  const { first, second } = result.assignment.trace;
  assert.deepEqual(first.after, ['environment-open', 'environment-record', 'environment-fragment']);
  assert.equal(second.before.at(-1), first.after[1]);
  assert.equal(second.syntax, first.after[2]);
  assert.doesNotMatch(JSON.stringify(result), /KEY|SENTINEL|BROKEN/);
});

test('bounds distant context and keeps table values opaque across replay', () => {
  const fixture = token => envelope([padded, '\tenvironment = {', '\t\tHOME => /' + token + ' = {',
    '\t}', '\tservices = {', '\t\t- - ' + token + ' = {', '\t}', '\tgroup = {',
    '\t\tchild = {', '\t' + token, '\t\t}', '\t}']);
  let calls = 0;
  const result = readLaunchdDomain(fixture('SENTINEL'), 'system', () => { calls++; return false; });
  assert.equal(calls, 0);
  assert.deepEqual(result, read(fixture('different')));
  const { trace } = result.assignment;
  assert.equal(trace.distance, 'distant');
  assert.equal(trace.balance, 'balanced');
  assert.deepEqual(trace.first.before, []);
  assert.deepEqual(trace.first.after, ['environment-open', 'environment-record', 'close']);
  assert.equal(trace.second.depth, 2);
  assert.equal(trace.second.expected, 24);
  assert.deepEqual(trace.second.before, ['close', 'map-open', 'map-open']);
  assert.deepEqual(trace.second.after, ['close', 'close']);
  assert.equal(trace.second.stop, true);
  assert.doesNotMatch(JSON.stringify(result), /HOME|SENTINEL|private|group|child =/);
});

test('limits formatting evidence and excludes off-pattern controls', () => {
  for (const [row, syntax] of [
    ['SENTINEL =', 'empty-assignment'], ['SENTINEL =>bad', 'arrow'],
    ['SENTINEL,', 'list-item'], ['| SENTINEL', 'continuation'], ['SENTINEL\tdata', 'tabular'],
    ['(', 'list-open'], [')', 'list-close'], ['SENTINEL'.repeat(600), 'limited'],
  ]) {
    const body = ['\tservices = {}', padded, ' '.repeat(300) + row];
    const trace = read(envelope(body)).assignment.trace;
    assert.equal(trace.second.syntax, syntax);
    assert.equal(trace.second.observed, 'overflow');
    assert.equal(trace.second.whitespace, syntax === 'limited' ? 'limited' : 'spaces');
    assert.ok(JSON.stringify(trace).length < 1200);
    assert.doesNotMatch(JSON.stringify(trace), /SENTINEL|data/);
    assert.equal(read(envelope(body).replace('system', 'gui/42'), 'gui/42').assignment, undefined);
    assert.equal(read(envelope(body).replace('\t\t', '\t \t')).assignment.trace, undefined);
  }
  const trace = tail => read(envelope(['\tservices = {}', padded, '\t\tSENTINEL', ...tail])).assignment.trace;
  assert.equal(trace(['\tgroup = [', '\t\t(', '\t\t),', '\t]']).balance, 'balanced');
  assert.equal(trace(['\tgroup = [', '\t)']).balance, 'mismatched');
  assert.equal(trace(['\tgroup = {']).balance, 'unclosed');
  assert.equal(trace(['\t}']).balance, 'unmatched-close');
  assert.equal(trace(['x'.repeat(4097)]).balance, 'limited');
});

const twoFaults = [
  'system = {', '\tmeta = {', '\t\ta = 1', '\t\tb = 2', '\t}',
  '\t\tstate = ready', '\ttype = system', '\thandle = 0', '\tgroup = {', '\t}', '',
  '\titems = {', '\t\t\t  one two', '\t\tthree four', '\t}', '\ttail = {', '\t}',
  '\tservices = {', '\t\t- 0 example.worker', '\t}', '\tservice count = 1',
  '\tenvironment = {', '\t\tHOME => /fixture', '\t}', '}',
].join('\n');

function structureOf(input, observed = 26) {
  let calls = 0;
  const result = readLaunchdDomain(input, 'system', () => { calls++; return false; });
  assert.equal(calls, 0);
  assert.equal(result.parsed, false);
  assert.equal(result.reason, 'invalid-child-indent');
  assert.equal(result.observedColumn, 16);
  assert.equal(result.assignment.trace.second.observed, observed);
  const evidence = result.assignment.trace.structure;
  assert.ok(JSON.stringify(evidence).length < 1000);
  assert.doesNotMatch(JSON.stringify(evidence), /HOME|fixture|SENTINEL|worker|ready|items/);
  return evidence;
}

test('two column faults cannot mask later structural failures', () => {
  for (const [from, to, reason] of [
    ['HOME =>', 'HOME =', 'environment-row'],
    ['- 0 example.worker', 'broken record', 'service-row'],
    ['service count = 1', 'service count = 2', 'service-count-mismatch'],
    ['\ttail = {', '\ttail = {\n\t\tHOME => hidden', 'nested-row'],
    ['\tservices = {', '\thandle = 1\n\tservices = {', 'top-level-field'],
    ['\tservices = {', '\ttail = {}\n\tservices = {', 'top-level-block'],
    ['four\n\t}', 'four\n\t\t}', 'invalid-close-indent'],
    ['\t}\n}', '}','unclosed-block'],
  ]) {
    const evidence = structureOf(twoFaults.replace(from, to));
    assert.equal(evidence.failures[0], reason);
    assert.equal(evidence.remainder, 'invalid');
  }
  const combined = twoFaults.replace('HOME =>', 'HOME =').replace('- 0 example.worker', 'broken record');
  assert.deepEqual(structureOf(combined).failures, ['service-row', 'environment-row', 'service-count-mismatch']);
  assert.deepEqual(structureOf(twoFaults.replace('/fixture', 'x'.repeat(4097))), { scan: 'limited' });
});

test('shape, key grammar and security adjacency are independent', () => {
  for (const [field, shape, family] of [
    ['uid = 42', 'decimal', 'numeric'], ['active count = 1', 'decimal', 'counter'],
    ['idle time = 1.25 ms', 'duration', 'timing'], ['unknown count = 4', 'decimal', 'unknown'],
    ['state = 0xabc', 'hex', 'unknown'], ['state = 42 (0x2a)', 'structured', 'unknown'],
    ['state = 2026-01-02T03:04:05Z', 'timestamp', 'unknown'],
    ['idle time = 1.25 bananas', 'unknown', 'unknown'],
  ]) {
    const input = twoFaults.replace('state = ready', field);
    assert.deepEqual(structureOf(input).scalar, { shape, family, afterSecurity: false });
    assert.equal(structureOf(input.replace('meta', 'security context')).scalar.afterSecurity, true);
  }
});

test('aligned prose remains unresolved and record geometry needs matching grammar', () => {
  for (const text of ['one two', 'arbitrary nested text', 'HOME value']) {
    const evidence = structureOf(twoFaults.replace('one two', text));
    assert.equal(evidence.record.family, 'unknown');
    assert.equal(evidence.unknown, 2);
    assert.equal(evidence.sibling.column, 16);
    assert.equal(evidence.remainder, 'clear');
  }
  for (const [table, a, b, family] of [
    ['subdomains', '1 gui/2', '2 user/3', 'domain'],
    ['ports', '0xa R a.b', '0xb R b.c', 'endpoint'],
    ['items', '12 34', '56 78', 'numeric'],
    ['items', '0xa 0xb', '0xc 0xd', 'hex'],
    ['items', '1 0xa <x>', '2 0xb <y>', 'object'],
    ['items', '1 gui/2', '2 user/3', 'unknown'],
    ['items', 'one two', 'red fox', 'unknown'],
  ]) {
    const input = twoFaults.replace('items', table).replace('one two', a).replace('\t\tthree four', '\t\t\t  ' + b);
    const evidence = structureOf(input);
    assert.equal(evidence.record.family, family);
    assert.equal(evidence.record.padding, 'tab-stop');
    assert.equal(evidence.sibling.aligned, true);
    assert.equal(evidence.sibling.paired, family !== 'unknown');
    assert.equal(evidence.remainder, family === 'unknown' ? 'invalid' : 'paired-indent-only');
    assert.equal(structureOf(input.replace('HOME =>', 'HOME =')).remainder, 'invalid');
    if (table === 'ports') assert.equal(evidence.record.flags, 'letters');
    const spaces = input.replaceAll('\t\t\t  ', '\t\t          ');
    assert.equal(structureOf(spaces).record.padding, 'spaces');
  }
});

test('structural failures survive changes in replay column and row grammar', () => {
  for (const [prefix, column, row] of [
    ['\t\t\t  ', 26, 'one two'], ['\t\t\t   ', 27, 'one two'],
    ['\t\t\t', 24, '1\t2'], [' '.repeat(31), 31, 'SENTINEL'],
    ['\t', 8, '- 0 SENTINEL'], [' '.repeat(300), 'overflow', 'one two'],
  ]) {
    const input = twoFaults.replace('\t\t\t  one two', prefix + row);
    for (const [from, to, reason] of [
      ['HOME =>', 'HOME =', 'environment-row'],
      ['- 0 example.worker', 'broken record', 'service-row'],
      ['service count = 1', 'service count = 2', 'service-count-mismatch'],
      ['\ttail = {', '\ttail = {\n\t\tHOME => hidden', 'nested-row'],
      ['\tservices = {', '\thandle = 1\n\tservices = {', 'top-level-field'],
      ['\tservices = {', '\ttail = {}\n\tservices = {', 'top-level-block'],
    ]) {
      const evidence = structureOf(input.replace(from, to), column);
      assert.equal(evidence.scan, 'complete');
      assert.equal(evidence.failures[0], reason);
      assert.equal(evidence.remainder, 'invalid');
    }
  }
});

test('nearby faults need no matching sibling and overlapping grammars stay unresolved', () => {
  const near = twoFaults.replace('\ttype = system\n\thandle = 0\n\tgroup = {\n\t}\n\n', '')
    .replace('\t\tthree four\n', '');
  const evidence = structureOf(near.replace('one two', '12\t34'));
  assert.equal(evidence.record.family, 'numeric');
  assert.equal(evidence.sibling, null);
  assert.deepEqual(evidence.failures, ['type-field', 'handle-field']);
  for (const row of ['1 system', '1 - SENTINEL']) {
    const input = twoFaults.replace('items', 'ports').replace('one two', row)
      .replace('\t\tthree four', '\t\t\t  ' + row);
    const result = structureOf(input);
    assert.equal(result.record.format, 'ambiguous');
    assert.equal(result.record.family, 'unknown');
    assert.equal(result.sibling.paired, false);
    assert.equal(result.remainder, 'invalid');
  }
});

test("an unresolved replay preserves later faults and skips caller callbacks", () => {
  const input = twoFaults.replace("one two", "SENTINEL =")
    .replace("\ttype = system", "\tdefault environment = {\n\t\tHOME => /fixture\n\t}\n\ttype = system")
    .replace("service count = 1", "service count = 2");
  const result = structureOf(input);
  assert.equal(result.scan, "unresolved");
  assert.deepEqual(result.failures, ["service-count-mismatch"]);
});
