// The buttons after the search field in the sidebar's list toolbar, per Workspace mode. New folder and Import are
// chat-only actions, left out in Code and Routines rather than dangling above a list they do not act on; New (chat,
// session or routine) is wired per mode by whichever screen renders the sidebar.
import { Download, FolderPlus } from 'lucide-react'
import { track } from '../../lib/api'
import type { ToolbarAction } from './SidebarListToolbar'

export const IMPORT_LABEL = 'Import chat (.turbollm-chat.json or OpenAI JSON)'

export interface SidebarToolbarIntents {
  /** The mode's New button, already tracked. */
  newItem: ToolbarAction
  /** Opens the inline new-folder field. */
  startNewFolder(): void
  /** Opens the chat import; no Import button without it. */
  importChat?: () => void
}

export function sidebarToolbarActions(mode: 'chat' | 'code' | 'routines', intents: SidebarToolbarIntents): ToolbarAction[] {
  if (mode !== 'chat') return [intents.newItem]
  return [intents.newItem, newFolderAction(intents.startNewFolder), ...importActions(intents.importChat)]
}

function newFolderAction(startNewFolder: () => void): ToolbarAction {
  const onSelect = () => { track('chat', 'new_folder'); startNewFolder() }
  return { name: 'new_folder', testId: 'chat.sidebar.new_folder', label: 'New folder', icon: FolderPlus, onSelect }
}

function importActions(importChat: (() => void) | undefined): ToolbarAction[] {
  if (!importChat) return []
  const onSelect = () => { track('chat', 'import_chat'); importChat() }
  return [{ name: 'import', testId: 'chat.import.action', label: IMPORT_LABEL, icon: Download, onSelect }]
}
