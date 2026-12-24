// The pure rules against every approved vector file.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { call, FakeClock } from '../test-support/tests/computer-fakes'
import { loadComputer, vectors, vectorsMissing, type VectorCase } from '../test-support/tests/computer-load'

function each(file: string, fallbackId: string, check: (c: VectorCase) => Promise<void>): void {
  if (vectorsMissing) {
    test(`${fallbackId} vectors/${file}.json`, { skip: vectorsMissing }, () => {})
    return
  }
  for (const c of vectors(file)) test(`${c.note} - vectors/${file}/${c.id}`, () => check(c))
}

each('availability', 'CU-C-001.1', async ({ input, expect }) => {
  const { evaluateAvailability } = await loadComputer('availability')
  const got = evaluateAvailability({
    platform: input.platform,
    desktop: input.desktop,
    enabled: input.setting,
    installed: input.browsers,
    profileBrowser: input.profile_browser ?? null,
    primary: input.primary_model,
    linked: input.linked_model ?? null,
  })
  assert.deepEqual(
    { offered: got.offered, startAvailable: got.startAvailable, texts: got.texts },
    { offered: expect.offered, startAvailable: expect.start_available, texts: expect.texts },
  )
})

each('browser', 'CU-W-001.1', async ({ input, expect }) => {
  const { chooseBrowser } = await loadComputer('browser-choice')
  const got = chooseBrowser({ os: input.os, installed: input.installed, profileBrowser: input.profile_browser ?? null })
  assert.equal(got.browser ?? null, expect.browser)
  assert.equal(got.text ?? null, expect.text)
  if (expect.missing) assert.equal(got.missing, expect.missing)
})

each('elements', 'CU-C-008.3', async ({ input, expect }) => {
  const { parseReply } = await loadComputer('actions')
  const { action } = parseReply(call('click', { ref: input.written }))
  assert.equal(input.page.includes(action?.ref) ? action.ref : null, expect.acts_on)
})

each('limits', 'CU-C-012.1', async ({ input, expect }) => {
  const { RunBudget } = await loadComputer('limits')
  const budget = new RunBudget()
  let state = 'running'
  let reason: string | null = null
  let performed = 0
  const replies: { kind: string; result?: string; repeat?: number }[] = input.replies
  for (const reply of replies.flatMap((r) => Array.from({ length: r.repeat ?? 1 }, () => r))) {
    if (reply.kind === 'finish') { state = 'finished'; break }
    reason = reply.kind === 'unusable' ? budget.takeUnusable() : budget.takeAction()
    if (reason) { state = 'failed'; break }
    if (reply.kind === 'action' && !reply.result) performed++
  }
  assert.deepEqual({ state, reason, counted: budget.counted, performed }, expect)
})

each('timing', 'CU-C-012.4', async ({ input, expect }) => {
  const { RunTimer } = await loadComputer('timing')
  const clock = new FakeClock()
  const timer = new RunTimer(clock)
  let ended: string | null = null
  for (const segment of input.segments as { kind: string; ms: number }[]) {
    if (segment.kind === 'model') timer.startReply()
    if (segment.kind === 'waiting') timer.startWaiting()
    clock.advance(segment.ms)
    ended ??= timer.ended()
    if (segment.kind === 'model') timer.endReply()
    if (segment.kind === 'waiting') timer.endWaiting()
  }
  assert.equal(ended, expect.ended)
})

each('navigation', 'CU-C-022.2', async ({ input, expect }) => {
  const { decideNavigation } = await loadComputer('navigation-policy')
  const own = input.own
  const got = await decideNavigation({
    url: input.url,
    task: input.task,
    own: { appPort: own.app_port, enginePorts: own.engine_ports, publishedHosts: own.published_hosts, machineNames: own.machine_names },
  })
  assert.equal(got.decision, expect.decision)
})

each('risk', 'CU-C-016.1', async ({ input, expect }) => {
  const { assessRisk } = await loadComputer('risk')
  const form = input.submits_form
  const got = assessRisk({
    action: input.action,
    control: input.control && { kind: input.control.kind, name: input.control.name, accessibleName: input.control.accessible_name },
    field: input.field,
    submitsForm: form && { method: form.method, searchRole: form.search_role, singleSearchBox: form.single_search_box },
    dialog: input.dialog,
    modelMarks: input.model_marks,
    autoAllow: input.auto_allow,
    pageText: input.page_text,
    key: input.key,
    chooses: input.chooses && { kind: input.chooses.kind, name: input.chooses.name, accessibleName: input.chooses.accessible_name },
    unclassified: input.unclassified,
  })
  assert.deepEqual({ asks: got.asks, signals: [...got.signals].sort() }, { asks: expect.asks, signals: [...expect.signals].sort() })
})

each('redaction', 'CU-C-028.4', async ({ input, expect }) => {
  const { redactRun } = await loadComputer('redaction')
  const got = redactRun(input.fields, input.typed_into_sensitive_fields)
  for (const name of expect.must_remove_from) {
    for (const value of input.typed_into_sensitive_fields) {
      assert.ok(!got[name].includes(value), `${name} still holds the value`)
    }
  }
  for (const name of expect.unchanged) assert.equal(got[name], input.fields[name])
})
