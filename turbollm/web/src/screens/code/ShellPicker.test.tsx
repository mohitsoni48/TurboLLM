import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ShellOption } from '../../lib/code-types'
import { ShellPicker } from './ShellPicker'

// The menu lives in a Radix portal that mounts only once open, so each test opens it by keyboard
// (jsdom has no pointer capture; see CodeAgentSection.test.tsx).

const AUTO: ShellOption = { ref: 'auto', label: 'Automatic', family: 'auto', os: 'Windows' }
const POWERSHELL: ShellOption = { ref: 'powershell:pwsh', label: 'PowerShell 7', family: 'powershell', os: 'Windows', detail: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }
const GIT_BASH: ShellOption = { ref: 'git-bash', label: 'Git Bash', family: 'posix', os: 'Windows', detail: 'C:\\Program Files\\Git\\bin\\bash.exe' }
const MSYS: ShellOption = { ref: 'msys2:clang64', label: 'MSYS2 CLANG64', family: 'msys', os: 'Windows', detail: 'C:\\msys64\\usr\\bin\\bash.exe' }
const WSL: ShellOption = { ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows' }

const DETECTED = [AUTO, POWERSHELL, GIT_BASH, MSYS, WSL]

function renderPicker(overrides: Partial<Parameters<typeof ShellPicker>[0]> = {}) {
  const props = {
    value: 'auto',
    options: DETECTED,
    canUseCustom: true,
    loading: false,
    onChange: vi.fn(),
    onRefresh: vi.fn(),
    onCustom: vi.fn(),
    ...overrides,
  }
  render(<ShellPicker {...props} />)
  return props
}

async function openMenu() {
  const user = userEvent.setup()
  screen.getByRole('button', { name: 'Shell' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0))
  return user
}

function menuLabels(): string[] {
  return screen.getAllByRole('menuitem').map((el) => el.textContent ?? '')
}

describe('ShellPicker', () => {
  it('lists Automatic, then WSL, MSYS2, Git Bash and POSIX shells, then PowerShell', async () => {
    renderPicker()
    await openMenu()
    expect(menuLabels()).toEqual(['Automatic', 'WSL: Arch', 'MSYS2 CLANG64', 'Git Bash', 'PowerShell 7', 'Refresh', 'Custom path…'])
  })

  it('shows each shell\'s path as its tooltip, and none for WSL', async () => {
    renderPicker()
    await openMenu()
    expect(screen.getByRole('menuitem', { name: 'Git Bash' })).toHaveAttribute('title', GIT_BASH.detail)
    expect(screen.getByRole('menuitem', { name: 'WSL: Arch' })).not.toHaveAttribute('title')
  })

  it('offers no Custom path item when custom shells are not allowed', async () => {
    renderPicker({ canUseCustom: false })
    await openMenu()
    expect(menuLabels()).not.toContain('Custom path…')
  })

  it('reports the chosen shell\'s ref', async () => {
    const props = renderPicker()
    const user = await openMenu()
    await user.click(screen.getByRole('menuitem', { name: 'WSL: Arch' }))
    expect(props.onChange).toHaveBeenCalledWith('wsl:Arch')
  })

  it('asks for detection again from Refresh', async () => {
    const props = renderPicker()
    const user = await openMenu()
    await user.click(screen.getByRole('menuitem', { name: 'Refresh' }))
    expect(props.onRefresh).toHaveBeenCalledTimes(1)
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('opens the custom path flow from Custom path…', async () => {
    const props = renderPicker()
    const user = await openMenu()
    await user.click(screen.getByRole('menuitem', { name: 'Custom path…' }))
    expect(props.onCustom).toHaveBeenCalledTimes(1)
  })

  it('names the selected shell on the trigger', () => {
    renderPicker({ value: 'wsl:Arch' })
    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent('WSL: Arch')
  })

  it('shows and selects a validated custom path given for this launch', async () => {
    const custom: ShellOption = { ref: 'custom:C:\\tools\\bash.exe', label: 'bash (C:\\tools\\bash.exe)', family: 'posix', os: 'Windows', detail: 'C:\\tools\\bash.exe' }
    const props = renderPicker({ value: custom.ref, extraOption: custom })
    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent(custom.label)
    const user = await openMenu()
    await user.click(screen.getByRole('menuitem', { name: custom.label }))
    expect(props.onChange).toHaveBeenCalledWith(custom.ref)
  })

  it('names an unlisted Windows custom shell by its file name, not its raw ref', () => {
    renderPicker({ value: 'custom:C:\\x\\bash.exe', options: [] })
    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent(/^bash\.exe$/)
  })

  it('names an unlisted POSIX custom shell by its file name, not its raw ref', () => {
    renderPicker({ value: 'custom:/opt/tools/zsh', options: [] })
    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent(/^zsh$/)
  })

  it('stays usable with Automatic while shells are being detected', async () => {
    const props = renderPicker({ options: [], loading: true })
    expect(screen.getByRole('button', { name: 'Shell' })).toHaveTextContent('Automatic')
    const user = await openMenu()
    expect(screen.getByText('Detecting shells…')).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Automatic' }))
    expect(props.onChange).toHaveBeenCalledWith('auto')
  })
})
