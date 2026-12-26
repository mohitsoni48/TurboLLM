// Run from turbollm/: npx tsx --test ci-tests/android-workflows.test.ts   (the `Android script tests` job runs
// ci-tests/android-*.test.ts). Pins the shape of the Android workflows: GitHub Actions cannot run here.
// It lives outside core/scripts on purpose (plan PG-13): Core runs core/scripts/*.test.ts, and a Core failure
// skips the daemon test jobs, so an Android workflow typo must not be able to fail there.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORKFLOWS = join(REPO, '.github', 'workflows')
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/

interface Step {
  id?: string
  'continue-on-error'?: boolean
  name?: string
  uses?: string
  run?: string
  if?: string
  shell?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
  'working-directory'?: string
}

interface Job {
  name?: string
  needs?: string | string[]
  if?: string
  uses?: string
  with?: Record<string, unknown>
  'runs-on'?: string
  'timeout-minutes'?: number
  strategy?: { matrix: Record<string, unknown> }
  steps?: Step[]
}

interface Workflow {
  on: Record<string, unknown>
  permissions?: Record<string, string>
  env?: Record<string, string>
  jobs: Record<string, Job>
}

function load(file: string): { text: string; workflow: Workflow } {
  const text = readFileSync(join(WORKFLOWS, file), 'utf8')
  return { text, workflow: parse(text) as Workflow }
}

const stepsOf = (job: Job): Step[] => job.steps ?? []
const needsOf = (job: Job): string[] => [job.needs ?? []].flat()
const indexOfStep = (job: Job, matches: (step: Step) => boolean): number => stepsOf(job).findIndex(matches)
const runOf = (step: Step): string => step.run ?? ''
const codeLines = (text: string): string[] => text.split('\n').filter((line) => !line.trimStart().startsWith('#'))

function assertPinned(file: string, workflow: Workflow): void {
  for (const [id, job] of Object.entries(workflow.jobs)) {
    for (const step of stepsOf(job)) {
      if (!step.uses) continue
      const [action, ref] = step.uses.split('@')
      const pinned = action.startsWith('actions/') ? /^v\d+$/.test(ref) : FULL_COMMIT_SHA.test(ref)
      assert.ok(pinned, `${file} ${id}: ${step.uses} is not pinned (first-party: major tag, others: full sha)`)
    }
  }
}

function assertTimeouts(file: string, workflow: Workflow): void {
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.uses) continue
    assert.ok(Number.isInteger(job['timeout-minutes']), `${file} ${id} has no timeout-minutes`)
  }
}

// ---------------------------------------------------------------- android-build.yml (T25)

const build = load('android-build.yml')
const buildJob = build.workflow.jobs.build
const core = load('core-build.yml')

test('android-build is only a reusable workflow with exactly the seven inputs', () => {
  assert.deepEqual(Object.keys(build.workflow.on), ['workflow_call'])
  const inputs = (build.workflow.on.workflow_call as { inputs: Record<string, { type: string }> }).inputs
  assert.deepEqual(
    Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.type])),
    { ref: 'string', release: 'boolean', version_code: 'string', vulkan_engine: 'boolean', smoke: 'boolean', rehearsal_version: 'string', bundle: 'boolean' },
  )
})

test('android-build never sees a secret or an environment', () => {
  assert.doesNotMatch(build.text, /secrets\./)
  assert.doesNotMatch(build.text, /^\s*secrets:/m)
  assert.doesNotMatch(build.text, /^\s*environment:/m)
  assert.deepEqual(build.workflow.permissions, { contents: 'read' })
})

test('android-build sets timeouts and pins its actions', () => {
  assertTimeouts('android-build.yml', build.workflow)
  assertPinned('android-build.yml', build.workflow)
})

test('android-build neither needs core nor consumes its artifacts', () => {
  assert.doesNotMatch(build.text, /needs:/)
  assert.doesNotMatch(build.text, /download-artifact/)
})

test('the rust cache is restored only for a build that is not a release (ADR-466)', () => {
  const cache = stepsOf(buildJob).find((step) => step.uses?.startsWith('Swatinem/rust-cache@'))
  assert.ok(cache, 'no rust-cache step')
  assert.match(cache.if ?? '', /!inputs\.release/)
})

