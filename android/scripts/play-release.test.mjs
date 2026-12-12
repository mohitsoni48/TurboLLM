import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { run, signJwt } from './play-release.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const SECRET_MARKER = 'PRIVATE KEY';
const SERVICE_ACCOUNT = JSON.stringify({
  client_email: 'ci@turbollm.iam.gserviceaccount.com',
  private_key: PRIVATE_PEM,
  token_uri: 'https://oauth2.googleapis.com/token',
});
const NOW = () => 1_700_000_000_000;

/** A scripted fake of the Play API. Routes are keyed "METHOD /path-after-the-package". */
function fakePlay(routes = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const call = {
      method: init.method ?? 'GET',
      url: String(url),
      path: parsed.pathname.replace(/^.*\/applications\/com\.turbollm/, ''),
      query: parsed.searchParams,
      body: typeof init.body === 'string' ? init.body : undefined,
      headers: init.headers ?? {},
      init,
    };
    call.json = call.body && call.headers['content-type'] === 'application/json' ? JSON.parse(call.body) : undefined;
    calls.push(call);
    let route;
    if (parsed.host === 'oauth2.googleapis.com') route = { body: { access_token: 'test-token' } };
    else route = routes[`${call.method} ${call.path}`];
    if (typeof route === 'function') route = route(call);
    if (!route) route = { status: 500, body: { error: { message: `unrouted ${call.method} ${call.path}` } } };
    const status = route.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(route.body ?? {}), { status });
  };
  const playCalls = () => calls.filter((c) => !c.url.includes('oauth2.googleapis.com'));
  const seen = (key) => playCalls().map((c) => `${c.method} ${c.path}`).filter((k) => k === key);
  return { fetch, calls, playCalls, seen, order: () => playCalls().map((c) => `${c.method} ${c.path}`) };
}

async function exec(argv, { play = fakePlay(), env, aab } = {}) {
  const out = [];
  const err = [];
  const code = await run(argv, {
    env: env ?? { PLAY_SERVICE_ACCOUNT_JSON: '/secrets/sa.json' },
    fetch: play.fetch,
    now: NOW,
    readFile: async () => SERVICE_ACCOUNT,
    openAab: aab ?? (() => ({ body: 'aab-bytes', size: 9 })),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err, json: out.length ? JSON.parse(out.at(-1)) : undefined };
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());

test('signJwt builds RS256 header and claims and a verifiable signature', () => {
  const jwt = signJwt(
    { client_email: 'ci@x.iam', private_key: PRIVATE_PEM, token_uri: 'https://oauth2.googleapis.com/token' },
    1_700_000_000,
  );
  const [header, claims, signature] = jwt.split('.');
  assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decode(claims), {
    iss: 'ci@x.iam',
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1_700_000_000,
    exp: 1_700_003_600,
  });
  const verifier = createVerify('RSA-SHA256').update(`${header}.${claims}`);
  assert.ok(verifier.verify(publicKey, Buffer.from(signature, 'base64url')));
});

test('the token request posts a jwt-bearer grant to the token endpoint', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/bundles': { body: {} },
    'GET /edits/E1/apks': { body: {} },
    'DELETE /edits/E1': { status: 204 },
  });
  await exec(['used-codes'], { play });
  const token = play.calls[0];
  assert.equal(token.url, 'https://oauth2.googleapis.com/token');
  assert.equal(token.method, 'POST');
  const form = new URLSearchParams(token.body);
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.equal(form.get('assertion').split('.').length, 3);
  assert.equal(play.playCalls()[0].headers.authorization, 'Bearer test-token');
});

test('used-codes merges bundles and apks, de-duplicated and sorted, then deletes the edit', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/bundles': { body: { bundles: [{ versionCode: 116000500 }, { versionCode: 116000049 }] } },
    'GET /edits/E1/apks': { body: { apks: [{ versionCode: 116000049 }, { versionCode: 116000501 }] } },
    'DELETE /edits/E1': { status: 204 },
  });
  const { code, json } = await exec(['used-codes'], { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, usedCodes: [116000049, 116000500, 116000501] });
  assert.equal(play.order().at(-1), 'DELETE /edits/E1');
});

