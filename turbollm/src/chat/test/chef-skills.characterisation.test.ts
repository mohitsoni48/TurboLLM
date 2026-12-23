// flow:chef-skill-tasks characterisation (CHEF-C-042, CHEF-C-044.1, CHEF-C-044.3): writing a skill from a chat ends
// as today for its known outcomes, and learning from a folder skips a file or skill file that may not be read. Runs
// Save as skill and learn-folder on the real daemon with the scripted model. Passes on the base and after the change.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { chatWithOneTurn, learnFolder, saveAsSkill, scratchFolder, skillMd, taskEnd, writeEntry } from './test-support/skill-tasks'

const NO_SKILL = 'No clear reusable skill found in this conversation.'

describe('flow:chef-skill-tasks (characterisation)', () => {
  it('CHEF-C-042.1 with no model loaded, the task fails with "Could not write a skill: No model loaded."', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-042.1' })
    const conv = await chatWithOneTurn(rig)
    await rig.json('POST', '/api/v1/engine/stop', {})
    await rig.waitModelUnloaded()
    await saveAsSkill(rig, conv)
    assert.deepEqual(await taskEnd(rig, 'skill_from_conversation'), { status: 'failed', result: undefined, error: 'Could not write a skill: No model loaded.' })
  })

  it('CHEF-C-042.2 model output {"name": "x",  ends the task done with "No clear reusable skill found in this conversation."', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-042.2' })
    const conv = await chatWithOneTurn(rig)
    rig.script.next({ text: '{"name": "x", ' })
    await saveAsSkill(rig, conv)
    assert.deepEqual(await taskEnd(rig, 'skill_from_conversation'), { status: 'done', result: NO_SKILL, error: undefined })
  })

  it("CHEF-C-042.3 a distilled name equal to an existing skill's ID ends the task done and leaves that skill unchanged", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-042.3' })
    const made = await rig.json('POST', '/api/v1/skills', { id: 'fix-build', name: 'fix-build', instructions: 'The original steps.' })
    assert.equal(made.status, 201)
    const conv = await chatWithOneTurn(rig)
    rig.script.next({ text: '{"name": "fix-build", "description": "d", "procedure": "Replaced steps."}' })
    await saveAsSkill(rig, conv)
    const end = await taskEnd(rig, 'skill_from_conversation')
    assert.equal(end.status, 'done')
    const skills = (await rig.json<{ id: string; instructions: string }[]>('GET', '/api/v1/skills')).body
    assert.equal(skills.find((s) => s.id === 'fix-build')?.instructions.trim(), 'The original steps.')
  })

  it('CHEF-C-044.1 a folder with one file that may not be read learns skills from its other files', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-044.1' })
    const folder = scratchFolder(t, 'chef-learn-')
    writeEntry(t, join(folder, 'a-locked.md'), 'Locked notes.', false)
    writeEntry(t, join(folder, 'b-open.md'), 'How to tag a release: bump, tag, push.')
    rig.script.next({ text: '{"name": "tag-release", "description": "d", "procedure": "Bump, tag, push."}' })
    await learnFolder(rig, folder)
    const end = await taskEnd(rig, 'skill_from_folder')
    assert.equal(end.status, 'done', JSON.stringify(end))
    const skills = (await rig.json<{ id: string }[]>('GET', '/api/v1/skills')).body
    assert.ok(skills.some((s) => s.id === 'tag-release'), 'the readable file gave its skill')
  })

  it('CHEF-C-044.3 a skill library folder in which one skill file may not be read imports its other skills', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-044.3' })
    const folder = scratchFolder(t, 'chef-library-')
    writeEntry(t, join(folder, 'locked-skill', 'SKILL.md'), skillMd('locked-skill'), false)
    writeEntry(t, join(folder, 'open-skill', 'SKILL.md'), skillMd('open-skill'))
    await learnFolder(rig, folder)
    const end = await taskEnd(rig, 'skill_from_folder')
    assert.equal(end.status, 'done', JSON.stringify(end))
    const skills = (await rig.json<{ id: string }[]>('GET', '/api/v1/skills')).body
    assert.deepEqual(skills.filter((s) => s.id.endsWith('-skill')).map((s) => s.id), ['open-skill'])
  })
})
