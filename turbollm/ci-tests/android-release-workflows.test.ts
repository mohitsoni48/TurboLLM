// Run from turbollm/: npx tsx --test ci-tests/android-release-workflows.test.ts
// GitHub Actions cannot run here, so this pins the structure of the Android upload and release workflows (plan T40,
// T50): which job holds which environment and secret, that builds never see a secret, that a missing Play secret or
// switch skips the upload with a notice and ends green (ADR-497, founder override 2026-12-11), and the step order.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows')
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/
const SECRET_READY = "steps.secrets.outputs.ready == 'true'"
const SERVICE_ACCOUNT = 'TURBOLLM_PLAY_SERVICE_ACCOUNT_JSON'
const PRODUCTION_SERVICE_ACCOUNT = 'TURBOLLM_PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON'
const KEYSTORE_SECRETS = [
  'TURBOLLM_UPLOAD_KEYSTORE_BASE64',
  'TURBOLLM_UPLOAD_STORE_PASSWORD',
  'TURBOLLM_UPLOAD_KEY_ALIAS',
  'TURBOLLM_UPLOAD_KEY_PASSWORD',
]

interface Step {
  id?: string
  name?: string
  uses?: string
  run?: string
  if?: string
  shell?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
}

interface Job {
  name?: string
  permissions?: Record<string, string>
  needs?: string | string[]
  if?: string
  environment?: string
  uses?: string
  with?: Record<string, unknown>
  secrets?: unknown
  outputs?: Record<string, string>
  'runs-on'?: string
  'timeout-minutes'?: number
  steps?: Step[]
}

interface Workflow {
  on: Record<string, { inputs?: Record<string, { type?: string; required?: boolean; options?: string[]; default?: unknown }>; types?: string[] }>
  permissions?: Record<string, string>
  concurrency?: { group: string; 'cancel-in-progress': boolean }
  jobs: Record<string, Job>
}

const scratch: string[] = []
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

const read = (file: string) => readFileSync(join(WORKFLOWS, file), 'utf8')
const load = (file: string) => parse(read(file)) as Workflow
const stepsOf = (job: Job) => job.steps ?? []
const indexOfStep = (job: Job, pattern: RegExp) =>
  stepsOf(job).findIndex((step) => pattern.test(`${step.name ?? ''}\n${step.run ?? ''}\n${step.uses ?? ''}`))
const jobText = (file: string, name: string) => JSON.stringify(load(file).jobs[name])

const testing = load('android-publish-testing.yml')
const release = load('android-release.yml')
const rollout = load('android-rollout.yml')
const ci = load('ci.yml')

const NEW_WORKFLOWS: [string, Workflow][] = [
  ['android-publish-testing.yml', testing],
  ['android-release.yml', release],
  ['android-rollout.yml', rollout],
]

test('every job in the new workflows sets timeout-minutes (called workflows carry their own)', () => {
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (job.uses) continue
      assert.ok(Number.isInteger(job['timeout-minutes']), `${file} job ${name} has no timeout-minutes`)
    }
  }
})

test('first-party actions use a major tag and everything else a 40-hex SHA', () => {
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      for (const step of stepsOf(job)) {
        if (!step.uses) continue
        const [action, ref] = step.uses.split('@')
        if (action.startsWith('actions/')) assert.match(ref, /^v\d+$/, `${file} ${name}: ${step.uses}`)
        else assert.match(ref, FULL_COMMIT_SHA, `${file} ${name}: ${step.uses}`)
      }
    }
  }
})

test('no new workflow uses pull_request_target or workflow_run', () => {
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const trigger of ['pull_request_target', 'workflow_run']) {
      assert.ok(!(trigger in workflow.on), `${file} has ${trigger}`)
    }
  }
})

// ---------- the missing-secret skip (ADR-497) ----------

