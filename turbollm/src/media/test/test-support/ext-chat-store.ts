// A chat-store adapter module (spec 27 §4.5) for the External Chat API's non-local tenants in the GPU hold flows: the
// daemon imports it by path at boot, as it imports an integrator's adapter, and it keeps their chats in its own SQLite
// database under `options.dir`.
import { ConversationStore } from '../../../chat/db'
import type { ChatStore } from '../../../chat/store/chat-store'

export default function createChatStore(options: { dir?: unknown }): ChatStore {
  if (typeof options.dir !== 'string') throw new Error('the test chat store needs options.dir')
  return new ConversationStore(options.dir).chatStore
}
