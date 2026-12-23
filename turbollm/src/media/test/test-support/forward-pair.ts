// The harness's link-pair (checks.md, Harness): host H (the desktop media host, rendering with the test-backend in
// place of comfy-stub so a render can be held and counted) and forwarding device F (the same daemon booted with its
// Android configuration, which offers the forwarding backend only), paired over Turbo Link through a LinkProxy the
// test can cut and restore.
//
// Pairing is written into both configs before boot, as a finished mint and accept would leave them: H holds F's link
// token as an API key with a link grant (POST /api/v1/links/mint cannot mint `media:generate` until the capability
// exists), and F holds a LinkRecord for H whose base URL is the proxy. Turbo Link is switched on on both
// (daemon.experimental.turboLink). H's machine name is the one the façade's hello reports.
import { randomUUID } from 'node:crypto'
import { generateApiKey } from '../../../auth'
import type { Config } from '../../../config/config'
import { LINK_PRESETS } from '../../../link/capabilities'
import type { LinkCapability, LinkRecord } from '../../../link/types'
import { ContractClient, type JobSnapshot } from './contract-client'
import { selectChatEngine } from './forward-chat-model'
import { LinkProxy } from './forward-proxy'
import { restartMediaDaemon } from './forward-restart'
import { bootMediaDaemon, type MediaClock, type MediaDaemon } from './media-daemon'
import { TestBackend } from './test-backend'

export const HOST_MACHINE = 'host-H'
export const FORWARDER_MACHINE = 'phone-F'
export const LINK_ID = 'link-to-host-h'
/** The id and name of F's token among H's API keys. */
export const HOST_KEY_ID = 'link-key-f'
export const HOST_KEY_NAME = 'link:F'

/** F's token grant: Turbo Link's full preset, which includes `media:generate` (MGEN-C-070.5). */
export function fullGrant(): string[] {
  return [...LINK_PRESETS.full]
}

export interface LinkPairOptions {
  /** The capabilities F's token carries on H. */
  grant?: string[]
  /** Whether F has the link to H chosen for media generation (`mediaGeneration.linkId`). */
  linkChosen?: boolean
  hostBackend?: TestBackend
  /** The name of F's token among H's API keys (default `link:F`); the gallery shows it as the device name. */
  hostKeyName?: string
  /** F's media clock (default the system clock). */
  forwarderClock?: MediaClock
  /** F's gallery seam (`BootOptions.media.gallery`): a transfer address clock apart from F's media clock. */
  forwarderGallery?: { clock?: MediaClock }
  /** H's gallery seam (`BootOptions.media.gallery`). */
  hostGallery?: { clock?: MediaClock; thumbnailMaker?: unknown }
  /** H's and F's NSFW blur seams (`BootOptions.media.nsfw`: classifier install and runtime). */
  hostNsfw?: { install?: string; runtime?: unknown }
  forwarderNsfw?: { install?: string; runtime?: unknown }
  /** Further config of H and of F, after the pairing is written (for example a setting on from the start). */
  configureHost?: (c: Config) => void
  configureForwarder?: (c: Config) => void
}

export interface LinkPair {
  host: MediaDaemon
  /** F; replaced by `restartForwarder`. */
  forwarder: MediaDaemon
  proxy: LinkProxy
  hostBackend: TestBackend
  /** H's contract surface as F's link token, straight to H (not through the proxy): the test's own view of H. */
  hostAsLink: ContractClient
  token: string
  /** Stops F and boots it again on the same data directory (close() stands in for a hard kill). */
  restartForwarder(): Promise<MediaDaemon>
  stop(): Promise<void>
}

export async function bootLinkPair(opts: LinkPairOptions = {}): Promise<LinkPair> {
  const hostBackend = opts.hostBackend ?? new TestBackend()
  const key = generateApiKey()
  const host = await bootMediaDaemon({
    backends: { test: hostBackend },
    gallery: opts.hostGallery,
    nsfw: opts.hostNsfw,
    configure: (c) => {
      enableTurboLink(c, HOST_MACHINE)
      selectChatEngine(c)
      c.apiKeys.push({
        id: HOST_KEY_ID,
        name: opts.hostKeyName ?? HOST_KEY_NAME,
        hash: key.hash,
        prefix: key.prefix,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        grant: { kind: 'link', capabilities: (opts.grant ?? fullGrant()) as LinkCapability[] },
      })
      opts.configureHost?.(c)
    },
  })
  const proxy = await LinkProxy.start(host.origin)
  const record = linkRecord(proxy.url, key.full)
  const forwarder = await bootMediaDaemon({
    platform: 'android',
    backend: 'forward',
    clock: opts.forwarderClock,
    gallery: opts.forwarderGallery,
    linkId: opts.linkChosen === false ? null : LINK_ID,
    nsfw: opts.forwarderNsfw,
    configure: (c) => {
      enableTurboLink(c, FORWARDER_MACHINE)
      c.links.push(record)
      opts.configureForwarder?.(c)
    },
  })
  const pair: LinkPair = {
    host,
    forwarder,
    proxy,
    hostBackend,
    hostAsLink: ContractClient.linkFacade(host.origin, key.full),
    token: key.full,
    async restartForwarder() {
      pair.forwarder = await restartMediaDaemon(pair.forwarder, { platform: 'android' })
      return pair.forwarder
    },
    async stop() {
      await pair.forwarder.stop()
      await proxy.stop()
      await host.stop()
    },
  }
  return pair
}

/** H's jobs that came from a linked device (origin `forwarded`), in queue order, read as H's owner. */
export async function forwardedJobsOnHost(host: MediaDaemon): Promise<JobSnapshot[]> {
  const queue = await host.client.queue()
  if (queue.status !== 200) throw new Error(`H's queue snapshot answered ${queue.status}: ${JSON.stringify(queue.body)}`)
  return queue.body.jobs.filter((job) => job.record?.origin?.kind === 'forwarded')
}

/** The ID H gave the forwarded job F's submission became: the only one, or the `index`-th in H's acceptance order. */
export function hostJobId(pair: LinkPair, ownJobIds: readonly string[], index = 0): string {
  const forwarded = pair.hostBackend.accepted.map((a) => a.job.id).filter((id) => !ownJobIds.includes(id))
  const id = forwarded[index]
  if (!id) throw new Error(`H's backend accepted no forwarded job #${index} (accepted: ${forwarded.length})`)
  return id
}

function enableTurboLink(c: Config, machineName: string): void {
  c.daemon.experimental.turboLink = true
  c.daemon.machineName = machineName
}

function linkRecord(baseUrl: string, token: string): LinkRecord {
  return {
    id: LINK_ID,
    name: HOST_MACHINE,
    baseUrl,
    token,
    machineId: null,
    machineIdChanged: false,
    grantedCapabilities: [],
    linkApiVersion: null,
    status: 'unknown',
    lastSeenAt: null,
    lastError: null,
  }
}

/** A chat on daemon `d` with one user message per prompt, for job and registration origins on that daemon. */
export function chatWithMessages(d: MediaDaemon, prompts: string[]): { conversation: string; messages: string[] } {
  const conversation = d.deps.db.createConversation({ title: `chat ${randomUUID().slice(0, 8)}` })
  const messages = prompts.map((prompt) => d.deps.db.addMessage(conversation.id, 'user', prompt).id)
  return { conversation: conversation.id, messages }
}

/** A text to image submission whose origin is message `message` of `conversation`. */
export function chatSubmission(prompt: string, conversation: string, message: string) {
  return { mode: 'text_to_image' as const, prompt, origin: { kind: 'chat' as const, conversation, message } }
}