/** Jobs of the new workflows that hold a secret: each starts with a `secrets` check step. */
const SECRET_JOBS: [string, string][] = [
  ['android-publish-testing.yml', 'version-code'],
  ['android-publish-testing.yml', 'upload'],
  ['android-release.yml', 'version-code'],
  ['android-release.yml', 'upload-closed-testing'],
  ['android-release.yml', 'promote-production'],
  ['android-rollout.yml', 'rollout'],
]

function runSecretCheck(job: Job, env: Record<string, string>) {
  const check = stepsOf(job).find((step) => step.id === 'secrets')
  assert.ok(check?.run, 'the secrets step has a script')
  const dir = mkdtempSync(join(tmpdir(), 'android-secret-check-'))
  scratch.push(dir)
  const script = join(dir, 'check.sh')
  const output = join(dir, 'output')
  const summary = join(dir, 'summary')
  writeFileSync(script, check.run)
  writeFileSync(output, '')
  writeFileSync(summary, '')
  const literalEnv = Object.fromEntries(Object.entries(check.env ?? {}).filter(([, value]) => !String(value).includes('secrets.')))
  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...literalEnv, ...env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  })
  assert.equal(result.status, 0, result.stderr)
  return { stdout: result.stdout, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') }
}

const secretNamesOf = (job: Job) =>
  [...JSON.stringify(stepsOf(job).find((step) => step.id === 'secrets')?.env ?? {}).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])

for (const [file, name] of SECRET_JOBS) {
  const job = load(file).jobs[name]

  test(`${file} ${name}: every step but the secret check waits for the secrets, and the job exposes ready`, () => {
    assert.equal(stepsOf(job)[0].id, 'secrets', 'the check is the first step')
    if (!['promote-production', 'rollout'].includes(name)) {
      assert.equal(job.outputs?.ready, '${{ steps.secrets.outputs.ready }}')
    }
    for (const step of stepsOf(job).slice(1)) {
      assert.ok(step.if?.includes(SECRET_READY), `${file} ${name}: step "${step.name}" is not gated on the secrets check`)
    }
  })

  test(`${file} ${name}: with a secret empty the check writes the notice and the summary and reports ready=false`, () => {
    const names = secretNamesOf(job)
    assert.ok(names.length > 0)
    for (const missing of names) {
      const env = Object.fromEntries(names.map((secret) => [secret, secret === missing ? '' : 'x']))
      const result = runSecretCheck(job, env)
      assert.match(result.stdout, new RegExp(`::notice::Play secret ${missing} not set — skipping `))
      assert.match(result.summary, new RegExp(`Play secret ${missing} not set — skipping `))
      assert.match(result.output, /^ready=false$/m)
    }
  })

  test(`${file} ${name}: with every secret present the check reports ready=true`, () => {
    const names = secretNamesOf(job)
    const result = runSecretCheck(job, Object.fromEntries(names.map((secret) => [secret, 'x'])))
    assert.doesNotMatch(result.stdout, /::notice::/)
    assert.match(result.output, /^ready=true$/m)
  })
}

test('each job asks for exactly the secrets of ADR-497', () => {
  const expectations: [string, string, string[]][] = [
    ['android-publish-testing.yml', 'version-code', [SERVICE_ACCOUNT]],
    ['android-publish-testing.yml', 'upload', [SERVICE_ACCOUNT, ...KEYSTORE_SECRETS]],
    ['android-release.yml', 'version-code', [SERVICE_ACCOUNT]],
    ['android-release.yml', 'upload-closed-testing', [SERVICE_ACCOUNT, ...KEYSTORE_SECRETS]],
    ['android-release.yml', 'promote-production', [PRODUCTION_SERVICE_ACCOUNT]],
    ['android-rollout.yml', 'rollout', [PRODUCTION_SERVICE_ACCOUNT]],
  ]
  for (const [file, name, expected] of expectations) {
    assert.deepEqual(secretNamesOf(load(file).jobs[name]).sort(), [...expected].sort(), `${file} ${name}`)
  }
})

