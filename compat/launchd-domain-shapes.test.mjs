// Two structures the domain reader did not know, and the refusals it keeps.
//
// A hosted macOS runner moved to a system build whose private service listing
// prints two shapes this reader had never seen: root fields indented a whole
// level deeper than the services opener, and a table of records inside a
// block that is not `services`, written as aligned columns with no `=` at
// all. Neither is malformed; both were refused as `invalid-child-indent`, and
// the jobs stopped before their first case.
//
// Every listing here is invented. No line of a real listing is in this file,
// and — as in the reader's own cases — nothing read from a listing may appear
// in what the reader returns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLaunchdDomain } from './lifecycle-native.mjs';

const read = (output, scope = 'system') =>
  readLaunchdDomain(output, scope, setting => setting === '/fixture/home');

/** Root fields one level deeper than the services opener, as tab stops. */
const deepFields = [
  'system = {',
  '\t\ttype = system',
  '\t\thandle = 0',
  '\t\tservice count = 1',
  '\tservices = {',
  '\t\t  -\t -1   example.synthetic.worker',
  '\t}',
  '\tenvironment = {',
  '\t\tHOME => /fixture/home',
  '\t}',
  '}',
].join('\n');

/** A table of records inside a block of its own: four aligned columns, a hex
 *  lead, no separator anywhere in the row, and — as the service table does —
 *  padding that runs past the column its block's children start at. */
const recordTable = [
  'system = {',
  '\ttype = system',
  '\thandle = 0',
  '\tservice count = 1',
  '\tendpoints = {',
  '\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one',
  '\t\t\t   0x5e6f7a8b\t   0\t   0\tsynthetic-two',
  '\t}',
  '\tservices = {',
  '\t\t  -\t -1   example.synthetic.worker',
  '\t}',
  '\tenvironment = {',
  '\t\tHOME => /fixture/home',
  '\t}',
  '}',
].join('\n');

test('root fields printed one level deeper than the services opener are read', () => {
  const reading = read(deepFields);
  assert.equal(reading.reason, null);
  assert.equal(reading.parsed, true);
  assert.deepEqual(reading.matchingKinds, []);
  assert.equal(reading.services, 1);
  assert.equal(reading.blocks, 1);
  assert.equal(reading.variables, 1);
});

test('a table of records inside its own block is read as records, not as rows to interpret', () => {
  const reading = read(recordTable);
  assert.equal(reading.reason, null);
  assert.equal(reading.parsed, true);
  assert.equal(reading.records, 2);
  // The table is not mistaken for the service table or for settings.
  assert.equal(reading.services, 1);
  assert.equal(reading.variables, 1);
});

test('neither shape carries a line of the listing into the reading', () => {
  for (const output of [deepFields, recordTable]) {
    assert.doesNotMatch(JSON.stringify(read(output)),
      /synthetic|endpoints|0x1a2b|fixture|HOME/);
  }
});

test('one field at the deeper column on its own is still ambiguous, and refused', () => {
  // The reader cannot tell a stray row from a layout, and a layout is only a
  // layout when the whole root agrees on it.
  const single = [
    'system = {',
    '\t\tstate = ready',
    '\ttype = system',
    '\thandle = 0',
    '\tservice count = 0',
    '\tservices = {}',
    '\tenvironment = {}',
    '}',
  ].join('\n');
  assert.equal(read(single).reason, 'invalid-child-indent');
  // Nor is it a layout when the envelope's own fields are not printed there.
  const partial = deepFields.replace('\t\ttype = system', '\ttype = system');
  assert.equal(read(partial).reason, 'invalid-child-indent');
});

test('a table is read only in the geometry that was recorded, never as prose', () => {
  for (const row of [
    '\t\t\t   one two three',          // no numeric lead
    '\t\t\t   0x1a2b3c4d two',          // two columns
    '\t\t\t   0x1a2b3c4d one two',      // single-space columns
    '\t\t\t   0x1a2b3c4d\t   one = two', // a separator: a setting, not a record
  ]) {
    const output = recordTable
      .replace('\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one', row)
      .replace('\t\t\t   0x5e6f7a8b\t   0\t   0\tsynthetic-two', row);
    assert.equal(read(output).reason, 'invalid-child-indent', row.trim().slice(0, 4));
    assert.equal(Object.hasOwn(read(output), 'records'), false);
  }
});

test('a block that mixes records with anything else is refused, and so is a settings block', () => {
  const mixed = recordTable.replace('\t\t\t   0x5e6f7a8b\t   0\t   0\tsynthetic-two',
    '\t\t\t   state = ready');
  assert.equal(read(mixed).reason, 'invalid-child-indent');
  // Records are never read inside a settings block: a padded row there is the
  // refusal it always was, and no setting is ever counted as a record.
  const inEnvironment = recordTable.replace('\t\tHOME => /fixture/home',
    '\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one');
  const reading = read(inEnvironment);
  assert.equal(reading.reason, 'invalid-child-indent');
  assert.equal(reading.variables, 0);
});

test('only one block in a listing is read as a table', () => {
  const twoTables = recordTable.replace('\tservices = {', [
    '\tother = {',
    '\t\t\t   0x9c8d7e6f\t   0\t   0\tsynthetic-three',
    '\t}',
    '\tservices = {',
  ].join('\n'));
  assert.equal(read(twoTables).reason, 'invalid-child-indent');
});

test('padded prose is not a table, however well it lines up', () => {
  // Columns alone do not make a record: without a number to lead it, a row
  // is text somebody formatted and the reader does not claim to know it.
  const prose = recordTable
    .replace('\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one', '\t\t\t   one\t   two\t   three')
    .replace('\t\t\t   0x5e6f7a8b\t   0\t   0\tsynthetic-two', '\t\t\t   four\t   five\t   six');
  assert.equal(read(prose).reason, 'invalid-child-indent');
  assert.equal(Object.hasOwn(read(prose), 'records'), false);
});

test('a padded row inside a settings block is refused even when nothing else is a table', () => {
  const inSettings = [
    'system = {',
    '\ttype = system',
    '\thandle = 0',
    '\tservice count = 0',
    '\tservices = {}',
    '\tenvironment = {',
    '\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one',
    '\t}',
    '}',
  ].join('\n');
  const reading = read(inSettings);
  assert.equal(reading.reason, 'invalid-child-indent');
  assert.equal(reading.variables, 0);
  assert.equal(Object.hasOwn(reading, 'records'), false);
});

test('a block opener at the fields column is a shape nobody recorded', () => {
  const opener = deepFields.replace('\tenvironment = {', '\t\tenvironment = {');
  assert.equal(read(opener).reason, 'invalid-child-indent');
});
