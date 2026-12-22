// checks.md contract:mgap-request-refusals on the api-daemon: every refused case of vectors/mgap_request.json sent over
// HTTP answers its status, type, code, param and message, and leaves the queue and test-backend untouched; the
// boundary cases next to them are accepted (MGAP-C-011, MGAP-C-012, MGAP-C-013.6, MGAP-C-014, MGAP-C-020, MGAP-C-021,
// MGAP-C-022.2, MGAP-C-040.5, MGAP-C-042.4, MGAP-C-050.4, MGAP-C-060.3, MGAP-C-102, MGAP-C-107). Two jobs are queued and
// held for the whole run, so an accepted request's job stays visible in the queue snapshot.
// rq-052's key holds BEL (U+0007), which no HTTP/1.1 client can put in a header (Node refuses it before sending, and
// the server's parser would refuse it before the daemon); the HTTP run sends a TAB, another non-printable character,
// and the BEL itself is checked on the pure seam (images-request-vectors.test.ts). Recorded as SF-90.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { fixtureBytes } from '../../test/test-support/vectors'
import {
  type ApiAnswer,
  type ApiWorld,
  bootApiWorld,
  errorOf,
  filled,
  HELD,
  jobFootprint,
  loadApiVectors,
  newJobId,
  type OpenRequest,
  stringPattern,
  vectorText,
  videoOutput,
} from './test-support/jobs-api'

interface RequestInput {
  endpoint: string
  body_type: 'json' | 'multipart' | 'none'
  body: unknown
  files?: { field: string; head_hex: string; bytes: number }[]
  query?: Record<string, string>
  idempotency_key?: unknown
}

interface RequestExpect {
  accepted?: boolean
  error?: { status: number; type: string; code: string; message_key: string | null; param?: string; fields?: string[] }
}

const vectors = loadApiVectors<RequestInput, RequestExpect>('mgap_request')

/** The HTTP stand-in for rq-052's BEL (see the file header). */
const NOT_PRINTABLE_OVER_HTTP = 'key\tinside'

interface RefusalWorld extends ApiWorld {
  /** A completed API video for the content cases. */
  videoId: string
}

/** The api-daemon with two jobs queued and held, and for the content cases one completed API video before them. */
async function refusalWorld(t: TestContext, withVideo = false): Promise<RefusalWorld> {
  const world = await bootApiWorld(t, { scripts: withVideo ? [videoOutput()] : [] })
  const videoId = withVideo ? await completedVideo(world) : ''
  for (const prompt of ['held one', 'held two']) {
    world.backend.next(HELD)
    const queued = await world.daemon.client.submit({ mode: 'text_to_image', prompt, origin: { kind: 'chat', conversation: 'c', message: prompt } })
    assert.ok(queued.status < 300, `the held job ${prompt} answered ${queued.status}`)
  }
  return { ...world, videoId }
}

async function completedVideo(world: ApiWorld): Promise<string> {
  const created = await world.loopback.json('POST', '/v1/videos', { prompt: 'waves' }).answer
  assert.equal(created.status, 200, `the content cases need a video: create answered ${created.status} ${created.text.slice(0, 300)}`)
  const videoId = String(created.body.id)
  await world.events.waitForEnd(videoId)
  return videoId
}

function filePart(file: { field: string; head_hex: string; bytes: number }): { field: string; bytes: Uint8Array } {
  const head = Buffer.from(file.head_hex, 'hex')
  const png = fixtureBytes('input-4x4.png')
  const start = png.subarray(0, head.length).equals(head) ? png : head
  const bytes = Buffer.alloc(file.bytes)
  start.copy(bytes, 0, 0, Math.min(start.length, file.bytes))
  return { field: file.field, bytes }
}

/** Sends one vector input to its endpoint as the loopback caller. */
async function send(world: RefusalWorld, caseId: string, input: RequestInput): Promise<OpenRequest> {
  const rawKey = input.idempotency_key === undefined ? undefined : String(vectorText(input.idempotency_key))
  const key = caseId === 'rq-052' ? NOT_PRINTABLE_OVER_HTTP : rawKey
  const headers: Record<string, string> = key === undefined ? {} : { 'Idempotency-Key': key }
  if (input.endpoint === 'videos.content') {
    const query = new URLSearchParams(input.query ?? {}).toString()
    return world.loopback.open('GET', `/v1/videos/${world.videoId}/content${query ? `?${query}` : ''}`, { headers })
  }
  const path = { 'images.generations': '/v1/images/generations', 'images.edits': '/v1/images/edits', 'videos.create': '/v1/videos' }[input.endpoint]
  assert.ok(path, `vector endpoint ${input.endpoint}`)
  const body = input.body as Record<string, unknown>
  if (input.body_type === 'json') {
    const json = Array.isArray(body) ? body : Object.fromEntries(Object.entries(body).map(([field, value]) => [field, vectorText(value)]))
    return world.loopback.json('POST', path, json, headers)
  }
  const fields = Object.fromEntries(Object.entries(body).map(([field, value]) => [field, String(vectorText(value))]))
  return world.loopback.multipart(path, fields, (input.files ?? []).map(filePart), headers)
}

