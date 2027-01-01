// flow:chef-config-access-from-credential (RP-46, CHEF-C-091, CHEF-C-109): the page learns its configuration access
// from the credential read `GET /api/v1/auth/whoami`, read once per session, not from whether the settings read
// succeeded. Each case answers the credential read and the settings read independently, in front of the workflow fake
// daemon, so the settings read and the credential read disagree. The base page reads only the settings read, so the
// cases where they disagree fail there; CHEF-C-091.3's "both fail" case is characterisation and passes on the base.
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeDaemonTable } from '../../test/fake-daemon-table'
import { shortenElementErrors } from '../../test/mgen-app'
import { WHOAMI_CAPABILITIES } from '../../test/mgen-fake-daemon'
import type { WorkflowDaemon } from '../../test/mgwf-fake-daemon'
import { chatModelRow, mediaModelRow, serveDownloads } from '../../test/mgwf-ui-downloads'
import { findRow, normalised, withModels, withWorkflows, workflowsSession } from '../../test/mgwf-ui-section'
import { DEFAULT_MODELS, freshCapabilities, importedWorkflow, MODES, modelsMissing, type WorkflowCapabilities } from '../../test/mgwf-spec'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const WHOAMI = '/api/v1/auth/whoami'
const CONFIG_READ_ONLY = ['models:use', 'downloads:read', 'config:read', 'media:generate']

type CredentialRead = { capabilities: readonly string[] } | 'fails'
type SettingsRead = 'answers' | 'refused'

/** Answers the credential read and the settings read in front of the fake daemon, each as the case says. */
function answerReads(credential: CredentialRead, settings: SettingsRead): (daemon: WorkflowDaemon) => void {
  return () => {
    fakeDaemonTable().route('test', async (request, next) => {
      if (request.path === WHOAMI) {
        return credential === 'fails'
          ? new Response(JSON.stringify({ error: { code: 'internal', message: 'internal' } }), { status: 500, headers: { 'content-type': 'application/json' } })
          : new Response(JSON.stringify({ capabilities: credential.capabilities }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (request.path === '/api/v1/settings' && request.method === 'GET' && settings === 'refused') {
        return new Response(JSON.stringify({ error: { code: 'permission_denied', message: 'forbidden', capability: 'config:read' } }), { status: 403, headers: { 'content-type': 'application/json' } })
      }
      return next()
    })
  }
}

/** An imported workflow and a downloadable model set, so every row offers its write controls to a writer. */
function writableScene(): WorkflowCapabilities {
  const missing = modelsMissing(...DEFAULT_MODELS.text_to_video.map((m): [string, string] => [m.name, m.folderKind]))
  const imported = withWorkflows(freshCapabilities({ text_to_video: missing }), 'text_to_image', [importedWorkflow('text_to_image', 'wf-fox', 'Fox')])
  return withModels(imported, 'text_to_video', { route: 'download' })
}

async function openWorkflows(credential: CredentialRead, settings: SettingsRead) {
  const opened = await session.openSection({ capabilities: writableScene() }, undefined, answerReads(credential, settings))
  for (const mode of MODES) await findRow(mode)
  return opened
}

/** Waits until the section has settled its access: the item shows, and the credential or settings read has answered. */
async function settled(daemon: WorkflowDaemon): Promise<void> {
  await waitFor(() => expect(daemon.requests.some((r) => r.path === WHOAMI || r.path === '/api/v1/settings')).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const writeControls = () => [...screen.queryAllByTestId('mgwf.import.action'), ...screen.queryAllByTestId('mgwf.workflow.edit')]

async function openDownloads(credential: CredentialRead, settings: SettingsRead) {
  const rows = [mediaModelRow('text_to_video', 0, { received: 1_048_576 }), mediaModelRow('text_to_video', 1, { status: 'paused' }), chatModelRow()]
  const opened = await session.openApp({}, '/models?tab=discover', undefined, (daemon) => {
    answerReads(credential, settings)(daemon)
    serveDownloads(daemon, rows)
  })
  const panel = await screen.findByTestId('downloads.panel', {}, { timeout: 5_000 })
  await waitFor(() => expect(within(panel).getAllByTestId('downloads.item')).toHaveLength(3), { timeout: 5_000 })
  await settled(opened.daemon)
  const items = within(panel).getAllByTestId('downloads.item')
  const mediaButtons = DEFAULT_MODELS.text_to_video.slice(0, 2).map((model) => {
    const item = items.find((i) => normalised(i.textContent).includes(model.name)) as HTMLElement
    return within(item).queryAllByRole('button').length
  })
  return { ...opened, mediaButtons }
}

describe('flow:chef-config-access-from-credential', () => {
  it('CHEF-C-091.1 a credential holding config:read and not config:write (its settings read succeeds) shows the Workflows section read-only', async () => {
    const { daemon } = await openWorkflows({ capabilities: CONFIG_READ_ONLY }, 'answers')
    await settled(daemon)
    expect(writeControls()).toHaveLength(0)
  })

  it('CHEF-C-091.1 the same credential gets no action on a media model row of the Downloads panel', async () => {
    const { mediaButtons } = await openDownloads({ capabilities: CONFIG_READ_ONLY }, 'answers')
    expect(mediaButtons).toEqual([0, 0])
  })

  it('CHEF-C-091.2 a credential holding config:write offers the Workflows write actions, and the page reads the credential read once', async () => {
    const { daemon } = await openWorkflows({ capabilities: WHOAMI_CAPABILITIES.owner }, 'answers')
    await waitFor(() => expect(screen.getAllByTestId('mgwf.import.action').length).toBeGreaterThan(0))
    expect(screen.getAllByTestId('mgwf.workflow.edit').length).toBeGreaterThan(0)
    expect(daemon.requests.filter((r) => r.path === WHOAMI && r.method === 'GET')).toHaveLength(1)
  })

  it('CHEF-C-091.2 the same credential offers the media model rows their actions', async () => {
    const { mediaButtons } = await openDownloads({ capabilities: WHOAMI_CAPABILITIES.owner }, 'answers')
    expect(mediaButtons.every((n) => n > 0), String(mediaButtons)).toBe(true)
  })

  it('CHEF-C-091.3 characterisation: when the credential read and the settings read both fail, the Workflows section is read-only and the media model rows have no action, as today', async () => {
    const { daemon } = await openWorkflows('fails', 'refused')
    await settled(daemon)
    expect(writeControls()).toHaveLength(0)
    session.close()
    const { mediaButtons } = await openDownloads('fails', 'refused')
    expect(mediaButtons).toEqual([0, 0])
  })

  it('CHEF-C-091.3 a failed credential read shows the Workflows section read-only even when the settings read succeeds', async () => {
    const { daemon } = await openWorkflows('fails', 'answers')
    await settled(daemon)
    expect(writeControls()).toHaveLength(0)
  })

  it('CHEF-C-091.4 write access does not depend on the settings read: config:write with a refused settings read offers the write actions', async () => {
    await openWorkflows({ capabilities: WHOAMI_CAPABILITIES.owner }, 'refused')
    await waitFor(() => expect(screen.getAllByTestId('mgwf.import.action').length).toBeGreaterThan(0), { timeout: 5_000 })
  })
})
