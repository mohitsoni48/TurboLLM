#!/usr/bin/env node
// The only CI code that talks to Google Play (architecture sections 2.5 and 3).
//
//   play-release.mjs used-codes
//   play-release.mjs next-code --channel release|testing --version X.Y.Z
//
// Environment: PLAY_SERVICE_ACCOUNT_JSON = path to the service-account JSON file
// (the single Play service account, ADR-497).
// stdout carries exactly one JSON line; diagnostics go to stderr.
// Zero npm dependencies: RS256 JWT via node:crypto, Play Developer API v3 via fetch.

import { createSign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile as readFileFromDisk, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { versionCodeFor } from './version-code.mjs';

const PACKAGE_NAME = 'com.turbollm';
const SERVICE_ACCOUNT_ENV = 'PLAY_SERVICE_ACCOUNT_JSON';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const API_ROOT = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_NAME}`;
const UPLOAD_ROOT = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE_NAME}`;
const USAGE = 'Usage: play-release.mjs <used-codes|next-code|upload> [options]';

/** A failure with a stable exit code and, for callers that branch on it, a machine-readable reason. */
class CliError extends Error {
  constructor(message, { exitCode = 1, reason } = {}) {
    super(message);
    this.exitCode = exitCode;
    this.reason = reason;
  }
}

class PlayApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EXIT_VERSION_CODE_USED = 3;
const MAX_EDIT_ATTEMPTS = 3;
const UPLOAD_TRACKS = ['internal', 'alpha', 'beta'];

const isReviewRefusal = (error) => error.status === 400 && /changesNotSentForReview/i.test(error.message);
const isEditConflict = (error) => error.status === 409;
const isVersionCodeUsed = (error) => /version ?code.*already.*used/i.test(error.message);

const REVIEW_WARNING =
  '::warning::Play did not send this release for review (an earlier rejection is open). ' +
  'Open Publishing overview in the Play Console and press Send changes for review.';

/** Streams the bundle from disk; never holds the whole AAB in memory. */
async function openAabFromDisk(path) {
  const { size } = await stat(path);
  return { body: Readable.toWeb(createReadStream(path)), size };
}

const base64Url =(value) => Buffer.from(value).toString('base64url');

export function signJwt(serviceAccount, issuedAtSeconds) {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: PLAY_SCOPE,
      aud: serviceAccount.token_uri ?? DEFAULT_TOKEN_URI,
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + 3600,
    }),
  );
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(serviceAccount.private_key);
  return `${header}.${claims}.${signature.toString('base64url')}`;
}

class PlayClient {
  constructor({ serviceAccount, fetch, now }) {
    this.serviceAccount = serviceAccount;
    this.fetch = fetch;
    this.now = now;
    this.token = undefined;
  }

  async accessToken() {
    if (this.token) return this.token;
    const assertion = signJwt(this.serviceAccount, Math.floor(this.now() / 1000));
    const response = await this.fetch(this.serviceAccount.token_uri ?? DEFAULT_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!response.ok) throw new PlayApiError(response.status, 'Could not obtain a Play access token');
    this.token = (await response.json()).access_token;
    return this.token;
  }

