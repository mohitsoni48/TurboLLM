// The skill tasks of CHEF-C-042 to CHEF-C-044 on the media-generation/chat rig: a chat with one finished turn to save
// as a skill, the Save as skill and learn-folder routes, and the task's end as the daemon's task registry holds it.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { waitUntil } from '../../../media/test/test-support/jobs-capture'
import type { ChatMediaRig } from '../../media/test/test-support/chat-media-rig'

export interface EndedTask {
  status: 'done' | 'failed'
  result?: string
  error?: string
}

interface TaskRegistry {
  list(): { id: string; kind: string; status: string; result?: string; error?: string }[]
}

function tasks(rig: ChatMediaRig): TaskRegistry {
  const registry = (rig.daemon.deps as unknown as { agentTasks?: TaskRegistry }).agentTasks
  assert.ok(registry, 'the daemon wires its agent task registry')
  return registry
}

/** Waits for the one task of `kind` to end and answers how it ended. */
export async function taskEnd(rig: ChatMediaRig, kind: string): Promise<EndedTask> {
  await waitUntil(() => tasks(rig).list().some((t) => t.kind === kind && t.status !== 'running'), `the ${kind} task ended`, 20_000)
  const task = tasks(rig).list().find((t) => t.kind === kind && t.status !== 'running')
  assert.ok(task)
  return { status: task.status as EndedTask['status'], result: task.result, error: task.error }
}

/** A chat holding one finished question and answer, ready for Save as skill. */
export async function chatWithOneTurn(rig: ChatMediaRig): Promise<string> {
  const conv = await rig.conversation()
  rig.script.next({ text: 'Run the tests, then fix the first failure.' })
  await rig.send(conv, { content: 'How do I fix a failing build?' }).finished()
  return conv
}

export async function saveAsSkill(rig: ChatMediaRig, conv: string): Promise<void> {
  const answer = await rig.json('POST', `/api/v1/conversations/${conv}/save-skill`, {})
  assert.equal(answer.status, 200, `Save as skill answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

export async function learnFolder(rig: ChatMediaRig, folder: string): Promise<void> {
  const answer = await rig.json('POST', '/api/v1/skills/learn-folder', { folder })
  assert.ok(answer.status < 300, `learn-folder answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

/** A temporary folder removed when the test ends. */
export function scratchFolder(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Writes `content` at `path`, making it unreadable when `readable` is false (restored when the test ends). */
export function writeEntry(t: TestContext, path: string, content: string, readable = true): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
  if (!readable) {
    chmodSync(path, 0o000)
    t.after(() => {
      if (existsSync(path)) chmodSync(path, 0o644)
    })
  }
}

/** A SKILL.md body the library import reads. */
export function skillMd(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} skill\ntools: []\n---\nDo ${name}.\n`
}
