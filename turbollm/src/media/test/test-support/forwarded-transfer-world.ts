// The link pair of downloads-safety's forwarded transfer checks (checks.md contract:dlsf-forwarded-ranges and the
// methods after it): media host H and forwarding device F, with the transfer tap interposed on F's link (F -> tap ->
// LinkProxy -> H) so a test sees the `Range` F asks H for, the bytes the link carries and whether F abandoned a read.
// On H an image item and a 5 000 000-byte video item, both registered through F as a chat's import is (the same
// media ID on F and H). The video is an MP4 header followed by a deterministic byte pattern, so a byte-range check
// can tell any span of it from any other.
import assert from 'node:assert/strict'
import { registration } from '../../gallery/test/test-support/gallery-world'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { bootLinkPair, chatWithMessages, LINK_ID, type LinkPair, type LinkPairOptions } from './forward-pair'
import type { MediaClock } from './media-daemon'
import { fixtureFile, type MediaFile } from './store-fixture'
import { TransferTap } from './transfer-tap'

/** The video item's size in the checks' preconditions. */
export const VIDEO_BYTES = 5_000_000
const MP4_HEAD = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex')

export interface StoredItem {
  id: string
  bytes: Buffer
  mediaType: string
}

export type Purpose = 'download' | 'view'

export interface ForwardedTransferWorld {
  pair: LinkPair
  tap: TransferTap
  video: StoredItem
  image: StoredItem
  /** A fresh transfer address for `item` minted on F (its path, `/api/v1/media-transfer/<token>`). */
  forwardedAddress(item: StoredItem, purpose: Purpose): Promise<string>
  /** A fresh transfer address for `item` minted on H itself, as F's link token on H's façade. */
  hostAddress(item: StoredItem, purpose: Purpose): Promise<string>
}

export interface ForwardedTransferOptions {
  /** F's media clock (the stall timer's clock, DLSF-C-109). */
  forwarderClock?: MediaClock
  /** F's transfer address clock, when it must not move with the media clock. */
  forwarderAddressClock?: MediaClock
  /** Further config of H (bootLinkPair's `configureHost`). */
  configureHost?: LinkPairOptions['configureHost']
}

/** Where the world registers its stop: a test's context, or a file's `after` hook for a world its tests share. */
export interface Teardown {
  after(fn: () => Promise<void>): void
}

export async function bootForwardedTransferWorld(t: Teardown, opts: ForwardedTransferOptions = {}): Promise<ForwardedTransferWorld> {
  const tap = await TransferTap.start()
  const pair = await bootLinkPair({
    forwarderClock: opts.forwarderClock,
    configureHost: opts.configureHost,
    forwarderGallery: opts.forwarderAddressClock ? { clock: opts.forwarderAddressClock } : undefined,
    configureForwarder: (c) => {
      const link = c.links.find((l) => l.id === LINK_ID)
      if (!link) throw new Error('the link pair wrote no link record on F')
      link.baseUrl = tap.interpose(link.baseUrl)
    },
  })
  t.after(async () => {
    pair.proxy.restore()
    await pair.stop()
    await tap.stop()
  })
  const video = await registerThroughForwarder(pair, patternedVideo(VIDEO_BYTES))
  const image = await registerThroughForwarder(pair, fixtureFile('input-4x4.png'))
  const phone = GalleryClient.owner(pair.forwarder.origin)
  const hostLink = GalleryClient.linkFacade(pair.host.origin, pair.token)
  return {
    pair,
    tap,
    video,
    image,
    forwardedAddress: (item, purpose) => addressOn(phone, item, purpose, 'F'),
    hostAddress: (item, purpose) => addressOn(hostLink, item, purpose, 'H'),
  }
}

/** An MP4 header and then byte i = a fixed mix of i, so no two 256-byte-aligned spans of the file are equal. */
export function patternedVideo(size: number): MediaFile {
  const bytes = Buffer.alloc(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >>> 8) * 7 + (i >>> 16)) & 0xff
  MP4_HEAD.copy(bytes)
  return { bytes, filename: 'dlsf-video.mp4', declaredType: 'video/mp4' }
}

async function registerThroughForwarder(pair: LinkPair, file: MediaFile): Promise<StoredItem> {
  const chat = chatWithMessages(pair.forwarder, ['import'])
  const answer = await pair.forwarder.client.register(file, registration({ kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }))
  assert.ok(answer.status < 300 && typeof answer.body.id === 'string', `F's registration of ${file.filename} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  const onHost = await pair.hostAsLink.mediaFile(answer.body.id)
  assert.equal(onHost.status, 200, `H holds ${file.filename} under the ID F gave it`)
  assert.ok(onHost.bytes.equals(Buffer.from(file.bytes)), `H's stored ${file.filename} is the registered bytes`)
  return { id: answer.body.id, bytes: Buffer.from(file.bytes), mediaType: onHost.type }
}

async function addressOn(client: GalleryClient, item: StoredItem, purpose: Purpose, device: string): Promise<string> {
  const answer = await client.address(item.id, { purpose, tz: 'UTC' })
  assert.equal(answer.status, 200, `a ${purpose} address on ${device} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  return answer.body.url
}
