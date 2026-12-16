import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gradleArgv, parseArgs, preflightProblem, run } from './emergency-release.mjs';

const WHISPER_BYTES = Buffer.from('whisper-gpu-server');
const WHISPER_SHA = createHash('sha256').update(WHISPER_BYTES).digest('hex');
const PROVENANCE = JSON.stringify({ whisperSha256: WHISPER_SHA, versionCode: 116010000 });

test('parseArgs reads the tag, the optional native tag and both flags', () => {
  assert.deepEqual(parseArgs(['--tag', 'v1.16.1', '--bundletool', '/b.jar']), {
    tag: 'v1.16.1',
    bundletool: '/b.jar',
    nativeFrom: 'v1.16.1',
    allowCpuWhisper: false,
    dryRun: false,
  });
  assert.deepEqual(parseArgs(['--tag', 'v1.16.2', '--bundletool', '/b.jar', '--native-from', 'v1.16.1', '--allow-cpu-whisper', '--dry-run']), {
    tag: 'v1.16.2',
    bundletool: '/b.jar',
    nativeFrom: 'v1.16.1',
    allowCpuWhisper: true,
    dryRun: true,
  });
});

test('parseArgs rejects a missing or malformed tag and unknown options', () => {
  assert.throws(() => parseArgs([]), /--tag vX\.Y\.Z is required/);
  assert.throws(() => parseArgs(['--tag', 'main']), /vX\.Y\.Z/);
  assert.throws(() => parseArgs(['--tag', 'v1.16.1', '--bundletool', '/b.jar', '--native-from', 'dev']), /--native-from/);
  assert.throws(() => parseArgs(['--tag', 'v1.16.1', '--promote']), /Unknown option "--promote"/);
  assert.throws(() => parseArgs(['--tag', 'v1.16.1']), /--bundletool <jar> is required/);
});

test('gradleArgv is a plain argument list: wrapper jar, bundleRelease, the code, the whisper file', () => {
  const argv = gradleArgv({ versionCode: 116010001, prebuiltWhisper: '/tmp/libwhisper_server_vk.so' });
  assert.deepEqual(argv.slice(0, 3), ['-cp', 'gradle/wrapper/gradle-wrapper.jar', 'org.gradle.wrapper.GradleWrapperMain']);
  for (const expected of [
    ':composeApp:bundleRelease',
    '--no-daemon',
    '-Pkotlin.compiler.execution.strategy=in-process',
    '-PturbollmVulkanEngine=true',
    '-PturbollmVersionCode=116010001',
    '-Pturbollm.prebuiltWhisperVulkan=/tmp/libwhisper_server_vk.so',
  ]) {
    assert.ok(argv.includes(expected), `missing ${expected}`);
  }
  assert.deepEqual(argv.slice(argv.indexOf('-x'), argv.indexOf('-x') + 2), ['-x', 'stagePlayListing']);
  assert.ok(!argv.some((arg) => arg.startsWith('-Pturbollm.dir')), 'the Gradle build never points at a sibling checkout');
});

test('gradleArgv turns the GPU whisper server off when no prebuilt file exists', () => {
  const argv = gradleArgv({ versionCode: 116010001, prebuiltWhisper: null });
  assert.ok(argv.includes('-PturbollmWhisperVulkan=false'));
  assert.ok(!argv.some((arg) => arg.startsWith('-Pturbollm.prebuiltWhisperVulkan')));
});

test('preflightProblem refuses a dirty worktree, a worktree not at the tag, and a missing whisper file', () => {
  const ok = { tag: 'v1.16.1', clean: true, tagsAtHead: ['v1.16.1'], whisperAvailable: true, allowCpuWhisper: false };
  assert.equal(preflightProblem(ok), null);
  assert.match(preflightProblem({ ...ok, clean: false }), /clean worktree/);
  assert.match(preflightProblem({ ...ok, tagsAtHead: ['v1.16.0'] }), /not at v1\.16\.1/);
  assert.match(preflightProblem({ ...ok, tagsAtHead: [] }), /not at v1\.16\.1/);
  assert.match(preflightProblem({ ...ok, whisperAvailable: false }), /--allow-cpu-whisper/);
  assert.equal(preflightProblem({ ...ok, whisperAvailable: false, allowCpuWhisper: true }), null);
});