test('used-codes copes with empty listings', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/bundles': { body: {} },
    'GET /edits/E1/apks': { body: {} },
    'DELETE /edits/E1': { status: 204 },
  });
  const { json } = await exec(['used-codes'], { play });
  assert.deepEqual(json, { ok: true, usedCodes: [] });
});

test('used-codes deletes the edit even when a listing fails, and exits 1', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/bundles': { status: 500, body: { error: { message: 'boom' } } },
    'DELETE /edits/E1': { status: 204 },
  });
  const { code, json } = await exec(['used-codes'], { play });
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.match(json.error, /boom/);
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
});

test('next-code asks Play for used codes, then applies the version-code rule', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/bundles': { body: { bundles: [{ versionCode: 116000500 }, { versionCode: 116000501 }] } },
    'GET /edits/E1/apks': { body: {} },
    'DELETE /edits/E1': { status: 204 },
  });
  const release = await exec(['next-code', '--channel', 'release', '--version', '1.16.1'], { play });
  assert.deepEqual(release.json, { ok: true, versionCode: 116019000 });
  const testing = await exec(['next-code', '--channel', 'testing', '--version', '1.16.0'], { play });
  assert.deepEqual(testing.json, { ok: true, versionCode: 116010001 });
});

test('next-code rejects a malformed version without touching the network', async () => {
  const play = fakePlay();
  const { code, json } = await exec(['next-code', '--channel', 'release', '--version', 'v1.16.1'], { play });
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.equal(play.calls.length, 0);
});

test('next-code requires --channel and --version', async () => {
  const { code, json } = await exec(['next-code', '--version', '1.16.1']);
  assert.equal(code, 1);
  assert.match(json.error, /--channel/);
});

test('missing PLAY_SERVICE_ACCOUNT_JSON exits 1 with a message naming the secret and makes no request', async () => {
  const play = fakePlay();
  const { code, json, err } = await exec(['used-codes'], { play, env: {} });
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.match(json.error, /PLAY_SERVICE_ACCOUNT_JSON/);
  assert.match(err.join('\n'), /PLAY_SERVICE_ACCOUNT_JSON/);
  assert.equal(play.calls.length, 0);
});

