// The folder Files panel's state (GitHub #341): which folder, which file, how wide. A store so the chat header, the
// sidebar's folder menu and a tool card can all open it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PANEL_DEFAULT_W, PANEL_MIN_W, PANEL_WIDTH_KEY, readSavedPanelWidth, useFolderFilesPanel,
} from './useFolderFilesPanel'

const panel = () => useFolderFilesPanel.getState()

beforeEach(() => {
  useFolderFilesPanel.setState({ open: false, folderId: null, selectedFileId: null, width: PANEL_DEFAULT_W })
  vi.stubGlobal('innerWidth', 1000)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem(PANEL_WIDTH_KEY)
})

describe('useFolderFilesPanel actions', () => {
  it('openFolder opens on that folder with nothing selected', () => {
    panel().openFile('f0', 'x')
    panel().openFolder('f1')
    expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: null })
  })

  it('openFolder on the folder already shown keeps its selection', () => {
    panel().openFile('f1', 'x')
    panel().close()
    panel().openFolder('f1')
    expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: 'x' })
  })

  it('openFile opens on that folder with the file selected', () => {
    panel().openFile('f1', 'file-1')
    expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: 'file-1' })
  })

  it('select changes only the selected file', () => {
    panel().openFolder('f1')
    panel().select('file-2')
    expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: 'file-2' })
    panel().select(null)
    expect(panel().selectedFileId).toBeNull()
  })

  it('close hides the panel', () => {
    panel().openFolder('f1')
    panel().close()
    expect(panel().open).toBe(false)
  })

  it('toggle closes the open folder, and opens a closed or different one', () => {
    panel().toggle('f1')
    expect(panel()).toMatchObject({ open: true, folderId: 'f1' })
    panel().toggle('f2')
    expect(panel()).toMatchObject({ open: true, folderId: 'f2' })
    panel().toggle('f2')
    expect(panel().open).toBe(false)
  })
})

describe('panel width', () => {
  it('clamps to at least the minimum and at most 60% of the window, and persists', () => {
    panel().setWidth(100)
    expect(panel().width).toBe(PANEL_MIN_W)
    panel().setWidth(900)
    expect(panel().width).toBe(600)
    expect(localStorage.getItem(PANEL_WIDTH_KEY)).toBe('600')
    panel().setWidth(450)
    expect(panel().width).toBe(450)
  })

  it('reads the saved width, falling back to the default when none is saved', () => {
    expect(readSavedPanelWidth()).toBe(PANEL_DEFAULT_W)
    localStorage.setItem(PANEL_WIDTH_KEY, '512')
    expect(readSavedPanelWidth()).toBe(512)
  })

  it.each([
    ['wider than the window allows', '1100', 768],
    ['below the minimum', '100', PANEL_MIN_W],
  ])('clamps a saved width %s when the panel first loads', async (_case, saved, expected) => {
    vi.stubGlobal('innerWidth', 1280)
    localStorage.setItem(PANEL_WIDTH_KEY, saved)
    vi.resetModules()
    const freshlyLoaded = await import('./useFolderFilesPanel')
    expect(freshlyLoaded.useFolderFilesPanel.getState().width).toBe(expected)
  })

  it('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(readSavedPanelWidth()).toBe(420)
    panel().setWidth(500)
    expect(panel().width).toBe(500)
  })
})