  async request(method, path, { query, body, root = API_ROOT, upload } = {}) {
    const url = new URL(`${root}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const headers = { authorization: `Bearer ${await this.accessToken()}` };
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (upload) {
      headers['content-type'] = 'application/octet-stream';
      headers['content-length'] = String(upload.size);
      init.body = upload.body;
      init.duplex = 'half';
    }
    const response = await this.fetch(url, init);
    const text = await response.text();
    const payload = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new PlayApiError(response.status, payload.error?.message ?? `HTTP ${response.status}`);
    }
    return payload;
  }

  insertEdit() {
    return this.request('POST', '/edits').then((edit) => edit.id);
  }

  deleteEdit(editId) {
    return this.request('DELETE', `/edits/${editId}`);
  }

  async uploadBundle(editId, upload) {
    const bundle = await this.request('POST', `/edits/${editId}/bundles`, {
      root: UPLOAD_ROOT,
      query: { uploadType: 'media' },
      upload,
    });
    return bundle.versionCode;
  }

  updateTrack(editId, track, releases) {
    return this.request('PUT', `/edits/${editId}/tracks/${track}`, { body: { track, releases } });
  }

  validateEdit(editId) {
    return this.request('POST', `/edits/${editId}:validate`);
  }

  commitEdit(editId, { sendForReview = true } = {}) {
    const query = sendForReview ? undefined : { changesNotSentForReview: 'true' };
    return this.request('POST', `/edits/${editId}:commit`, { query });
  }

  async listVersionCodes(editId) {
    const [bundles, apks] = await Promise.all([
      this.request('GET', `/edits/${editId}/bundles`),
      this.request('GET', `/edits/${editId}/apks`),
    ]);
    const codes = [...(bundles.bundles ?? []), ...(apks.apks ?? [])].map((entry) => entry.versionCode);
    return [...new Set(codes)].sort((a, b) => a - b);
  }
}

/** Runs `work(editId)` in a fresh edit and always deletes that edit afterwards. */
async function inReadOnlyEdit(client, work) {
  const editId = await client.insertEdit();
  try {
    return await work(editId);
  } finally {
    await client.deleteEdit(editId).catch(() => {});
  }
}

const fetchUsedCodes = (client) => inReadOnlyEdit(client, (editId) => client.listVersionCodes(editId));

/** One edit: `work` writes, `finish` ends it. Any failure deletes the still-open edit before rethrowing. */
async function attemptEdit(client, work, finish) {
  const editId = await client.insertEdit();
  try {
    await work(editId);
    return await finish(editId);
  } catch (error) {
    await client.deleteEdit(editId).catch(() => {});
    throw error;
  }
}

/**
 * Applies `work` to an edit and commits it (architecture 2.5): up to MAX_EDIT_ATTEMPTS on edit
 * conflicts, and when Play refuses to send the change for review, redo it on a fresh edit committed
 * with changesNotSentForReview=true. With `validateOnly` the edit is validated, then discarded.
 */
async function applyEdit(client, work, { validateOnly = false, warn }) {
  const validateAndDiscard = async (editId) => {
    await client.validateEdit(editId);
    await client.deleteEdit(editId);
    return { state: 'validated' };
  };
  const commit = async (editId) => {
    await client.commitEdit(editId);
    return { review: 'auto' };
  };
  const commitWithoutReview = async (editId) => {
    await client.commitEdit(editId, { sendForReview: false });
    return { review: 'manual' };
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await attemptEdit(client, work, validateOnly ? validateAndDiscard : commit);
    } catch (error) {
      if (isReviewRefusal(error)) {
        const outcome = await attemptEdit(client, work, commitWithoutReview);
        warn(REVIEW_WARNING);
        return outcome;
      }
      if (!isEditConflict(error) || attempt >= MAX_EDIT_ATTEMPTS) throw error;
    }
  }
}

function parseOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) throw new CliError(`Unexpected argument "${arg}". ${USAGE}`);
    const name = arg.slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) options[name] = true;
    else {
      options[name] = next;
      i += 1;
    }
  }
  return options;
}

function requireOption(options, name) {
  if (typeof options[name] !== 'string') throw new CliError(`--${name} is required`);
  return options[name];
}

async function loadServiceAccount(env, readFile) {
  const path = env[SERVICE_ACCOUNT_ENV];
  if (!path) {
    throw new CliError(
      `${SERVICE_ACCOUNT_ENV} is not set: the Play service-account JSON secret is missing, so nothing can be sent to Google Play`,
    );
  }
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new CliError(`${SERVICE_ACCOUNT_ENV} points to "${path}", which is not a readable service-account JSON file`);
  }
}

const COMMANDS = {
  async 'used-codes'({ client }) {
    return { ok: true, usedCodes: await fetchUsedCodes(client) };
  },

  async 'next-code'({ client, options }) {
    const channel = requireOption(options, 'channel');
    const version = requireOption(options, 'version');
    // Validate before any network traffic so a typo never costs a token request.
    versionCodeFor({ version, channel, usedCodes: [] });
    const usedCodes = await fetchUsedCodes(client);
    return { ok: true, versionCode: versionCodeFor({ version, channel, usedCodes }) };
  },

  async upload({ client, options, io }) {
    const track = requireOption(options, 'track');
    if (!UPLOAD_TRACKS.includes(track)) {
      throw new CliError(`--track must be one of ${UPLOAD_TRACKS.join(', ')}, got "${track}"`);
    }
    const aabPath = requireOption(options, 'aab');
    let versionCode;
    const work = async (editId) => {
      try {
        versionCode = await client.uploadBundle(editId, await io.openAab(aabPath));
      } catch (error) {
        if (!isVersionCodeUsed(error)) throw error;
        throw new CliError(error.message, { exitCode: EXIT_VERSION_CODE_USED, reason: 'version-code-already-used' });
      }
      await client.updateTrack(editId, track, [{ versionCodes: [String(versionCode)], status: 'completed' }]);
    };
    const state = await applyEdit(client, work, {
      validateOnly: options['validate-only'] === true,
      warn: io.err,
    });
    return { ok: true, versionCode, ...state };
  },
};

/** Entry point with every side effect injectable. Returns the process exit code. */
export async function run(argv, io) {
  const {
    env,
    fetch,
    now = Date.now,
    readFile = readFileFromDisk,
    openAab = openAabFromDisk,
    out = console.log,
    err = console.error,
  } = io;
  const [commandName, ...rest] = argv;
  const fail = (error) => {
    err(error.message);
    out(JSON.stringify({ ok: false, error: error.message, ...(error.reason && { reason: error.reason }) }));
    return error.exitCode ?? 1;
  };
  try {
    const command = COMMANDS[commandName];
    if (!command) throw new CliError(`Unknown command "${commandName ?? ''}". ${USAGE}`);
    const options = parseOptions(rest);
    const serviceAccount = await loadServiceAccount(env, readFile);
    const client = new PlayClient({ serviceAccount, fetch, now });
    const result = await command({ client, options, io: { err, openAab } });
    out(JSON.stringify(result));
    return 0;
  } catch (error) {
    return fail(error);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  process.exitCode = await run(process.argv.slice(2), { env: process.env, fetch: globalThis.fetch });
}