test('an unreadable service-account file is reported by path, never by contents', async () => {
  const out = [];
  const err = [];
  const code = await run(['used-codes'], {
    env: { PLAY_SERVICE_ACCOUNT_JSON: '/secrets/sa.json' },
    fetch: fakePlay().fetch,
    now: NOW,
    readFile: async () => {
      throw new Error('ENOENT: no such file');
    },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  assert.equal(code, 1);
  assert.match(out.join(''), /\/secrets\/sa\.json/);
});

test('no output ever contains key material', async () => {
  const play = fakePlay({
    'POST /edits': { status: 403, body: { error: { message: 'denied' } } },
  });
  const { out, err } = await exec(['used-codes'], { play });
  assert.ok(![...out, ...err].join('\n').includes(SECRET_MARKER));
  assert.ok(![...out, ...err].join('\n').includes('test-token'));
});

test('an unknown command exits 1 with usage', async () => {
  const { code, json } = await exec(['frobnicate']);
  assert.equal(code, 1);
  assert.match(json.error, /used-codes/);
});

// ---------------------------------------------------------------- T23: upload

const AAB = ['--aab', 'app-release.aab'];
const UPLOAD = ['upload', '--track', 'internal', ...AAB];

/** Edits E1, E2, ... in order; every route a successful upload needs. */
function uploadRoutes(overrides = {}) {
  let edits = 0;
  return {
    'POST /edits': () => ({ body: { id: `E${(edits += 1)}` } }),
    'POST /edits/E1/bundles': { body: { versionCode: 116019000 } },
    'POST /edits/E2/bundles': { body: { versionCode: 116019000 } },
    'POST /edits/E3/bundles': { body: { versionCode: 116019000 } },
    'PUT /edits/E1/tracks/internal': { body: {} },
    'PUT /edits/E2/tracks/internal': { body: {} },
    'PUT /edits/E3/tracks/internal': { body: {} },
    'POST /edits/E1:commit': { body: {} },
    'POST /edits/E2:commit': { body: {} },
    'POST /edits/E3:commit': { body: {} },
    'POST /edits/E1:validate': { body: {} },
    'DELETE /edits/E1': { status: 204 },
    'DELETE /edits/E2': { status: 204 },
    'DELETE /edits/E3': { status: 204 },
    ...overrides,
  };
}

const REVIEW_REFUSAL = {
  status: 400,
  body: { error: { message: 'Changes cannot be sent for review automatically. Set changesNotSentForReview to true.' } },
};

test('upload runs insert, bundle upload, track update, commit in order', async () => {
  const play = fakePlay(uploadRoutes());
  const { code, json } = await exec(UPLOAD, { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, versionCode: 116019000, review: 'auto' });
  assert.deepEqual(play.order(), [
    'POST /edits',
    'POST /edits/E1/bundles',
    'PUT /edits/E1/tracks/internal',
    'POST /edits/E1:commit',
  ]);
  assert.deepEqual(play.playCalls()[2].json, {
    track: 'internal',
    releases: [{ versionCodes: ['116019000'], status: 'completed' }],
  });
  assert.equal(play.playCalls()[3].query.has('changesNotSentForReview'), false);
});

test('the bundle is streamed as a media upload with duplex half', async () => {
  const play = fakePlay(uploadRoutes());
  const opened = [];
  await exec(UPLOAD, {
    play,
    aab: (path) => {
      opened.push(path);
      return { body: 'aab-bytes', size: 9 };
    },
  });
  const upload = play.playCalls()[1];
  assert.deepEqual(opened, ['app-release.aab']);
  assert.match(upload.url, /\/upload\/androidpublisher\/v3\/applications\/com\.turbollm\/edits\/E1\/bundles/);
  assert.equal(upload.query.get('uploadType'), 'media');
  assert.equal(upload.init.duplex, 'half');
  assert.equal(upload.headers['content-type'], 'application/octet-stream');
  assert.equal(upload.headers['content-length'], '9');
});

test('--validate-only validates and deletes the edit and never commits', async () => {
  const play = fakePlay(uploadRoutes());
  const { code, json } = await exec([...UPLOAD, '--validate-only'], { play });
  assert.equal(code, 0, JSON.stringify(json));
  assert.deepEqual(json, { ok: true, versionCode: 116019000, state: 'validated' });
  assert.deepEqual(play.order(), [
    'POST /edits',
    'POST /edits/E1/bundles',
    'PUT /edits/E1/tracks/internal',
    'POST /edits/E1:validate',
    'DELETE /edits/E1',
  ]);
});

test('a refused automatic review is redone on a fresh edit and committed without review', async () => {
  const play = fakePlay(uploadRoutes({ 'POST /edits/E1:commit': REVIEW_REFUSAL }));
  const { code, json, err } = await exec(UPLOAD, { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, versionCode: 116019000, review: 'manual' });
  assert.deepEqual(play.order(), [
    'POST /edits',
    'POST /edits/E1/bundles',
    'PUT /edits/E1/tracks/internal',
    'POST /edits/E1:commit',
    'DELETE /edits/E1',
    'POST /edits',
    'POST /edits/E2/bundles',
    'PUT /edits/E2/tracks/internal',
    'POST /edits/E2:commit',
  ]);
  assert.equal(play.playCalls().at(-1).query.get('changesNotSentForReview'), 'true');
  const warning = err.find((line) => line.startsWith('::warning::'));
  assert.match(warning, /Publishing overview/);
  assert.match(warning, /Send changes for review/);
});

test('an edit conflict is retried on a fresh edit', async () => {
  const play = fakePlay(
    uploadRoutes({ 'POST /edits/E1:commit': { status: 409, body: { error: { message: 'edit aborted' } } } }),
  );
  const { code, json } = await exec(UPLOAD, { play });
  assert.equal(code, 0);
  assert.equal(json.review, 'auto');
  assert.equal(play.seen('POST /edits').length, 2);
});

test('three edit conflicts in a row fail the upload and leave no edit open', async () => {
  const conflict = { status: 409, body: { error: { message: 'edit aborted' } } };
  const play = fakePlay(
    uploadRoutes({
      'POST /edits/E1:commit': conflict,
      'POST /edits/E2:commit': conflict,
      'POST /edits/E3:commit': conflict,
    }),
  );
  const { code, json } = await exec(UPLOAD, { play });
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.equal(play.seen('POST /edits').length, 3);
  const deletes = play.order().filter((key) => key.startsWith('DELETE /edits/'));
  assert.equal(deletes.length, 3);
});

test('a version code that was already used exits 3 with a distinct reason', async () => {
  const play = fakePlay(
    uploadRoutes({
      'POST /edits/E1/bundles': {
        status: 403,
        body: { error: { message: 'APK specifies a version code that has already been used.' } },
      },
    }),
  );
  const { code, json } = await exec(UPLOAD, { play });
  assert.equal(code, 3);
  assert.equal(json.ok, false);
  assert.equal(json.reason, 'version-code-already-used');
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
  assert.equal(play.seen('POST /edits/E1:commit').length, 0);
});

test('upload rejects a bad track or a missing --aab before any request', async () => {
  const play = fakePlay();
  const badTrack = await exec(['upload', '--track', 'production', ...AAB], { play });
  const noAab = await exec(['upload', '--track', 'internal'], { play });
  assert.equal(badTrack.code, 1);
  assert.match(badTrack.json.error, /track/);
  assert.equal(noAab.code, 1);
  assert.match(noAab.json.error, /--aab/);
  assert.equal(play.calls.length, 0);
});


// ------------------------------------------------- T24: promote, rollout, status

const PROMOTE = ['promote', '--from', 'internal', '--to', 'production', '--version-code', '116019000'];

/** One edit, a production track holding `releases`, and every call a promotion may make. */
function productionRoutes(releases, overrides = {}) {
  let edits = 0;
  return {
    'POST /edits': () => ({ body: { id: `E${(edits += 1)}` } }),
    'GET /edits/E1/tracks/production': { body: { track: 'production', releases } },
    'GET /edits/E2/tracks/production': { body: { track: 'production', releases } },
    'PUT /edits/E1/tracks/production': { body: {} },
    'PUT /edits/E2/tracks/production': { body: {} },
    'POST /edits/E1:commit': { body: {} },
    'POST /edits/E2:commit': { body: {} },
    'DELETE /edits/E1': { status: 204 },
    'DELETE /edits/E2': { status: 204 },
    ...overrides,
  };
}

const written = (play) => play.playCalls().find((c) => c.method === 'PUT').json.releases;

test('promote writes a staged production release at the requested fraction', async () => {
  const play = fakePlay(productionRoutes([]));
  const { code, json } = await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, versionCode: 116019000, state: 'promoted', review: 'auto' });
  assert.deepEqual(written(play), [{ versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.1 }]);
  assert.deepEqual(play.order().slice(-2), ['PUT /edits/E1/tracks/production', 'POST /edits/E1:commit']);
});

