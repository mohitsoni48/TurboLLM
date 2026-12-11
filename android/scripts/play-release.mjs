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
import { readFile as readFileFromDisk } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { versionCodeFor } from './version-code.mjs';

const PACKAGE_NAME = 'com.turbollm';
const SERVICE_ACCOUNT_ENV = 'PLAY_SERVICE_ACCOUNT_JSON';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const API_ROOT = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_NAME}`;
const USAGE = 'Usage: play-release.mjs <used-codes|next-code> [options]';

class CliError extends Error {}

class PlayApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const base64Url = (value) => Buffer.from(value).toString('base64url');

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

  async request(method, path, { query, body } = {}) {
    const url = new URL(`${API_ROOT}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const headers = { authorization: `Bearer ${await this.accessToken()}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await this.fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
};

/** Entry point with every side effect injectable. Returns the process exit code. */
export async function run(argv, io) {
  const {
    env,
    fetch,
    now = Date.now,
    readFile = readFileFromDisk,
    out = console.log,
    err = console.error,
  } = io;
  const [commandName, ...rest] = argv;
  const fail = (message) => {
    err(message);
    out(JSON.stringify({ ok: false, error: message }));
    return 1;
  };
  try {
    const command = COMMANDS[commandName];
    if (!command) throw new CliError(`Unknown command "${commandName ?? ''}". ${USAGE}`);
    const options = parseOptions(rest);
    const serviceAccount = await loadServiceAccount(env, readFile);
    const client = new PlayClient({ serviceAccount, fetch, now });
    const result = await command({ client, options, io });
    out(JSON.stringify(result));
    return 0;
  } catch (error) {
    return fail(error.message);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  process.exitCode = await run(process.argv.slice(2), { env: process.env, fetch: globalThis.fetch });
}
