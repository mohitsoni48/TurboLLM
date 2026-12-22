// Who may change workflows and model files (checks.md contract:mgwf-capability-routes, flow:mgwf-link-read-only;
// MGWF-C-070 through MGWF-C-109) and the owner's answers SF-31 (media model downloads need config:write everywhere,
// the Downloads list's routes and Turbo Link's included) and SF-35 (Check again and the edit read need config:write).
// Remote credentials arrive on the remote-access ingress (IngressCaller); Turbo Link tokens through the façade.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { type CallResult, ContractClient } from '../../test/test-support/contract-client'
import { linkToken } from '../../test/test-support/jobs-daemon'
import { assertPermissionDenied } from '../../test/test-support/store-credentials'
import { assertConfigWriteRefused, facadeWorkflows, remoteCaller, remoteWorkflows } from './test-support/dl-credentials'
import {
  acceptSet,
  EDIT,
  modelHostFor,
  openEvents,
  rowsNamed,
  startChatDownload,
  T2I,
  TEXT_TO_VIDEO_SET,
  VIDEO,
  waitForPartBytes,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import { mgwfFixtureBytes } from './test-support/mgwf-spec'
import type { WorkflowClient } from './test-support/workflow-client'
import type { WorkflowWorld, WorkflowWorldOptions } from './test-support/workflow-world'

const SLOW = 128 * 1024

/** A world with the text to video set downloaded by the owner, text to image's checkpoint absent. */
async function textToVideoDownloaded(t: TestContext, configure?: WorkflowWorldOptions['configure']) {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [EDIT.name], configure })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_video')
  await waitForSet(events, 'text_to_video', 'done')
  return { w, host }
}

/** One imported text to image workflow, saved by the owner; answers its ID. */
async function ownerImport(w: WorkflowWorld): Promise<string> {
  const saved = await w.workflows.importAndSave(mgwfFixtureBytes('graphs/t2i-basic.json'), 'owner.json', { mode: 'text_to_image', name: 'Owner' })
  assert.equal(saved.status, 200, `the owner's import answered ${saved.status} ${JSON.stringify(saved.body)}`)
  return saved.body.id
}

/** What a refused write must leave unchanged: the active choices, the workflow lists and the text to video files. */
async function hostState(w: WorkflowWorld) {
  const read = await w.workflows.capabilities()
  assert.equal(read.status, 200, `the owner's read answered ${read.status} ${JSON.stringify(read.body)}`)
  const modes = Object.entries(read.body.modes).map(([mode, m]) => ({ mode, active: m.active, ids: m.workflows.map((wf) => wf.id).sort() }))
  return { modes, files: TEXT_TO_VIDEO_SET.map((m) => w.install.fileFacts(m)) }
}

test('MGWF-C-070.1 a remote credential without config write is refused an import and a download start naming config:write, and nothing is stored or started', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })
  const r1 = remoteWorkflows(remoteCaller(t, w, ['media:generate']))

  assertConfigWriteRefused(await r1.importFile(mgwfFixtureBytes('graphs/t2i-basic.json'), 'sneaky.json'), 'R1’s import')
  assertConfigWriteRefused(await r1.downloadAccept('text_to_image', 'k'), 'R1’s download start')
  const after = await hostState(w)
  assert.deepEqual(after.modes.find((m) => m.mode === 'text_to_image')?.ids, ['default.text_to_image'], 'no workflow was stored')
  assert.deepEqual(host.requests, [], 'no download was started')

  const ownerImport = await w.workflows.importFile(mgwfFixtureBytes('graphs/t2i-basic.json'), 'owner.json')
  assert.equal(ownerImport.status, 200, 'the owner may import (the refusal is the capability’s, not the route’s)')
})

