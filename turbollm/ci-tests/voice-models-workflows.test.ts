// Run from turbollm/: npx tsx --test ci-tests/voice-models-workflows.test.ts   (part of the daemon `npm test`).
// Every pipeline that builds the web app restores web/.voice-models from a cache first, so CI, releases, npm publish
// and the Android build reuse verified speech-detection models instead of downloading them on every run (plan
// P2-2b, QG-3). The fetch script's SHA-256 check is what makes a restored cache safe to use.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows')
const MODELS_FOLDER = 'turbollm/web/.voice-models'
const MANIFEST_HASH = "hashFiles('turbollm/web/voice-models.json')"
const CACHE_ACTION = 'actions/cache@v6'

interface Step {
  name?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  'working-directory'?: string
}

interface Workflow {
  jobs: Record<string, { steps?: Step[] }>
}

/** Each workflow, the job in it that builds the web app, and the first step of that job that does. */
const WEB_BUILDS: Array<{ file: string; job: string; buildsWeb: (step: Step) => boolean }> = [
  {
    file: 'ci.yml',
    job: 'web',
    buildsWeb: (step) => step.run === 'npm run build' && step['working-directory'] === 'turbollm/web',
  },
  { file: 'desktop-release.yml', job: 'build', buildsWeb: (step) => runOf(step).includes('npm run build:web') },
  // `npm publish` runs prepublishOnly, which runs build:web.
  { file: 'npm-publish.yml', job: 'publish', buildsWeb: (step) => runOf(step).includes('npm-publish-retry.mjs') },
  // bundleRelease merges assets, which runs stageDaemonAssets, which builds the web app.
  { file: 'android-build.yml', job: 'build', buildsWeb: (step) => runOf(step).includes(':composeApp:bundleRelease') },
]

function runOf(step: Step): string {
  return step.run ?? ''
}

function stepsOf(file: string, job: string): Step[] {
  const workflow = parse(readFileSync(join(WORKFLOWS, file), 'utf8')) as Workflow
  const steps = workflow.jobs[job]?.steps
  assert.ok(steps, `${file} has no job ${job} with steps`)
  return steps
}

function isModelCache(step: Step): boolean {
  return step.uses?.startsWith('actions/cache@') === true && step.with?.path === MODELS_FOLDER
}

for (const { file, job, buildsWeb } of WEB_BUILDS) {
  test(`${file} restores the voice-model cache, keyed by the manifest, before it builds the web app`, () => {
    const steps = stepsOf(file, job)
    const buildAt = steps.findIndex(buildsWeb)
    const cacheAt = steps.findIndex(isModelCache)

    assert.ok(buildAt >= 0, `${file} ${job}: the web build step was not found`)
    assert.ok(cacheAt >= 0, `${file} ${job}: no actions/cache step with path ${MODELS_FOLDER}`)
    assert.ok(cacheAt < buildAt, `${file} ${job}: the voice-model cache comes after the web build`)
    const cache = steps[cacheAt]
    assert.equal(cache.uses, CACHE_ACTION)
    assert.ok(String(cache.with?.key).includes(MANIFEST_HASH), `${file} ${job}: cache key lacks ${MANIFEST_HASH}`)
  })
}
