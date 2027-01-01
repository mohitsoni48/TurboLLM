// flow:chef-skill-tasks and flow:chef-learn-folder-errors, the two cases that need a fault injected (CHEF-C-043.2,
// CHEF-C-044.4, CHEF-C-104). No real fault throws a value that is not an error object from the model answer read, and
// no real file makes the skill library import's reads fail with an unexpected error, so both go through seams the
// implementer adds:
// - CHEF-C-043.2: `saveSkillFromConversation(d, convId, { complete })` hands `complete` to
//   `distillFromConversation(d, transcript, { complete })`, which reads the model's answer through it in place of
//   `jsonCompletion` (plan section 3.7 and seam table section 7; this names the pass-through).
// - CHEF-C-044.4: `importSkillsFromFolder(store, folder, { max, onProgress, files })` lists folders with
//   `files.readdir(dir)` (Dirents) and reads skill files with `files.readFile(path)` (UTF-8 text), defaulting to
//   `node:fs`; `registerAgentRoutes(app, d, { skillLibraryFiles })` hands it to the learn-folder task (plan CHEF-PLAN-SF-6,
//   taken into CHEF-C-104 at rev 9).
// The base ignores both extra parameters, so the task ends as on real files: these fail there.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { registerAgentRoutes } from '../../agents/agent-routes'
import { saveSkillFromConversation } from '../../agents/skill-jobs'
import { hashKey } from '../../auth'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { bootTestDaemon } from '../../test-support/test-daemon'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import {
  chatWithOneTurn,
  FaultySkillLibraryFiles,
  type ModelAnswerRead,
  type SaveSkillWithPorts,
  scratchFolder,
  skillMd,
  taskEnd,
  taskIdOf,
  writeEntry,
} from './test-support/skill-tasks'

const NO_SKILL = 'No clear reusable skill found in this conversation.'
const LEARN_KEY = 'tllm-chefskillseamschefskillseamschefsk1'

type RegisterWithPorts = (app: Hono, d: unknown, ports: { skillLibraryFiles: FaultySkillLibraryFiles }) => void

describe('flow:chef-skill-tasks (injected thrown value)', () => {
  it('CHEF-C-043.2 a thrown value that is not an error object fails the task with a line holding its text, not "skill save failed"', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-043.2' })
    const conv = await chatWithOneTurn(rig)
    rig.script.next({ text: '{"name": "fix-build", "description": "d", "procedure": "Run the tests."}' })
    let reads = 0
    const complete: ModelAnswerRead = () => {
      reads++
      return Promise.reject('plain thrown text')
    }
    const save = saveSkillFromConversation as unknown as SaveSkillWithPorts
    assert.ok(save(rig.daemon.deps, conv, { complete }), 'the skill task started')

    const end = await taskEnd(rig, 'skill_from_conversation')

    assert.equal(end.status, 'failed', `the task failed: ${JSON.stringify(end)}`)
    assert.match(end.error ?? '', /plain thrown text/)
    assert.notEqual(end.error, 'skill save failed')
    assert.notEqual(end.error, NO_SKILL)
    assert.equal(reads, 1, 'the skill task read the model answer through the complete port')
  })
})

describe('flow:chef-learn-folder-errors (injected skill library reads)', () => {
  async function learnLibraryWith(t: TestContext, files: FaultySkillLibraryFiles) {
    const daemon = await bootTestDaemon((c) => {
      c.apiKeys.push({ id: 'chef-learn', name: 'chef learn', hash: hashKey(LEARN_KEY), prefix: LEARN_KEY.slice(0, 12), createdAt: '', lastUsedAt: null })
    })
    t.after(() => daemon.stop())
    const library = scratchFolder(t, 'chef-library-')
    writeEntry(t, join(library, 'alpha', 'SKILL.md'), skillMd('alpha'))
    writeEntry(t, join(library, 'beta', 'SKILL.md'), skillMd('beta'))
    writeEntry(t, join(library, 'gamma', 'delta', 'SKILL.md'), skillMd('delta'))
    const app = new Hono()
    ;(registerAgentRoutes as unknown as RegisterWithPorts)(app, daemon.deps, { skillLibraryFiles: files })
    const log = captureDaemonLog()
    try {
      const answer = await app.request('/api/v1/skills/learn-folder', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${LEARN_KEY}` },
        body: JSON.stringify({ folder: library }),
      })
      assert.equal(answer.status, 200, `learn-folder answered ${answer.status} ${await answer.clone().text()}`)
      const holder = { daemon }
      const end = await taskEnd(holder, 'skill_from_folder')
      return { end, logLines: log.lines, taskId: taskIdOf(holder, 'skill_from_folder') }
    } finally {
      log.restore()
    }
  }

  it("CHEF-C-044.4 an injected error reading a skill file fails the learn-folder task with a line holding its message, logged naming the task", async (t) => {
    const files = new FaultySkillLibraryFiles({ on: 'readFile', pathEnding: join('beta', 'SKILL.md'), thrown: new Error('injected skill file failure') })

    const { end, logLines, taskId } = await learnLibraryWith(t, files)

    assert.equal(end.status, 'failed', `the task failed, neither done nor distilling: ${JSON.stringify(end)}`)
    assert.match(end.error ?? '', /injected skill file failure/)
    assert.ok(files.reads > 0, 'the import read the library through the injected files')
    assert.ok(logLines.some((line) => line.includes(taskId) && line.includes('injected skill file failure')), `a daemon log line names task ${taskId} and the failure`)
  })

  it('CHEF-C-044.4 an injected thrown value listing a sub-folder fails the learn-folder task with a line holding its text, logged naming the task', async (t) => {
    const files = new FaultySkillLibraryFiles({ on: 'readdir', pathEnding: 'gamma', thrown: 'injected folder failure' })

    const { end, logLines, taskId } = await learnLibraryWith(t, files)

    assert.equal(end.status, 'failed', `the task failed, neither done nor distilling: ${JSON.stringify(end)}`)
    assert.match(end.error ?? '', /injected folder failure/)
    assert.ok(files.reads > 0, 'the import listed the library through the injected files')
    assert.ok(logLines.some((line) => line.includes(taskId) && line.includes('injected folder failure')), `a daemon log line names task ${taskId} and the failure`)
  })
})
