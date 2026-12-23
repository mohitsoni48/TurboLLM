// The memory and usage group: the auto-memory facts (Release 3) and the token usage dashboard.
import type { Hono } from 'hono'
import type { Deps } from '../../deps'
import { chatError, listPage } from './chat-route-support'

export function registerMemoryUsageRoutes(app: Hono, d: Deps): void {
  const { db } = d
  // Newest first, a page at a time (?limit, 200 by default and at most; ?cursor, the previous page's nextCursor, which
  // is null on the last page).
  app.get('/api/v1/memory', (c) => {
    const page = listPage(c, (p) => db.listMemoryFactsPage(p))
    return page instanceof Response ? page : c.json(page)
  })

  app.delete('/api/v1/memory/:id', (c) => {
    if (!db.deleteMemoryFact(c.req.param('id'))) return chatError(c, 404, 'not_found', 'Fact not found.')
    return c.json({ ok: true })
  })

  app.get('/api/v1/tokens/usage', (c) => {
    const q = c.req.query('range')
    const range = q === '30d' || q === '7d' ? q : 'all'
    return c.json(db.tokenUsageStats(range))
  })
}
