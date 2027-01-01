// flow:chef-skill-tasks (CHEF-C-043, CHEF-C-044.2, CHEF-C-104): a failure while distilling or writing other than
// unparseable model output fails the task with its cause and is logged, and an unexpected error reading a file fails
// the learn-folder task. The base distiller's catch turns every error into "no skill", and the base folder walk skips
// every read error. The faults are real: a model answer whose content is not text (the scripted model's `content`
// step) and a `.md` entry that is a link to a folder (EISDIR, not an expected file error).
import assert from 'node:assert/strict'
import { symlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { chatWithOneTurn, learnFolder, saveAsSkill, scratchFolder, taskEnd } from './test-support/skill-tasks'

const NO_SKILL = 'No clear reusable skill found in this conversation.'

describe('flow:chef-skill-tasks', () => {
  it("CHEF-C-043.1 an error thrown while reading the model's answer fails the task with a line holding the error's message", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-043.1' })
    const conv = await chatWithOneTurn(rig)
    rig.script.next({ content: 42 })
    await saveAsSkill(rig, conv)
    const end = await taskEnd(rig, 'skill_from_conversation')
    assert.equal(end.status, 'failed', `the task failed: ${JSON.stringify(end)}`)
    assert.notEqual(end.error, NO_SKILL)
    assert.match(end.error ?? '', /is not a function/)
  })

  it('CHEF-C-043.3 the daemon log holds a line for that failure naming the task', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-043.3' })
    const conv = await chatWithOneTurn(rig)
    rig.script.next({ content: 42 })
    const log = captureDaemonLog()
    try {
      await saveAsSkill(rig, conv)
      await taskEnd(rig, 'skill_from_conversation')
    } finally {
      log.restore()
    }
    const taskId = (rig.daemon.deps as unknown as { agentTasks: { list(): { id: string; kind: string }[] } }).agentTasks.list().find((task) => task.kind === 'skill_from_conversation')?.id ?? '<none>'
    assert.ok(log.lines.some((line) => line.includes(taskId)), `a daemon log line names task ${taskId}`)
  })

  it('CHEF-C-044.2 an unexpected error while reading a file (EISDIR) fails the learn-folder task with a line holding its message', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-044.2' })
    const folder = scratchFolder(t, 'chef-learn-')
    const target = join(folder, 'elsewhere')
    mkdirSync(target)
    symlinkSync(target, join(folder, 'notes.md'))
    await learnFolder(rig, folder)
    const end = await taskEnd(rig, 'skill_from_folder')
    assert.equal(end.status, 'failed', `the task failed: ${JSON.stringify(end)}`)
    assert.match(end.error ?? '', /EISDIR/)
  })
})
