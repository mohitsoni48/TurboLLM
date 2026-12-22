// contract:mgch-reserved-skill-ids (checks.md): `image` and `video` are reserved skill IDs on every path that stores a
// skill, driven through the real skill routes of a test daemon as the owner: create with a given ID, import deriving
// the ID from the name, learn from a folder of SKILL.md files, and save a skill distilled from a chat by the scripted
// model. Each refusal carries string:mgch.skill.reserved_id naming the ID, and the skill list and the library's files
// change only by the skills that are not reserved. The library starts with `code-review` and `wan`.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { AgentTask } from '../../../agents/task-state'
import { eventually } from '../../../media/test/test-support/gpu-rig'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { chatText } from './test-support/chat-vectors'

const SEEDED_SKILLS = ['code-review', 'wan']

interface SkillAnswer {
  status: number
  body: { id?: string; error?: { code?: string; message?: string } }
}

/** A daemon whose skill library holds the seeded skills. */
async function bootWithSkills(t: TestContext, criterion: string, loadModel = false): Promise<ChatMediaRig> {
  const rig = await ChatMediaRig.boot(t, { criterion, loadModel })
  for (const id of SEEDED_SKILLS) {
    const seeded = await createSkill(rig, id, `Seeded ${id}`)
    assert.equal(seeded.status, 201, `${criterion}: seeding skill ${id} answered ${seeded.status} ${JSON.stringify(seeded.body)}`)
  }
  return rig
}

function createSkill(rig: ChatMediaRig, id: string, name: string): Promise<SkillAnswer> {
  return rig.json('POST', '/api/v1/skills', { id, name, instructions: `Use ${name}.` })
}

function importSkill(rig: ChatMediaRig, name: string): Promise<SkillAnswer> {
  return rig.json('POST', '/api/v1/skills/import', { text: `---\nname: ${name}\ndescription: d\n---\nAnimate things.` })
}

/** The IDs `GET /api/v1/skills` lists, sorted. */
async function listedSkillIds(rig: ChatMediaRig): Promise<string[]> {
  const listed = await rig.json<{ id: string }[]>('GET', '/api/v1/skills')
  assert.equal(listed.status, 200, `listing skills answered ${listed.status}`)
  return listed.body.map((skill) => skill.id).sort()
}

/** Every file of the skill library, as paths relative to the library folder, sorted. */
function libraryFiles(rig: ChatMediaRig): string[] {
  const library = join(rig.daemon.deps.store.dir(), 'skills')
  if (!existsSync(library)) return []
  return readdirSync(library, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(library, join(entry.parentPath, entry.name)))
    .sort()
}

function assertReservedRefusal(answer: SkillAnswer, id: string, what: string): void {
  assert.equal(answer.status, 400, `${what}: answered ${answer.status} ${JSON.stringify(answer.body)}, not a refusal`)
  assert.equal(answer.body.error?.message, chatText('mgch.skill.reserved_id', { id }), `${what}: the refusal's message`)
}

/** The background task of `kind` once it has ended. */
async function endedTask(rig: ChatMediaRig, kind: AgentTask['kind'], criterion: string): Promise<AgentTask> {
  const tasks = rig.daemon.deps.agentTasks
  assert.ok(tasks, `${criterion}: the daemon tracks background agent tasks`)
  const find = () => tasks.list().find((task) => task.kind === kind)
  await eventually(() => find()?.status !== undefined && find()?.status !== 'running', `${criterion}: the ${kind} task ends`)
  const task = find()
  assert.ok(task, `${criterion}: a ${kind} task was started`)
  return task
}

function taskOutcome(task: AgentTask): string {
  return `${task.result ?? ''} ${task.error ?? ''}`
}