test('a staged promotion keeps the currently completed release as the fallback', async () => {
  const live = { versionCodes: ['116000501'], status: 'completed' };
  const play = fakePlay(productionRoutes([live]));
  await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.deepEqual(written(play), [
    { versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.1 },
    live,
  ]);
});

test('fraction 1 promotes straight to completed without a userFraction', async () => {
  const play = fakePlay(productionRoutes([{ versionCodes: ['116000501'], status: 'completed' }]));
  const { json } = await exec([...PROMOTE, '--fraction', '1'], { play });
  assert.equal(json.ok, true);
  assert.deepEqual(written(play), [{ versionCodes: ['116019000'], status: 'completed' }]);
});

test('re-running a finished promotion is a no-op that reports already-promoted', async () => {
  const play = fakePlay(
    productionRoutes([{ versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.1 }]),
  );
  const { code, json } = await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, versionCode: 116019000, state: 'already-promoted' });
  assert.equal(play.order().some((key) => key.startsWith('PUT') || key.endsWith(':commit')), false);
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
});

test('already-promoted also holds for a completed release at fraction 1', async () => {
  const play = fakePlay(productionRoutes([{ versionCodes: ['116019000'], status: 'completed' }]));
  const { json } = await exec([...PROMOTE, '--fraction', '1'], { play });
  assert.equal(json.state, 'already-promoted');
});