test('credential files are removed by a step that runs even when the job failed', () => {
  for (const [file, name] of SECRET_JOBS) {
    const job = load(file).jobs[name]
    const writes = stepsOf(job).some((step) => /RUNNER_TEMP/.test(step.run ?? '') && /printf|base64/.test(step.run ?? ''))
    if (!writes) continue
    const cleanup = stepsOf(job).filter((step) => /rm -f/.test(step.run ?? ''))
    assert.ok(cleanup.length > 0, `${file} ${name} never removes its credential files`)
    for (const step of cleanup) assert.ok(step.if?.includes('always()'), `${file} ${name}: cleanup step lacks always()`)
  }
})

// ---------- T40: testing uploads ----------

test('ci.yml android-publish-testing calls the reusable workflow for same-repo alpha PRs and main pushes', () => {
  const job = ci.jobs['android-publish-testing']
  assert.equal(job.name, 'Android publish (alpha/beta)')
  assert.equal(job.needs, 'android-app')
  assert.equal(job.uses, './.github/workflows/android-publish-testing.yml')
  assert.equal(job.secrets, 'inherit')
  const condition = job.if ?? ''
  assert.ok(condition.includes("github.ref == 'refs/heads/main'"))
  assert.ok(condition.includes('github.event.pull_request.head.repo.full_name == github.repository'))
  assert.ok(condition.includes("contains(github.event.pull_request.labels.*.name, 'android-alpha')"))
  assert.equal(job.with?.environment, "${{ github.event_name == 'pull_request' && 'play-alpha' || 'play-beta' }}")
  assert.equal(job.with?.track, "${{ github.event_name == 'pull_request' && 'alpha' || 'beta' }}")
})

test('the ANDROID_PLAY_UPLOADS switch is read by a job that skips with a notice and ends green', () => {
  const gate = testing.jobs.gate
  assert.ok(gate, 'testing has a gate job')
  assert.equal(gate.environment, undefined)
  const text = JSON.stringify(gate)
  assert.ok(text.includes("vars.ANDROID_PLAY_UPLOADS == 'on'") || text.includes('ANDROID_PLAY_UPLOADS'))
  assert.ok(text.includes('::notice::'))
  assert.equal(gate.outputs?.enabled, '${{ steps.switch.outputs.enabled }}')
  for (const name of ['version-code', 'build', 'upload']) {
    const job = testing.jobs[name]
    const needs = ([] as string[]).concat(job.needs ?? [])
    assert.ok(needs.includes('gate') || needs.includes('version-code'), `${name} is downstream of the gate`)
  }
  assert.ok((testing.jobs['version-code'].if ?? '').includes("needs.gate.outputs.enabled == 'true'"))
})

test('testing workflow: inputs, serial concurrency group and the three jobs in order', () => {
  assert.deepEqual(Object.keys(testing.on), ['workflow_call'])
  assert.deepEqual(Object.keys(testing.on.workflow_call.inputs ?? {}).sort(), ['environment', 'track'])
  assert.deepEqual(testing.concurrency, { group: 'play-testing', 'cancel-in-progress': false })
  assert.deepEqual(testing.permissions, { contents: 'read' })
  assert.deepEqual(Object.keys(testing.jobs), ['gate', 'version-code', 'build', 'upload'])
  assert.equal(testing.jobs['version-code'].environment, '${{ inputs.environment }}')
  assert.equal(testing.jobs.upload.environment, '${{ inputs.environment }}')
})

test('testing build: reusable android-build with the code, no environment, no secrets', () => {
  const build = testing.jobs.build
  assert.equal(build.uses, './.github/workflows/android-build.yml')
  assert.equal(build.environment, undefined)
  assert.equal(build.secrets, undefined)
  assert.deepEqual(build.with, {
    ref: '',
    release: false,
    version_code: '${{ needs.version-code.outputs.code }}',
    vulkan_engine: true,
    smoke: false,
  })
  assert.ok(!/secrets\./.test(jobText('android-publish-testing.yml', 'build')))
})