function skillFolder(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'mgch-skills-in-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  for (const [id, name, body] of [
    ['image', 'Image', 'Describe images.'],
    ['notes', 'Notes', 'Keep notes tidy.'],
  ]) {
    mkdirSync(join(folder, id))
    writeFileSync(join(folder, id, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n${body}\n`)
  }
  return folder
}

test('MGCH-C-018.1 creating a skill with ID image is refused with mgch.skill.reserved_id and the skill list and library files are unchanged; video is refused the same way and image-tools is stored', async (t) => {
  const criterion = 'MGCH-C-018.1'
  const rig = await bootWithSkills(t, criterion)
  const before = await listedSkillIds(rig)
  const filesBefore = libraryFiles(rig)

  assertReservedRefusal(await createSkill(rig, 'image', 'Image'), 'image', `${criterion} create image`)
  assert.deepEqual(await listedSkillIds(rig), before, `${criterion}: the skill list is unchanged by the refused create`)
  assert.deepEqual(libraryFiles(rig), filesBefore, `${criterion}: the skill library's files are unchanged by the refused create`)

  assertReservedRefusal(await createSkill(rig, 'video', 'Video'), 'video', `${criterion} create video (ss-004)`)
  assert.deepEqual(libraryFiles(rig), filesBefore, `${criterion}: the refused create of video stores no file`)

  const boundary = await createSkill(rig, 'image-tools', 'Image tools')
  assert.equal(boundary.status, 201, `${criterion}: create image-tools answered ${boundary.status} ${JSON.stringify(boundary.body)} (ss-005)`)
  assert.deepEqual(await listedSkillIds(rig), [...before, 'image-tools'].sort(), `${criterion}: only image-tools was added`)
  assert.deepEqual(libraryFiles(rig), [...filesBefore, join('image-tools', 'SKILL.md')].sort(), `${criterion}: only image-tools' file was added`)
})

test('MGCH-C-018.1 two creates with ID image sent at once are both refused and store nothing', async (t) => {
  const criterion = 'MGCH-C-018.1'
  const rig = await bootWithSkills(t, criterion)
  const before = await listedSkillIds(rig)
  const filesBefore = libraryFiles(rig)

  const answers = await Promise.all([createSkill(rig, 'image', 'Image'), createSkill(rig, 'image', 'Image again')])

  for (const [index, answer] of answers.entries()) assertReservedRefusal(answer, 'image', `${criterion} concurrent create ${index + 1}`)
  assert.deepEqual(await listedSkillIds(rig), before, `${criterion}: the skill list is unchanged`)
  assert.deepEqual(libraryFiles(rig), filesBefore, `${criterion}: no file was stored`)
})

test('MGCH-C-018.2 importing a skill named Video, or whose name derives to video, is refused with mgch.skill.reserved_id and nothing is stored; Videos is stored', async (t) => {
  const criterion = 'MGCH-C-018.2'
  const rig = await bootWithSkills(t, criterion)
  const before = await listedSkillIds(rig)
  const filesBefore = libraryFiles(rig)

  assertReservedRefusal(await importSkill(rig, 'Video'), 'video', `${criterion} import named Video (ss-002)`)
  assertReservedRefusal(await importSkill(rig, '"  VIDEO!! "'), 'video', `${criterion} import named "  VIDEO!! " (ss-003)`)
  assert.deepEqual(await listedSkillIds(rig), before, `${criterion}: no video skill is listed`)
  assert.deepEqual(libraryFiles(rig), filesBefore, `${criterion}: no video file is stored`)

  const boundary = await importSkill(rig, 'Videos')
  assert.equal(boundary.status, 201, `${criterion}: import named Videos answered ${boundary.status} ${JSON.stringify(boundary.body)} (ss-006)`)
  assert.equal(boundary.body.id, 'videos', `${criterion}: the import named Videos is stored as videos`)
  assert.deepEqual(await listedSkillIds(rig), [...before, 'videos'].sort(), `${criterion}: only videos was added`)
})

test('MGCH-C-018.2 learning skills from a folder stores notes and not image, and the task result names image with mgch.skill.reserved_id', async (t) => {
  const criterion = 'MGCH-C-018.2'
  const rig = await bootWithSkills(t, criterion)
  const before = await listedSkillIds(rig)
  const folder = skillFolder(t)

  const started = await rig.json('POST', '/api/v1/skills/learn-folder', { folder })
  assert.equal(started.status, 200, `${criterion}: learn-folder answered ${started.status} ${JSON.stringify(started.body)}`)
  const task = await endedTask(rig, 'skill_from_folder', criterion)

  assert.deepEqual(await listedSkillIds(rig), [...before, 'notes'].sort(), `${criterion}: the folder import adds notes and not image (task: ${taskOutcome(task)})`)
  assert.equal(existsSync(join(rig.daemon.deps.store.dir(), 'skills', 'image')), false, `${criterion}: no image folder is stored in the library`)
  assert.ok(taskOutcome(task).includes(chatText('mgch.skill.reserved_id', { id: 'image' })), `${criterion}: the task result names image with the reserved-ID text, got: ${taskOutcome(task)}`)
})

test('MGCH-C-018.2 a skill saved from a chat whose distilled name is Video is not stored and the task result names video with mgch.skill.reserved_id', async (t) => {
  const criterion = 'MGCH-C-018.2'
  const rig = await bootWithSkills(t, criterion, true)
  const before = await listedSkillIds(rig)
  const filesBefore = libraryFiles(rig)
  const convId = await rig.conversation()
  rig.script.next({ text: 'Sure, here is how I animate a still image.' })
  await rig.send(convId, { content: 'Show me how you animate a still image.' }).finished()
  const requestsBeforeSave = rig.script.requests.length
  rig.script.next({ text: JSON.stringify({ name: 'Video', description: 'Animate a still image.', procedure: '1. Pick the image.\n2. Animate it.' }) })

  const saved = await rig.json('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/save-skill`, {})
  assert.equal(saved.status, 200, `${criterion}: save-skill answered ${saved.status} ${JSON.stringify(saved.body)}`)
  const task = await endedTask(rig, 'skill_from_conversation', criterion)

  assert.equal(rig.script.requests.length, requestsBeforeSave + 1, `${criterion}: the model was asked once to distil the skill`)
  assert.deepEqual(await listedSkillIds(rig), before, `${criterion}: no video skill is listed (task: ${taskOutcome(task)})`)
  assert.deepEqual(libraryFiles(rig), filesBefore, `${criterion}: no file was stored`)
  assert.ok(taskOutcome(task).includes(chatText('mgch.skill.reserved_id', { id: 'video' })), `${criterion}: the task result names video with the reserved-ID text, got: ${taskOutcome(task)}`)
})