test('the same code at a different fraction is rewritten, not skipped', async () => {
  const play = fakePlay(
    productionRoutes([{ versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.1 }]),
  );
  const { json } = await exec([...PROMOTE, '--fraction', '0.5'], { play });
  assert.equal(json.state, 'promoted');
  assert.equal(written(play)[0].userFraction, 0.5);
});

test('promote reuses the review fallback when Play refuses automatic review', async () => {
  const play = fakePlay(productionRoutes([], { 'POST /edits/E1:commit': REVIEW_REFUSAL }));
  const { code, json, err } = await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.equal(code, 0);
  assert.equal(json.review, 'manual');
  assert.equal(play.playCalls().at(-1).query.get('changesNotSentForReview'), 'true');
  assert.ok(err.some((line) => line.startsWith('::warning::')));
});

test('PG-05: promote refuses to put an older code over a higher in-progress one', async () => {
  const play = fakePlay(
    productionRoutes([{ versionCodes: ['116029000'], status: 'inProgress', userFraction: 0.1 }]),
  );
  const { code, json } = await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.match(json.error, /116029000/);
  assert.equal(play.order().some((key) => key.startsWith('PUT')), false);
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
});

test('PG-05: a higher completed code also blocks the promotion', async () => {
  const play = fakePlay(productionRoutes([{ versionCodes: ['116029000'], status: 'completed' }]));
  const { code, json } = await exec([...PROMOTE, '--fraction', '1'], { play });
  assert.equal(code, 1);
  assert.match(json.error, /116029000/);
});

test('PG-05: a higher halted code does not block the promotion', async () => {
  const play = fakePlay(
    productionRoutes([{ versionCodes: ['116029000'], status: 'halted', userFraction: 0.1 }]),
  );
  const { code, json } = await exec([...PROMOTE, '--fraction', '0.1'], { play });
  assert.equal(code, 0);
  assert.equal(json.state, 'promoted');
});

test('PG-12: an invalid fraction is refused before any network call, naming the variable', async () => {
  for (const fraction of ['', '0', '-0.1', '1.5', 'abc', 'NaN', 'Infinity']) {
    const play = fakePlay(productionRoutes([]));
    const { code, json } = await exec([...PROMOTE, '--fraction', fraction], { play });
    assert.equal(code, 1, `fraction "${fraction}"`);
    assert.match(json.error, /ANDROID_PRODUCTION_USER_FRACTION/);
    assert.equal(play.calls.length, 0, `fraction "${fraction}" made a request`);
  }
});

test('PG-12: a missing --fraction is refused before any network call', async () => {
  const play = fakePlay(productionRoutes([]));
  const { code, json } = await exec(PROMOTE, { play });
  assert.equal(code, 1);
  assert.match(json.error, /ANDROID_PRODUCTION_USER_FRACTION/);
  assert.equal(play.calls.length, 0);
});

test('promote supports closed testing (alpha) to production and still writes the staged release', async () => {
  const play = fakePlay(productionRoutes([]));
  const { code, json } = await exec(
    ['promote', '--from', 'alpha', '--to', 'production', '--version-code', '116019000', '--fraction', '0.01'],
    { play },
  );
  assert.equal(code, 0);
  assert.equal(json.state, 'promoted');
  assert.deepEqual(written(play), [{ versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.01 }]);
});

test('PG-05 holds from alpha: an older code does not replace a higher in-progress one', async () => {
  const play = fakePlay(
    productionRoutes([{ versionCodes: ['116029000'], status: 'inProgress', userFraction: 0.01 }]),
  );
  const { code, json } = await exec(
    ['promote', '--from', 'alpha', '--to', 'production', '--version-code', '116019000', '--fraction', '0.01'],
    { play },
  );
  assert.equal(code, 1);
  assert.match(json.error, /116029000/);
  assert.equal(play.order().some((key) => key.startsWith('PUT')), false);
});

