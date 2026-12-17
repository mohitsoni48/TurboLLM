import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { clampPanelWidth } from './useFolderFilesPanel'

/** Drag handle on the Files panel's left edge: dragging left widens it. Resizes live by direct style mutation (the
 *  SidebarResizeHandle pattern: no React render per pointer-move pixel), then commits the final width on release. */
export function PanelResizeHandle({
  panelRef,
  onCommit,
}: {
  panelRef: RefObject<HTMLElement | null>
  onCommit: (width: number) => void
}) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const startW = panelRef.current?.getBoundingClientRect().width ?? 0
    document.documentElement.classList.add('tllm-resizing')
    const onMove = (ev: PointerEvent) => {
      const width = clampPanelWidth(startW + (startX - ev.clientX))
      if (panelRef.current) panelRef.current.style.width = `${width}px`
    }
    const onUp = () => {
      document.documentElement.classList.remove('tllm-resizing')
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const width = panelRef.current?.getBoundingClientRect().width
      if (width) onCommit(width)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  return (
    <div
      className="tllm-split-resizer"
      onPointerDown={onPointerDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize files panel"
    />
  )
}
