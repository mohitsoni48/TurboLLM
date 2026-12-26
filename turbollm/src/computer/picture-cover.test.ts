// The picture cover over a stand-in protocol session: what it does when it cannot tell where the sensitive fields are
// (flow:hostile-covering, step b). The picture is a small white PNG, so what was obscured is read from its pixels.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync, inflateSync } from 'node:zlib'
import { PictureCover } from './picture-cover'

const SIDE = 40

function chunk(type: string, data: Buffer): Buffer {
  const framed = Buffer.alloc(data.length + 12)
  framed.writeUInt32BE(data.length, 0)
  framed.write(type, 4)
  data.copy(framed, 8)
  return framed
}

/** A white SIDE by SIDE picture. Its checksums are left empty: the cover does not read them. */
function white(): Uint8Array {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(SIDE, 0)
  header.writeUInt32BE(SIDE, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc((SIDE * 3 + 1) * SIDE, 255)
  for (let y = 0; y < SIDE; y++) rows[y * (SIDE * 3 + 1)] = 0
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]))
}

/** The share of the picture still white: 1 untouched, 0 obscured whole. The cover writes unfiltered rows. */
function whiteShare(png: Uint8Array): number {
  const bytes = Buffer.from(png)
  const data: Buffer[] = []
  for (let at = 8; at + 8 <= bytes.length; at += bytes.readUInt32BE(at) + 12) {
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)))
  }
  const rows = inflateSync(Buffer.concat(data))
  let lit = 0
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) if (rows[y * (SIDE * 3 + 1) + 1 + x * 3] === 255) lit++
  }
  return lit / (SIDE * SIDE)
}

const element = (backendNodeId: number, localName: string, attributes: string[] = [], extra: object = {}) =>
  ({ backendNodeId, nodeType: 1, localName, nodeValue: '', attributes, ...extra })
const PASSWORD = element(7, 'input', ['type', 'password'])
const FOREIGN_FRAME = element(9, 'iframe', ['src', 'http://other.example/'], { frameId: 'F' })

interface Failing {
  method?: string
  message?: string
}

/** A tab holding `body`; its fields sit in a box of 4 by 4 pixels, moved along by `moves` each time they are read. */
function cover(body: object[], failing: Failing = {}, moves = 0) {
  let reads = 0
  const session = {
    send: async (method: string) => {
      if (method === failing.method) throw new Error(failing.message ?? 'Target closed')
      if (method === 'DOM.getDocument') {
        return { root: { backendNodeId: 1, nodeType: 9, localName: '', nodeValue: '', children: body } }
      }
      if (method === 'Accessibility.getFullAXTree') return { nodes: [] }
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { scale: 1, offsetX: 0, offsetY: 0 } }
      const at = 10 + moves * reads++
      return { model: { border: [at, 10, at + 4, 10, at + 4, 14, at, 14] } }
    },
  }
  const tab = { page: { frames: () => [] }, session }
  const world = { contextsOfFrames: async () => [1], evaluate: async () => 1 }
  return new PictureCover().picture(tab as never, world as never, async () => white())
}

test('characterisation: CU-C-028.3 a field that reads and holds still is obscured, and only the field', async () => {
  const share = whiteShare(await cover([PASSWORD]))
  assert.ok(share > 0.9 && share < 1, `white share ${share}`)
})

test('characterisation: CU-C-028.8 a sensitive field that is not drawn leaves the picture as it is', async () => {
  const picture = await cover([PASSWORD], { method: 'DOM.getBoxModel', message: 'Could not compute box model.' })
  assert.equal(whiteShare(picture), 1)
})

for (const method of ['DOM.getDocument', 'Accessibility.getFullAXTree', 'Page.getLayoutMetrics', 'DOM.getBoxModel']) {
  test(`CU-C-028.8 when ${method} fails the whole picture is obscured`, async () => {
    assert.equal(whiteShare(await cover([PASSWORD], { method })), 0)
  })
}

test('CU-C-028.8 when the fields of an embedded frame cannot be read the whole picture is obscured', async () => {
  assert.equal(whiteShare(await cover([FOREIGN_FRAME])), 0)
})

test('CU-C-028.8 when a sensitive field moves at every picture the whole picture is obscured', async () => {
  assert.equal(whiteShare(await cover([PASSWORD], {}, 3)), 0)
})
