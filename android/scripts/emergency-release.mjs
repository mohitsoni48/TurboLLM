#!/usr/bin/env node
// The dev-box fallback for a Play release when CI is unavailable (architecture section 7). It builds the tagged
// commit, signs it with the upload key from android/local.properties and uploads it to the INTERNAL track only.
// There is deliberately no promotion path here: production starts from the tag pipeline in CI (android-release.yml, ADR-499).
//
//   node android/scripts/emergency-release.mjs --tag vX.Y.Z [--native-from vX.Y.W] [--allow-cpu-whisper] [--dry-run]
//
// Run it from a clean worktree checked out at the tag. It needs Node, Java 17, gh (logged in) and jarsigner on PATH.
// Reads TURBOLLM_PLAY_SERVICE_ACCOUNT (the single Play service account, ADR-497) and the TURBOLLM_UPLOAD_* keystore
// lines from android/local.properties. Never reads the production service account and never starts a shell.

import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TAG_PATTERN = /^v\d+\.\d+\.\d+$/;
const WHISPER_FILE = 'libwhisper_server_vk.so';
const PROVENANCE_FILE = 'android-provenance.json';
const AAB_PATH = 'android/composeApp/build/outputs/bundle/release/composeApp-release.aab';
const JNI_LIBS = 'android/composeApp/src/androidMain/jniLibs';
const PRODUCTION_SERVICE_ACCOUNT_ENV = 'TURBOLLM_PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON';
const USAGE = 'Usage: emergency-release.mjs --tag vX.Y.Z --bundletool <jar> [--native-from vX.Y.W] [--allow-cpu-whisper] [--dry-run]';

class RefusalError extends Error {}

export function parseArgs(argv) {
  const options = { tag: undefined, bundletool: undefined, nativeFrom: undefined, allowCpuWhisper: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-cpu-whisper') options.allowCpuWhisper = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--tag') options.tag = argv[++i];
    else if (arg === '--native-from') options.nativeFrom = argv[++i];
    else if (arg === '--bundletool') options.bundletool = argv[++i];
    else throw new RefusalError(`Unknown option "${arg}". ${USAGE}`);
  }
  if (!options.tag) throw new RefusalError(`--tag vX.Y.Z is required. ${USAGE}`);
  if (!TAG_PATTERN.test(options.tag)) throw new RefusalError(`--tag must look like vX.Y.Z, got "${options.tag}"`);
  if (!options.bundletool) throw new RefusalError(`--bundletool <jar> is required (the bundle check reads the manifest with it). ${USAGE}`);
  options.nativeFrom ??= options.tag;
  if (!TAG_PATTERN.test(options.nativeFrom)) {
    throw new RefusalError(`--native-from must look like vX.Y.Z, got "${options.nativeFrom}"`);
  }
  return options;
}

/** The Gradle wrapper is started through its jar so no gradlew script (and so no shell) is involved. */
/** Arguments for verify-release-bundle.mjs. The code came from Play's next-code a moment ago, so the used-code check is skipped. */
export function verifyArgv({ tag, bundletool }) {
  return [
    'android/scripts/verify-release-bundle.mjs',
    '--aab', AAB_PATH,
    '--tag', tag,
    '--pin', 'android/engines/llama-vulkan/pin.json',
    '--cpu-pin', 'android/engines/llama-cpu/pin.json',
    '--bundletool', bundletool,
    '--skip-used-check',
  ];
}

export function gradleArgv({ versionCode, prebuiltWhisper }) {
  return [
    '-cp',
    'gradle/wrapper/gradle-wrapper.jar',
    'org.gradle.wrapper.GradleWrapperMain',
    ':composeApp:bundleRelease',
    '--no-daemon',
    '-Pkotlin.compiler.execution.strategy=in-process',
    '-x',
    'stagePlayListing',
    '-PturbollmVulkanEngine=true',
    `-PturbollmVersionCode=${versionCode}`,
    prebuiltWhisper ? `-Pturbollm.prebuiltWhisperVulkan=${prebuiltWhisper}` : '-PturbollmWhisperVulkan=false',
  ];
}

