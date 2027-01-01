// Characterisation before refactor R3 (plan section 2): the workspace mode each path maps to today, as the mode
// control marks it and as the conversation sidebar shows its Chat-only Import action. R3 moves `workspaceModeOf` out
// of WorkspaceModeTabs into one shared module that the sidebar also uses and adds the `media` mode; these cases must
// stay green through that move. Rendered with the hooks the control reads stubbed, like WorkspaceModeTabs.test.tsx.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceModeTabs } from './WorkspaceModeTabs'
import type { ModelEntry, Status } from '../lib/types'

vi.mock('../lib/queries', () => ({
  useStatus: () => ({
    data: {
      textClassification: { key: 'laya-key', name: 'laya', runtime: 'laya', state: 'running', slot: 'pool', checkpoints: ['english'] },
      jev: null,
      laya: null,
    } as unknown as Status,
  }),
  useModels: () => ({ data: { models: [{ key: 'gemma', name: 'Gemma', loaded: true } as ModelEntry], scanning: false } }),
  useSettings: () => ({ query: { data: { experimental: { routines: true } } } }),
  useSysInfo: () => ({ data: { os: 'linux/x64' }, isError: false }),
}))

function currentMode(path: string): string {
  const { unmount } = render(
    <MemoryRouter initialEntries={[path]}>
      <WorkspaceModeTabs />
    </MemoryRouter>,
  )
  const group = screen.getByRole('group', { name: 'Workspace mode' })
  const current = within(group)
    .queryAllByText(/./)
    .map((label) => label.closest('[aria-current="page"]'))
    .find((element) => element !== null)
  const label = (current?.textContent ?? '').trim()
  unmount()
  return label
}

describe('R3 characterisation: the mode each path maps to', () => {
  it.each([
    ['/workspace', 'Chat'],
    ['/workspace/chat', 'Chat'],
    ['/workspace/chat/abc', 'Chat'],
    ['/workspace/code', 'Code'],
    ['/workspace/code/session-1', 'Code'],
    ['/workspace/routines', 'Routines'],
    ['/workspace/routines/r1', 'Routines'],
    ['/workspace/text-classification', 'Text classification'],
  ])('%s marks %s', (path, label) => {
    expect(currentMode(path)).toBe(label)
  })
})
