// vector chef_config_access, page half (RP-46, CHEF-C-091, CHEF-C-109): configuration access is `write` when the
// credential read `GET /api/v1/auth/whoami` lists config:write, `none` when it does not or the read fails, and
// `unknown` until it answers; the settings read no longer counts. The Workflows access is `write` only on a media host
// (a forwarding device's media host owns the workflows). Drives the real hooks over the fake daemon table, which
// answers the credential read and the settings read as each case says. The base reads only the settings read, so the
// cases where the two disagree fail there.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { fakeDaemonTable } from '../test/fake-daemon-table'
import { useWorkflowAccess } from '../media/workflows/use-workflow-access'
import { useConfigAccess } from './config-access'

interface AccessCase {
  id: string
  note: string
  input: { credential_read: { capabilities: string[] } | 'failed' | 'pending'; settings_read: 'ok' | 'refused'; device: 'media_host' | 'forwarding' }
  expect: { config_access: string; workflows: string; media_model_row_actions: boolean }
}

const VECTORS = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'chat-engine-fixes', 'validation', 'vectors', 'chef_config_access.json')
const CASES = (JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: (AccessCase | { input: { caller: unknown } })[] }).cases.filter(
  (c): c is AccessCase => 'credential_read' in c.input,
)

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Answers the two reads as the case says; a pending credential read is held until the test ends. */
function answerReads(c: AccessCase): void {
  const table = fakeDaemonTable()
  if (c.input.credential_read === 'pending') table.hold((request) => request.path === '/api/v1/auth/whoami')
  table.route('test', (request) => {
    if (request.path === '/api/v1/auth/whoami') {
      const read = c.input.credential_read
      return typeof read === 'object' ? json(200, { capabilities: read.capabilities }) : json(500, { error: { code: 'internal', message: 'internal' } })
    }
    if (request.path === '/api/v1/settings') return c.input.settings_read === 'ok' ? json(200, { experimental: {} }) : json(403, { error: { code: 'forbidden', message: 'forbidden' } })
    return json(404, { error: { code: 'not_found', message: 'not found' } })
  })
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe('vector chef_config_access (page)', () => {
  for (const c of CASES) {
    it(`${c.id} ${c.note}`, async () => {
      answerReads(c)
      const host = c.input.device === 'forwarding' ? 'host-H' : null
      const { result } = renderHook(() => ({ config: useConfigAccess(), workflows: useWorkflowAccess(host) }), { wrapper })
      if (c.input.credential_read === 'pending') {
        await waitFor(() => expect(fakeDaemonTable().requests.some((r) => r.path === '/api/v1/auth/whoami')).toBe(true))
        await new Promise((resolve) => setTimeout(resolve, 100))
      } else {
        await waitFor(() => expect(result.current.config).not.toBe('unknown'))
      }
      expect({ config_access: result.current.config, workflows: result.current.workflows, media_model_row_actions: result.current.config === 'write' }).toEqual(c.expect)
      expect(fakeDaemonTable().requests.filter((r) => r.path === '/api/v1/auth/whoami')).toHaveLength(1)
    })
  }
})
