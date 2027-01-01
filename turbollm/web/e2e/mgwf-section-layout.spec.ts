import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, type Route, test } from '@playwright/test'

// golden:mgwf-section-layout (MGWF-C-074.8, MGWF-C-074.9, MGWF-C-074.10; MGWF-C-112) in a real browser: jsdom lays
// nothing out. The real app runs on the Vite dev server with every daemon request answered here by `page.route`
// (nothing reaches a daemon on :6996 or any other host). The capabilities read answers the state of
// `fixtures/cards-<state>.json`, which stands in for the section state hook (owner decision MGWF-R18-SF-6: page.route
// may stand in for the hook in the layout goldens only), and `whoami` lists config:write, an owner session, so every
// write control shows. Each capture reads `goldens/<capture>.layout.json` (tools/reference/mgwf_golden.py) and checks
// the content of every card and every geometry relation it lists, each within the golden's tolerance, with the layout
// probe (`getBoundingClientRect`, `getComputedStyle`, `scrollWidth`). The references are measured in the same capture:
// the gap between two section cards of `settings.content` in Settings > General, and the Settings secondary button
// `settings.advanced.restart` in Settings > System. Boxes are page-relative and the probe never scrolls, so the two
// boxes of a relation come from one scroll position; the order check keeps the subject itself (IMPL-SF-3, IMPL-SF-4).

const VALIDATION = join(import.meta.dirname, '..', '..', '..', 'specs', 'media-generation', 'workflows', 'validation')
const COMMON = join(VALIDATION, '..', 'common.md')
const STATES = ['all-ready', 'mixed'] as const
const WIDTHS = [1440, 820, 390] as const
const THEMES = ['light', 'dark'] as const
const HEIGHT = 900
const MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video'] as const
const OWNER_CAPABILITIES = ['models:use', 'models:wake', 'models:load', 'models:unload', 'downloads:read', 'downloads:write', 'config:read', 'config:write', 'media:generate']
const GAP_REFERENCE = 'settings.content'
const BUTTON_REFERENCE = 'settings.advanced.restart'
const BODY_PARTS = ['mgwf.row.waiting_version', 'mgwf.row.missing_nodes', 'mgwf.row.missing_models']
const TEXT_STYLE = ['fontSize', 'fontWeight', 'color', 'textTransform', 'letterSpacing']
const BUTTON_STYLE = ['fontFamily', 'fontSize', 'fontWeight', 'color', 'backgroundColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopLeftRadius']

type Mode = (typeof MODES)[number]

interface FixtureReadiness {
  state: string
  missing_models: { name: string; folder_kind: string }[]
  missing_nodes: string[]
  reason: string | null
}
interface FixtureWorkflow {
  id: string
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: FixtureReadiness
  waiting: { version: number; readiness: FixtureReadiness } | null
}
interface CardsFixture {
  may_write: boolean
  modes: Record<Mode, { active: string; workflows: FixtureWorkflow[] }>
}
interface GoldenCard {
  id: string
  header: { id: string; title: string; badge: { id: string; state: string; text: string }; recheck: { id: string; text: string } | null }
  accessible_name_includes: string[]
  body: { id: string; texts: string[] }[]
  items: { id: string; name: string; version: string; badges: string[]; readiness: { id: string; state: string } | null }[]
  text_occurrences: Record<string, number>
  labelled_versions_only: boolean
}
type Relation =
  | { rule: 'gap_equals'; upper: string; lower: string; reference: string }
  | { rule: 'inside'; subject: string; container: string }
  | { rule: 'above'; subject: string; reference: string }
  | { rule: 'follows'; subject: string; reference: string; container: string }
  | { rule: 'same_text_style'; subject: string; reference: string }
  | { rule: 'same_button_style'; subject: string; reference: string }
  | { rule: 'at_end_of'; subject: string; container: string }
  | { rule: 'centred_on'; subject: string; reference: string }
  | { rule: 'fully_visible'; subjects: string[] }
  | { rule: 'no_horizontal_scroll' }
