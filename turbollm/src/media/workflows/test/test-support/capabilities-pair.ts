// A link-pair for the capabilities read (checks.md flow:mgwf-capabilities-forwarded, flow:mgwf-capabilities-push):
// host H is a workflow world (comfy-stub with its listing, the test manifest), forwarding device F the same daemon
// booted with its Android configuration and the forwarding backend, paired over Turbo Link through a LinkProxy the test
// can cut. F is given a different manifest of its own (manifest-v2-same-models.json, text to image version 2), so a read
// on F that showed F's own workflows would differ from H's.
import { generateApiKey } from '../../../../auth'
import type { Config } from '../../../../config/config'
import { LINK_PRESETS } from '../../../../link/capabilities'
import type { LinkCapability, LinkRecord } from '../../../../link/types'
import { LinkProxy } from '../../../test/test-support/forward-proxy'
import { bootMediaDaemon, type MediaDaemon } from '../../../test/test-support/media-daemon'
import { mgwfFixturePath } from './mgwf-spec'
import { WorkflowClient } from './workflow-client'
import { bootWorkflowWorld, type WorkflowWorld, type WorkflowWorldOptions } from './workflow-world'

export const HOST_MACHINE = 'studio-desk'
const LINK_ID = 'link-to-studio-desk'

export interface CapabilitiesPair {
  host: WorkflowWorld
  forwarder: MediaDaemon
  /** F's own workflow routes (local loopback, owner): what the phone's UI reads. */
  forwarderWorkflows: WorkflowClient
  proxy: LinkProxy
  stop(): Promise<void>
}

export async function bootCapabilitiesPair(hostOptions: WorkflowWorldOptions = {}): Promise<CapabilitiesPair> {
  const key = generateApiKey()
  const host = await bootWorkflowWorld({
    ...hostOptions,
    configure: (c) => {
      enableTurboLink(c, HOST_MACHINE)
      c.apiKeys.push({
        id: 'link-key-phone',
        name: 'link:phone',
        hash: key.hash,
        prefix: key.prefix,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        grant: { kind: 'link', capabilities: [...LINK_PRESETS.full] as LinkCapability[] },
      })
      hostOptions.configure?.(c)
    },
  })
  const proxy = await LinkProxy.start(host.daemon.origin)
  const forwarder = await bootMediaDaemon({
    platform: 'android',
    backend: 'forward',
    linkId: LINK_ID,
    configure: (c) => {
      enableTurboLink(c, 'phone-F')
      c.links.push(linkRecord(proxy.url, key.full))
    },
    boot: { media: { platform: 'android', workflowManifest: mgwfFixturePath('manifest-v2-same-models.json') } },
  })
  return {
    host,
    forwarder,
    forwarderWorkflows: new WorkflowClient((method, path, body) => forwarder.client.call(method, path, body)),
    proxy,
    async stop() {
      await forwarder.stop()
      await proxy.stop()
      await host.stop()
    },
  }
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
