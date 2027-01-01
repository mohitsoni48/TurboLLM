// The capabilities read as the web UI and media-generation/chat consume it (MGWF-C-060, plan section 5): the hook
// `useWorkflowCapabilities()` (lib/mgwf-queries.ts, query key ['mgwf-capabilities']) over
// GET /api/v1/media-generation/workflows/capabilities, kept live by the `mgwf.capabilities` events of the one event
// stream (lib/mgwf-stream.ts, handed the events by live-events.ts), typed by `@contract/media-workflows`. Kept in its
// own file so the contract can land before the Workflows section. The planned modules are loaded by path inside each
// test, so each test fails on its own naming the missing module.
import type { WorkflowCapabilities as ContractCapabilities } from '@contract/media-workflows'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, screen, waitFor } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../query-client'
import { placePageMarker, type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { installWorkflowDaemon, type WorkflowDaemon } from '../test/mgwf-fake-daemon'
import { freshCapabilities, importedWorkflow, MODES, modelsMissing, type WorkflowCapabilities } from '../test/mgwf-spec'

vi.mock('../screens/WorkspaceScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const CAPABILITIES_PATH = '/api/v1/media-generation/workflows/capabilities'
const CONTRACT_FILE = join(import.meta.dirname, '..', '..', '..', 'src', 'contract', 'media-workflows.ts')

type UseWorkflowCapabilities = () => { data: WorkflowCapabilities | undefined; isSuccess: boolean }

interface StreamModule {
  isMgwfEvent(event: string): boolean
  applyMgwfEvent(qc: QueryClient, event: string, data: string): void
}

/** A planned module by path, so a missing one fails this test alone with its path. */
async function planned<T>(path: string): Promise<T> {
  return (await import(/* @vite-ignore */ path)) as T
}

const loadHook = async () => (await planned<{ useWorkflowCapabilities: UseWorkflowCapabilities }>('./mgwf-queries')).useWorkflowCapabilities
const loadStream = () => planned<StreamModule>('./mgwf-stream')

let daemon: WorkflowDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  daemon?.uninstall()
  daemon = undefined
  vi.restoreAllMocks()
  localStorage.clear()
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
})

const capabilityReads = (fake: WorkflowDaemon) => fake.workflowRequests.filter((r) => r.method === 'GET' && r.path === CAPABILITIES_PATH).length

/** A read with an imported text to video workflow "My video" listed, `active` as the mode's active workflow. */
function withMyVideo(active: string): WorkflowCapabilities {
  const read = freshCapabilities()
  const t2v = read.modes.text_to_video
  read.modes.text_to_video = { ...t2v, active, workflows: [...t2v.workflows, importedWorkflow('text_to_video', 'wf-my-video', 'My video')] }
  return read
}

/** A probe inside the real app that shows what the hook holds, by test ID of this test only. */
function probe(useWorkflowCapabilities: UseWorkflowCapabilities) {
  return function CapabilitiesProbe() {
    const { data } = useWorkflowCapabilities()
    const t2i = data?.modes.text_to_image.workflows.find((w) => w.id === 'default.text_to_image')
    return (
      <output data-testid="probe.capabilities">
        {data ? `${data.modes.text_to_video.active}|v${t2i?.version}|waiting:${t2i?.waiting?.version ?? 'none'}` : 'loading'}
      </output>
    )
  }
}

async function openAppWithProbe(fake: WorkflowDaemon): Promise<void> {
  const Probe = probe(await loadHook())
  app = await renderApp('/settings?section=media_generation', (tree: ReactNode) => (
    <>
      {tree}
      <Probe />
    </>
  ))
  await waitFor(() => expect(fake.openStreams()).toBeGreaterThan(0), { timeout: 5_000 })
}

const probeText = () => screen.getByTestId('probe.capabilities').textContent

