// The whole corpus at once: contract:rtmd-malformed-sweep (RTMD-C-011.5) and inspect:rtmd-corpus-changes-listed
// (RTMD-C-011.8). The four corpora are replayed once; each criterion is a subtest over the results.
// flow:rtmd-corpus-on-base (RTMD-C-002.8) is gone: its base commit is not in the published history.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHAT_CASES } from './test-support/chat-cases'
import { CODE_CASES } from './test-support/code-cases'
import { type ReplayResult, recording, replayResults } from './test-support/corpus-runner'
import { EXT_CASES } from './test-support/ext-cases'
import { malformedAnswer } from './test-support/judges'
import { OUTSIDE_CASES } from './test-support/outside-cases'

const CORPORA = [
  { name: 'chat', cases: CHAT_CASES },
  { name: 'code', cases: CODE_CASES },
  { name: 'ext', cases: EXT_CASES },
  { name: 'outside', cases: OUTSIDE_CASES },
] as const

/** The routes in scope that read a JSON body (the request-parsing layer's callers, seam plan 2.1). */
export const BODY_READING_ROUTES = [
  'POST /api/v1/folders',
  'PATCH /api/v1/folders/:id',
  'POST /api/v1/conversations',
  'PATCH /api/v1/conversations/:id',
  'PATCH /api/v1/conversations/:id/folder',
  'POST /api/v1/conversations/:id/tool-calls/:toolCallId/approve',
  'POST /api/v1/conversations/:id/messages',
  'POST /api/v1/conversations/:id/continue',
  'POST /api/v1/chat/stop',
  'POST /api/v1/conversations/:id/messages/:msgId/heard',
  'PUT /api/v1/conversations/:id/messages/:msgId',
  'POST /api/v1/conversations/:id/compact',
  'POST /api/v1/conversations/:id/fork',
  'POST /api/v1/code/sessions',
  'POST /api/v1/code/shells/validate',
  'PATCH /api/v1/code/sessions/:id/mode',
  'PATCH /api/v1/code/sessions/:id/thinking-budget',
  'PATCH /api/v1/code/sessions/:id/reasoning-effort',
  'PATCH /api/v1/code/sessions/:id/title',
  'POST /api/v1/code/sessions/:id/archive',
  'POST /api/v1/code/sessions/:id/compact',
  'POST /api/v1/code/sessions/:id/fork',
  'POST /api/v1/code/sessions/:id/revert',
  'POST /api/v1/code/sessions/:id/git/commit',
  'POST /api/v1/code/sessions/:id/exec',
  'POST /api/v1/code/sessions/:id/messages',
  'POST /api/ext/v1/chats',
  'PATCH /api/ext/v1/chats/:id',
  'POST /api/ext/v1/chats/:id/messages',
  'POST /api/ext/v1/chats/:id/messages/generate',
  'PATCH /api/ext/v1/messages/:id',
]

test('route-modules corpus: the whole corpus replayed once', { skip: recording() }, async (t) => {
  const results: ReplayResult[] = []
  for (const { name, cases } of CORPORA) results.push(...(await replayResults(t, name, cases, false)))
  await t.test('RTMD-C-011.5 contract:rtmd-malformed-sweep: every route in scope that reads a JSON body has a malformed-body case listing RTMD-C-011, and each gets the malformed answer of its group', () => {
    const malformed = results.filter((result) => result.definition.malformed)
    const uncovered = BODY_READING_ROUTES.filter((route) => !malformed.some((result) => result.definition.route === route))
    assert.deepEqual(uncovered, [], 'routes that read a JSON body with no malformed-body case')
    const unlisted = malformed.filter((result) => !(result.definition.changedBy ?? []).includes('RTMD-C-011')).map((result) => result.definition.id)
    assert.deepEqual(unlisted, [], 'malformed-body cases that do not list RTMD-C-011')
    const wrong = malformed.flatMap((result) => {
      const judged = malformedAnswer({ group: result.definition.malformed as 'chat', answer: { status: result.replayed.status, body: result.replayed.body } })
      return judged.verdict === 'pass' ? [] : [`${result.definition.id}: ${judged.violations.join(', ')} (answered ${result.replayed.status} ${JSON.stringify(result.replayed.body)})`]
    })
    assert.deepEqual(wrong, [])
  })

  await t.test('RTMD-C-011.8 inspect:rtmd-corpus-changes-listed: no case is an unlisted change, a change by another requirement or a listed change not seen, and only malformed-body cases change', () => {
    const bad = results.flatMap((result) => {
      if (!result.verdict) return [`${result.definition.id}: not recorded`]
      if (['unlisted_change', 'change_by_other', 'listed_change_not_seen'].includes(result.verdict.reason)) return [`${result.definition.id}: ${result.verdict.reason}`]
      if (result.verdict.reason === 'listed_change' && !result.definition.malformed) return [`${result.definition.id}: listed_change on a case that is not a malformed-body case`]
      return []
    })
    assert.deepEqual(bad, [])
  })
})