test('testing version-code asks Play for the next testing code, from the package version', () => {
  const step = stepsOf(testing.jobs['version-code']).find((s) => /next-code/.test(s.run ?? ''))
  assert.ok(step)
  assert.match(step.run ?? '', /next-code --channel testing --version/)
  assert.match(step.run ?? '', /turbollm\/package\.json/)
  assert.equal(testing.jobs['version-code'].outputs?.code, '${{ steps.code.outputs.code }}')
})

test('testing upload: one artifact, no Gradle, signs, prints the fingerprint, then uploads', () => {
  const upload = testing.jobs.upload
  const downloads = stepsOf(upload).filter((step) => step.uses?.startsWith('actions/download-artifact'))
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].with?.name, 'android-aab-unsigned')
  assert.ok(!/gradlew|GradleWrapperMain/.test(JSON.stringify(upload)))
  const sign = indexOfStep(upload, /jarsigner(?! -verify)/)
  const verify = indexOfStep(upload, /jarsigner -verify/)
  const fingerprint = indexOfStep(upload, /keytool -printcert -jarfile/)
  const send = indexOfStep(upload, /play-release\.mjs upload/)
  assert.ok(sign >= 0 && sign < verify && verify < fingerprint && fingerprint < send, [sign, verify, fingerprint, send].join())
  assert.match(stepsOf(upload)[fingerprint].run ?? '', /SHA256:/)
  assert.match(stepsOf(upload)[fingerprint].run ?? '', /GITHUB_STEP_SUMMARY/)
  assert.match(stepsOf(upload)[send].run ?? '', /upload --track "?\$\{?TRACK/)
  assert.match(stepsOf(upload)[send].run ?? '', /re-run/i)
})

test('keystore passwords never reach a command line: jarsigner reads them from the environment', () => {
  for (const job of [testing.jobs.upload, release.jobs['upload-closed-testing']]) {
    const sign = stepsOf(job).find((step) => /jarsigner(?! -verify)/.test(step.run ?? ''))
    assert.match(sign?.run ?? '', /-storepass:env/)
    assert.match(sign?.run ?? '', /-keypass:env/)
  }
})

// ---------- T50: release ----------

test('release triggers: a published release and a manual dispatch, nothing chained to the desktop release', () => {
  assert.deepEqual(Object.keys(release.on).sort(), ['release', 'workflow_dispatch'])
  assert.deepEqual(release.on.release.types, ['published'])
  const inputs = release.on.workflow_dispatch.inputs ?? {}
  assert.equal(inputs.tag.required, true)
  assert.deepEqual(inputs.stop_at.options, ['production', 'closed-testing', 'validate'])
  assert.equal(inputs.stop_at.default, 'production')
  assert.deepEqual(release.permissions, { contents: 'read' }) // S5: upload-closed-testing alone asks for write
})

test('release concurrency is per tag and never the testing group', () => {
  assert.equal(release.concurrency?.group, 'android-release-${{ github.event.release.tag_name || inputs.tag }}')
  assert.equal(release.concurrency?.['cancel-in-progress'], false)
  assert.ok(!read('android-release.yml').includes('play-testing'))
})

test('the ANDROID_RELEASE_PIPELINE switch gates the release event only; dispatch always runs, unset skips with a notice', () => {
  const gate = release.jobs.gate
  assert.equal(gate.environment, undefined)
  const text = JSON.stringify(gate)
  assert.ok(text.includes("github.event_name == 'workflow_dispatch'"))
  assert.ok(text.includes("vars.ANDROID_RELEASE_PIPELINE == 'on'"))
  assert.ok(text.includes("startsWith(github.event.release.tag_name, 'v')"))
  assert.ok(text.includes('::notice::'))
  assert.equal(gate.outputs?.enabled, '${{ steps.switch.outputs.enabled }}')
  for (const name of ['version-code', 'build', 'upload-closed-testing', 'promote-production']) {
    assert.ok(JSON.stringify(release.jobs[name].if ?? '').includes('enabled'), `${name} waits for the gate`)
  }
})