interface Golden {
  capture: string
  fixture: string
  viewport: { width: number; height: number; device_pixel_ratio: number }
  tolerance_px: number
  section_header: { heading: { id: string; text: string }; action: { id: string; text: string } }
  cards: GoldenCard[]
  relations: Relation[]
}
interface Box {
  top: number
  bottom: number
  left: number
  right: number
}
interface Probe {
  box: Box
  contentRight: number
  overflowsBox: boolean
  style: Record<string, string>
  card: Box | null
}
interface ShownCard {
  title: string
  headerBadges: string[]
  headerRecheck: string[]
  badgesInCard: number
  accessibleName: string
  body: { id: string; text: string }[]
  items: { name: string; version: string; badges: string[]; readiness: string | null }[]
  visibleText: string
}
interface References {
  gap: number | null
  button: Probe | null
}

const STRINGS = readStrings()

for (const state of STATES) {
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      const capture = `${state}-${width}-${theme}`
      test.describe(capture, () => {
        test.use({ viewport: { width, height: HEIGHT }, deviceScaleFactor: 1, colorScheme: theme, reducedMotion: 'reduce' })

        test(`MGWF-C-074.8 MGWF-C-074.9 MGWF-C-074.10 golden:mgwf-section-layout ${capture}: card content, heading and Import button styled as the Settings siblings, Settings gaps, nothing clipped at 390`, async ({ page }) => {
          const golden = JSON.parse(readFileSync(join(VALIDATION, 'goldens', `${capture}.layout.json`), 'utf8')) as Golden
          const fixture = JSON.parse(readFileSync(join(VALIDATION, golden.fixture), 'utf8')) as CardsFixture
          expect(golden.viewport, 'the golden is for this window').toEqual({ width, height: HEIGHT, device_pixel_ratio: 1 })
          await answerDaemon(page, fixture)
          await page.addInitScript((wanted) => localStorage.setItem('tllm.theme', wanted), theme)
          const references = await measureReferences(page)
          await openWorkflows(page)
          const problems = [...(await cardContentProblems(page, golden, fixture)), ...(await relationProblems(page, golden, references))]
          expect(problems, `${capture}: every content check and relation holds`).toEqual([])
        })
      })
    }
  }
}

async function measureReferences(page: Page): Promise<References> {
  await page.goto('/settings')
  await page.waitForLoadState('networkidle')
  const gap = await page.evaluate((id) => {
    const content = document.querySelector(`[data-testid="${id}"]`)
    if (!content) return null
    const cards = [...content.children].filter((child) => child.getBoundingClientRect().height > 0)
    return cards.length < 2 ? null : cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom
  }, GAP_REFERENCE)
  await page.goto('/settings?section=system')
  await page.waitForLoadState('networkidle')
  return { gap, button: await probe(page, BUTTON_REFERENCE) }
}

async function openWorkflows(page: Page): Promise<void> {
  await page.goto('/settings?section=media_generation')
  await expect(page.getByTestId('mgwf.section')).toBeVisible({ timeout: 15_000 })
  for (const mode of MODES) await expect(page.getByTestId(`mgwf.row.${mode}`)).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => document.fonts.ready)
}

