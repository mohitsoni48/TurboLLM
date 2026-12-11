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
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status ?? 200 });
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
    openAab: aab ?? (() => 'aab-stream'),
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

