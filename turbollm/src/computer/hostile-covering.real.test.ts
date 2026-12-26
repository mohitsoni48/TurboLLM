// Saved pictures of hostile pages (flow:hostile-covering). Each sensitive field is painted in a marker colour found
// nowhere else on its page, so a saved picture is checked by its pixels. A block of a second colour shows whether the
// rest of the page is still in the picture.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { inflateSync } from 'node:zlib'
import { takeFixtureTurn, waitFor } from '../test-support/tests/computer-browsers'
import { call, deferred, finish, type ModelReply } from '../test-support/tests/computer-fakes'
import { BOTH_SPELLINGS, pageWorld, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/page'
const MARKER = 'width:200px;height:24px;border:0;background:#ff00ff;display:block'
const REST = '<div style="width:80px;height:40px;background:#00ff00"></div>'
const secret = (attributes: string) => `<input ${attributes} style="${MARKER}">`
const PASSWORD = secret('type=password')

/** The colours of a PNG as the browser or the cover writes it: 8 bits a channel, not interlaced. */
function colours(png: Buffer): { marker: boolean; rest: boolean } {
  const data: Buffer[] = []
  let [width, depth] = [0, 3]
  for (let at = 8; at + 8 <= png.length; at += png.readUInt32BE(at) + 12) {
    const type = png.toString('latin1', at + 4, at + 8)
    if (type === 'IHDR') [width, depth] = [png.readUInt32BE(at + 8), png[at + 17] === 2 ? 3 : 4]
    if (type === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const rows = inflateSync(Buffer.concat(data))
  const stride = width * depth
  let above = Buffer.alloc(stride)
  const found = { marker: false, rest: false }
  for (let start = 0; start < rows.length; start += stride + 1) {
    const filter = rows[start]
    const row = Buffer.from(rows.subarray(start + 1, start + 1 + stride))
    for (let x = 0; x < stride; x++) {
      const left = x >= depth ? row[x - depth] : 0
      const corner = x >= depth ? above[x - depth] : 0
      const paeth = () => {
        const p = left + above[x] - corner
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - above[x]), Math.abs(p - corner)]
        return a <= b && a <= c ? left : b <= c ? above[x] : corner
      }
      row[x] += filter === 1 ? left : filter === 2 ? above[x] : filter === 3 ? (left + above[x]) >> 1 : filter === 4 ? paeth() : 0
    }
    for (let x = 0; x < stride; x += depth) {
      const [r, g, b] = [row[x], row[x + 1], row[x + 2]]
      found.marker ||= r > 230 && g < 40 && b > 230
      found.rest ||= r < 40 && g > 230 && b < 40
    }
    above = row
  }
  return found
}

async function savedPictures(w: World, id: string): Promise<{ marker: boolean; rest: boolean }[]> {
  const run = await w.h.run(id)
  const socket = { localPort: 6996, remoteAddress: '127.0.0.1', remotePort: 55555, remoteFamily: 'IPv4' }
  const headers = { 'Sec-Fetch-Site': 'same-origin' }
  const pictures = []
  for (const { picture } of run.steps) {
    if (!picture) continue
    const res = await w.h.app.request(`/api/v1/computer/runs/${id}/pictures/${picture}`, { headers }, { incoming: { socket } } as never)
    assert.equal(res.status, 200)
    pictures.push(colours(Buffer.from(await res.arrayBuffer())))
  }
  assert.ok(pictures.length > 0, `no picture was saved: ${JSON.stringify(run.steps)}`)
  return pictures
}

async function pictured(w: World, script: ModelReply[], task?: string) {
  const { id, run } = await w.firstStop([w.open(PAGE), ...script], task)
  assert.equal(run.state, 'finished', JSON.stringify(run.pending))
  return savedPictures(w, id)
}

const assertNoMarker = (pictures: { marker: boolean }[]) =>
  assert.deepEqual(pictures.map((p) => p.marker), pictures.map(() => false), 'a saved picture shows a sensitive field')

async function onPage(t: TestContext, markup: string) {
  const w = await pageWorld(t)
  if (w) w.fixtures.routes['/page'] = markup
  return w
}

test('characterisation: CU-C-028.3 the marker of an ordinary field does show in saved pictures', async (t) => {
  const w = await onPage(t, `${secret('type=text aria-label="Promo code"')}${REST}`)
  if (!w) return
  const pictures = await pictured(w, [call('wait')])
  assert.ok(pictures.at(-1)!.marker && pictures.at(-1)!.rest)
})

// ── (a) Pages that redefine how they are read ──────────────────────────────────────────────────────────────────

const REDEFINED: Record<string, string> = {
  'returns nothing': `Element.prototype.getAttribute = () => null
    Document.prototype.querySelectorAll = Element.prototype.querySelectorAll = () => []
    Document.prototype.getElementById = () => null`,
  'returns other elements': `const other = document.createElement('div')
    Document.prototype.querySelectorAll = Element.prototype.querySelectorAll = () => [other]
    Document.prototype.querySelector = Element.prototype.querySelector = () => other`,
  'returns ordinary types and names': `Element.prototype.getAttribute = () => 'text'
    Object.defineProperty(HTMLInputElement.prototype, 'type', { get: () => 'text' })
    Object.defineProperty(HTMLInputElement.prototype, 'autocomplete', { get: () => 'name' })`,
  throws: `const no = () => { throw new Error('no') }
    Element.prototype.getAttribute = Element.prototype.querySelectorAll = Document.prototype.querySelectorAll = no
    Object.defineProperty(HTMLInputElement.prototype, 'type', { get: no })`,
}

/** Fields in the page, in a part of its own making and in a frame, under one redefinition. */
function everywhere(script: string): string {
  return `<script>${script}</script>${REST}${PASSWORD}<div id=h></div>
    <script>h.attachShadow({ mode: 'closed' }).innerHTML = '${PASSWORD}'</script>
    <iframe srcdoc='<script>${script.replaceAll("'", '&#39;')}</script>${PASSWORD}' style="width:260px;height:60px"></iframe>`
}

for (const [how, script] of Object.entries(REDEFINED)) {
  test(`CU-C-028.7 a page whose scripts make reading its elements ${how} still has its fields obscured`, async (t) => {
    const w = await onPage(t, everywhere(script))
    if (!w) return
    const pictures = await pictured(w, [call('wait'), call('wait')])
    assertNoMarker(pictures)
    assert.ok(pictures.every((p) => p.rest), 'the rest of the page is not visible')
  })
}

/** A world whose page at `path` runs `script` once the test says so. */
async function onChangingPage(t: TestContext, path: string, markup: string, script: string) {
  const w = await pageWorld(t)
  if (!w) return null
  const held: ServerResponse[] = []
  w.fixtures.routes['/go'] = (res) => { held.push(res) }
  w.fixtures.routes[path] = `${markup}<script>fetch('/go').then(() => { ${script}; fetch('/changed') })</script>`
  const change = async () => {
    await waitFor(() => held.length > 0, 'the page to wait', 5_000)
    for (const res of held.splice(0)) res.end()
    await waitFor(() => w.fixtures.hit('/changed').length > 0, 'the page to change', 5_000)
  }
  return { ...w, change }
}

/** The pictures of one run whose page changes between the first pictures and the later ones. */
async function picturedAroundChange(w: NonNullable<Awaited<ReturnType<typeof onChangingPage>>>) {
  const held = deferred<ModelReply>()
  w.h.model.script = [w.open(PAGE), held, call('wait'), finish()]
  const id = await w.h.start(BOTH_SPELLINGS)
  await w.h.until(id, () => w.h.model.inputs.length === 2, 'the first picture')
  await w.change()
  held.resolve(call('wait'))
  await w.h.state(id, 'finished')
  return savedPictures(w, id)
}

test('CU-C-028.7 a page that redefines how it is read during the run still has its fields obscured', async (t) => {
  const w = await onChangingPage(t, '/page', `${REST}${PASSWORD}`, Object.values(REDEFINED)[0])
  if (!w) return
  const pictures = await picturedAroundChange(w)
  assertNoMarker(pictures)
  assert.ok(pictures.at(-1)!.rest)
})

// ── (b) Fields that keep moving ────────────────────────────────────────────────────────────────────────────────

test('CU-C-028.8 a field moved by the page\'s own animation gives a picture obscured whole, and a later still page does not', async (t) => {
  const moving = `<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 600px } }</style>${REST}
    <div style="animation: slide 0.7s linear infinite alternate">${PASSWORD}</div>`
  const w = await onPage(t, moving)
  if (!w) return
  w.fixtures.routes['/still'] = `${REST}${PASSWORD}`
  const pictures = await pictured(w, [call('wait'), w.open('http://localhost:6997/still'), call('wait')])
  assertNoMarker(pictures)
  assert.equal(pictures[1].rest, false, 'the picture of the moving field is not obscured whole')
  assert.equal(pictures.at(-1)!.rest, true, 'the still page is obscured beyond its field')
})

// ── (c) A field stays obscured once seen as sensitive ──────────────────────────────────────────────────────────

const MARKED = secret('type=password id=t') + secret('autocomplete=cc-number id=a')
  + `<label id=l>Card number</label>${secret('aria-labelledby=l id=n')}`
/** Every mark becomes an ordinary one, and the fields move. */
const unmark = (root: string) => `
  const at = (id) => ${root}.getElementById(id)
  at('t').type = 'text'
  at('a').setAttribute('autocomplete', 'name')
  at('l').textContent = 'Promo code'
  for (const id of ['t', 'a', 'n']) at(id).style.marginLeft = '150px'`

for (const [where, markup, script] of [
  ['in the page', MARKED, unmark('document')],
  [
    'in a part of the page\'s own making',
    `<div id=h></div><script>window.r = h.attachShadow({ mode: 'closed' }); r.innerHTML = ${JSON.stringify(MARKED)}</script>`,
    unmark('window.r'),
  ],
] as const) {
  test(`CU-C-028.9 a field ${where} marked sensitive stays obscured after the page drops the mark`, async (t) => {
    const w = await onChangingPage(t, '/page', `${REST}${markup}`, script)
    if (!w) return
    const pictures = await picturedAroundChange(w)
    assertNoMarker(pictures)
    assert.ok(pictures.at(-1)!.rest)
  })
}

for (const [where, src] of [['the same site', '/inner'], ['another site', 'http://127.0.0.1:6997/inner']]) {
  test(`CU-C-028.9 a field in a frame of ${where} stays obscured after the page drops the mark`, async (t) => {
    const w = await onChangingPage(t, '/inner', MARKED, unmark('document'))
    if (!w) return
    w.fixtures.routes['/page'] = `${REST}<iframe src="${src}" style="width:500px;height:200px"></iframe>`
    const pictures = await picturedAroundChange(w)
    assertNoMarker(pictures)
    assert.ok(pictures.at(-1)!.rest)
  })
}