async function cardContentProblems(page: Page, golden: Golden, fixture: CardsFixture): Promise<string[]> {
  const problems: string[] = []
  const say = (what: string, expected: unknown, measured: unknown) => problems.push(`${golden.capture} ${what}: expected ${JSON.stringify(expected)}, measured ${JSON.stringify(measured)}`)
  for (const part of [golden.section_header.heading, golden.section_header.action]) {
    const shown = await page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, part.id)
    if (shown !== part.text) say(part.id, part.text, shown)
  }
  for (const card of golden.cards) {
    const mode = card.id.replace('mgwf.row.', '') as Mode
    const shown = await readCard(page, card.id)
    if (!shown) {
      say(card.id, 'a card', null)
      continue
    }
    const header = { title: card.header.title, badges: [card.header.badge.text], recheck: card.header.recheck ? [card.header.recheck.text] : [] }
    const shownHeader = { title: shown.title, badges: shown.headerBadges, recheck: shown.headerRecheck }
    if (JSON.stringify(shownHeader) !== JSON.stringify(header)) say(`${card.id} mgwf.row.header (title, one badge, Check again)`, header, shownHeader)
    if (shown.badgesInCard !== 1) say(`${card.id} mgwf.row.readiness elements in the card`, 1, shown.badgesInCard)
    for (const part of card.accessible_name_includes) if (!shown.accessibleName.includes(part)) say(`${card.id} accessible name includes "${part}"`, part, shown.accessibleName)
    const body = card.body.map((part) => ({ id: part.id, texts: part.texts }))
    const shownBody = shown.body.map((part) => ({ id: part.id, texts: (card.body.find((p) => p.id === part.id)?.texts ?? []).filter((text) => part.text.includes(text)) }))
    if (JSON.stringify(shownBody) !== JSON.stringify(body)) say(`${card.id} body parts`, body, shown.body)
    const items = card.items.map((item) => ({ name: item.name, version: item.version, badges: item.badges, readiness: item.readiness ? itemReadinessText(fixture, mode, item.name) : null }))
    if (JSON.stringify(shown.items) !== JSON.stringify(items)) say(`${card.id} items`, items, shown.items)
    for (const [text, count] of Object.entries(card.text_occurrences)) {
      const seen = shown.visibleText.split(text).length - 1
      if (seen !== count) say(`${card.id} occurrences of "${text}"`, count, seen)
    }
    if (card.labelled_versions_only) {
      const versions = new Set(fixture.modes[mode].workflows.flatMap((w) => [w.version, ...(w.waiting ? [w.waiting.version] : [])]))
      const readinessTexts = [card.header.badge.text, ...items.flatMap((item) => (item.readiness ? [item.readiness] : []))]
      const bare = bareNumbers(shown.visibleText, readinessTexts).filter((n) => versions.has(n))
      if (bare.length > 0) say(`${card.id} unlabelled version numbers`, [], bare)
    }
  }
  return problems
}

function readCard(page: Page, id: string): Promise<ShownCard | null> {
  return page.evaluate(
    ({ id, bodyParts }) => {
      const fold = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()
      const root = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
      if (!root) return null
      const header = root.querySelector('[data-testid="mgwf.row.header"]')
      const all = (scope: Element | null, testId: string) => (scope ? [...scope.querySelectorAll(`[data-testid="${testId}"]`)] : [])
      const labelledBy = root.getAttribute('aria-labelledby')
      const accessibleName = fold(
        root.getAttribute('aria-label') ??
          (labelledBy
            ? labelledBy
                .split(/\s+/)
                .map((ref) => document.getElementById(ref)?.textContent ?? '')
                .join(' ')
            : root.querySelector('legend')?.textContent),
      )
      return {
        title: fold(header?.querySelector('[data-testid="mgwf.row.title"]')?.textContent),
        headerBadges: all(header, 'mgwf.row.readiness').map((badge) => fold(badge.textContent)),
        headerRecheck: all(header, 'mgwf.row.recheck').map((button) => fold(button.textContent)),
        badgesInCard: all(root, 'mgwf.row.readiness').length,
        accessibleName,
        body: [...root.querySelectorAll(bodyParts.map((part) => `[data-testid="${part}"]`).join(','))].map((part) => ({ id: part.getAttribute('data-testid') ?? '', text: fold(part.textContent) })),
        items: all(root, 'mgwf.workflow.item').map((item) => {
          const readiness = item.querySelector('[data-testid="mgwf.workflow.readiness"]')
          return {
            name: fold(item.querySelector('[data-testid="mgwf.workflow.name"]')?.textContent),
            version: fold(item.querySelector('[data-testid="mgwf.workflow.version"]')?.textContent),
            badges: [...item.querySelectorAll('[data-testid="mgwf.workflow.default_badge"],[data-testid="mgwf.workflow.active_badge"]')].map((badge) => fold(badge.textContent)),
            readiness: readiness ? fold(readiness.textContent) : null,
          }
        }),
        visibleText: fold(root.innerText),
      }
    },
    { id, bodyParts: BODY_PARTS },
  )
}