test('MGWF-C-070.1 every remaining workflow write sent once by a remote credential without config write is refused naming config:write', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })
  const id = await ownerImport(w)
  const staged = await w.workflows.importFile(mgwfFixtureBytes('graphs/t2i-basic.json'), 'staged.json')
  assert.equal(staged.status, 200, `the owner's staging import answered ${staged.status}`)
  const r1 = remoteWorkflows(remoteCaller(t, w, ['media:generate']))
  const before = await hostState(w)

  const writes: [string, (c: WorkflowClient) => Promise<CallResult<unknown>>][] = [
    ['save_import', (c) => c.saveImport(staged.body.importId, { mode: 'text_to_image', name: 'Sneaky', mapping: staged.body.proposals.text_to_image })],
    ['edit', (c) => c.edit(id, { name: 'Renamed' })],
    ['replace_file', (c) => c.replaceFile(id, mgwfFixtureBytes('graphs/t2i-replaced.json'), 'replaced.json')],
    ['delete', (c) => c.delete(id)],
    ['choose_active', (c) => c.chooseActive('text_to_image', id)],
    ...(['pause', 'resume', 'cancel', 'retry'] as const).map((action) => [`download_${action}`, (c: WorkflowClient) => c.downloadAction('text_to_image', action)] as [string, (c: WorkflowClient) => Promise<CallResult<unknown>>]),
  ]
  for (const [name, write] of writes) assertConfigWriteRefused(await write(r1), `R1’s ${name}`)
  assert.deepEqual(await hostState(w), before, 'nothing changed')
})

test('MGWF-C-070.2 a credential without media:generate is refused the capabilities read with permission_denied, and one with it reads them', async (t) => {
  const w = await worldFor(t)
  const r2 = remoteWorkflows(remoteCaller(t, w, ['config:write']))
  assertPermissionDenied(await r2.capabilities(), 'media:generate', 'R2’s capabilities read')
  const r1 = remoteWorkflows(remoteCaller(t, w, ['media:generate']))
  assert.equal((await r1.capabilities()).status, 200, 'R1 reads the capabilities')
})

test('MGWF-C-070.5 a remote credential without config write is refused a model removal naming config:write and no file is deleted', async (t) => {
  const { w } = await textToVideoDownloaded(t)
  const before = TEXT_TO_VIDEO_SET.map((m) => w.install.fileFacts(m))
  const r1 = remoteWorkflows(remoteCaller(t, w, ['media:generate']))
  assertConfigWriteRefused(await r1.removeAccept('text_to_video'), 'R1’s model removal')
  assertConfigWriteRefused(await r1.removeOffer('text_to_video'), 'R1’s removal offer')
  assert.deepEqual(TEXT_TO_VIDEO_SET.map((m) => w.install.fileFacts(m)), before, 'every text to video file is present and untouched')
})

test('MGWF-C-070.3 a Turbo Link token with media:generate but not config write reads the capabilities through the façade and cannot change the active workflow', async (t) => {
  const t1 = linkToken(['media:generate', 'models:use'])
  await modelHostFor(t)
  const w = await worldFor(t, { configure: (c) => t1.grantIn(c) })
  const id = await ownerImport(w)
  const before = await hostState(w)
  const facade = facadeWorkflows(w, t1.token)

  const read = await facade.capabilities()
  assert.equal(read.status, 200, `T1 reads the capabilities (${read.status} ${JSON.stringify(read.body)})`)
  assert.ok((await facade.chooseActive('text_to_image', id)).status >= 400, 'T1 is refused the active change')
  assert.deepEqual(await hostState(w), before, 'the active choice is unchanged')
})