test('cargo-ndk and the emulator runner use the same pins as core-build.yml', () => {
  const coreSteps = Object.values(core.workflow.jobs).flatMap(stepsOf)
  for (const action of ['taiki-e/install-action', 'reactivecircus/android-emulator-runner', 'Swatinem/rust-cache']) {
    const here = stepsOf(buildJob).find((step) => step.uses?.startsWith(`${action}@`))
    const there = coreSteps.find((step) => step.uses?.startsWith(`${action}@`))
    assert.ok(here && there, `${action} is missing`)
    assert.equal(here.uses, there.uses)
  }
  assert.equal(build.workflow.env?.CARGO_NDK_VERSION, core.workflow.env?.CARGO_NDK_VERSION)
})

test('the emulator settings equal the core-build android-emulator job', () => {
  const pick = (step: Step) => ({
    'api-level': step.with?.['api-level'],
    arch: step.with?.arch,
    target: step.with?.target,
    'disable-animations': step.with?.['disable-animations'],
  })
  const here = stepsOf(buildJob).find((step) => step.uses?.startsWith('reactivecircus/android-emulator-runner@'))
  const there = stepsOf(core.workflow.jobs['android-emulator']).find((step) => step.uses?.startsWith('reactivecircus/android-emulator-runner@'))
  assert.ok(here && there)
  assert.deepEqual(pick(here), pick(there))
  assert.match(here.if ?? '', /inputs\.smoke/)
  assert.match(String(here.with?.script), /bash android\/scripts\/emulator-smoke\.sh/)
})

test('every --allow-unready sits behind an expression with !inputs.release and an empty version_code', () => {
  const lines = codeLines(build.text).filter((line) => line.includes('--allow-unready'))
  assert.ok(lines.length >= 1, 'no --allow-unready at all')
  for (const line of lines) {
    assert.match(line, /!inputs\.release/, line)
    assert.match(line, /inputs\.version_code == ''/, line)
  }
})

test('the CPU engine is always fetched, the Vulkan engine only when asked for', () => {
  const cpu = stepsOf(buildJob).find((step) => runOf(step).includes('fetch-engine-assets.mjs') && runOf(step).includes('llama-cpu/pin.json'))
  const vulkan = stepsOf(buildJob).find((step) => runOf(step).includes('fetch-engine-assets.mjs') && runOf(step).includes('llama-vulkan/pin.json'))
  assert.ok(cpu && vulkan)
  assert.equal(cpu.if, undefined)
  assert.match(vulkan.if ?? '', /inputs\.vulkan_engine/)
})

test('an unready engine drops its Gradle flag and the summary says so', () => {
  const gradle = stepsOf(buildJob).find((step) => runOf(step).includes('bundleRelease'))
  assert.ok(gradle)
  const run = runOf(gradle)
  assert.match(run, /-PturbollmSpawnedEngines=false/)
  assert.match(run, /-PturbollmVulkanEngine=true/)
  assert.match(run, /-PturbollmVersionCode=/)
  assert.match(run, /-x stagePlayListing/)
  assert.doesNotMatch(run, /-Pturbollm\.dir/)
  assert.ok(stepsOf(buildJob).some((step) => runOf(step).includes('GITHUB_STEP_SUMMARY')))
})

test('Kotlin unit tests run before the bundle is built, on the modules settings.gradle.kts defines', () => {
  const tests = indexOfStep(buildJob, (step) => runOf(step).includes(':turbollm-sdk:testDebugUnitTest'))
  const bundle = indexOfStep(buildJob, (step) => runOf(step).includes('bundleRelease'))
  assert.ok(tests >= 0, 'no Kotlin unit test step')
  assert.ok(tests < bundle)
  assert.match(runOf(stepsOf(buildJob)[tests]), /:composeApp:testDebugUnitTest/)
  const settings = readFileSync(join(REPO, 'android', 'settings.gradle.kts'), 'utf8')
  assert.match(settings, /include\(":composeApp"\)/)
  assert.match(settings, /include\(":turbollm-sdk"\)/)
})

test('the install order: checkout, engines, then Gradle', () => {
  const steps = stepsOf(buildJob)
  assert.ok(steps[0].uses?.startsWith('actions/checkout@'))
  const gradle = indexOfStep(buildJob, (step) => runOf(step).includes('bundleRelease'))
  for (const marker of ['npm ci', 'fetch-engine-assets.mjs', 'fetch-libnode.mjs', 'sdkmanager']) {
    const at = indexOfStep(buildJob, (step) => runOf(step).includes(marker))
    assert.ok(at >= 0 && at < gradle, `${marker} must run before Gradle`)
  }
})

