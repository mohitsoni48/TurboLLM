// QA harness (not a product test): exercises the shipped classifier runtime (Marqo nsfw-image-detection-384 ONNX through
// onnxruntime-web, installed by scripts/fetch-nsfw-classifier.mjs) end to end on safe images only, following
// src/media/nsfw/test/measure-offline-judging.ts: the daemon boots in-process with no runtime seam, every non-loopback
// connection is refused by the parent's net-capture, and the verdicts, classifier version and connections are recorded.
//   MGNB_RELEASE_INSTALL=<dir holding nsfw/> MGNB_QA_SAFE_IMAGES=<png>[,<png>...] TURBOLLM_CORE_PATH=<core> npx tsx --test <this file>
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { captureConnections } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/jobs-capture'
import { bootMediaDaemon } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/media-daemon'
import { TestBackend } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/test-backend'
import { nsfwStatus, registerItem, setBlur, verdictNotice, verdictRead } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/nsfw/test/test-support/nsfw-daemon'

const INSTALL = process.env.MGNB_RELEASE_INSTALL ?? ''
const IMAGES = (process.env.MGNB_QA_SAFE_IMAGES ?? '').split(',').filter(Boolean)

test('QA real classifier: safe images judged safe by the shipped ONNX runtime, offline, with the pinned classifier version', { timeout: 300_000 }, async (t) => {
  assert.ok(INSTALL && IMAGES.length > 0, 'install and images named')
  const manifest = JSON.parse(readFileSync(join(INSTALL, 'nsfw', 'classifier.json'), 'utf8')) as { version: string }
  const net = captureConnections()
  t.after(() => net.restore())
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() }, nsfw: { install: INSTALL } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  const daemonPort = Number(new URL(daemon.origin).port)
  const from = net.connections.length

  await setBlur(daemon, true)
  const started = Date.now()
  const ids: string[] = []
  for (const path of IMAGES) {
    ids.push(await registerItem(daemon, { bytes: readFileSync(path), filename: path.split('/').pop() ?? 'image.png', declaredType: 'image/png' }))
  }
  for (const id of ids) await verdictNotice(events, id, 120_000)
  const elapsed = Date.now() - started
  const reads = await Promise.all(ids.map((id) => verdictRead(daemon, id)))
  const status = await nsfwStatus(daemon)
  console.log(JSON.stringify({ images: IMAGES, reads, status, elapsed_ms: elapsed, manifest_version: manifest.version }, null, 1))
  for (const read of reads) {
    assert.equal(read.nsfw_verdict, 'safe')
    assert.equal(read.nsfw_classifier_version, manifest.version)
  }
  const opened = net.connections.slice(from).filter((c) => c.port !== daemonPort)
  assert.deepEqual(opened, [], 'connections opened while judging, other than the harness calls to the daemon')
})