/** Returns why the run must not start, or null. `whisperAvailable` undefined means "not known yet". */
export function preflightProblem({ tag, clean, tagsAtHead, whisperAvailable, allowCpuWhisper }) {
  if (!clean) return 'The worktree is not clean; commit or stash first. Releases are built from a clean worktree.';
  if (!tagsAtHead.includes(tag)) return `HEAD is not at ${tag}; check out the tag first (git checkout ${tag}).`;
  if (whisperAvailable === false && !allowCpuWhisper) {
    return `No ${WHISPER_FILE} could be downloaded from the release; pass --allow-cpu-whisper to ship without the GPU speech engine.`;
  }
  return null;
}

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
const describeCommand = (command, args) => [command, ...args].join(' ');

/** Runs the whole procedure. Every side effect comes from `io`, so tests spawn nothing. Returns the exit code. */
export async function run(argv, io) {
  const { print } = io;
  let scratch;
  try {
    const options = parseArgs(argv);
    const root = io.repoRoot;
    const state = io.readState();
    const early = preflightProblem({ tag: options.tag, ...state, allowCpuWhisper: options.allowCpuWhisper });
    if (early) throw new RefusalError(early);

    const properties = io.readLocalProperties();
    for (const key of ['TURBOLLM_PLAY_SERVICE_ACCOUNT', 'TURBOLLM_UPLOAD_STORE_FILE', 'TURBOLLM_UPLOAD_KEY_ALIAS']) {
      if (!properties[key]) throw new RefusalError(`${key} is missing from android/local.properties`);
    }
    for (const key of ['TURBOLLM_UPLOAD_STORE_PASSWORD', 'TURBOLLM_UPLOAD_KEY_PASSWORD']) {
      if (!properties[key]) throw new RefusalError(`${key} is missing from android/local.properties`);
    }

    // The production service account never reaches a child process.
    const { [PRODUCTION_SERVICE_ACCOUNT_ENV]: _production, ...baseEnv } = io.env;
    const play = (args) => ['android/scripts/play-release.mjs', ...args];
    const playEnv = { ...baseEnv, PLAY_SERVICE_ACCOUNT_JSON: properties.TURBOLLM_PLAY_SERVICE_ACCOUNT };
    const step = async (label, command, args, options_ = {}) => {
      print(`${options.dryRun ? '[dry-run] ' : ''}${label}: ${describeCommand(command, args)}`);
      if (options.dryRun) return { code: 0, stdout: '' };
      const result = await io.spawn(command, args, { cwd: root, env: baseEnv, ...options_ });
      if (result.code !== 0) throw new RefusalError(`${label} failed (exit ${result.code})`);
      return result;
    };
    const attempt = async (label, command, args, options_ = {}) => {
      print(`${options.dryRun ? '[dry-run] ' : ''}${label}: ${describeCommand(command, args)}`);
      if (options.dryRun) return { code: 0, stdout: '' };
      return io.spawn(command, args, { cwd: root, env: baseEnv, ...options_ });
    };

    const node = process.execPath;
    const npm = io.npmCli();
    await step('Install daemon dependencies', node, [npm, 'ci'], { cwd: join(root, 'turbollm') });
    await step('Install web dependencies', node, [npm, 'ci'], { cwd: join(root, 'turbollm', 'web') });
    for (const engine of ['llama-cpu', 'llama-vulkan']) {
      await step(`Fetch the ${engine} engine`, node, [
        'android/scripts/fetch-engine-assets.mjs',
        '--pin',
        `android/engines/${engine}/pin.json`,
        '--jni-libs',
        JNI_LIBS,
      ]);
    }

    scratch = options.dryRun ? '<scratch>' : io.makeTempDir();
    const downloaded = await attempt('Download the GPU speech server', 'gh', [
      'release',
      'download',
      options.nativeFrom,
      '--repo',
      'mohitsoni48/TurboLLM',
      '--pattern',
      WHISPER_FILE,
      '--pattern',
      PROVENANCE_FILE,
      '--dir',
      scratch,
    ]);
    let prebuiltWhisper = join(scratch, WHISPER_FILE);
    if (!options.dryRun) {
      const late = preflightProblem({
        tag: options.tag,
        ...state,
        whisperAvailable: downloaded.code === 0,
        allowCpuWhisper: options.allowCpuWhisper,
      });
      if (late) throw new RefusalError(late);
      if (downloaded.code !== 0) {
        prebuiltWhisper = null;
        print('No GPU speech server in that release; building with --allow-cpu-whisper (CPU speech only).');
      } else {
        const provenance = JSON.parse(String(io.readFile(join(scratch, PROVENANCE_FILE))));
        const actual = sha256Of(io.readFile(prebuiltWhisper));
        if (actual !== provenance.whisperSha256) {
          throw new RefusalError(
            `sha256 of ${WHISPER_FILE} is ${actual} but ${PROVENANCE_FILE} says ${provenance.whisperSha256}; refusing to ship it`,
          );
        }
      }
    }

    const next = await step(
      'Pick the next version code',
      node,
      play(['next-code', '--channel', 'release', '--version', options.tag.slice(1)]),
      { env: playEnv, capture: true },
    );
    const versionCode = options.dryRun ? '<next-code>' : JSON.parse(next.stdout.trim().split('\n').at(-1)).versionCode;

    print(`${options.dryRun ? '[dry-run] ' : ''}Delete android/.kotlin`);
    if (!options.dryRun) io.removeDir(join(root, 'android', '.kotlin'));
    await step('Gradle bundleRelease', 'java', gradleArgv({ versionCode, prebuiltWhisper }), { cwd: join(root, 'android') });
    await step('Verify the bundle', node, verifyArgv(options));
    await step(
      'Sign the bundle',
      'jarsigner',
      [
        '-keystore',
        properties.TURBOLLM_UPLOAD_STORE_FILE,
        '-storepass:env',
        'TURBOLLM_UPLOAD_STORE_PASSWORD',
        '-keypass:env',
        'TURBOLLM_UPLOAD_KEY_PASSWORD',
        AAB_PATH,
        properties.TURBOLLM_UPLOAD_KEY_ALIAS,
      ],
      {
        env: {
          ...baseEnv,
          TURBOLLM_UPLOAD_STORE_PASSWORD: properties.TURBOLLM_UPLOAD_STORE_PASSWORD,
          TURBOLLM_UPLOAD_KEY_PASSWORD: properties.TURBOLLM_UPLOAD_KEY_PASSWORD,
        },
      },
    );
    await step('Upload to the internal track', node, play(['upload', '--track', 'internal', '--aab', AAB_PATH]), {
      env: playEnv,
    });
    print('Uploaded to internal. Production starts from CI (android-release.yml, ADR-499); this script stops here.');
    return 0;
  } catch (error) {
    if (!(error instanceof RefusalError)) throw error;
    print(error.message);
    return 1;
  } finally {
    if (scratch && scratch !== '<scratch>') io.removeDir(scratch);
  }
}

