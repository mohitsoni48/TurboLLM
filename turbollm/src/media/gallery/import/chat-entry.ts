// Reads the chat file of a with-media export (MGGL-C-106) as JSON, at most `cap` bytes unpacked whatever its
// directory declares; null when it is larger, unreadable or not JSON.
import { openEntry, type ZipEntry } from '../zip/zip-reader'

export async function readChatEntry(archive: string, entry: ZipEntry, cap: number): Promise<unknown> {
  const source = await openEntry(archive, entry)
  if (!source) return null
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of source) {
      size += (chunk as Buffer).length
      if (size > cap) {
        source.destroy()
        return null
      }
      chunks.push(chunk as Buffer)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || typeof (error as NodeJS.ErrnoException).code === 'string') return null
    throw error
  }
}
