// flow:mgnb-classifier-unavailable on the daemon (MGNB-C-105; plan section 2, classifier/classifier-install.ts and
// domain/classifier-state.ts): the classifier install variants of checks.md (model file removed; one byte of it
// changed) make the classifier unavailable, nothing is loaded, the status reads unavailable, and each new image becomes
// unchecked with reason classifier_unavailable. Control: the shipped install reads ready and judges. The state line
// and overlay are the web target's half.
import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { test } from 'node:test'
import { classifierInstall, type InstallVariant } from './test-support/fake-classifier'
import { bootNsfwDaemon, finalVerdict, nsfwStatus, runJob, setBlur } from './test-support/nsfw-daemon'
import { FAKE_VERSION, nsfwImage } from './test-support/nsfw-spec'

async function unavailableInstall(t: Parameters<typeof bootNsfwDaemon>[0], variant: InstallVariant) {
  const w = await bootNsfwDaemon(t, { install: classifierInstall(variant) })
  await setBlur(w.daemon, true)
  const status = await nsfwStatus(w.daemon)
  const { mediaId } = await runJob(w, nsfwImage('image-flagged.png'))
  const verdict = await finalVerdict(w, mediaId)
  return { w, status, verdict }
}

test('MGNB-C-012.2 MGNB-C-007.1 with the model file missing from the install and the setting on, the state reads unavailable and a new image becomes unchecked with reason classifier_unavailable', async (t) => {
  const { w, status, verdict } = await unavailableInstall(t, 'model_removed')

  assert.equal(status.classifier.state, 'unavailable')
  assert.deepEqual({ verdict: verdict.nsfw_verdict, reason: verdict.nsfw_reason }, { verdict: 'unchecked', reason: 'classifier_unavailable' })
  assert.deepEqual(w.classifier.loads, [], 'nothing was handed to the runtime')
})

test('MGNB-C-009.4 a model file whose checksum does not match the install manifest is not loaded, the state reads unavailable and a new image is unchecked with reason classifier_unavailable', async (t) => {
  const { w, status, verdict } = await unavailableInstall(t, 'model_changed')

  assert.deepEqual(w.classifier.loads, [], 'the changed model file was handed to the runtime')
  assert.equal(status.classifier.state, 'unavailable')
  assert.deepEqual({ verdict: verdict.nsfw_verdict, reason: verdict.nsfw_reason }, { verdict: 'unchecked', reason: 'classifier_unavailable' })
})

test('MGNB-C-012.2 MGNB-C-009.4 control: the shipped install reads ready, is loaded from the install directory and judges', async (t) => {
  const install = classifierInstall('shipped')
  const w = await bootNsfwDaemon(t, { install })
  await setBlur(w.daemon, true)
  const { mediaId } = await runJob(w, nsfwImage('image-flagged.png'))
  const verdict = await finalVerdict(w, mediaId)

  assert.equal(verdict.nsfw_verdict, 'flagged')
  assert.equal(w.classifier.loads.length, 1, 'loaded once, on the first item')
  assert.ok(w.classifier.loads[0].modelPath.includes(basename(install)), `loaded from the install: ${w.classifier.loads[0].modelPath}`)
  assert.equal(w.classifier.loads[0].version, FAKE_VERSION)
  assert.equal((await nsfwStatus(w.daemon)).classifier.state, 'ready')
})
