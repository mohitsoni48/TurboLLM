// The folders group: flat folders for grouping conversations in the sidebar (v10). Grouping itself is done client
// side; these routes only manage folder records. Moving a conversation is the conversations group's.
import type { Context, Hono } from 'hono'
import type { Deps } from '../../deps'
import { nonStringField } from '../../util/string-fields'
import { conversationBodyError } from '../conversation-body'
import { chatError, readChatBody } from './chat-route-support'

export function registerFolderRoutes(app: Hono, d: Deps): void {
  const { db } = d
  app.get('/api/v1/folders', (c) => c.json({ folders: db.listFolders() }))

  app.post('/api/v1/folders', async (c) => {
    const name = await folderName(c)
    if (name instanceof Response) return name
    return c.json(db.createFolder(name), 201)
  })

  app.patch('/api/v1/folders/:id', async (c) => {
    const name = await folderName(c)
    if (name instanceof Response) return name
    if (!db.renameFolder(c.req.param('id'), name)) return chatError(c, 404, 'not_found', 'Folder not found.')
    return c.json(db.getFolder(c.req.param('id'))!)
  })

  // Deleting a folder unassigns its member conversations; it never deletes the conversations themselves. Its files'
  // bytes go after the commit, best effort: the janitor sweeps any blob this misses, so a failure here never fails the
  // delete.
  app.delete('/api/v1/folders/:id', (c) => {
    const { deleted, files } = db.deleteFolder(c.req.param('id'))
    if (!deleted) return chatError(c, 404, 'not_found', 'Folder not found.')
    d.folderFiles.removeBlobs(files).catch(() => undefined)
    return c.json({ ok: true })
  })
}

/** The body's folder name, trimmed, or the refusal. */
async function folderName(c: Context): Promise<string | Response> {
  const b = await readChatBody<{ name?: string }>(c)
  if (b instanceof Response) return b
  const notObject = conversationBodyError(b, [])
  if (notObject) return chatError(c, 400, 'invalid_input', notObject)
  if (nonStringField(b, ['name'])) return chatError(c, 400, 'invalid_input', 'name must be a string.')
  const name = (b.name ?? '').trim()
  return name || chatError(c, 400, 'invalid_input', 'Folder name required.')
}