/** An io whose every side effect is recorded; `spawn` answers from `replies` by the command's last word. */
function fakeIo({ state = {}, localProperties, replies = {} } = {}) {
  const spawned = [];
  const lines = [];
  const removed = [];
  const io = {
    spawned,
    lines,
    removed,
    env: { PATH: '/bin', TURBOLLM_PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON: '/prod/key.json' },
    repoRoot: '/repo',
    print: (line) => lines.push(line),
    readState: () => ({ clean: true, tagsAtHead: ['v1.16.1'], ...state }),
    readLocalProperties: () =>
      localProperties ?? {
        TURBOLLM_PLAY_SERVICE_ACCOUNT: '/keys/testing-sa.json',
        TURBOLLM_UPLOAD_STORE_FILE: '/keys/upload.jks',
        TURBOLLM_UPLOAD_KEY_ALIAS: 'upload',
        TURBOLLM_UPLOAD_STORE_PASSWORD: 'store-pw',
        TURBOLLM_UPLOAD_KEY_PASSWORD: 'key-pw',
      },
    npmCli: () => '/node/npm-cli.js',
    removeDir: (path) => removed.push(path),
    makeTempDir: () => '/scratch/emergency',
    readFile: (path) => {
      if (path.endsWith('android-provenance.json')) return PROVENANCE;
      if (path.endsWith('libwhisper_server_vk.so')) return WHISPER_BYTES;
      throw new Error(`unexpected read ${path}`);
    },
    spawn: async (command, args, options = {}) => {
      spawned.push({ command, args, options });
      const key = args.includes('next-code') ? 'next-code' : command;
      const reply = replies[key];
      if (typeof reply === 'function') return reply(args, options);
      return reply ?? { code: 0, stdout: '' };
    },
  };
  return io;
}

const NEXT_CODE = { 'next-code': { code: 0, stdout: `${JSON.stringify({ ok: true, versionCode: 116010001 })}\n` } };

test('--dry-run prints the plan, spawns nothing and never mentions a promotion', async () => {
  const io = fakeIo();
  const code = await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar', '--dry-run'], io);
  assert.equal(code, 0);
  assert.equal(io.spawned.length, 0);
  const plan = io.lines.join('\n');
  assert.match(plan, /GradleWrapperMain/);
  assert.match(plan, /upload --track internal/);
  assert.match(plan, /verify-release-bundle/);
  assert.doesNotMatch(plan, /promote/);
});

test('a real run goes: npm ci x2, engine pins, whisper, next-code, Gradle, verify, sign, upload to internal', async () => {
  const io = fakeIo({ replies: NEXT_CODE });
  const code = await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io);
  assert.equal(code, 0, io.lines.join('\n'));

  const describe = io.spawned.map(({ command, args }) => [command, ...args].join(' '));
  const at = (pattern) => describe.findIndex((line) => pattern.test(line));
  const order = [
    /npm-cli\.js ci/,
    /npm-cli\.js ci/,
    /fetch-engine-assets\.mjs --pin android\/engines\/llama-cpu\/pin\.json/,
    /fetch-engine-assets\.mjs --pin android\/engines\/llama-vulkan\/pin\.json/,
    /gh release download v1\.16\.1/,
    /play-release\.mjs next-code --channel release/,
    /GradleWrapperMain/,
    /verify-release-bundle\.mjs/,
    /jarsigner/,
    /play-release\.mjs upload --track internal/,
  ];
  let previous = -1;
  for (const pattern of order) {
    const index = describe.findIndex((line, i) => i > previous && pattern.test(line));
    assert.ok(index > previous, `${pattern} not found after step ${previous}\n${describe.join('\n')}`);
    previous = index;
  }
  assert.ok(at(/GradleWrapperMain.*-PturbollmVersionCode=116010001/) >= 0);
  assert.ok(at(/GradleWrapperMain.*-Pturbollm\.prebuiltWhisperVulkan=[\\/]scratch[\\/]emergency[\\/]libwhisper_server_vk\.so/) >= 0);
  assert.ok(io.removed.some((path) => /[\\/]repo[\\/]android[\\/]\.kotlin$/.test(path)), 'android/.kotlin is deleted before Gradle');
  assert.ok(io.removed.includes('/scratch/emergency'), 'the scratch dir is removed');
});