test('the gate checks the tag against the package version and the production fraction before any upload', () => {
  const text = JSON.stringify(release.jobs.gate)
  assert.ok(text.includes('turbollm/package.json'))
  assert.ok(text.includes('ANDROID_PRODUCTION_USER_FRACTION'))
  assert.ok(text.includes("stop_at"))
  assert.match(read('android-release.yml'), /rehearsal|validate/)
  assert.deepEqual(Object.keys(release.jobs), ['gate', 'version-code', 'build', 'upload-closed-testing', 'promote-production'])
})

test('release build: a release build of the tag with the Vulkan engine and smoke, in no environment, with no secret', () => {
  const build = release.jobs.build
  assert.equal(build.uses, './.github/workflows/android-build.yml')
  assert.equal(build.environment, undefined)
  assert.equal(build.secrets, undefined)
  assert.equal(build.with?.release, true)
  assert.equal(build.with?.vulkan_engine, true)
  assert.equal(build.with?.smoke, true)
  assert.equal(build.with?.version_code, '${{ needs.version-code.outputs.code }}')
  assert.ok(String(build.with?.ref).includes('github.event.release.tag_name'))
  assert.ok(!/secrets\./.test(jobText('android-release.yml', 'build')))
})

test('release version-code picks the next release code from Play, in the release environment', () => {
  const job = release.jobs['version-code']
  assert.equal(job.environment, 'play-release')
  assert.ok(indexOfStep(job, /next-code --channel release/) >= 0)
})

test('release upload-closed-testing signs, uploads to closed testing (validate-only on a rehearsal) and attaches the whisper library', () => {
  const job = release.jobs['upload-closed-testing']
  assert.equal(job.environment, 'play-release')
  const send = stepsOf(job).find((step) => /play-release\.mjs upload/.test(step.run ?? ''))
  assert.match(send?.run ?? '', /--track alpha/)
  assert.doesNotMatch(send?.run ?? '', /--track internal/)
  assert.match(send?.run ?? '', /--validate-only/)
  const attach = stepsOf(job).find((step) => /gh release upload/.test(step.run ?? ''))
  assert.ok(attach, 'attaches release assets')
  assert.match(attach?.run ?? '', /libwhisper_server_vk\.so/)
  assert.match(attach?.run ?? '', /android-provenance\.json/)
  assert.match(attach?.if ?? '', /validate/)
  assert.ok(indexOfStep(job, /keytool -printcert -jarfile/) < indexOfStep(job, /play-release\.mjs upload/))
  assert.ok(!/gradlew|GradleWrapperMain/.test(JSON.stringify(job)))
})

test('promote-production and android-rollout are the only jobs in play-production, with no keystore and only the production key', () => {
  const holders: [string, string][] = []
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (job.environment === 'play-production') holders.push([file, name])
    }
  }
  assert.deepEqual(holders, [
    ['android-release.yml', 'promote-production'],
    ['android-rollout.yml', 'rollout'],
  ])
  for (const [file, name] of holders) {
    const text = jobText(file, name)
    assert.ok(!text.includes('TURBOLLM_UPLOAD_'), `${file} ${name} references a keystore secret`)
    assert.ok(!text.includes(`secrets.${SERVICE_ACCOUNT}`), `${file} ${name} uses the non-production service-account secret`)
    assert.ok(text.includes(`secrets.${PRODUCTION_SERVICE_ACCOUNT}`))
  }
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (job.environment !== 'play-production') {
        assert.ok(!jobText(file, name).includes('play-production'), `${file} ${name} mentions play-production`)
      }
    }
  }
})