test('promote only supports internal or alpha to production', async () => {
  for (const [from, to] of [['beta', 'production'], ['alpha', 'beta'], ['production', 'production']]) {
    const play = fakePlay();
    const { code, json } = await exec(
      ['promote', '--from', from, '--to', to, '--version-code', '1', '--fraction', '0.1'],
      { play },
    );
    assert.equal(code, 1, `${from} to ${to}`);
    assert.match(json.error, /internal/);
    assert.match(json.error, /alpha/);
    assert.equal(play.calls.length, 0);
  }
});

const ROLLOUT = ['rollout', '--version-code', '116019000'];
const STAGED = { versionCodes: ['116019000'], status: 'inProgress', userFraction: 0.1 };
const LIVE = { versionCodes: ['116000501'], status: 'completed' };

test('rollout --fraction widens the staged release and keeps the others untouched', async () => {
  const play = fakePlay(productionRoutes([STAGED, LIVE]));
  const { code, json } = await exec([...ROLLOUT, '--fraction', '0.5'], { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, versionCode: 116019000, state: 'inProgress', review: 'auto' });
  assert.deepEqual(written(play), [{ ...STAGED, userFraction: 0.5 }, LIVE]);
});

test('rollout --complete completes the release', async () => {
  const play = fakePlay(productionRoutes([STAGED, LIVE]));
  const { json } = await exec([...ROLLOUT, '--complete'], { play });
  assert.equal(json.state, 'completed');
  assert.deepEqual(written(play), [{ versionCodes: ['116019000'], status: 'completed' }]);
});

test('rollout --halt halts the release', async () => {
  const play = fakePlay(productionRoutes([STAGED, LIVE]));
  const { json } = await exec([...ROLLOUT, '--halt'], { play });
  assert.equal(json.state, 'halted');
  assert.deepEqual(written(play), [{ ...STAGED, status: 'halted' }, LIVE]);
});

test('rollout --fraction validates the fraction before any network call', async () => {
  for (const fraction of ['', '0', '2', 'abc']) {
    const play = fakePlay(productionRoutes([STAGED]));
    const { code, json } = await exec([...ROLLOUT, '--fraction', fraction], { play });
    assert.equal(code, 1);
    assert.match(json.error, /ANDROID_PRODUCTION_USER_FRACTION/);
    assert.equal(play.calls.length, 0);
  }
});

test('rollout needs exactly one of --fraction, --complete, --halt', async () => {
  const none = await exec(ROLLOUT, { play: fakePlay() });
  const two = await exec([...ROLLOUT, '--complete', '--halt'], { play: fakePlay() });
  assert.equal(none.code, 1);
  assert.equal(two.code, 1);
  assert.match(two.json.error, /exactly one/);
});

test('rollout of a code that is not on production fails and discards the edit', async () => {
  const play = fakePlay(productionRoutes([LIVE]));
  const { code, json } = await exec([...ROLLOUT, '--halt'], { play });
  assert.equal(code, 1);
  assert.match(json.error, /116019000/);
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
});

test('status prints the releases of a track and discards the edit', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/tracks/beta': { body: { track: 'beta', releases: [LIVE] } },
    'DELETE /edits/E1': { status: 204 },
  });
  const { code, json } = await exec(['status', '--track', 'beta'], { play });
  assert.equal(code, 0);
  assert.deepEqual(json, { ok: true, track: 'beta', releases: [LIVE] });
  assert.equal(play.seen('DELETE /edits/E1').length, 1);
});

test('status defaults to production and tolerates an empty track', async () => {
  const play = fakePlay({
    'POST /edits': { body: { id: 'E1' } },
    'GET /edits/E1/tracks/production': { body: { track: 'production' } },
    'DELETE /edits/E1': { status: 204 },
  });
  const { json } = await exec(['status'], { play });
  assert.deepEqual(json, { ok: true, track: 'production', releases: [] });
});
