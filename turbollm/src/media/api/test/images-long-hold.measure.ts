// measure:mgap-long-holds, run 1 for MGAP-C-030.1 (MGAP-C-104): an image request B queued behind a job A that renders
// for MGAP_LONG_HOLD_MINUTES (default 15, the method's value) is answered 200 with its image after A, with no 503 and no
// timeout or close from the daemon at any one-minute sample. Real time on purpose: what it measures is the HTTP
// server's own idle and response timeouts. Not part of the default test glob (*.test.ts); run it with
//   cd turbollm && MGAP_LONG_HOLD_MINUTES=15 npx tsx --test --test-timeout=0 src/media/api/test/images-long-hold.measure.ts
// The method asks for the release build on the desktop reference machine; this script is the same procedure on the
// in-process api-daemon, and prints one line per sample so a failure is reported with the minute it happened.
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { bootApiWorld, HELD, turbollmOf, until } from './test-support/jobs-api'

const MINUTES = Number(process.env.MGAP_LONG_HOLD_MINUTES ?? 15)
const MINUTE_MS = 60_000

test(`MGAP-C-030.1 measure: an image request queued behind a ${MINUTES}-minute render is answered 200 after it, never refused or closed`, async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  const a = await world.daemon.client.submit({ mode: 'text_to_image', prompt: 'A renders long', origin: { kind: 'chat', conversation: 'c', message: 'a' } })
  assert.ok(a.status < 300, `job A answered ${a.status}`)
  await until(() => world.backend.accepted.length === 1, 'A renders')
  const b = world.loopback.json('POST', '/v1/images/generations', { prompt: 'B waits' })
  for (let minute = 1; minute <= MINUTES; minute++) {
    await Promise.race([delay(MINUTE_MS), b.answer])
    const open = !b.isAnswered()
    console.info(`[measure] minute ${minute}: B ${open ? 'open' : `answered ${(await b.answer).status}`}`)
    if (!open) assert.fail(`B was answered or closed at minute ${minute}: ${(await b.answer).status} ${(await b.answer).text.slice(0, 300)}`)
  }
  world.backend.release(a.body.id)
  const answer = await b.answer
  assert.equal(answer.status, 200, `B answered ${answer.status} ${answer.text.slice(0, 300)}`)
  assert.ok(turbollmOf(answer).media_ids.length > 0, 'B carries its image')
  console.info(`[measure] pass: B answered 200 after ${MINUTES} minutes behind A`)
})