test('promote-production writes the device-verification summary first, then promotes from closed testing', () => {
  const job = release.jobs['promote-production']
  const summary = indexOfStep(job, /device-verified/)
  const promote = indexOfStep(job, /play-release\.mjs promote/)
  assert.ok(summary >= 0 && summary < promote, `${summary} < ${promote}`)
  const text = stepsOf(job)[summary].run ?? ''
  assert.match(text, /NOT device-verified/)
  assert.ok(text.indexOf('llama-vulkan/pin.json') < text.indexOf('llama-cpu/pin.json'), 'the GPU engine line comes first')
  assert.match(text, /"GPU engine"/)
  assert.match(text, /GITHUB_STEP_SUMMARY/)
  assert.match(text, /llama-cpu\/pin\.json/)
  assert.match(text, /llama-vulkan\/pin\.json/)
  const run = stepsOf(job)[promote].run ?? ''
  assert.match(run, /promote --from alpha --to production --version-code/)
  assert.match(JSON.stringify(stepsOf(job)[promote]), /ANDROID_PRODUCTION_USER_FRACTION/)
  assert.match(job.if ?? '', /promote/)
})

test('android-rollout: manual dispatch with a code, an action and a fraction; one job in play-production', () => {
  assert.deepEqual(Object.keys(rollout.on), ['workflow_dispatch'])
  const inputs = rollout.on.workflow_dispatch.inputs ?? {}
  assert.deepEqual(Object.keys(inputs).sort(), ['action', 'fraction', 'version_code'])
  assert.deepEqual(inputs.action.options, ['raise', 'complete', 'halt'])
  assert.deepEqual(Object.keys(rollout.jobs), ['rollout'])
  const run = stepsOf(rollout.jobs.rollout).find((step) => /play-release\.mjs rollout/.test(step.run ?? ''))?.run ?? ''
  assert.match(run, /--version-code/)
  assert.match(run, /--fraction/)
  assert.match(run, /--complete/)
  assert.match(run, /--halt/)
})

// ---------- review fixes (B1, B2, S1, S2, S4, S5) ----------

const androidBuild = load('android-build.yml')

test('B1: both engine fetch steps get a GH_TOKEN, because fetch-engine-assets runs `gh release download`', () => {
  const fetches = stepsOf(androidBuild.jobs.build).filter((step) => /fetch-engine-assets\.mjs/.test(step.run ?? ''))
  assert.equal(fetches.length, 2)
  for (const step of fetches) assert.equal(step.env?.GH_TOKEN, '${{ github.token }}', step.name)
})

test('B2: a rehearsal reaches the bundle gate as --rehearsal-version, from the release gate job', () => {
  const inputs = androidBuild.on.workflow_call.inputs ?? {}
  assert.equal(inputs.rehearsal_version?.type, 'string')
  const verify = stepsOf(androidBuild.jobs.build).find((step) => /verify-release-bundle\.mjs/.test(step.run ?? ''))
  assert.ok(verify)
  assert.equal(verify.env?.REHEARSAL_VERSION, '${{ inputs.rehearsal_version }}')
  assert.match(verify.run ?? '', /--rehearsal-version "\$REHEARSAL_VERSION"/)
  assert.equal(release.jobs.build.with?.rehearsal_version, '${{ needs.gate.outputs.rehearsal_version }}')
  assert.equal(release.jobs.gate.outputs?.rehearsal_version, '${{ steps.check.outputs.rehearsal_version }}')
  const check = stepsOf(release.jobs.gate).find((step) => step.id === 'check')
  assert.match(check?.run ?? '', /rehearsal_version=/)
})

test('S1: upload-closed-testing checks the code against a fresh list of Play codes before signing', () => {
  const job = release.jobs['upload-closed-testing']
  const list = indexOfStep(job, /play-release\.mjs used-codes/)
  const check = indexOfStep(job, /check-version-code\.mjs/)
  const sign = indexOfStep(job, /jarsigner(?! -verify)/)
  assert.ok(list >= 0 && list <= check && check < sign, [list, check, sign].join())
  assert.match(stepsOf(job)[check].run ?? '', /--code "\$CODE"/)
  assert.ok(stepsOf(job)[check].if?.includes(SECRET_READY))
  assert.ok(!stepsOf(release.jobs['version-code']).some((step) => step.uses?.startsWith('actions/upload-artifact')), 'the dead used-codes artifact is gone')
})

test('S2: every artifact upload in android-build overwrites, so a re-run of a failed job stays safe', () => {
  const uploads = stepsOf(androidBuild.jobs.build).filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
  assert.equal(uploads.length, 3)
  for (const step of uploads) assert.equal(step.with?.overwrite, true, String(step.with?.name))
})