test('a real run never uses a shell, never promotes and never hands the production service account to anything', async () => {
  const io = fakeIo({ replies: NEXT_CODE });
  await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io);
  for (const { command, args, options } of io.spawned) {
    assert.ok(!options.shell, `${command} ran with a shell`);
    assert.ok(!args.includes('promote'), 'no promotion path');
    assert.ok(!JSON.stringify(options.env ?? {}).includes('/prod/key.json'), 'production service account leaked into a child');
  }
  const next = io.spawned.find(({ args }) => args.includes('next-code'));
  assert.equal(next.options.env.PLAY_SERVICE_ACCOUNT_JSON, '/keys/testing-sa.json');
});

test('a whisper file whose sha256 differs from the provenance is refused before Gradle runs', async () => {
  const io = fakeIo({ replies: NEXT_CODE });
  io.readFile = (path) => (path.endsWith('android-provenance.json') ? PROVENANCE : Buffer.from('tampered'));
  const code = await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io);
  assert.notEqual(code, 0);
  assert.match(io.lines.join('\n'), /sha256/);
  assert.ok(!io.spawned.some(({ args }) => args.includes('org.gradle.wrapper.GradleWrapperMain')));
});

test('without a release whisper file the run stops, unless --allow-cpu-whisper is given', async () => {
  const failDownload = { gh: { code: 1, stdout: '' }, ...NEXT_CODE };
  const refused = fakeIo({ replies: failDownload });
  assert.notEqual(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], refused), 0);
  assert.match(refused.lines.join('\n'), /--allow-cpu-whisper/);
  assert.ok(!refused.spawned.some(({ args }) => args.includes('org.gradle.wrapper.GradleWrapperMain')));

  const allowed = fakeIo({ replies: failDownload });
  assert.equal(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar', '--allow-cpu-whisper'], allowed), 0, allowed.lines.join('\n'));
  const gradle = allowed.spawned.find(({ args }) => args.includes('org.gradle.wrapper.GradleWrapperMain'));
  assert.ok(gradle.args.includes('-PturbollmWhisperVulkan=false'));
});

test('a dirty worktree or the wrong tag stops the run before anything is spawned', async () => {
  const dirty = fakeIo({ state: { clean: false } });
  assert.notEqual(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], dirty), 0);
  assert.equal(dirty.spawned.length, 0);

  const wrong = fakeIo({ state: { tagsAtHead: ['v1.16.0'] } });
  assert.notEqual(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar', '--dry-run'], wrong), 0);
  assert.equal(wrong.spawned.length, 0);
});

test('a missing testing service-account path in local.properties is refused with a pointer', async () => {
  const io = fakeIo({ localProperties: {} });
  assert.notEqual(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io), 0);
  assert.match(io.lines.join('\n'), /TURBOLLM_PLAY_SERVICE_ACCOUNT/);
});

test('a failing step stops the run and is named', async () => {
  const io = fakeIo({ replies: { ...NEXT_CODE, java: { code: 1, stdout: '' } } });
  assert.notEqual(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io), 0);
  assert.match(io.lines.join('\n'), /Gradle bundleRelease/);
  assert.ok(!io.spawned.some(({ args }) => args.includes('upload')));
});

test('verify-release-bundle gets the flags it parses: --aab, --tag, both pins, --bundletool, --skip-used-check', async () => {
  const io = fakeIo({ replies: NEXT_CODE });
  assert.equal(await run(['--tag', 'v1.16.1', '--bundletool', '/tools/bundletool.jar'], io), 0, io.lines.join('\n'));
  const verify = io.spawned.find(({ args }) => args.some((a) => /verify-release-bundle\.mjs$/.test(a)));
  assert.ok(verify, 'verify step ran');
  const argv = verify.args.join(' ');
  for (const part of [
    '--aab android/composeApp/build/outputs/bundle/release/composeApp-release.aab',
    '--tag v1.16.1',
    '--pin android/engines/llama-vulkan/pin.json',
    '--cpu-pin android/engines/llama-cpu/pin.json',
    '--bundletool /tools/bundletool.jar',
    '--skip-used-check',
  ]) assert.ok(argv.includes(part), `missing "${part}" in: ${argv}`);
});

test('--bundletool is required', async () => {
  const io = fakeIo();
  assert.notEqual(await run(['--tag', 'v1.16.1', '--dry-run'], io), 0);
  assert.match(io.lines.join('\n'), /--bundletool/);
});
