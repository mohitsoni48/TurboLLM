// The list toolbar beside the chat list in every Workspace mode (MGGL-W-005): collapse, the search field, new, and in
// Chat and Media new folder and import. The field keeps the width its placeholder needs; buttons that do not fit beside
// it move, last first, into one More actions menu whose items keep the buttons' labels (list-toolbar-layout.ts; owner
// decision MGGL-R26-SF-3). Code and Routines have only collapse and new, which always fit.
import { ChevronLeft, MoreHorizontal, Search, type LucideIcon } from 'lucide-react'
import { type ReactNode, type RefObject, useLayoutEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { Input } from '../../components/ui/input'
import { cn } from '../../lib/utils'
import { useMgglText } from '../../media/gallery/mggl-strings'
import { COLLAPSE_BUTTON, listToolbarLayout } from './list-toolbar-layout'

/** One of the toolbar's buttons after the search field. */
export interface ToolbarAction {
  /** The layout's name for it (`new_chat`, `new_folder`, `import`). */
  name: string
  testId?: string
  label: string
  icon: LucideIcon
  onSelect(): void
}

export interface SidebarListToolbarProps {
  /** The collapse button's action; no collapse button without it. */
  onCollapse?: () => void
  searchRef: RefObject<HTMLInputElement | null>
  search: string
  onSearch(search: string): void
  /** The buttons after the field, in order. */
  actions: ToolbarAction[]
}

/** The toolbar's buttons and the gap between its parts, in CSS pixels (h-7 w-7, gap-2). */
const BUTTON_PX = 28
const GAP_PX = 8

export function SidebarListToolbar({ onCollapse, searchRef, search, onSearch, actions }: SidebarListToolbarProps) {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const room = useToolbarRoom(toolbar, searchRef)
  // Where the toolbar is measured, it is drawn once its split is known, so it never shows a field cut short.
  const awaitingRoom = room === null && typeof ResizeObserver !== 'undefined'
  const buttons = [...(onCollapse ? [COLLAPSE_BUTTON] : []), ...actions.map((action) => action.name)]
  const moved = room === null ? [] : listToolbarLayout({ ...room, gap: GAP_PX, buttonWidth: BUTTON_PX, buttons }).more
  const shown = actions.filter((action) => !moved.includes(action.name))
  const inMenu = actions.filter((action) => moved.includes(action.name))
  return (
    <div ref={setToolbar} data-testid="chat.sidebar.toolbar" className={cn('flex items-center gap-2 px-3 pb-3 pt-2', awaitingRoom && 'invisible')}>
      {onCollapse && (
        <ToolbarButton testId="chat.sidebar.collapse" label="Collapse sidebar" onSelect={onCollapse}>
          <ChevronLeft size={15} />
        </ToolbarButton>
      )}
      <div className="relative min-w-0 flex-1">
        <Search size={12} className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-faint" />
        <Input ref={searchRef} data-testid="chat.sidebar.search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Search…" className="h-7 pl-5 pr-0.5 text-[12px]" />
      </div>
      {shown.map(({ name, testId, label, icon: Icon, onSelect }) => (
        <ToolbarButton key={name} testId={testId} label={label} onSelect={onSelect}>
          <Icon size={15} />
        </ToolbarButton>
      ))}
      {inMenu.length > 0 && <MoreActions actions={inMenu} />}
    </div>
  )
}

function ToolbarButton({ testId, label, onSelect, children }: { testId?: string; label: string; onSelect(): void; children: ReactNode }) {
  return (
    <Button size="icon" variant="ghost" data-testid={testId} onClick={onSelect} title={label} aria-label={label} className="h-7 w-7 shrink-0">
      {children}
    </Button>
  )
}

/** The buttons that do not fit, as menu items with the buttons' labels (MGGL-W-005.4, .5). */
function MoreActions({ actions }: { actions: ToolbarAction[] }) {
  const t = useMgglText()
  const label = t('mggl.sidebar.more')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" data-testid="mggl.sidebar.more" title={label} aria-label={label} className="h-7 w-7 shrink-0">
          <MoreHorizontal size={15} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-testid="mggl.sidebar.more.menu" align="end">
        {actions.map(({ name, testId, label: itemLabel, icon: Icon, onSelect }) => (
          <DropdownMenuItem key={name} data-testid={testId} className="text-[13px]" onSelect={onSelect}>
            <Icon size={14} aria-hidden />
            {itemLabel}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ToolbarRoom {
  innerWidth: number
  searchMinWidth: number
}

/** The toolbar's inner width, followed as the sidebar resizes, and the field's minimum width: its placeholder drawn
 *  whole plus its padding and border. Null until the toolbar is laid out with a width, so every button shows. */
function useToolbarRoom(toolbar: HTMLElement | null, searchRef: RefObject<HTMLInputElement | null>): ToolbarRoom | null {
  const [room, setRoom] = useState<ToolbarRoom | null>(null)
  useLayoutEffect(() => {
    if (!toolbar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const field = searchRef.current
      const innerWidth = contentWidth(toolbar)
      setRoom(field && innerWidth > 0 ? { innerWidth, searchMinWidth: fieldMinWidth(field) } : null)
    })
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [toolbar, searchRef])
  return room
}

function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element)
  return element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
}

function fieldMinWidth(field: HTMLInputElement): number {
  const style = getComputedStyle(field)
  const probe = document.createElement('span')
  probe.textContent = field.placeholder
  probe.style.font = style.font
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.whiteSpace = 'pre'
  document.body.appendChild(probe)
  const text = probe.getBoundingClientRect().width
  probe.remove()
  const sides = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
  return text + sides.reduce((sum, side) => sum + Number.parseFloat(side), 0)
}
