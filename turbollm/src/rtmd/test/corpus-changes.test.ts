// The whole corpus at once: contract:rtmd-malformed-sweep (RTMD-C-011.5), inspect:rtmd-corpus-changes-listed
// (RTMD-C-011.8) and flow:rtmd-corpus-on-base (RTMD-C-002.8). The four corpora are replayed once; each criterion is a
// subtest over the results.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { CHAT_CASES } from './test-support/chat-cases'
import { CODE_CASES } from './test-support/code-cases'
import { corpusBase, judgeReplay, readCorpus } from './test-support/corpus'
import { type ReplayResult, recording, replayResults } from './test-support/corpus-runner'
import { EXT_CASES } from './test-support/ext-cases'
import { malformedAnswer } from './test-support/judges'
import { OUTSIDE_CASES } from './test-support/outside-cases'
import { REPO_ROOT } from './test-support/rtmd-spec'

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

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
}

/** Whether this checkout's production code is the base commit's: only test files differ from it. */
function productionIsBase(base: string): boolean {
  const changed = git('diff', '--name-only', base, '--', 'turbollm/src').split('\n').filter(Boolean)
  return changed.every((file) => /\.test\.ts$|\/test\/|\/test-support\//.test(file))
}

test('route-modules corpus: the whole corpus replayed once', { skip: recording() }, async (t) => {
  const results: ReplayResult[] = []
  const base = corpusBase().baseCommit
  const asBase = productionIsBase(base)
  for (const { name, cases } of CORPORA) results.push(...(await replayResults(t, name, cases, false)))
  const judgedAsBase = (result: ReplayResult) => (result.recorded ? judgeReplay(result.recorded, result.replayed, result.environment, true) : null)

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

  await t.test('RTMD-C-002.8 flow:rtmd-corpus-on-base: the corpus names a commit of the refactor base branch with the chat-engine-fixes and error-surfacing merges, and replays green there', () => {
    assert.match(base, /^[0-9a-f]{40}$/)
    for (const { name } of CORPORA) assert.equal(readCorpus(name).corpus, name)
    execFileSync('git', ['merge-base', '--is-ancestor', base, corpusBase().branch], { cwd: REPO_ROOT })
    const merges = git('log', '--merges', '--format=%s', base)
    assert.match(merges, /chat-engine-fixes/, 'the base commit has no chat-engine-fixes merge among its ancestors')
    assert.match(merges, /error-surfacing/, 'the base commit has no error-surfacing merge among its ancestors')
    // On the base commit's code every case must be `equal` with changedBy ignored; on a candidate, every case passes the
    // judge (equal, or a listed RTMD-C-011 change) at every move of the refactor.
    const failing = results.flatMap((result) => {
      const verdict = asBase ? judgedAsBase(result) : result.verdict
      return verdict?.verdict === 'pass' ? [] : [`${result.definition.id}: ${verdict?.reason ?? 'not recorded'}`]
    })
    assert.deepEqual(failing, [], asBase ? 'judged as the base commit (changedBy ignored)' : 'judged as a move of the refactor')
  })
})
