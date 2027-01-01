// Which Workspace mode a path belongs to, the one answer the mode control and the conversation sidebar both read
// (refactor R3 of media-generation/gallery): Chat, Code, Routines, Media or the text classification playground.
import { TEXT_CLASSIFICATION_PATH } from './jev-mode'

export type WorkspaceMode = 'chat' | 'code' | 'routines' | 'media' | 'text-classification'

export const MEDIA_PATH = '/workspace/media'

export function workspaceModeOf(pathname: string): WorkspaceMode {
  if (pathname.startsWith(TEXT_CLASSIFICATION_PATH)) return 'text-classification'
  if (pathname.startsWith('/workspace/routines')) return 'routines'
  if (pathname === MEDIA_PATH || pathname.startsWith(`${MEDIA_PATH}/`)) return 'media'
  return pathname.startsWith('/workspace/code') ? 'code' : 'chat'
}