async function relationProblems(page: Page, golden: Golden, references: References): Promise<string[]> {
  const problems: string[] = []
  const tolerance = golden.tolerance_px
  const say = (relation: Relation, expected: unknown, measured: unknown) => problems.push(`${golden.capture} ${relation.rule} ${JSON.stringify(relation)}: expected ${JSON.stringify(expected)}, measured ${JSON.stringify(measured)}`)
  const missing = (relation: Relation) => say(relation, 'every element present', 'missing')
  for (const relation of golden.relations) {
    switch (relation.rule) {
      case 'gap_equals': {
        const [upper, lower] = [await probe(page, relation.upper), await probe(page, relation.lower)]
        if (!upper || !lower || references.gap === null) missing(relation)
        else if (Math.abs(lower.box.top - upper.box.bottom - references.gap) > tolerance) say(relation, references.gap, lower.box.top - upper.box.bottom)
        break
      }
      case 'inside': {
        const [subject, container] = [await probe(page, `${relation.container}/${relation.subject}`), await probe(page, relation.container)]
        if (!subject || !container) missing(relation)
        else if (!inside(subject.box, container.box, tolerance)) say(relation, container.box, subject.box)
        break
      }
      case 'above': {
        const [subject, reference] = [await probe(page, relation.subject), await probe(page, relation.reference)]
        if (!subject || !reference) missing(relation)
        else if (subject.box.bottom > reference.box.top + tolerance) say(relation, `bottom <= ${reference.box.top}`, subject.box.bottom)
        break
      }
      case 'follows': {
        const order = await followsOrder(page, relation)
        if (order !== 'follows') say(relation, 'the subject right after the reference', order)
        break
      }
      case 'same_text_style':
      case 'same_button_style': {
        const subject = await probe(page, relation.subject)
        const reference = relation.rule === 'same_button_style' ? references.button : await probe(page, relation.reference)
        if (!subject || !reference) {
          missing(relation)
          break
        }
        const keys = relation.rule === 'same_text_style' ? TEXT_STYLE : BUTTON_STYLE
        const differing = keys.filter((key) => subject.style[key] !== reference.style[key])
        if (differing.length > 0) say(relation, pick(reference.style, differing), pick(subject.style, differing))
        const heights = [reference.box.bottom - reference.box.top, subject.box.bottom - subject.box.top]
        if (relation.rule === 'same_button_style' && Math.abs(heights[0] - heights[1]) > tolerance) say(relation, { height: heights[0] }, { height: heights[1] })
        break
      }
      case 'at_end_of': {
        const [subject, container] = [await probe(page, relation.subject), await probe(page, relation.container)]
        if (!subject || !container) missing(relation)
        else if (Math.abs(subject.box.right - container.contentRight) > tolerance) say(relation, container.contentRight, subject.box.right)
        break
      }
      case 'centred_on': {
        const [subject, reference] = [await probe(page, relation.subject), await probe(page, relation.reference)]
        if (!subject || !reference) missing(relation)
        else if (Math.abs(centreY(subject.box) - centreY(reference.box)) > tolerance) say(relation, centreY(reference.box), centreY(subject.box))
        break
      }
      case 'fully_visible':
        problems.push(...(await fullyVisibleProblems(page, relation.subjects, tolerance)).map((problem) => `${golden.capture} fully_visible ${problem}`))
        break
      case 'no_horizontal_scroll': {
        const widths = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: window.innerWidth }))
        if (widths.document > widths.viewport) say(relation, widths.viewport, widths.document)
        break
      }
    }
  }
  return problems
}