function readLocalProperties(root) {
  const path = join(root, 'android', 'local.properties');
  if (!existsSync(path)) return {};
  const properties = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_.]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trimStart().startsWith('#')) properties[match[1]] = match[2];
  }
  return properties;
}

function gitOutput(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
}

function npmCliPath() {
  const bin = dirname(process.execPath);
  const candidates = [
    join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new RefusalError('Could not find npm-cli.js next to the node binary');
  return found;
}

function spawnProcess(command, args, { cwd, env, capture = false } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawnChild(command, args, { cwd, env, shell: false, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
    let stdout = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.on('error', (error) => {
      console.error(error.message);
      resolvePromise({ code: 127, stdout });
    });
    child.on('close', (code) => resolvePromise({ code: code ?? 1, stdout }));
  });
}

function defaultIo() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  return {
    repoRoot,
    env: process.env,
    print: (line) => console.log(line),
    readState: () => ({
      clean: gitOutput(repoRoot, ['status', '--porcelain']).trim() === '',
      tagsAtHead: gitOutput(repoRoot, ['tag', '--points-at', 'HEAD']).split(/\r?\n/).filter(Boolean),
    }),
    readLocalProperties: () => readLocalProperties(repoRoot),
    npmCli: npmCliPath,
    makeTempDir: () => mkdtempSync(join(tmpdir(), 'turbollm-emergency-')),
    removeDir: (path) => rmSync(path, { recursive: true, force: true }),
    readFile: (path) => readFileSync(path),
    spawn: spawnProcess,
  };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) process.exitCode = await run(process.argv.slice(2), defaultIo());
