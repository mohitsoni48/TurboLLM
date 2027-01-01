// The chat API's one registration entry point (spec 07; route-modules RTMD-C-102): the startup reconcile, the gate on
// every route under a conversation, one registration per chat route group, and the import route last. The groups'
// routes live in chat/routes/, the send turn's steps in chat/send-turn/.
import type { Hono } from 'hono'
import type { Deps } from '../deps'
import { registerChatImportRoutes } from './chat-import-routes'
import { registerCompactionRoutes } from './routes/compaction-routes'
import { registerContinueRoutes } from './routes/continue-route'
import { conversationGate } from './routes/conversation-gate'
import { registerConversationRoutes } from './routes/conversation-routes'
import { registerExportRoutes } from './routes/export-routes'
import { registerFolderRoutes } from './routes/folder-routes'
import { registerMemoryUsageRoutes } from './routes/memory-usage-routes'
import { registerMessageActionRoutes } from './routes/message-action-routes'
import { registerRunControlRoutes } from './routes/run-control-routes'
import { registerSendRoutes } from './routes/send-route'
import { registerShareRoutes } from './routes/share-routes'
import { registerToolApprovalRoutes } from './routes/tool-approval-routes'

export function registerChatRoutes(app: Hono, d: Deps): void {
  // Startup reconcile (createApp, before the daemon listens), as Code's runs.reconcileOnStartup: a reply whose turn
  // died with the previous process (a restart, a crash, Android killing the app) was left an empty placeholder.
  const cutOff = d.db.abortUnfinishedReplies()
  if (cutOff > 0) console.log(`[chat] marked ${cutOff} ${cutOff === 1 ? 'reply' : 'replies'} cut off by the last daemon exit as stopped`)
  registerFolderRoutes(app, d)
  registerMemoryUsageRoutes(app, d)
  // Before any route under a conversation id, so a route added later is covered too (conversation-gate.ts).
  app.use('/api/v1/conversations/:id', conversationGate(d))
  app.use('/api/v1/conversations/:id/*', conversationGate(d))
  registerConversationRoutes(app, d)
  registerToolApprovalRoutes(app, d)
  registerSendRoutes(app, d)
  registerContinueRoutes(app, d)
  registerRunControlRoutes(app, d)
  registerMessageActionRoutes(app, d)
  registerCompactionRoutes(app, d)
  registerExportRoutes(app, d)
  registerShareRoutes(app, d)
  // F-024 / F-036 chat import, and media-generation/gallery's with-media archives (chat-import-routes.ts).
  registerChatImportRoutes(app, d)
}

// Names existing tests import from this entry point, kept where they look for them.
export { readCappedJson } from '../api/request-body'
export { engineErrorText, streamChunkError } from '../engines/engine-error'
export { autoTitleFromConversation, recentTitleTurns } from './auto-title'
export { runGeneration } from './chat-generation'
export { resilientSink } from './generation-core'
export { voiceClipsRefusal } from './send-turn/validate-send'