async function fullyVisibleProblems(page: Page, subjects: string[], tolerance: number): Promise<string[]> {
  const problems: string[] = []
  const viewportWidth = await page.evaluate(() => window.innerWidth)
  const shown: { id: string; box: Box }[] = []
  for (const id of subjects) {
    const measured = await probe(page, id)
    if (!measured) {
      problems.push(`${id}: missing`)
      continue
    }
    shown.push({ id, box: measured.box })
    if (measured.box.left < -tolerance || measured.box.right > viewportWidth + tolerance) problems.push(`${id}: expected inside the viewport 0..${viewportWidth}, measured ${measured.box.left}..${measured.box.right}`)
    if (!measured.card) problems.push(`${id}: no card holds it`)
    else if (!inside(measured.box, measured.card, tolerance)) problems.push(`${id}: expected inside its card ${JSON.stringify(measured.card)}, measured ${JSON.stringify(measured.box)}`)
    if (measured.overflowsBox) problems.push(`${id}: its content is wider than its box`)
  }
  for (const [index, a] of shown.entries()) {
    for (const b of shown.slice(index + 1)) if (overlaps(a.box, b.box, tolerance)) problems.push(`${a.id} overlaps ${b.id}: ${JSON.stringify(a.box)} and ${JSON.stringify(b.box)}`)
  }
  return problems
}

