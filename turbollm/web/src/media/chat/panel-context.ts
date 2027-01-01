// How a result's Use as input opens the chat's generation panel (MGCH-C-017): the chat screen owns the panel and gives
// its opener to the results below it.
import { createContext, useContext } from 'react'

/** The input image a panel starts with: a stored media item, or an image file the user gave. */
export type PanelInputImage = { kind: 'media'; mediaId: string } | { kind: 'file'; dataUrl: string }

export interface PanelSeed {
  prompt: string
  input: PanelInputImage | null
}

export type OpenPanel = (seed: PanelSeed) => void

const PanelOpenerContext = createContext<OpenPanel | null>(null)

export const PanelOpenerProvider = PanelOpenerContext.Provider

/** The chat's panel opener, or null where there is no panel (a read-only view). */
export function usePanelOpener(): OpenPanel | null {
  return useContext(PanelOpenerContext)
}

/** The panel's input image from the composer: its first attached image (MGCH-C-013.4). */
export function firstImageInput(attachments: readonly { file: File; dataUrl: string }[]): PanelInputImage | null {
  const image = attachments.find((attachment) => attachment.file.type.startsWith('image/'))
  return image ? { kind: 'file', dataUrl: image.dataUrl } : null
}