test('smoke and release steps are gated on their inputs; the build gate skips the used-code check', () => {
  const verify = stepsOf(buildJob).find((step) => runOf(step).includes('verify-release-bundle.mjs'))
  assert.ok(verify)
  assert.match(verify.if ?? '', /inputs\.release/)
  assert.match(runOf(verify), /--skip-used-check/)
  assert.match(runOf(verify), /--expect-sha256/)
  const smoke = stepsOf(buildJob).find((step) => runOf(step).includes('build-apks'))
  assert.ok(smoke)
  assert.match(smoke.if ?? '', /inputs\.smoke/)
  assert.match(runOf(smoke), /--mode=universal/)
})

// The PR checks run the Kotlin unit tests only; the bundle, which every smoke and release step reads, is built by default.
test('bundle: false stops after the Kotlin unit tests, and a smoke or release build always bundles', () => {
  const inputs = (build.workflow.on.workflow_call as { inputs: Record<string, { default?: unknown }> }).inputs
  const tests = indexOfStep(buildJob, (step) => runOf(step).includes(':turbollm-sdk:testDebugUnitTest'))
  assert.equal(inputs.bundle.default, true)
  for (const step of stepsOf(buildJob).slice(tests + 1)) {
    const gated = /inputs\.(bundle|smoke|release)/.test(step.if ?? '')
    assert.ok(gated, `${step.name ?? step.uses} runs without a bundle`)
  }
  const bundle = stepsOf(buildJob).find((step) => runOf(step).includes('bundleRelease'))
  assert.equal(bundle?.if, '${{ inputs.bundle || inputs.smoke || inputs.release }}')
})

test('bundletool is pinned by version and sha256', () => {
  assert.match(build.workflow.env?.BUNDLETOOL_VERSION ?? '', /^\d+\.\d+\.\d+$/)
  assert.match(build.workflow.env?.BUNDLETOOL_SHA256 ?? '', /^[0-9a-f]{64}$/)
  assert.ok(stepsOf(buildJob).some((step) => runOf(step).includes('sha256sum -c') && runOf(step).includes('BUNDLETOOL_SHA256')))
})

test('artifacts: names, and retention 30 days (90 for a release)', () => {
  const uploads = stepsOf(buildJob).filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
  assert.deepEqual(uploads.map((step) => step.with?.name).sort(), ['android-aab-unsigned', 'android-apk-universal', 'android-smoke-logs'])
  for (const upload of uploads) {
    assert.match(String(upload.with?.['retention-days']), /inputs\.release && 90 \|\| 30/)
  }
})

// ---------------------------------------------------------------- ci.yml (T26)

const ci = load('ci.yml')
const ciJobs = ci.workflow.jobs

test('ci.yml gains the three Android jobs with their names', () => {
  assert.equal(ciJobs['android-changes']?.name, 'Android changes')
  assert.equal(ciJobs['android-app']?.name, 'Android app (Kotlin unit tests)')
  assert.equal(ciJobs['android-scripts']?.name, 'Android script tests')
  assert.ok(ciJobs['android-bundle'], 'the existing android-bundle job stays')
})

test('no Android job needs core', () => {
  for (const id of ['android-changes', 'android-app', 'android-scripts']) {
    assert.ok(!needsOf(ciJobs[id]).includes('core'), id)
  }
})

test('android-changes diffs the PR and exposes the android output', () => {
  const job = ciJobs['android-changes']
  assert.equal(job['timeout-minutes'] !== undefined, true)
  const checkout = stepsOf(job).find((step) => step.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout?.with?.['fetch-depth'], 0)
  const diff = stepsOf(job).find((step) => step.id === 'diff')
  assert.ok(diff)
  assert.match(runOf(diff), /node scripts\/ci\/changed-areas\.mjs --base "\$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}" --head "\$GITHUB_SHA" >> "\$GITHUB_OUTPUT"/)
  assert.deepEqual((job as { outputs?: Record<string, string> }).outputs, { android: '${{ steps.diff.outputs.android }}' })
})

test('android-app runs the Kotlin unit tests only: no bundle, no smoke, nothing released', () => {
  const job = ciJobs['android-app']
  assert.equal(job.uses, './.github/workflows/android-build.yml')
  assert.deepEqual(needsOf(job), ['android-changes'])
  assert.equal(job.if, "needs.android-changes.outputs.android == 'true'")
  assert.deepEqual(job.with, { ref: '', release: false, version_code: '', vulkan_engine: false, smoke: false, bundle: false })
})