test('S4: the Play-key jobs of the testing workflow run play-release.mjs from the default branch, not the PR', () => {
  for (const name of ['version-code', 'upload']) {
    const job = testing.jobs[name]
    const trusted = stepsOf(job).filter((step) => step.uses?.startsWith('actions/checkout@') && step.with?.path === 'trusted')
    assert.equal(trusted.length, 1, name)
    assert.equal(trusted[0].with?.ref, '${{ github.event.repository.default_branch }}', name)
    for (const step of stepsOf(job)) {
      if (!/play-release\.mjs/.test(step.run ?? '')) continue
      assert.match(step.run ?? '', /trusted\/android\/scripts\/play-release\.mjs/, `${name}: ${step.name}`)
      assert.doesNotMatch((step.run ?? '').replaceAll('trusted/android/scripts/', ''), /android\/scripts\/play-release\.mjs/)
    }
  }
  // The upload job needs nothing of the PR: the bundle comes from the artifact.
  assert.equal(stepsOf(testing.jobs.upload).filter((step) => step.uses?.startsWith('actions/checkout@')).length, 1)
})

test('S5: only the job that runs `gh release upload` has contents: write', () => {
  assert.deepEqual(release.permissions, { contents: 'read' })
  for (const [name, job] of Object.entries(release.jobs)) {
    const jobPermissions = job.permissions
    if (name === 'upload-closed-testing') assert.deepEqual(jobPermissions, { contents: 'write' })
    else assert.ok(!jobPermissions || jobPermissions.contents !== 'write', name)
  }
})

// ---------- ADR-499: closed testing, then production at the fraction, no approval step ----------

test('ADR-499: promote-production runs right after the upload and waits only for the gate and the upload', () => {
  const job = release.jobs['promote-production']
  assert.deepEqual([...job.needs].sort(), ['gate', 'upload-closed-testing', 'version-code'])
  assert.deepEqual(Object.keys(release.jobs), ['gate', 'version-code', 'build', 'upload-closed-testing', 'promote-production'])
  assert.match(job.if ?? '', /upload-closed-testing\.outputs\.ready == 'true'/)
})

test('ADR-499: the workflow claims no approval step, names closed testing, and states the real barriers', () => {
  const text = read('android-release.yml')
  assert.doesNotMatch(text, /owner approv|approves the play-production|required reviewer on the play-production|WITHOUT approval|owner approval/i)
  assert.doesNotMatch(text, /internal track|to internal\b|Internal build/i)
  assert.match(text, /ADR-499/)
  assert.match(text, /closed testing/i)
  assert.match(text, /ruleset/i)
  assert.match(text, /sha256/i)
  assert.match(text, /fraction/i)
  assert.ok(!release.jobs['promote-production'].name.toLowerCase().includes('approval'))
})

test('ADR-499: promote-production still keeps the play-production environment and the fraction check in the gate', () => {
  assert.equal(release.jobs['promote-production'].environment, 'play-production')
  const check = stepsOf(release.jobs.gate).find((step) => step.id === 'check')
  assert.match(check?.run ?? '', /f > 0 && f <= 1/)
  assert.match(check?.run ?? '', /ANDROID_PRODUCTION_USER_FRACTION|FRACTION/)
})

test('ADR-499: the device-verification summary only reports; nothing in the release path fails on deviceVerified', () => {
  const job = release.jobs['promote-production']
  const summary = stepsOf(job)[indexOfStep(job, /device-verified/)].run ?? ''
  assert.doesNotMatch(summary, /exit 1/)
  for (const [file, workflow] of NEW_WORKFLOWS) {
    for (const [name, other] of Object.entries(workflow.jobs)) {
      if (file === 'android-release.yml' && name === 'promote-production') continue
      assert.ok(!JSON.stringify(other).includes('deviceVerified'), `${file} ${name} reads deviceVerified`)
    }
  }
})