describe('the workflow capabilities read (MGWF-C-060)', () => {
  it('MGWF-C-060.1 useWorkflowCapabilities() reads the capabilities route once, under the query key mgwf-capabilities, and returns the four modes with their active workflow', async () => {
    const fake = installWorkflowDaemon()
    daemon = fake
    const useWorkflowCapabilities = await loadHook()
    const client = createQueryClient()
    const { result } = renderHook(() => useWorkflowCapabilities(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(Object.keys(result.current.data?.modes ?? {}).sort()).toEqual([...MODES].sort())
    for (const mode of MODES) expect(result.current.data?.modes[mode].active).toBe(`default.${mode}`)
    expect(client.getQueryData(['mgwf-capabilities'])).toEqual(fake.capabilities)
    expect(capabilityReads(fake)).toBe(1)
  })

  it('MGWF-C-060.4 after the active workflow changes, a page following the event stream shows the new active workflow from mgwf.capabilities without another read or a reload', async () => {
    const fake = installWorkflowDaemon({ capabilities: withMyVideo('default.text_to_video') })
    daemon = fake
    await openAppWithProbe(fake)
    const marker = placePageMarker()
    await waitFor(() => expect(probeText()).toContain('default.text_to_video|'))
    const readsBefore = capabilityReads(fake)

    await act(async () => fake.publishCapabilities(withMyVideo('wf-my-video'), 'active'))
    await waitFor(() => expect(probeText()).toContain('wf-my-video|'))
    expect(capabilityReads(fake), 'no read after the change: the event carried the whole read').toBe(readsBefore)
    expect(marker.isConnected, 'the page was not reloaded').toBe(true)
  })

  it('MGWF-C-060.5 the page shows the previous default version in effect with the newer one waiting, then the change when the newer version takes effect', async () => {
    const waitingRead = freshCapabilities()
    const t2i = waitingRead.modes.text_to_image.workflows[0]
    waitingRead.modes.text_to_image.workflows[0] = { ...t2i, version: 1, waiting: { version: 2, readiness: modelsMissing(['mgwf_detail_lora.safetensors', 'loras']) } }
    const fake = installWorkflowDaemon({ capabilities: waitingRead })
    daemon = fake
    await openAppWithProbe(fake)
    await waitFor(() => expect(probeText()).toContain('|v1|waiting:2'))

    const tookEffect = freshCapabilities()
    tookEffect.modes.text_to_image.workflows[0] = { ...tookEffect.modes.text_to_image.workflows[0], version: 2 }
    await act(async () => fake.publishCapabilities(tookEffect, 'version_in_effect'))
    await waitFor(() => expect(probeText()).toContain('|v2|waiting:none'))
  })

  it('MGWF-C-060.4 lib/mgwf-stream takes the mgwf.* events of the stream and puts a capabilities event whole into the query', async () => {
    const { isMgwfEvent, applyMgwfEvent } = await loadStream()
    expect(isMgwfEvent('mgwf.capabilities')).toBe(true)
    expect(isMgwfEvent('mgwf.download')).toBe(true)
    expect(isMgwfEvent('mgen.job')).toBe(false)
    const client = createQueryClient()
    const read = withMyVideo('wf-my-video')
    applyMgwfEvent(client, 'mgwf.capabilities', JSON.stringify({ change: 'active', capabilities: read }))
    expect(client.getQueryData(['mgwf-capabilities'])).toEqual(read)
    applyMgwfEvent(client, 'mgwf.capabilities', '{not json')
    expect(client.getQueryData(['mgwf-capabilities']), 'a damaged event leaves the read as it was').toEqual(read)
  })

  it('MGWF-C-060.1 @contract/media-workflows (turbollm/src/contract/media-workflows.ts) exports the read types the web UI and media-generation/chat code against', () => {
    expect(existsSync(CONTRACT_FILE), 'turbollm/src/contract/media-workflows.ts does not exist yet').toBe(true)
    const source = readFileSync(CONTRACT_FILE, 'utf8')
    for (const name of ['WorkflowMode', 'WorkflowField', 'ReadinessState', 'WorkflowCapabilities', 'ModeCapabilities', 'WorkflowCapability', 'FieldCapability', 'SizePreset', 'Readiness']) {
      expect(source, `exports ${name}`).toMatch(new RegExp(`export (type|interface) ${name}\\b`))
    }
    const sample: ContractCapabilities = freshCapabilities() as unknown as ContractCapabilities
    expect(Object.keys(sample.modes).sort()).toEqual([...MODES].sort())
  })
})
