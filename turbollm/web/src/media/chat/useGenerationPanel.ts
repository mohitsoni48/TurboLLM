// The chat screen's generation panel: closed, or open with what it started from (the composer's text and image, or a
// result's Use as input, MGCH-C-012, MGCH-C-017). Each opening is a fresh panel.
import { useCallback, useState } from 'react'
import type { PanelSeed } from './panel-context'

export function useGenerationPanel(): { seed: PanelSeed | null; opening: number; open: (seed: PanelSeed) => void; close: () => void } {
  const [state, setState] = useState<{ seed: PanelSeed | null; opening: number }>({ seed: null, opening: 0 })
  const open = useCallback((seed: PanelSeed) => setState((current) => ({ seed, opening: current.opening + 1 })), [])
  const close = useCallback(() => setState((current) => ({ ...current, seed: null })), [])
  return { seed: state.seed, opening: state.opening, open, close }
}