// ci.yml holds checks only: the Android bundle and launch smoke run in release-rehearsal.yml and at the tag
// (android-release.yml, ADR-499); nothing in ci.yml uploads to Play.
test('ci.yml publishes nothing and calls no Play upload', () => {
  assert.equal(ciJobs['android-publish-testing'], undefined)
  assert.doesNotMatch(ci.text, /android-publish-testing\.yml|secrets: inherit/)
})

const rehearsal = load('release-rehearsal.yml')

test('release-rehearsal runs on a release branch push and by hand, and builds what the tag builds', () => {
  const on = rehearsal.workflow.on as Record<string, { branches?: string[] }>
  assert.deepEqual(Object.keys(on).sort(), ['push', 'workflow_dispatch'])
  assert.deepEqual(on.push.branches, ['release/**'])
  const { core: coreJob, 'android-app': app } = rehearsal.workflow.jobs
  assert.equal(coreJob.uses, './.github/workflows/core-build.yml')
  assert.equal(coreJob.with?.pr_checks, undefined, 'the rehearsal builds every core target')
  assert.equal(coreJob.with?.macos_only, undefined, 'the rehearsal builds every core target')
  assert.equal(coreJob.with?.release, undefined, 'the rehearsal may use the PR caches: it publishes nothing')
  assert.equal(app.uses, './.github/workflows/android-build.yml')
  assert.equal(app.with?.smoke, true)
  assert.notEqual(app.with?.bundle, false)
  assert.equal(app.with?.release, false)
  assert.equal(app.with?.vulkan_engine, true, 'android-release.yml packages the Vulkan engine at the tag')
  assert.doesNotMatch(JSON.stringify(rehearsal.workflow.jobs), /secrets/)
})

test('android-scripts runs on every PR and push and runs every existing Android test suite', () => {
  const job = ciJobs['android-scripts']
  assert.equal(job.if, undefined)
  assert.equal(job.needs, undefined)
  const runs = stepsOf(job).map(runOf)
  assert.ok(
    runs.some((run) => run.includes('node --test android/scripts/*.test.mjs scripts/ci/*.test.mjs android/engines/litert-lm-server/*.test.mjs')),
    'the node --test step must cover android/scripts, scripts/ci and the litert-lm-server tests',
  )
  const install = runs.findIndex((run) => run.includes('npm ci'))
  const shape = runs.findIndex((run) => run.includes('npx tsx --test ci-tests/android-*.test.ts'))
  assert.ok(install >= 0 && shape > install)
  // verify-release-bundle.mjs parses the daemon bundle with turbollm's acorn, so the script tests need it installed.
  const scripts = runs.findIndex((run) => run.includes('node --test android/scripts/'))
  assert.ok(scripts > install, 'npm ci must run before the Android script tests')
  assert.equal(stepsOf(job)[shape]['working-directory'], 'turbollm')
  const setupNode = stepsOf(job).find((step) => step.uses?.startsWith('actions/setup-node@'))
  assert.equal(setupNode?.with?.['cache-dependency-path'], 'turbollm/package-lock.json')
})

test('the Android jobs in ci.yml use only first-party actions', () => {
  for (const id of ['android-changes', 'android-scripts']) {
    for (const step of stepsOf(ciJobs[id])) {
      if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@v\d+$/, `${id}: ${step.uses}`)
    }
  }
  assertTimeouts('ci.yml android jobs', { ...ci.workflow, jobs: { a: ciJobs['android-changes'], b: ciJobs['android-scripts'] } })
})

// ---------------------------------------------------------------- android-engine.yml (T27, ADR-496)

const engine = load('android-engine.yml')
const engineJobs = engine.workflow.jobs
const readPin = (engineName: string) => JSON.parse(readFileSync(join(REPO, 'android', 'engines', engineName, 'pin.json'), 'utf8'))

test('android-engine triggers on the pins, the build script and the patches, and by hand', () => {
  const on = engine.workflow.on as { push: { branches: string[]; paths: string[] }; workflow_dispatch: { inputs: { engine: { type: string; options: string[] } } } }
  assert.deepEqual(on.push.branches, ['main'])
  for (const path of ['android/engines/llama-vulkan/pin.json', 'android/engines/llama-cpu/pin.json', 'android/scripts/build-static-engine.sh', 'turbollm/core/patches/llama.cpp/**']) {
    assert.ok(on.push.paths.includes(path), path)
  }
  assert.deepEqual(on.workflow_dispatch.inputs.engine.options, ['vulkan', 'cpu', 'both'])
  assert.deepEqual(engine.workflow.permissions, { contents: 'write' })
})

