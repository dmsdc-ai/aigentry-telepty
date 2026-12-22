// A name that refuses admission as a setting refuses it in a table too.
//
// Reading a table of records is not the same as reading nothing. The
// enumeration this reader exists for asks whether the manager carries a
// setting that would reach a launched daemon; a listing that prints those
// same names as aligned columns instead of `KEY => value` rows answers the
// question exactly as badly, and must not come back clean.
//
// A block is one thing or the other, too: records or settings, never a
// mixture, whatever column the mixture is printed at.
//
// Every listing here is invented. Nothing read from one may appear in what
// the reader returns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLaunchdDomain } from './lifecycle-native.mjs';

const read = (output, scope = 'system') =>
  readLaunchdDomain(output, scope, setting => setting === '/fixture/home');

/** A listing whose only unusual part is one table, built from given rows. */
const withTable = (...rows) => [
  'system = {',
  '\ttype = system',
  '\thandle = 0',
  '\tservice count = 1',
  '\tendpoints = {',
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

const RECORD = '\t\t\t   0x1a2b3c4d\t   0\t   0\tsynthetic-one';

test('a setting name printed as a column is found, exactly as a setting is', () => {
  for (const [column, kind] of [
    ['TELEPTY_TOKEN', 'telepty'],
    ['DYLD_INSERT_LIBRARIES', 'loader'],
    ['NODE_OPTIONS', 'loader'],
    ['HOST', 'bind'],
    ['PORT', 'bind'],
    // A column carries no readable value, so a home printed this way cannot
    // be shown to be the account's own: unknown counts, it is not clean.
    ['HOME', 'home'],
  ]) {
    const reading = read(withTable(`\t\t\t   0x1a2b3c4d\t   ${column}\t   0\tsynthetic-one`));
    assert.deepEqual(reading.matchingKinds, [kind], column);
    // The row is still a record, and the table is still read.
    assert.equal(reading.records, 1, column);
  }
});

test('the same names in a table and in the environment answer alike', () => {
  const asTable = read(withTable(
    '\t\t\t   0x1a2b3c4d\t   TELEPTY_TOKEN\t   0\tsynthetic-one',
    '\t\t\t   0x5e6f7a8b\t   DYLD_INSERT_LIBRARIES\t   0\tsynthetic-two'));
  const asSettings = read(withTable(RECORD).replace('\t\tHOME => /fixture/home',
    '\t\tTELEPTY_TOKEN => invented\n\t\tDYLD_INSERT_LIBRARIES => invented'));
  assert.deepEqual(asTable.matchingKinds, ['loader', 'telepty']);
  assert.deepEqual(asTable.matchingKinds, asSettings.matchingKinds);
});

test('a table of records is never reported as nothing', () => {
  const reading = read(withTable(RECORD));
  assert.equal(reading.records, 1);
  assert.equal(reading.parsed, true);
});

test('a block holds records or settings, never both, at whatever column', () => {
  for (const [settingRow, reason, reversed] of [
    // At the block's own child column, and as a mapping in a block that is
    // not one: both are settings, and the mixture has its own word.
    ['\t\tstate = ready', 'mixed-block', 'mixed-block'],
    // A mapping in a block that is not an environment was already refused
    // on its own, before any record is reached: that word is kept.
    ['\t\tHOME => /fixture/home', 'mixed-block', 'nested-row'],
    // Padded like a record but carrying a separator: not a record at all,
    // and refused as the column complaint it has always been.
    ['\t\t\t   state = ready', 'invalid-child-indent', 'invalid-child-indent'],
  ]) {
    const mixed = read(withTable(RECORD, settingRow));
    assert.equal(mixed.parsed, false, settingRow.trim());
    assert.equal(mixed.reason, reason, settingRow.trim());
    const otherOrder = read(withTable(settingRow, RECORD));
    assert.equal(otherOrder.parsed, false, 'first ' + settingRow.trim());
    assert.equal(otherOrder.reason, reversed, 'first ' + settingRow.trim());
  }
});

test('no column of a table reaches the reading', () => {
  const reading = read(withTable(
    '\t\t\t   0x1a2b3c4d\t   TELEPTY_TOKEN\t   0\tsynthetic-secret'));
  assert.doesNotMatch(JSON.stringify(reading), /TELEPTY_TOKEN|synthetic|0x1a2b|endpoints/);
});