test('MGWF-C-070.4 a Turbo Link token whose grant includes config write is refused an active change, an import and a model removal, and nothing changes on the host', async (t) => {
  const t2 = linkToken(['media:generate', 'config:write'])
  const { w, host } = await textToVideoDownloaded(t, (c) => t2.grantIn(c))
  const id = await ownerImport(w)
  const before = await hostState(w)
  const requestsBefore = host.requests.length
  const facade = facadeWorkflows(w, t2.token)

  assert.equal((await facade.capabilities()).status, 200, 'precondition: T2 reaches the façade')
  const writes = [
    ['choose_active', await facade.chooseActive('text_to_image', id)],
    ['import_file', await facade.importFile(mgwfFixtureBytes('graphs/t2i-basic.json'), 'linked.json')],
    ['remove_accept', await facade.removeAccept('text_to_video')],
    ['download_accept', await facade.downloadAccept('text_to_image', 'linked')],
    ['delete', await facade.delete(id)],
  ] as const
  for (const [name, answer] of writes) assert.ok(answer.status >= 400, `T2’s ${name} is refused (${answer.status})`)
  assert.deepEqual(await hostState(w), before, 'active choices, workflows and model files are unchanged')
  assert.equal(host.requests.length, requestsBefore, 'no download was started')
})

/** A media model row of text to image, still downloading (throttled). */
async function mediaRowDownloading(t: TestContext, configure?: WorkflowWorldOptions['configure']) {
  const host = await modelHostFor(t)
  host.throttle(T2I.base.name, SLOW).throttle(VIDEO.umt5.name, SLOW)
  const w = await worldFor(t, { models: [EDIT.name], configure })
  await acceptSet(w, 'text_to_image')
  await waitForPartBytes(w, T2I.base, 1)
  const [row] = await rowsNamed(w, T2I.base.name)
  assert.ok(row, 'the media model file is a row of the Downloads list')
  return { w, row }
}

test('SF-31 MGWF-C-070.1 a remote credential with downloads:write but not config write is refused pause, resume, cancel and delete of a media model row on the Downloads routes', async (t) => {
  const { w, row } = await mediaRowDownloading(t)
  const caller = remoteCaller(t, w, ['downloads:read', 'downloads:write'])
  for (const [method, path] of [
    ['POST', `/api/v1/downloads/${row.id}/pause`],
    ['POST', `/api/v1/downloads/${row.id}/resume`],
    ['POST', `/api/v1/downloads/${row.id}/cancel`],
    ['DELETE', `/api/v1/downloads/${row.id}`],
  ] as const) {
    assertConfigWriteRefused(await caller.call(method, path), `${method} ${path}`)
  }
  assert.deepEqual((await rowsNamed(w, T2I.base.name)).map((r) => r.status), ['downloading'], 'the row is still downloading')

  // The rule is the media row's: a chat model row stays under downloads:write.
  const chat = await startChatDownload(w, VIDEO.umt5)
  const paused = await caller.call('POST', `/api/v1/downloads/${chat}/pause`)
  assert.equal(paused.status, 200, `a chat model row is paused with downloads:write (${paused.status} ${JSON.stringify(paused.body)})`)
})

test('SF-31 MGWF-C-070.4 a Turbo Link token with downloads:write is refused deleting a media model row through the façade', async (t) => {
  const token = linkToken(['downloads:read', 'downloads:write'])
  const { w, row } = await mediaRowDownloading(t, (c) => token.grantIn(c))
  const facade = ContractClient.linkFacade(w.daemon.origin, token.token)
  const removed = await facade.call('DELETE', `/downloads/${encodeURIComponent(row.id)}`)
  assert.ok(removed.status >= 400, `the façade refuses the delete (${removed.status} ${JSON.stringify(removed.body)})`)
  assert.deepEqual((await rowsNamed(w, T2I.base.name)).map((r) => r.status), ['downloading'], 'the row is still there, downloading')
})

test('SF-35 MGWF-C-070.1 Check again and the edit read need config write: a remote credential with media:generate only is refused both', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t)
  const r1 = remoteWorkflows(remoteCaller(t, w, ['media:generate']))
  assertConfigWriteRefused(await r1.recheck(), 'R1’s Check again')
  const id = await ownerImport(w)
  assertConfigWriteRefused(await r1.editable(id), 'R1’s edit read')
  assert.equal((await w.workflows.editable(id)).status, 200, 'the owner reads the editable workflow')
})
