// A name is found wherever it is printed, in whatever shape.
//
// Asking each branch of the parser to look for names finds names only where
// a branch already looks. The question this reader exists for — does the
// manager carry a name that reaches a launched daemon — does not depend on
// which row a listing chose to print it in, or on quoting, padding or case.
// So every token of every line is looked at once, normalised, before any
// branch decides what the line is.
//
// And a line nobody understood is said: a listing the reader could not
// account for is not a listing it read.
//
// Every listing here is invented. Nothing read from one may appear in what
// the reader returns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLaunchdDomain } from './lifecycle-native.mjs';

const read = (output, scope = 'system') =>
  readLaunchdDomain(output, scope, setting => setting === '/fixture/home');

/** A listing whose only unusual part is the rows given, in one block. */
const withBlock = (name, ...rows) => [
  'system = {',
  '\ttype = system',
  '\thandle = 0',
  '\tservice count = 1',
  `\t${name} = {`,
  ...rows,
  '\t}',
  '\tservices = {',
  '\t\t  -\t -1   example.synthetic.worker',
  '\t}',
  '\tenvironment = {',
  '\t\tHOME => /fixture/home',
  '\t}',
  '}',
].join('\n');

test('a setting in an ordinary block is found, at its own depth or deeper', () => {
  for (const rows of [
    ['\t\tTELEPTY_TOKEN = synthetic'],
    ['\t\tinner = {', '\t\t\tTELEPTY_TOKEN = synthetic', '\t\t}'],
    ['\t\tinner = {', '\t\t\tdeeper = {', '\t\t\t\tTELEPTY_TOKEN = synthetic',
      '\t\t\t}', '\t\t}'],
  ]) {
    const reading = read(withBlock('settings', ...rows));
    assert.equal(reading.parsed, true, rows.join(' | ') + ' ' + reading.reason);
    assert.deepEqual(reading.matchingKinds, ['telepty'], rows.join(' | '));
  }
});

test('a service whose label is the name is found, like any other token', () => {
  const reading = read(withBlock('settings', '\t\tstate = ready')
    .replace('example.synthetic.worker', 'DYLD_INSERT_LIBRARIES'));
  assert.equal(reading.parsed, true, reading.reason);
  assert.deepEqual(reading.matchingKinds, ['loader']);
});

test('quoting, padding and case are not a hiding place', () => {
  for (const [row, kind] of [
    ['\t\t"TELEPTY_TOKEN" = synthetic', 'telepty'],
    ["\t\t'TELEPTY_TOKEN' = synthetic", 'telepty'],
    ['\t\t  telepty_token   =   synthetic', 'telepty'],
    ['\t\tNode_Options = --synthetic', 'loader'],
    ['\t\t"host" = 127.0.0.1', 'bind'],
  ]) {
    const reading = read(withBlock('settings', row));
    assert.equal(reading.parsed, true, row + ' ' + reading.reason);
    assert.deepEqual(reading.matchingKinds, [kind], row);
  }
});

test('a quoted column of a table is read as the name it is', () => {
  const reading = read(withBlock('endpoints',
    '\t\t\t   0x1a2b3c4d\t   "TELEPTY_TOKEN"\t   0\tsynthetic-one'));
  assert.equal(reading.parsed, true, reading.reason);
  assert.deepEqual(reading.matchingKinds, ['telepty']);
  assert.equal(reading.records, 1);
});

test('a home is weighed by its value wherever the name was printed', () => {
  // The environment's own HOME matches, so nothing is carried: a token pass
  // that forgot the value would report `home` for the same listing.
  assert.deepEqual(read(withBlock('settings', '\t\tstate = ready')).matchingKinds, []);
  // A HOME whose value cannot be shown to be the account's own counts, and a
  // column carries no value to weigh at all.
  assert.deepEqual(read(withBlock('settings', '\t\tHOME = /synthetic/elsewhere'))
    .matchingKinds, ['home']);
  assert.deepEqual(read(withBlock('endpoints',
    '\t\t\t   0x1a2b3c4d\t   HOME\t   0\tsynthetic-one')).matchingKinds, ['home']);
});

test('a line nobody understood is said, not passed over', () => {
  for (const row of [
    '\t\tsynthetic prose with no shape at all',
    '\t\t{ synthetic',
  ]) {
    const reading = read(withBlock('settings', row));
    assert.equal(reading.parsed, false, row);
    assert.equal(reading.reason, 'line-unread', row);
  }
});
