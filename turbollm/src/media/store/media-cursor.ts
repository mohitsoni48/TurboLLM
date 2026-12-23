// The media listing's page cursor (MGEN-C-058): the created time and ID of the last item of a page, opaque to callers.
import type { MediaItem } from './media-repository'

export function encodeCursor(item: MediaItem): string {
  return Buffer.from(JSON.stringify([item.createdAt, item.id])).toString('base64url')
}

/** The position a cursor names, or undefined for one that is not a cursor (the listing then starts at the top). */
export function decodeCursor(cursor: string): { createdAt: number; id: string } | undefined {
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [number, string]
    return typeof createdAt === 'number' && typeof id === 'string' ? { createdAt, id } : undefined
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}
