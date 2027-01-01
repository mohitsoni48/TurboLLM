// What a gallery import check reads around an import (checks.md, Harness: import probes): the chats that exist, the
// import temp folder of plan section 4 (`<data>/gallery/imports`), an imported chat's not-included placeholders
// (SF-8: generation parts with `notIncluded`), and an upload that declares a body size it never sends, answered or
// timed out by a deadline so a daemon that waits for the whole body fails the check instead of hanging it.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import type { MediaDaemon } from '../../../test/test-support/media-daemon'

const DECLARED_ANSWER_DEADLINE_MS = 10_000

export interface NotIncluded {
  type: string
  mode?: string | null
  prompt?: string | null
  createdAt?: string | null
}

export function conversationIds(daemon: MediaDaemon): string[] {
  return daemon.deps.db.listConversations(undefined, 'all').map((c) => c.id)
}

export function importTempFiles(daemon: MediaDaemon): string[] {
  const dir = join(daemon.dataDir, 'gallery', 'imports')
  return existsSync(dir) ? readdirSync(dir) : []
}

/** Every not-included placeholder of `conversationId`'s messages, in message order. */
export function notIncludedParts(daemon: MediaDaemon, conversationId: string): NotIncluded[] {
  return daemon.deps.db
    .getMessages(conversationId)
    .flatMap((m) => (m.generationParts ?? []) as unknown as { notIncluded?: NotIncluded }[])
    .flatMap((part) => (part.notIncluded ? [part.notIncluded] : []))
}

/** The chat the import answer names, read back; fails when the answer names none. */
export function importedChatId(answer: { status: number; body: { id?: string } }, what: string): string {
  assert.equal(answer.status, 201, `${what} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  assert.equal(typeof answer.body.id, 'string', `${what} named no chat`)
  return answer.body.id as string
}

/** A POST to the import route declaring `declaredBytes` in Content-Length but sending only `sent`. */
export function postDeclaredSize(daemon: MediaDaemon, path: string, declaredBytes: number, sent: Buffer, contentType: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const target = new URL(path, daemon.origin)
  return new Promise((resolve, reject) => {
    const req = request(target, { method: 'POST', headers: { 'content-type': contentType, 'content-length': String(declaredBytes) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        clearTimeout(deadline)
        req.destroy()
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode ?? 0, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} })
      })
    })
    const deadline = setTimeout(() => {
      req.destroy()
      reject(new Error(`no answer within ${DECLARED_ANSWER_DEADLINE_MS} ms to a body declaring ${declaredBytes} bytes: the daemon waited to read it`))
    }, DECLARED_ANSWER_DEADLINE_MS)
    req.on('error', (error) => {
      clearTimeout(deadline)
      reject(error)
    })
    req.write(sent)
  })
}
