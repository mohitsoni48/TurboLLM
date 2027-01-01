// The daemon of the gallery layout checks, run by mggl-stack.ts as its own process with tsx: the media daemon of the
// daemon checks (media-daemon.ts) with the gallery module and its real thumbnail maker, and the gallery seeder of
// checks.md's Harness as a small control server on its own loopback port: `POST /seed { chat?, items: [{ name,
// type }] }` makes the chat through the conversation routes, an assistant message per item, and registers each item
// through Media register under that message (or from the API when no chat is named), answering the media IDs in
// seeding order. Item files are the committed goldens (MGGL_GOLDENS) and the band video made at test time
// (MGGL_BAND_VIDEO). It prints one line `MGGL_DAEMON {"origin", "control"}` once both listen, and stops on SIGTERM or
// when stdin closes.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { bootMediaDaemon } from '../../../../src/media/test/test-support/media-daemon'
import { ChatFixture } from '../../../../src/media/test/test-support/store-fixture'
import { TestBackend } from '../../../../src/media/test/test-support/test-backend'

const READY_PREFIX = 'MGGL_DAEMON '

export interface SeedRequest {
  chat?: string
  items: { name: string; type: 'image' | 'video' }[]
}

export interface SeedAnswer {
  chatId: string | null
  ids: string[]
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is unset: run through mggl-stack.ts`)
  return value
}

function itemFile(name: string): { bytes: Uint8Array; filename: string; declaredType: string } {
  const path = name.endsWith('.mp4') ? required('MGGL_BAND_VIDEO') : join(required('MGGL_GOLDENS'), name)
  return { bytes: readFileSync(path), filename: name, declaredType: name.endsWith('.mp4') ? 'video/mp4' : 'image/png' }
}

async function bodyOf(request: IncomingMessage): Promise<SeedRequest> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as SeedRequest
}

async function main(): Promise<void> {
  const daemon = await bootMediaDaemon({
    backends: { test: new TestBackend() },
    sharesGpu: false,
    configure: (config) => {
      config.onboarding = { status: 'completed', profile: null, completedAt: Date.now(), everLoadedModel: true }
    },
  })
  const fixture = new ChatFixture(daemon, 'mggl layout checks')
  const seed = async (request: SeedRequest): Promise<SeedAnswer> => {
    const chatId = request.chat ? await fixture.chat(request.chat) : null
    const ids: string[] = []
    for (const item of request.items) {
      const origin = chatId ? { kind: 'chat', ...fixture.answer(chatId) } : { kind: 'api', request: `seed-${randomUUID()}` }
      const answer = await daemon.client.register(itemFile(item.name), { origin, mode: item.type === 'video' ? 'text_to_video' : 'text_to_image', prompt: `band ${item.name}` })
      if (answer.status >= 300) throw new Error(`registering ${item.name} answered ${answer.status} ${JSON.stringify(answer.body)}`)
      ids.push(answer.body.id)
    }
    return { chatId, ids }
  }
  const control = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/seed') {
      response.writeHead(404).end()
      return
    }
    bodyOf(request)
      .then(seed)
      .then((answer) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer)))
      .catch((error: unknown) => response.writeHead(500).end(String(error)))
  })
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve))
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    control.close()
    await daemon.stop()
    process.exit(0)
  }
  process.once('SIGTERM', () => void stop())
  process.stdin.once('end', () => void stop())
  process.stdin.resume()
  const controlOrigin = `http://127.0.0.1:${(control.address() as AddressInfo).port}`
  process.stdout.write(`${READY_PREFIX}${JSON.stringify({ origin: daemon.origin, control: controlOrigin })}\n`)
}

await main()
