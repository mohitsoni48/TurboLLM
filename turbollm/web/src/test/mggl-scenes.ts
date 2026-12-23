// The seed scenes of the gallery checks (checks.md Harness: seed chats, gallery seeder, fork and branch seeding) on
// the gallery daemon. Created-time order equals seeding order: each item is one second after the one before.
import { endedJob, generationPart, replyWire } from './mgch-card-scene'
import { messageWire } from './mgch-chat-daemon'
import type { GalleryDaemon, GalleryItem, MediaKind } from './mggl-gallery-daemon'

export const T0 = Date.UTC(2026, 11, 1, 10, 0, 0)

/** Chat A "Fox studies" (created first) and chat B "Trip ideas", each with user and assistant messages. */
export function seedChatsAB(daemon: GalleryDaemon): void {
  daemon.addChat('A', 'Fox studies', T0, conversationMessages('A', 6))
  daemon.addChat('B', 'Trip ideas', T0 + 1000, conversationMessages('B', 6))
}

/** `count` alternating user and assistant messages `<chat>-m1 ...`. */
export function conversationMessages(chatId: string, count: number) {
  return Array.from({ length: count }, (_, index) =>
    messageWire(chatId, `${chatId}-m${index + 1}`, index + 1, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1} of ${chatId}`),
  )
}

/** Seeds items in order, the n-th one second after `start`, each on its own assistant message of its chat. */
export function seedInOrder(
  daemon: GalleryDaemon,
  specs: { id: string; type?: MediaKind; chat?: string; message?: string; api?: boolean; forwardedFrom?: string; fields?: Partial<GalleryItem> }[],
  start = T0 + 60_000,
): GalleryItem[] {
  return specs.map((spec, index) => {
    const createdAt = start + index * 1000
    // An item seeded without a type keeps galleryItem's default (an image), not `type: undefined` (SF-54).
    const typed = { id: spec.id, createdAt, ...(spec.type ? { type: spec.type } : {}) }
    if (spec.api) return daemon.seed({ ...typed, origin: { kind: 'api', credential: 'R' }, ...spec.fields })
    if (spec.forwardedFrom) {
      return daemon.seed({ ...typed, origin: { kind: 'forwarded', link: 'tok-f', link_name: `link:${spec.forwardedFrom}` }, ...spec.fields })
    }
    const chatId = spec.chat ?? 'A'
    const messageId = spec.message ?? `${chatId}-m${2 * index + 2}`
    return daemon.seed({ ...typed, refs: [{ chatId, messageId }], ...spec.fields })
  })
}

/** `count` bulk items in one chat, newest last: `m0001` is the oldest. Every third is a video. */
export function seedBulk(daemon: GalleryDaemon, count: number, chatId = 'A'): GalleryItem[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `m${String(index + 1).padStart(4, '0')}`
    return daemon.seed({ id, type: index % 3 === 2 ? 'video' : 'image', createdAt: T0 + 60_000 + index * 1000, refs: [{ chatId, messageId: `${chatId}-m2` }] })
  })
}

/** The media IDs newest first, as the gallery lists them. */
export function newestFirst(items: GalleryItem[]): string[] {
  return [...items].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1)).map((item) => item.id)
}

export interface MessagePlan {
  id: string
  role?: 'user' | 'assistant'
  /** The generated item this assistant message shows. */
  media?: { id: string; type?: MediaKind; prompt?: string }
  /** For a regenerated reply: its variant group and whether it is the version shown. */
  variantGroup?: string
  isActive?: boolean
}

/** Adds chat `chatId` whose messages follow `plan`, each item on its message as a done generation part (the chat's
 *  generation_parts) naming the job of the item's record, with the job ended so the chat shows the result. An item the
 *  store does not hold yet is seeded, referenced by its message; a later `seed` of the same ID replaces it. */
export function chatWithMedia(daemon: GalleryDaemon, chatId: string, title: string, updatedAt: number, plan: MessagePlan[]): void {
  const messages = plan.map((step, index) => {
    const seq = index + 1
    const role = step.role ?? (step.media ? 'assistant' : index % 2 === 0 ? 'user' : 'assistant')
    const extra = { variantGroup: step.variantGroup ?? null, isActive: step.isActive ?? true }
    if (!step.media) return messageWire(chatId, step.id, seq, role, `message ${seq} of ${chatId}`, extra)
    const item =
      daemon.items.get(step.media.id) ??
      daemon.seed({ id: step.media.id, type: step.media.type ?? 'image', prompt: step.media.prompt ?? `prompt of ${step.media.id}`, refs: [{ chatId, messageId: step.id }] })
    const jobId = item.jobId
    daemon.jobs.set(jobId, endedJob(jobId, 'done', { mediaIds: [step.media.id] }))
    const part = generationPart({
      partId: `part-${step.id}`,
      jobId,
      lastState: 'done',
      requested: { mode: step.media.type === 'video' ? 'text_to_video' : 'text_to_image', prompt: step.media.prompt ?? `prompt of ${step.media.id}` },
      mediaItems: [{ id: step.media.id, type: step.media.type ?? 'image', width: 1024, height: 768 }],
    })
    return replyWire(chatId, step.id, seq, [{ part }], extra)
  })
  daemon.addChat(chatId, title, updatedAt, messages)
}
