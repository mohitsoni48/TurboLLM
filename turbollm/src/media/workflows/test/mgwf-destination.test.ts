// Where model files go, or why they must be placed by hand (checks.md flow:mgwf-manual-placement,
// flow:mgwf-imported-no-download; MGWF-C-028, MGWF-C-030.1 through MGWF-C-107), with the owner's answers SF-29 (the
// install location is the ComfyUI working folder of Settings > ComfyUI) and SF-32 (this computer's host name is local
// for the parent's shares_gpu default too). The daemon judges locality from the stored ComfyUI address; the
// connection to an address of another machine or of this computer's LAN interface is routed to comfy-stub.
import assert from 'node:assert/strict'
import { hostname } from 'node:os'
import { type TestContext, test } from 'node:test'
import { defaultConfig } from '../../../config/config'
import { resolvedSharesGpu } from '../../shares-gpu'
import { OTHER_MACHINE, ownLanAddress, routeToLoopback, sameStubAt } from './test-support/dl-address'
import {
  acceptSet,
  defaultReadiness,
  EDIT,
  LORA,
  manualEntries,
  modelHostFor,
  offerFor,
  openEvents,
  readAfterRecheck,
  refusalOf,
  sha256Of,
  T2I,
  TEXT_TO_VIDEO_SET,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import { mgwfFixtureBytes } from './test-support/mgwf-spec'
import type { ModelHost } from './test-support/model-host'
import type { WorkflowWorld } from './test-support/workflow-world'

function routed(t: TestContext, host: string): void {
  const restore = routeToLoopback(host)
  t.after(restore)
}

/** The manual route for text to video: no offer, a forced accept refused, nothing requested, the files listed. */
async function assertManualTextToVideo(w: WorkflowWorld, host: ModelHost, reason: string): Promise<void> {
  const read = await readAfterRecheck(w)
  assert.equal(defaultReadiness(read, 'text_to_video').state, 'models_missing', 'precondition: comfy-stub answered and the files are missing')
  const offer = await w.workflows.downloadOffer('text_to_video')
  assert.ok(offer.status >= 400, `no download is offered (${offer.status} ${JSON.stringify(offer.body)})`)
  const forced = await w.workflows.downloadAccept('text_to_video', 'forced')
  assert.ok(forced.status >= 400, `a forced accept is refused (${forced.status} ${JSON.stringify(forced.body)})`)
  assert.deepEqual({ requests: host.requests.length, elsewhere: host.elsewhere }, { requests: 0, elsewhere: [] }, 'nothing was requested')

  const entry = manualEntries(read, 'text_to_video').find((e) => e.workflowId === 'default.text_to_video')
  assert.ok(entry, `the read lists the default's files to place by hand: ${JSON.stringify(read.modes.text_to_video.models)}`)
  assert.equal(entry.reason, reason, 'the manual reason')
  assert.deepEqual(
    [...entry.files].sort((a, b) => a.name.localeCompare(b.name)),
    TEXT_TO_VIDEO_SET.map((m) => ({ name: m.name, folderKind: m.folder_kind, source: m.address })).sort((a, b) => a.name.localeCompare(b.name)),
    'each missing file with its folder kind and its manifest source address',
  )
}

test('MGWF-C-028.1 with a ComfyUI address on another machine a models_missing default lists its files for placing by hand and offers no download', async (t) => {
  const host = await modelHostFor(t)
  routed(t, OTHER_MACHINE)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], comfyAddress: sameStubAt(OTHER_MACHINE) })
  await assertManualTextToVideo(w, host, 'mgwf.manual.reason_remote')
})

test('MGWF-C-028.2 with a local ComfyUI address but no known install location the same manual list is shown and no download offered', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], install: 'none' })
  await assertManualTextToVideo(w, host, 'mgwf.manual.reason_remote')
})

test('MGWF-C-028.3 with a ComfyUI address that is this computer’s own LAN address and a known install a download is offered into <install>/models and no manual list', async (t) => {
  const lan = ownLanAddress()
  if (lan === null) {
    t.skip('this computer has no non-loopback IPv4 address')
    return
  }
  await modelHostFor(t)
  routed(t, lan)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], comfyAddress: sameStubAt(lan) })
  const read = await readAfterRecheck(w)
  assert.equal(defaultReadiness(read, 'text_to_video').state, 'models_missing', 'precondition: comfy-stub answered at the LAN address')
  assert.deepEqual(manualEntries(read, 'text_to_video'), [], 'no manual list')
  const offer = await offerFor(w, 'text_to_video')
  assert.equal(offer.destination, w.install.modelsDir, 'the destination is the gate path’s parent models folder')
})

test('MGWF-C-030.1 an imported workflow with a missing model offers no download and lists the file and its folder kind for placing by hand', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t)
  const saved = await w.workflows.importAndSave(mgwfFixtureBytes('graphs/t2i-lora.json'), 't2i lora.json', { mode: 'text_to_image', name: 'With LoRA' })
  assert.equal(saved.status, 200, `the import answered ${saved.status} ${JSON.stringify(saved.body)}`)
  assert.ok((await w.workflows.chooseActive('text_to_image', saved.body.id)).status < 300, 'the imported workflow is made active')

  const read = await readAfterRecheck(w)
  const entry = manualEntries(read, 'text_to_image').find((e) => e.workflowId === saved.body.id)
  assert.ok(entry, `the read lists the imported workflow's files to place by hand: ${JSON.stringify(read.modes.text_to_image.models)}`)
  assert.deepEqual(
    { reason: entry.reason, files: entry.files.map((f) => ({ name: f.name, folderKind: f.folderKind })) },
    { reason: 'mgwf.manual.reason_imported', files: [{ name: LORA.name, folderKind: LORA.folder_kind }] },
    'the missing LoRA with its folder kind, for the imported reason',
  )
  const offer = await w.workflows.downloadOffer('text_to_image')
  assert.ok(offer.status >= 400, `no download is offered for the imported workflow (${offer.status} ${JSON.stringify(offer.body)})`)
  const forced = await w.workflows.downloadAccept('text_to_image', 'forced')
  assert.ok(forced.status >= 400, `a forced accept is refused (${forced.status})`)
  assert.deepEqual({ requests: host.requests.length, elsewhere: host.elsewhere }, { requests: 0, elsewhere: [] }, 'nothing was requested')
})

test('SF-29 MGWF-C-028 an install known only through the ComfyUI working folder of Settings receives the files at <workingFolder>/models/<kind>/<name>', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [EDIT.name], install: 'working_folder' })
  const events = await openEvents(w)
  const offer = await offerFor(w, 'text_to_image')
  assert.equal(offer.destination, w.install.modelsDir, 'the destination is the working folder’s models folder')
  await acceptSet(w, 'text_to_image')
  await waitForSet(events, 'text_to_image', 'done')
  assert.equal(sha256Of(w.install.pathOf(T2I.base)), T2I.base.sha256, `the file is at ${w.install.pathOf(T2I.base)}`)
  assert.equal(refusalOf(await w.workflows.downloadOffer('text_to_image')).status >= 400, true, 'nothing is left to offer')
})

test('SF-32 MGWF-C-107 a ComfyUI address written as this computer’s host name, in other letter case, defaults shares_gpu to on', () => {
  const config = defaultConfig()
  config.comfyui.url = `http://${hostname().toUpperCase()}:8188`
  config.mediaGeneration = { ...config.mediaGeneration, backend: 'comfyui', sharesGpu: null }
  assert.equal(resolvedSharesGpu(config), true, `${config.comfyui.url} is this computer`)
})