/** The layout probe of the element at `path` (test IDs nested with `/`), or null when it is not on the page. */
function probe(page: Page, path: string): Promise<Probe | null> {
  return page.evaluate(
    ({ path, keys }) => {
      const selector = path
        .split('/')
        .map((id) => `[data-testid="${id}"]`)
        .join(' ')
      const element = document.querySelector(selector) as HTMLElement | null
      if (!element) return null
      // Page-relative boxes: every probe reads the same coordinates whatever has scrolled, so two boxes compared by a
      // relation come from one scroll position (owner decision IMPL-SF-4). The probe itself never scrolls.
      const scrolledBy = (target: Element) => {
        let offset = { top: 0, left: 0 }
        // The ancestors end at the root element, whose scroll is the window's.
        for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) offset = { top: offset.top + ancestor.scrollTop, left: offset.left + ancestor.scrollLeft }
        return offset
      }
      const boxOf = (target: Element) => {
        const rect = target.getBoundingClientRect()
        const offset = scrolledBy(target)
        return { top: rect.top + offset.top, bottom: rect.bottom + offset.top, left: rect.left + offset.left, right: rect.right + offset.left }
      }
      const style = getComputedStyle(element)
      const card = element.closest(
        '[data-testid="mgwf.row.text_to_image"],[data-testid="mgwf.row.text_to_video"],[data-testid="mgwf.row.image_to_image"],[data-testid="mgwf.row.image_to_video"],[data-testid="mgwf.section"]',
      )
      const box = boxOf(element)
      return {
        box,
        contentRight: box.right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth),
        overflowsBox: element.scrollWidth > element.clientWidth + 1,
        style: Object.fromEntries(keys.map((key) => [key, style.getPropertyValue(key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`))])),
        card: card ? boxOf(card) : null,
      }
    },
    { path, keys: [...new Set([...TEXT_STYLE, ...BUTTON_STYLE])] },
  )
}

function followsOrder(page: Page, relation: { subject: string; reference: string; container: string }): Promise<string> {
  return page.evaluate((r) => {
    const fold = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()
    const container = document.querySelector(
      r.container
        .split('/')
        .map((id) => `[data-testid="${id}"]`)
        .join(' '),
    )
    if (!container) return `no ${r.container}`
    const reference = container.querySelector(`[data-testid="${r.reference}"]`)
    const subject = container.querySelector(`[data-testid="${r.subject}"]`)
    if (!reference || !subject) return `no ${reference ? r.subject : r.reference} inside ${r.container}`
    const after = [...container.querySelectorAll('*')].filter(
      (element) => reference.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING && !reference.contains(element) && (element === subject || !element.contains(subject)),
    )
    const next = after.find((element) => element === subject || fold(element.textContent).length > 0)
    if (next === subject) return 'follows'
    return next ? `"${fold(next.textContent).slice(0, 60)}" comes between` : 'the subject comes before the reference'
  }, relation)
}

function itemReadinessText(fixture: CardsFixture, mode: Mode, name: string): string {
  const workflow = fixture.modes[mode].workflows.find((w) => w.name === name)
  if (!workflow) throw new Error(`no workflow ${name} in ${mode}`)
  const values: Record<string, string | number> = { count: workflow.readiness.missing_models.length, nodes: workflow.readiness.missing_nodes.join(', '), reason: workflow.readiness.reason ?? '' }
  const template = STRINGS[`mgwf.readiness.${workflow.readiness.state}`]
  if (template === undefined) throw new Error(`common.md has no string mgwf.readiness.${workflow.readiness.state}`)
  return template.replace(/\{(\w+)\}/g, (_, placeholder: string) => String(values[placeholder]))
}

function readStrings(): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of readFileSync(COMMON, 'utf8').matchAll(/^\| `string:(mgwf\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The bare numbers of a card's visible text once every version label, readiness text and file name is removed (a
 *  count badge such as "2 model files missing" is not a version, owner decision MGWF-R18-SF-5). */
function bareNumbers(visible: string, readinessTexts: string[]): number[] {
  let rest = visible
  for (const text of readinessTexts) rest = rest.split(text).join(' ')
  rest = rest.replace(/version \d+/g, ' ').replace(/\S+\.safetensors/g, ' ')
  return [...rest.matchAll(/\b\d+\b/g)].map((match) => Number(match[0]))
}

function pick(source: Record<string, string>, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.map((key) => [key, source[key]]))
}

function inside(inner: Box, outer: Box, tolerance: number): boolean {
  return inner.left >= outer.left - tolerance && inner.right <= outer.right + tolerance && inner.top >= outer.top - tolerance && inner.bottom <= outer.bottom + tolerance
}

function overlaps(a: Box, b: Box, tolerance: number): boolean {
  if (inside(a, b, 0) || inside(b, a, 0)) return false
  return a.left < b.right - tolerance && b.left < a.right - tolerance && a.top < b.bottom - tolerance && b.top < a.bottom - tolerance
}

function centreY(box: Box): number {
  return (box.top + box.bottom) / 2
}

async function answerDaemon(page: Page, fixture: CardsFixture): Promise<void> {
  const handler = (route: Route) => {
    const answer = daemonAnswer(route.request().method(), new URL(route.request().url()).pathname, fixture)
    if (typeof answer.body === 'string') return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    return route.fulfill({ status: answer.status, json: answer.body })
  }
  await page.route('**/api/**', handler)
  await page.route('**/v1/**', handler)
  await page.route('**/healthz', handler)
}

function daemonAnswer(method: string, path: string, fixture: CardsFixture): { status: number; body: unknown; contentType?: string } {
  const generation = generationStatus()
  const capabilities = contractCapabilities(fixture)
  const queue = { phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, jobs: [] }
  if (path === '/api/v1/events') {
    const snapshot = { status: generation, availability: { state: 'ready', modes: generation.modes }, queue, jobs: [] }
    return {
      status: 200,
      contentType: 'text/event-stream',
      body: `event: mgen.snapshot\ndata: ${JSON.stringify(snapshot)}\n\nevent: mgwf.capabilities\ndata: ${JSON.stringify({ change: 'snapshot', capabilities })}\n\n`,
    }
  }
  if (path === '/api/v1/auth/whoami') return { status: 200, body: { capabilities: OWNER_CAPABILITIES } }
  if (path === '/api/v1/media-generation/workflows/capabilities' && method === 'GET') return { status: 200, body: capabilities }
  if (path === '/api/v1/status') {
    return {
      status: 200,
      body: { version: '1.0.0-test', engine: { id: 'llama', name: 'llama.cpp', state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: 8192 }, bench: { running: false }, downloads: { active: 0 }, telemetryLevel: 'off', uptimeSec: 1, mediaGeneration: generation },
    }
  }
  if (path === '/api/v1/settings') return { status: 200, body: settings() }
  if (path === '/api/v1/settings/network') return { status: 200, body: { lanBind: false, lanUrl: '', hasApiKey: true, requireApiKey: true, isHost: true } }
  if (path === '/api/v1/media-generation/status') return { status: 200, body: generation }
  if (path === '/api/v1/media-generation/availability') return { status: 200, body: { state: 'ready', modes: generation.modes } }
  if (path === '/api/v1/media-generation/queue') return { status: 200, body: queue }
  if (path === '/api/v1/media/summary') return { status: 200, body: generation.storage }
  if (path === '/api/v1/models') return { status: 200, body: { models: [{ key: 'qwen3-8b', name: 'Qwen3 8B', compatibleWithActiveEngine: true }], scanning: false, lastScanAt: '' } }
  if (path === '/api/v1/folders') return { status: 200, body: { folders: [] } }
  if (path === '/api/v1/skills') return { status: 200, body: [] }
  return { status: 404, body: { error: { code: 'not_found', category: 'not_found', message: 'not found', reason: 'not found' } } }
}

function settings() {
  return {
    idleTtlMinutes: 60,
    vramHeadroomMb: 1024,
    port: 6996,
    autoGenerateTitles: true,
    openBrowserOnStart: true,
    autoLoadOnStart: false,
    modelDefaults: { ctx: 8192, ngl: 99, imageMaxTokens: 0, maxTokens: 0 },
    telemetryLevel: 'off',
    lanBind: false,
    requireApiKey: true,
    comfyui: { enabled: true, url: 'http://127.0.0.1:8188', reverseGate: false, gatePath: '' },
    gateway: { autoSwap: true, keepN: 1 },
    hfTokenSet: false,
    ghTokenSet: false,
    experimental: {},
    mediaGeneration: { backend: 'comfyui', sharesGpu: null, linkId: null, blurNsfw: false },
  }
}

function generationStatus() {
  return {
    availability: 'ready',
    modes: [...MODES],
    backend: 'comfyui',
    phase: 'idle',
    hold_reason: null,
    queue_length: 0,
    queued: 0,
    running: null,
    model: null,
    storage: { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } },
    link: null,
    nsfw: { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } },
  }
}

/** The fixture's section state as the capabilities read carries it (`@contract/media-workflows`). */
function contractCapabilities(fixture: CardsFixture) {
  const modes = Object.fromEntries(
    MODES.map((mode) => [
      mode,
      {
        active: fixture.modes[mode].active,
        workflows: fixture.modes[mode].workflows.map((workflow) => contractWorkflow(workflow, mode)),
        models: { route: null, manualReason: null, manualFiles: [], download: null, removable: false },
      },
    ]),
  )
  return { host: null, modes }
}

function contractWorkflow(workflow: FixtureWorkflow, mode: Mode) {
  const video = mode.endsWith('_video')
  return {
    id: workflow.id,
    kind: workflow.kind,
    name: workflow.name,
    version: workflow.version,
    readiness: contractReadiness(workflow.readiness),
    fields: {
      prompt: { supported: true },
      negative_prompt: { supported: true },
      input_image: { supported: mode.startsWith('image_') },
      width: { supported: false },
      height: { supported: false },
      length: video ? { supported: true, min: 1, max: 5, default: 3 } : { supported: false },
      seed: { supported: true, min: 0, max: 4_294_967_295, default: null },
      steps: { supported: true, min: 1, max: 150, default: 25 },
    },
    presets: null,
    frames: video ? { fps: 16, rule: { multiple: 4, offset: 1 } } : null,
    native: null,
    waiting: workflow.waiting ? { version: workflow.waiting.version, readiness: contractReadiness(workflow.waiting.readiness) } : null,
  }
}

function contractReadiness(readiness: FixtureReadiness) {
  return { state: readiness.state, missingModels: readiness.missing_models.map((file) => ({ name: file.name, folderKind: file.folder_kind })), missingNodes: readiness.missing_nodes, reason: readiness.reason }
}