test('android-engine has a vulkan and a cpu job, 120 minutes each, with pinned actions', () => {
  assert.deepEqual(Object.keys(engineJobs).sort(), ['cpu', 'vulkan'])
  for (const job of Object.values(engineJobs)) assert.equal(job['timeout-minutes'], 120)
  assertPinned('android-engine.yml', engine.workflow)
})

test('the cpu job builds both ABIs', () => {
  assert.deepEqual(engineJobs.cpu.strategy?.matrix['abi' as string], ['arm64-v8a', 'x86_64'])
})

test('every gh release create is a non-latest prerelease and no step opens a PR', () => {
  const creates = codeLines(engine.text).filter((line) => line.includes('gh release create'))
  assert.ok(creates.length >= 2)
  for (const create of creates) assert.ok(create.includes('--prerelease') && create.includes('--latest=false'), create)
  assert.doesNotMatch(engine.text, /gh pr create/)
})

test('release names come from engine-release-name.mjs, patch hash included', () => {
  for (const [id, kind] of [['vulkan', 'vulkan'], ['cpu', 'cpu']] as const) {
    const runs = stepsOf(engineJobs[id]).map(runOf).join('\n')
    assert.match(runs, new RegExp(`engine-release-name\\.mjs name .*--kind ${kind}`), id)
    assert.match(runs, /--patches-dir "\$PATCHES"/, id)
  }
  assert.equal(engine.workflow.env?.PATCHES, 'turbollm/core/patches/llama.cpp')
  assert.doesNotMatch(engine.text, /android-engine-\$\{?[a-z_]*sha/i)
})

test('the engine workflow takes the source repo from the pin (no hard-coded llama.cpp repo of either kind) and uses no secret but GITHUB_TOKEN (ADR-498)', () => {
  assert.doesNotMatch(engine.text, /TurboLLM-Android-Llama/)
  assert.doesNotMatch(engine.text, /ggml-org\/llama\.cpp/)
  assert.doesNotMatch(engine.text, /secrets\.(?!GITHUB_TOKEN)/)
})

test('both Android pins and llama-source.json name the same llama.cpp repo and commit (one source, ADR-498)', () => {
  const core = JSON.parse(readFileSync(join(REPO, 'turbollm', 'core', 'crates', 'turbollm-engine-llama', 'llama-source.json'), 'utf8'))
  for (const name of ['llama-vulkan', 'llama-cpu']) {
    const pin = readPin(name)
    assert.equal(pin.repo, core.repo, `${name} repo`)
    assert.equal(pin.commit, core.commit, `${name} commit`)
  }
})

test('an asset is only replaced after the plan and verify-upload steps; a differing pinned asset fails the job', () => {
  for (const id of ['vulkan', 'cpu']) {
    const steps = stepsOf(engineJobs[id])
    const clobber = steps.findIndex((step) => runOf(step).includes('--clobber'))
    const plan = steps.findIndex((step) => runOf(step).includes('engine-release-name.mjs plan'))
    const verify = steps.findIndex((step) => runOf(step).includes('engine-release-name.mjs verify-upload'))
    assert.ok(plan >= 0 && verify > plan && clobber > verify, `${id}: plan -> verify-upload -> clobber`)
  }
})

test('the pinned source is fetched at the pin commit (patches, if any, applied) by fetch-engine-source.sh in both jobs', () => {
  for (const id of ['vulkan', 'cpu']) {
    const runs = stepsOf(engineJobs[id]).map(runOf).join('\n')
    assert.match(runs, /bash android\/scripts\/fetch-engine-source\.sh /, id)
  }
  for (const name of ['llama-vulkan', 'llama-cpu']) {
    assert.equal(readPin(name).repo, 'mohitsoni48/TurboLLM-Android-Llama')
  }
})

test('the Vulkan job builds with build-static-engine.sh, its backup under RUNNER_TEMP, Khronos fetched by commit', () => {
  const runs = stepsOf(engineJobs.vulkan).map(runOf).join('\n')
  assert.match(runs, /BACKUP_DIR="?\$RUNNER_TEMP\/engine-backup"? /)
  assert.match(runs, /bash android\/scripts\/build-static-engine\.sh/)
  assert.match(runs, /apt-get install -y ninja-build/)
  assert.match(runs, /sdkmanager/)
  const pin = readPin('llama-vulkan')
  for (const name of ['Vulkan-Headers', 'SPIRV-Headers']) {
    assert.match(pin.khronos[name], FULL_COMMIT_SHA, `${name} pin is a full commit`)
    assert.ok(runs.includes(name), `${name} is fetched`)
  }
  assert.match(runs, /fetch -q --depth 1 origin "\$sha"/)
})

test('the CPU job passes the fork-spawn define so it reaches the compile, and fails the build when it does not', () => {
  const runs = stepsOf(engineJobs.cpu).map(runOf).join('\n')
  assert.match(runs, /-DCMAKE_C_FLAGS=-DSUBPROCESS_SPAWN_VIA_FORK=1/)
  assert.match(runs, /-DCMAKE_CXX_FLAGS=-DSUBPROCESS_SPAWN_VIA_FORK=1/)
  assert.match(runs, /-DCMAKE_EXPORT_COMPILE_COMMANDS=ON/)
  const configure = indexOfStep(engineJobs.cpu, (step) => runOf(step).includes('-DCMAKE_EXPORT_COMPILE_COMMANDS=ON'))
  const check = indexOfStep(engineJobs.cpu, (step) => runOf(step).includes('check-compile-define.mjs'))
  const build = indexOfStep(engineJobs.cpu, (step) => /cmake --build/.test(runOf(step)))
  assert.ok(configure >= 0 && check >= configure && build >= check, 'configure -> check the define -> build')
  const checkRun = runOf(stepsOf(engineJobs.cpu)[check])
  assert.match(checkRun, /--header subprocess\.h/)
  assert.match(checkRun, /--define SUBPROCESS_SPAWN_VIA_FORK=1/)
})

// Upstream llama.cpp downloads its web UI from a Hugging Face bucket at build time unless told not to; that download
// broke every engine build on 2026-12-11 (the pinned bucket version is gone). The Android engines never serve that UI.
test('both engine builds turn off the prebuilt web UI download', () => {
  const cpuRuns = stepsOf(engineJobs.cpu).map(runOf).join('\n')
  assert.match(cpuRuns, /-DLLAMA_USE_PREBUILT_UI=OFF/)
  assert.match(cpuRuns, /-DLLAMA_BUILD_UI=OFF/)
  const staticScript = readFileSync(join(REPO, 'android', 'scripts', 'build-static-engine.sh'), 'utf8')
  assert.match(staticScript, /-DLLAMA_USE_PREBUILT_UI=OFF/)
  assert.match(staticScript, /-DLLAMA_BUILD_UI=OFF/)
})

test('the CPU tarball has the files at its root and the CPU job skips cleanly while the pin has no commit', () => {
  const runs = stepsOf(engineJobs.cpu).map(runOf).join('\n')
  assert.match(runs, /libllama_server\.so/)
  assert.match(runs, /libomp\.so/)
  assert.match(runs, /llama-cpu-\$abi\.tar\.gz|llama-cpu-\$\{abi\}\.tar\.gz|\$file/)
  assert.match(runs, /::notice::CPU engine pin has no commit yet/)
})

test('the summaries print the pin patch', () => {
  for (const id of ['vulkan', 'cpu']) {
    const runs = stepsOf(engineJobs[id]).map(runOf).join('\n')
    assert.ok(runs.includes('GITHUB_STEP_SUMMARY'), id)
    assert.ok(runs.includes('"sha256"'), id)
  }
})

// A GitHub API 5xx while cargo-binstall looks cargo-ndk up (exit 94, "HTTP status server error (502)") failed CI.
test('android-build retries the cargo-ndk install when taiki-e/install-action fails transiently', () => {
  const steps = stepsOf(buildJob)
  const index = steps.findIndex((step) => step.uses?.startsWith('taiki-e/install-action@'))
  const install = steps[index]
  assert.ok(install, 'no install-action step')
  assert.equal(install.with?.tool, 'cargo-ndk@${{ env.CARGO_NDK_VERSION }}', 'the version stays pinned')
  assert.ok(install.id, 'the install step needs an id')
  assert.equal(install['continue-on-error'], true)
  const fallback = steps.slice(index + 1).find((step) => step.if?.includes(`steps.${install.id}.outcome == 'failure'`))
  assert.ok(fallback, 'no step retries after the install fails')
  assert.match(runOf(fallback), /cargo binstall --no-confirm "cargo-ndk@\$CARGO_NDK_VERSION"/)
  assert.match(runOf(fallback), /sleep /)
  assert.match(runOf(fallback), /cargo install --locked cargo-ndk --version "\$CARGO_NDK_VERSION"/)
})