/** Fails unless `answer` is the case's refusal with its message. */
function assertCaseRefusal(caseId: string, answer: ApiAnswer, expected: NonNullable<RequestExpect['error']>): void {
  const error = errorOf(answer)
  const what = `${caseId} answered ${answer.status} ${answer.text.slice(0, 300)}`
  assert.equal(answer.status, expected.status, what)
  assert.equal(error.code, expected.code, what)
  if (expected.type !== 'existing') assert.equal(error.type, expected.type, what)
  if (expected.param !== undefined) assert.equal(error.param, expected.param, what)
  if (expected.message_key === 'mgen.error.field_invalid') {
    for (const field of expected.fields ?? []) assert.ok(String(error.message).includes(field), `${caseId}: the message names ${field}: ${error.message}`)
  } else if (expected.message_key) assert.match(String(error.message), stringPattern(expected.message_key), `${caseId} message`)
}

/** Runs the named refused cases, each leaving the queue and test-backend as they were. */
async function refusedCases(world: RefusalWorld, ids: string[]): Promise<void> {
  for (const id of ids) {
    const entry = vectors.cases.find((c) => c.id === id)
    assert.ok(entry?.expect.error, `vector ${id} is a refusal`)
    const before = await jobFootprint(world)
    const answer = await (await send(world, id, entry.input)).answer
    assertCaseRefusal(id, answer, entry.expect.error)
    assert.deepEqual(await jobFootprint(world), before, `${id}: no job was created`)
  }
}

/** Runs one accepted boundary case: it adds exactly one job (an image request then waits behind the held jobs and is
 *  closed by the test). */
async function acceptedCase(world: RefusalWorld, id: string): Promise<void> {
  const entry = vectors.cases.find((c) => c.id === id)
  assert.ok(entry && !entry.expect.error, `vector ${id} is accepted`)
  const before = await jobFootprint(world)
  const request = await send(world, id, entry.input)
  if (entry.input.endpoint === 'images.generations' || entry.input.endpoint === 'images.edits') {
    await newJobId(world, before.queued, `${id} is accepted and queued`, request)
    request.abort()
    return
  }
  const answer = await request.answer
  assert.equal(answer.status, 200, `${id} answered ${answer.status} ${answer.text.slice(0, 300)}`)
  if (entry.input.endpoint === 'videos.create') assert.equal((await jobFootprint(world)).queued.length, before.queued.length + 1, `${id} added one job`)
}

test('MGAP-C-011.5 size large and size 1024*768 are refused 400 invalid_input param size, and no job is created', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-008', 'rq-009'])
})

test('MGAP-C-011.7 a prompt over the limit with steps out of range is refused naming both, param prompt; the boundary is accepted', async (t) => {
  const world = await refusalWorld(t)
  await refusedCases(world, ['rq-013'])
  await acceptedCase(world, 'rq-014')
})

test('MGAP-C-012.2 n 2 is refused 400 unsupported_parameter param n with the n message, and the queue is unchanged', async (t) => {
  const world = await refusalWorld(t)
  await refusedCases(world, ['rq-017'])
  const answer = await (await send(world, 'rq-017', vectors.cases.find((c) => c.id === 'rq-017')?.input as RequestInput)).answer
  assert.equal(errorOf(answer).message, filled('mgap.error.n_unsupported'))
})

test('MGAP-C-012.3 n 0 and n "two" are each refused 400 with param n', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-018', 'rq-019'])
})

test('MGAP-C-013.6 response_format png is refused 400 invalid_input param response_format, and no job is created', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-022'])
})

test('MGAP-C-014.1 stream true, and partial_images above 0, are refused 400 unsupported_parameter naming the field', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-023', 'rq-024'])
})

test('MGAP-C-020.3 an edit with no image is refused 400 invalid_input param image', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-027'])
})

test('MGAP-C-020.4 an image that is text, a GIF, or one byte over the input limit is refused param image; exactly the limit is accepted', async (t) => {
  const world = await refusalWorld(t)
  await refusedCases(world, ['rq-028', 'rq-029', 'rq-030'])
  await acceptedCase(world, 'rq-031')
})

test('MGAP-C-021.1 an edit with a mask is refused 400 unsupported_parameter param mask', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-032'])
})

test('MGAP-C-021.2 an edit with two image[] files is refused 400 unsupported_parameter param image', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-033'])
})

test('MGAP-C-022.2 a generation with a multipart body is refused 400 invalid_content_type', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-035'])
})

test('MGAP-C-040.5 seconds above or below the video length range is refused 400 invalid_input param seconds; 30 is accepted', async (t) => {
  const world = await refusalWorld(t)
  await refusedCases(world, ['rq-042', 'rq-043'])
  await acceptedCase(world, 'rq-044')
})

test('MGAP-C-042.4 variant thumbnail is refused 400 unsupported_parameter param variant; variant video and no variant answer the content', async (t) => {
  const world = await refusalWorld(t, true)
  await refusedCases(world, ['rq-046'])
  await acceptedCase(world, 'rq-047')
  await acceptedCase(world, 'rq-048')
})

test('MGAP-C-050.4 an empty, an over-long or a non-printable Idempotency-Key is refused 400 with the key message; 255 characters is accepted', async (t) => {
  const world = await refusalWorld(t)
  await refusedCases(world, ['rq-049', 'rq-050', 'rq-052'])
  const answer = await (await send(world, 'rq-049', vectors.cases.find((c) => c.id === 'rq-049')?.input as RequestInput)).answer
  assert.equal(errorOf(answer).message, filled('mgap.error.idempotency_key', { max: 255 }))
  await acceptedCase(world, 'rq-051')
})

test('MGAP-C-060.3 a generation whose body is a JSON array keeps the gateway refusal 400 invalid_type', async (t) => {
  await refusedCases(await refusalWorld(t), ['rq-053'])
})
