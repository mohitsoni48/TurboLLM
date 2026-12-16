import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionCodeFor, bandOf, usedCodeConflict } from './version-code.mjs';

const USED = [116000049, 116000500, 116000501];

test('release 1.16.1 takes the floor of its release band', () => {
  assert.equal(versionCodeFor({ version: '1.16.1', channel: 'release', usedCodes: USED }), 116019000);
});

test('testing for 1.16.0 lands in the next patch block', () => {
  assert.equal(versionCodeFor({ version: '1.16.0', channel: 'testing', usedCodes: USED }), 116010001);
});

test('release 1.16.1 with 116019000 used takes the next slot', () => {
  assert.equal(
    versionCodeFor({ version: '1.16.1', channel: 'release', usedCodes: [...USED, 116019000] }),
    116019001,
  );
});

test('testing ignores release-band codes of block + 1', () => {
  assert.equal(
    versionCodeFor({ version: '1.16.0', channel: 'testing', usedCodes: [...USED, 116019000] }),
    116010001,
  );
});

test('testing continues after the highest used testing slot', () => {
  assert.equal(
    versionCodeFor({ version: '1.16.0', channel: 'testing', usedCodes: [116010001, 116010007] }),
    116010008,
  );
});

test('a full release band throws', () => {
  assert.throws(
    () => versionCodeFor({ version: '1.16.1', channel: 'release', usedCodes: [116019999] }),
    /full/i,
  );
});

test('a full testing band throws', () => {
  assert.throws(
    () => versionCodeFor({ version: '1.16.0', channel: 'testing', usedCodes: [116018999] }),
    /full/i,
  );
});

test('patch 99 rolls testing into the next minor block, below its release', () => {
  const testing = versionCodeFor({ version: '1.2.99', channel: 'testing', usedCodes: [] });
  const release = versionCodeFor({ version: '1.3.0', channel: 'release', usedCodes: [] });
  assert.equal(testing, 103000001);
  assert.equal(release, 103009000);
  assert.ok(release > testing);
});

test('ceiling: 9.99.99 release stays under Play maximum', () => {
  const code = versionCodeFor({ version: '9.99.99', channel: 'release', usedCodes: [] });
  assert.ok(code <= 1_000_009_999);
  assert.ok(code < 2_100_000_000);
});

test('refuses versions that are not X.Y.Z', () => {
  for (const version of ['1.16.1-rc.1', 'v1.16.1', '1.16', '1.16.1.2', '']) {
    assert.throws(() => versionCodeFor({ version, channel: 'release', usedCodes: [] }), /version/i, version);
  }
});

test('refuses an unknown channel', () => {
  assert.throws(() => versionCodeFor({ version: '1.16.1', channel: 'beta', usedCodes: [] }), /channel/i);
});

test('refuses a release code below the highest used code, naming it', () => {
  assert.throws(
    () => versionCodeFor({ version: '1.15.0', channel: 'release', usedCodes: [116000501] }),
    /116000501/,
  );
});

test('bandOf classifies release, testing and foreign codes', () => {
  assert.equal(bandOf(116019000, '1.16.1'), 'release');
  assert.equal(bandOf(116019999, '1.16.1'), 'release');
  assert.equal(bandOf(116010001, '1.16.0'), 'testing');
  assert.equal(bandOf(116018999, '1.16.0'), 'testing');
  assert.equal(bandOf(116000501, '1.16.1'), 'foreign');
  assert.equal(bandOf(999990001, '1.16.1'), 'foreign');
});

// B4: the main push of the version bump takes the next block's testing code before the release
// runs. That must not make the release (or its re-run) fail, nor an emergency release.
test('a release code ignores the testing codes of the next block', () => {
  assert.equal(versionCodeFor({ version: '1.2.3', channel: 'release', usedCodes: [102040001] }), 102039000);
});

test('re-running a release picks the next slot even after the beta upload', () => {
  assert.equal(versionCodeFor({ version: '1.2.3', channel: 'release', usedCodes: [102039000, 102040001] }), 102039001);
});

test('usedCodeConflict flags only codes that are not above a used code of the same or an earlier block', () => {
  assert.equal(usedCodeConflict(102039000, [102040001]), null);
  assert.equal(usedCodeConflict(102039000, [102039000]), 102039000);
  assert.equal(usedCodeConflict(102039000, [102030500, 102039001]), 102039001);
  assert.equal(usedCodeConflict(102040001, [102039000]), null);
  assert.equal(usedCodeConflict(102039000, [102049000]), 102049000, 'a later release is still a conflict');
  assert.equal(usedCodeConflict(102039000, []), null);
});
