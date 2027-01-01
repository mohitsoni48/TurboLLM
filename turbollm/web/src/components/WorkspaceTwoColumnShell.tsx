// The Workspace's two-column shell for a mode screen that shows the chat list beside it (the Media gallery, SF-6): the
// conversation sidebar, collapsible and drag-resizable on desktop, an off-canvas drawer below md, and the screen's
// content with the h-12 chrome bar that opens that drawer. Shell.tsx owns only the nav rail and `<main>`, so every
// Workspace mode screen renders its own sidebar (RoutinesPanel.tsx explains why); REFACTOR-PROPOSALS gallery RP-18
// proposes moving the Routines and Chat screens onto this shell too. Its chat list offers Import as Chat's does, and an
// import opens the imported chat when done (MGGL-W-005.3, owner decision MGGL-R26-SF-1).
import { PanelLeft } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConversationSidebar } from '../screens/chat/ConversationSidebar'
import { readSavedSidebarWidth, SIDEBAR_MIN_W, SidebarResizeHandle, sidebarMaxW } from '../screens/chat/SidebarResizeHandle'
import { useIsDesktop } from '../lib/useIsDesktop'
import { cn } from '../lib/utils'
import { useWorkspaceSidebarOpen } from '../lib/workspace-sidebar'
import { ChatImportFeedback } from '../media/gallery/transfer/ChatImportFeedback'
import { ChatImportInput } from '../media/gallery/transfer/ChatImportInput'
import { useImportOpeningChat } from '../media/gallery/transfer/use-import-opening-chat'
import { Button } from './ui/button'

export function WorkspaceTwoColumnShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const [sidebarOpen, setSidebarOpen] = useWorkspaceSidebarOpen()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(() => Math.min(Math.max(readSavedSidebarWidth(), SIDEBAR_MIN_W), sidebarMaxW()))
  const sidebarRef = useRef<HTMLDivElement>(null)
  const importInput = useRef<HTMLInputElement>(null)
  const chatImport = useImportOpeningChat()
  const closeDrawer = () => {
    if (!isDesktop) setDrawerOpen(false)
  }
  return (
    <div className="flex h-full overflow-hidden">
      {!isDesktop && drawerOpen && <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setDrawerOpen(false)} aria-hidden />}
      <div
        ref={sidebarRef}
        className={cn(
          'tllm-chat-sidebar',
          isDesktop
            ? sidebarOpen ? 'shrink-0' : 'w-10 shrink-0'
            : cn('fixed inset-y-0 left-0 z-40 w-[84vw] max-w-[300px] shadow-[var(--shadow-2)]', drawerOpen ? 'translate-x-0' : '-translate-x-full'),
        )}
        style={isDesktop && sidebarOpen ? { width: sidebarWidth } : undefined}
      >
        <ConversationSidebar
          activeId={null}
          onSelect={(id) => {
            closeDrawer()
            return navigate(`/workspace/chat/${id}`)
          }}
          onNew={() => {
            closeDrawer()
            return navigate('/workspace/chat')
          }}
          onImport={() => importInput.current?.click()}
          collapsed={isDesktop ? !sidebarOpen : false}
          onToggle={isDesktop ? () => setSidebarOpen((open) => !open) : () => setDrawerOpen(false)}
        />
      </div>
      {isDesktop && sidebarOpen && <SidebarResizeHandle sidebarRef={sidebarRef} onCommit={setSidebarWidth} />}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3 md:hidden">
          <Button size="icon" variant="ghost" data-testid="chat.sidebar.drawer.open" className="h-8 w-8 shrink-0" onClick={() => setDrawerOpen(true)} title="History" aria-label="Open sidebar">
            <PanelLeft size={16} />
          </Button>
        </div>
        <ChatImportInput ref={importInput} onFile={chatImport.pick} />
        <ChatImportFeedback chatImport={chatImport} />
        {children}
      </div>
    </div>
  )
}
