import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkVersionCode, parseArgs, usedCodesOf } from './check-version-code.mjs';

test('a code above every used code of its block passes', () => {
  assert.equal(checkVersionCode(102039000, [102030500, 102040001]), null);
});

test('a code Play already holds or sits below is named in the failure', () => {
  assert.match(checkVersionCode(102039000, [102039001]), /102039000.*102039001/);
  assert.match(checkVersionCode(102039000, [102039000]), /102039000/);
});

test('parseArgs needs both --code and --used', () => {
  assert.deepEqual(parseArgs(['--code', '5', '--used', 'u.json']), { code: 5, used: 'u.json' });
  assert.throws(() => parseArgs(['--code', '5']), /--used/);
  assert.throws(() => parseArgs(['--code', 'x', '--used', 'u.json']), /--code/);
});

test('usedCodesOf reads the used-codes command output and a bare array', () => {
  assert.deepEqual(usedCodesOf({ ok: true, usedCodes: [1, 2] }), [1, 2]);
  assert.deepEqual(usedCodesOf([3]), [3]);
});
