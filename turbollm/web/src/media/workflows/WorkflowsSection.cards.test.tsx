// The content of each mode card of Settings > Media generation > Workflows (checks.md flow:mgwf-card-content,
// MGWF-C-074.1 to MGWF-C-074.7, MGWF-C-112; vectors mgwf_card_view cv-001 to cv-010), driven through the real App over
// the workflow fake daemon and selected by test ID only: one readiness, in the header badge; each version once, as
// `string:mgwf.row.version`; the active workflow named once, on its item; Check again in the header right after the
// badge; only body parts between the header and the list. Owner decisions (clarify, revision 18): missing files show
// once, in the card body, and the item does not repeat them (SF-3); the download controls and notes are body parts
// (SF-4); a count badge such as "N model files missing" is not a version number (SF-5).
// Also the two fix-now bugs of the revision 18 plan: a failed capabilities read shows an error message with Try again
// (SB-14), and Import is not offered until the read confirms this is not a forwarding device (SB-15). Owner decision
// IMPL-SF-5 (target revision 13): a failed read shows `mgwf.section.read_failed`, "Could not reach the media host. Check
// the link and try again.", with Try again, for every failure code. common.md has no row for the key yet, so its text
// is the owner's, quoted here.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortenElementErrors } from '../../test/mgen-app'
import {
  downloadSet,
  fileLine,
  findRow,
  graphFile,
  itemNamed,
  normalised,
  publishCapabilities,
  row,
  section,
  sent,
  textOf,
  withDefault,
  withModels,
  withWorkflows,
  workflowsSession,
} from '../../test/mgwf-ui-section'
import {
  defaultWorkflow,
  freshCapabilities,
  importedWorkflow,
  type Mode,
  MODES,
  mgwfPattern,
  mgwfText,
  modelsMissing,
  NOT_CHECKED,
  type Readiness,
  type WorkflowCapabilities,
} from '../../test/mgwf-spec'
import { MGWF_STRINGS } from './mgwf-strings'

vi.mock('../../screens/WorkspaceScreen', async () => (await import('../../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const session = workflowsSession()
afterEach(() => session.close())

const READY_TEXT = mgwfText('mgwf.readiness.ready')
const ONE_MISSING = mgwfText('mgwf.readiness.models_missing', { count: 1 })
const TRY_AGAIN = mgwfText('mgwf.download.retry')

/** What may sit between a card's header and its workflow list (MGWF-C-074.5, owner decision SF-4). */
const BODY_PARTS = [
  'mgwf.row.waiting_version',
  'mgwf.row.missing_nodes',
  'mgwf.row.missing_models',
  'mgwf.row.manual_list',
  'mgwf.row.models_download',
  'mgwf.row.models_remove',
  'mgwf.row.set_progress',
  'mgwf.download.file',
  'mgwf.row.download_done',
  'mgwf.remove.result',
]

const LORA = modelsMissing(['mgwf_detail_lora.safetensors', 'loras'])
const PORTRAITS = importedWorkflow('text_to_image', 'imported.portraits', 'My portraits', { version: 3 })
const DETAIL_LORA = importedWorkflow('text_to_image', 'imported.lora', 'Detail LoRA test', { readiness: LORA })

/** Run B: "My portraits" active and "Detail LoRA test" missing its LoRA for text to image; text to video's model gone. */
function runB(): WorkflowCapabilities {
  const t2vMissing = modelsMissing(['mgwf_t2v_1b.safetensors', 'diffusion_models'])
  const imported = withWorkflows(freshCapabilities({ text_to_video: t2vMissing }), 'text_to_image', [PORTRAITS, DETAIL_LORA], PORTRAITS.id)
  return withModels(imported, 'text_to_video', { route: 'download' })
}

/** Run C: the text to image default's version 1 in effect while version 2 waits for its LoRA. */
function runC(): WorkflowCapabilities {
  const waiting = withDefault(freshCapabilities(), 'text_to_image', (current) => ({ ...current, waiting: { version: 2, readiness: LORA } }))
  return withModels(waiting, 'text_to_image', { route: 'download' })
}

const occurrences = (text: string, part: string): number => text.split(part).length - 1
const cardText = (mode: Mode): string => normalised(row(mode).textContent)
const header = (mode: Mode): HTMLElement => within(row(mode)).getByTestId('mgwf.row.header')

/** The numbers of a card's text that equal a workflow's version once every version label, waiting line, readiness
 *  text and file name is taken out (owner decision SF-5: a count badge is not a version). */
function bareVersionNumbers(mode: Mode, capabilities: WorkflowCapabilities): number[] {
  const workflows = capabilities.modes[mode].workflows
  const versions = new Set(workflows.flatMap((w) => [w.version, ...(w.waiting ? [w.waiting.version] : [])]))
  const readinessTexts = within(row(mode))
    .queryAllByTestId(/^mgwf\.(row|workflow)\.readiness$/)
    .map((element) => normalised(element.textContent))
  let rest = cardText(mode)
  for (const text of readinessTexts) rest = rest.split(text).join(' ')
  rest = rest.replace(/version \d+ is waiting for its models to be downloaded/g, ' ').replace(/version \d+/g, ' ').replace(/\S+\.safetensors/g, ' ')
  return [...rest.matchAll(/\b\d+\b/g)].map((match) => Number(match[0])).filter((n) => versions.has(n))
}

/** MGWF-C-074.3: each item shows `version N` once in `mgwf.workflow.version`, and no other number equals a version. */
function expectVersionsLabelledOnce(mode: Mode, capabilities: WorkflowCapabilities): void {
  for (const workflow of capabilities.modes[mode].workflows) {
    const item = itemNamed(row(mode), workflow.name)
    const label = mgwfText('mgwf.row.version', { version: workflow.version })
    expect(textOf(item, 'mgwf.workflow.version'), `${mode} ${workflow.name}: the version label`).toBe(label)
    expect(occurrences(normalised(item.textContent), label), `${mode} ${workflow.name}: its version once`).toBe(1)
  }
  expect(bareVersionNumbers(mode, capabilities), `${mode}: no unlabelled version number`).toEqual([])
}

/** MGWF-C-074.5: Check again inside the header right after the badge, and only body parts between header and list. */
function expectHeaderThenBodyThenList(mode: Mode): void {
  const card = row(mode)
  const head = header(mode)
  const badge = within(head).getByTestId('mgwf.row.readiness')
  const recheck = within(head).getByTestId('mgwf.row.recheck')
  const order = [...head.querySelectorAll('[data-testid]')].filter((element) => element === badge || !badge.contains(element))
  expect(order[order.indexOf(badge) + 1], `${mode}: Check again directly after the badge`).toBe(recheck)
  const list = within(card).getByTestId('mgwf.workflow.list')
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const between: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node instanceof Element ? node : node.parentElement
    if (!element || head.contains(node) || list.contains(node)) continue
    if (!(head.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) || !(node.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    const inBodyPart = BODY_PARTS.some((id) => element.closest(`[data-testid="${id}"]`))
    const speaks = node.nodeType === Node.TEXT_NODE ? normalised(node.textContent) !== '' : element.matches('button, a, input, select, [data-testid]')
    if (speaks && !inBodyPart) between.push(node.nodeType === Node.TEXT_NODE ? normalised(node.textContent) : (element.getAttribute('data-testid') ?? element.tagName))
  }
  expect(between, `${mode}: nothing but body parts between the header and the list`).toEqual([])
}

describe('Workflows mode cards', () => {
  it('MGWF-C-074.1 MGWF-C-112 run A, every default ready: each card shows Ready exactly once, as the header badge, and the card’s accessible name includes it (cv-001)', async () => {
    await session.openSection({ capabilities: freshCapabilities() })
    for (const mode of MODES) {
      const card = await findRow(mode)
      expect(textOf(header(mode), 'mgwf.row.readiness'), `${mode}: the header badge`).toBe(READY_TEXT)
      expect(occurrences(cardText(mode), READY_TEXT), `${mode}: Ready once in the card`).toBe(1)
      expect(within(card).queryAllByTestId('mgwf.workflow.readiness'), `${mode}: the active item repeats nothing`).toHaveLength(0)
      const named = within(section()).getByRole('group', { name: (name) => name.includes(mgwfText(`mgwf.mode.${mode}`)) && name.includes(READY_TEXT) })
      expect(named, `${mode}: the card's accessible name includes its readiness`).toBe(card)
      expect(textOf(header(mode), 'mgwf.row.title')).toBe(mgwfText(`mgwf.mode.${mode}`))
    }
  })

  it('MGWF-C-074.3 MGWF-C-112 in runs A, B and C each item holds its version once as “version N” and no other number in the card equals a version (cv-001, cv-003)', async () => {
    for (const capabilities of [freshCapabilities(), runB(), runC()]) {
      await session.openSection({ capabilities })
      for (const mode of MODES) {
        await findRow(mode)
        expectVersionsLabelledOnce(mode, capabilities)
      }
      session.close()
    }
  })

  it('MGWF-C-074.2 MGWF-C-112 run B, text to video: the badge reads 1 model files missing once, the body lists the file with its folder, and after Check again and a ready read no stale state is left (cv-002)', async () => {
    const { daemon, user } = await session.openSection({ capabilities: runB() })
    await findRow('text_to_video')
    expect(textOf(header('text_to_video'), 'mgwf.row.readiness')).toBe(ONE_MISSING)
    expect(occurrences(cardText('text_to_video'), ONE_MISSING), 'the state text once').toBe(1)
    const missing = within(row('text_to_video')).getByTestId('mgwf.row.missing_models')
    expect(normalised(missing.textContent)).toContain(mgwfText('mgwf.manual.file', { name: 'mgwf_t2v_1b.safetensors', folder: 'diffusion_models' }))
    expect(normalised(missing.textContent)).not.toContain(ONE_MISSING)

    await user.click(within(header('text_to_video')).getByTestId('mgwf.row.recheck'))
    await waitFor(() => expect(sent(daemon, 'POST', '/recheck')).toHaveLength(1))
    const copied = withWorkflows(freshCapabilities(), 'text_to_image', [PORTRAITS, DETAIL_LORA], PORTRAITS.id)
    await publishCapabilities(daemon, copied, 'readiness')
    await waitFor(() => expect(textOf(header('text_to_video'), 'mgwf.row.readiness')).toBe(READY_TEXT), { timeout: 3_000 })
    expect(occurrences(cardText('text_to_video'), READY_TEXT)).toBe(1)
    expect(within(row('text_to_video')).queryByTestId('mgwf.row.missing_models')).toBeNull()
    expect(cardText('text_to_video')).not.toContain('mgwf_t2v_1b.safetensors')
    expect(cardText('text_to_video')).not.toMatch(mgwfPattern('mgwf.readiness.models_missing'))
  })

  it('MGWF-C-074.4 MGWF-C-112 run B, text to image: “My portraits” appears once, on the item marked Active, with no separate active line (cv-003)', async () => {
    await session.openSection({ capabilities: runB() })
    await findRow('text_to_image')
    expect(occurrences(cardText('text_to_image'), 'My portraits'), 'the active name once in the card').toBe(1)
    const active = within(row('text_to_image')).getAllByTestId('mgwf.workflow.active_badge')
    expect(active, 'one Active badge').toHaveLength(1)
    expect(normalised(active[0].textContent)).toBe(mgwfText('mgwf.row.active_badge'))
    const activeItem = active[0].closest('[data-testid="mgwf.workflow.item"]') as HTMLElement
    expect(textOf(activeItem, 'mgwf.workflow.name')).toBe('My portraits')
    const defaultItem = itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name)
    expect(textOf(defaultItem, 'mgwf.workflow.default_badge')).toBe(mgwfText('mgwf.row.default_badge'))
    expect(within(defaultItem).queryByTestId('mgwf.workflow.active_badge'), 'the default is not active').toBeNull()
    expect(within(row('text_to_image')).queryByTestId('mgwf.row.active'), 'no separate active line').toBeNull()
  })

  it('MGWF-C-001.1 MGWF-C-074.4 run A: in each card the item marked Active is the mode’s default and is also marked Default', async () => {
    await session.openSection({ capabilities: freshCapabilities() })
    for (const mode of MODES) {
      await findRow(mode)
      const item = itemNamed(row(mode), defaultWorkflow(mode).name)
      expect(textOf(item, 'mgwf.workflow.active_badge'), mode).toBe(mgwfText('mgwf.row.active_badge'))
      expect(textOf(item, 'mgwf.workflow.default_badge'), mode).toBe(mgwfText('mgwf.row.default_badge'))
    }
  })

  it('MGWF-C-074.5 MGWF-C-112 in every card of runs A, B and C Check again is in the header right after the badge, and only body parts sit between the header and the list', async () => {
    for (const capabilities of [freshCapabilities(), runB(), runC()]) {
      await session.openSection({ capabilities })
      for (const mode of MODES) {
        await findRow(mode)
        expectHeaderThenBodyThenList(mode)
      }
      session.close()
    }
  })

  it('MGWF-C-074.5 a linked device’s read (the media host named) shows no Check again in any card (cv-006)', async () => {
    await session.openSection({ capabilities: { ...freshCapabilities(), host: 'studio-desk' } })
    for (const mode of MODES) {
      await findRow(mode)
      expect(textOf(header(mode), 'mgwf.row.readiness'), mode).toBe(READY_TEXT)
      expect(within(row(mode)).queryByTestId('mgwf.row.recheck'), mode).toBeNull()
    }
  })

  it('MGWF-C-074.6 MGWF-C-112 run B: “Detail LoRA test”, not active, shows models_missing on its item; the ready default and the active item show no readiness (cv-004)', async () => {
    await session.openSection({ capabilities: runB() })
    await findRow('text_to_image')
    expect(textOf(itemNamed(row('text_to_image'), 'Detail LoRA test'), 'mgwf.workflow.readiness')).toBe(ONE_MISSING)
    expect(within(itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name)).queryByTestId('mgwf.workflow.readiness')).toBeNull()
    expect(within(itemNamed(row('text_to_image'), 'My portraits')).queryByTestId('mgwf.workflow.readiness')).toBeNull()
    expect(textOf(header('text_to_image'), 'mgwf.row.readiness'), 'the badge is the active workflow’s').toBe(READY_TEXT)
  })

  it('MGWF-C-030.1 MGWF-C-074.6 owner decision SF-3: a non-active import missing a file lists it nowhere in its item, and offers no download', async () => {
    await session.openSection({ capabilities: runB() })
    const item = itemNamed(await findRow('text_to_image'), 'Detail LoRA test')
    expect(within(item).queryByTestId('mgwf.row.manual_list')).toBeNull()
    expect(normalised(item.textContent)).not.toContain('mgwf_detail_lora.safetensors')
    expect(within(row('text_to_image')).queryByTestId('mgwf.row.models_download')).toBeNull()
  })

  it('MGWF-C-074.7 MGWF-C-005.2 MGWF-C-112 run C: the badge reads Ready, the default shows version 1 once, the waiting line names version 2 once, 2 appears nowhere else, and the LoRA is in the missing list (cv-005)', async () => {
    await session.openSection({ capabilities: runC() })
    await findRow('text_to_image')
    expect(textOf(header('text_to_image'), 'mgwf.row.readiness')).toBe(READY_TEXT)
    const item = itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name)
    expect(textOf(item, 'mgwf.workflow.version')).toBe(mgwfText('mgwf.row.version', { version: 1 }))
    const waitingLine = mgwfText('mgwf.row.waiting_version', { new: 2 })
    expect(textOf(row('text_to_image'), 'mgwf.row.waiting_version')).toBe(waitingLine)
    expect(occurrences(cardText('text_to_image'), waitingLine)).toBe(1)
    expect(cardText('text_to_image').match(/\b2\b/g), 'the number 2 only in the waiting line').toHaveLength(1)
    expect(textOf(row('text_to_image'), 'mgwf.row.missing_models')).toContain(mgwfText('mgwf.manual.file', { name: 'mgwf_detail_lora.safetensors', folder: 'loras' }))
    expect(cardText('text_to_image')).not.toContain(ONE_MISSING)
    expect(within(row('text_to_image')).getByTestId('mgwf.row.models_download')).toBeInTheDocument()
  })

  it('MGWF-C-074.7 with an import active while the default’s version 2 waits, the waiting line is still shown once (cv-010)', async () => {
    const capabilities = withWorkflows(runC(), 'text_to_image', [PORTRAITS], PORTRAITS.id)
    await session.openSection({ capabilities })
    await findRow('text_to_image')
    expect(occurrences(cardText('text_to_image'), mgwfText('mgwf.row.waiting_version', { new: 2 }))).toBe(1)
    expect(textOf(itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name), 'mgwf.workflow.version')).toBe(mgwfText('mgwf.row.version', { version: 1 }))
  })

  it('MGWF-C-074.2 MGWF-C-112 edge states: nodes_missing only in the badge with the node types listed in the body, invalid only in the badge with an empty body (cv-007, cv-008)', async () => {
    const sharpen = importedWorkflow('text_to_image', 'imported.custom', 'Sharpen', {
      readiness: { state: 'nodes_missing', missingModels: [{ name: 'mgwf_base_xl.safetensors', folderKind: 'checkpoints' }], missingNodes: ['MgwfUltraSharpen'], reason: null },
    })
    const broken = importedWorkflow('text_to_video', 'imported.no_output', 'No output', {
      readiness: { state: 'invalid', missingModels: [], missingNodes: [], reason: 'mgwf.import.error.no_output' },
    })
    const capabilities = withWorkflows(withWorkflows(freshCapabilities(), 'text_to_image', [sharpen], sharpen.id), 'text_to_video', [broken], broken.id)
    await session.openSection({ capabilities })
    await findRow('text_to_image')
    const nodesText = mgwfText('mgwf.readiness.nodes_missing', { nodes: 'MgwfUltraSharpen' })
    expect(textOf(header('text_to_image'), 'mgwf.row.readiness')).toBe(nodesText)
    expect(occurrences(cardText('text_to_image'), nodesText)).toBe(1)
    expect(textOf(row('text_to_image'), 'mgwf.row.missing_nodes')).toContain('MgwfUltraSharpen')
    expect(textOf(row('text_to_image'), 'mgwf.row.missing_models')).toContain('mgwf_base_xl.safetensors')
    const badge = textOf(header('text_to_video'), 'mgwf.row.readiness')
    expect(badge).toMatch(mgwfPattern('mgwf.readiness.invalid'))
    expect(occurrences(cardText('text_to_video'), badge)).toBe(1)
    for (const part of ['mgwf.row.missing_nodes', 'mgwf.row.missing_models', 'mgwf.row.waiting_version']) expect(within(row('text_to_video')).queryByTestId(part), part).toBeNull()
  })

  it('MGWF-C-074.6 with ComfyUI stopped the badge reads not_checked once, the non-active default shows it on its item, the active import does not (cv-009)', async () => {
    const stopped: Readiness = NOT_CHECKED
    const portraits = { ...PORTRAITS, readiness: stopped }
    const capabilities = withWorkflows(freshCapabilities({ text_to_image: stopped }), 'text_to_image', [portraits], portraits.id)
    await session.openSection({ capabilities })
    await findRow('text_to_image')
    const notChecked = mgwfText('mgwf.readiness.not_checked')
    expect(textOf(header('text_to_image'), 'mgwf.row.readiness')).toBe(notChecked)
    expect(textOf(itemNamed(row('text_to_image'), defaultWorkflow('text_to_image').name), 'mgwf.workflow.readiness')).toBe(notChecked)
    expect(within(itemNamed(row('text_to_image'), 'My portraits')).queryByTestId('mgwf.workflow.readiness')).toBeNull()
    expect(occurrences(cardText('text_to_image'), notChecked)).toBe(2)
  })

  it('MGWF-C-074.2 MGWF-C-112 while the text to video set downloads, the badge still reads models_missing once and the body shows the set, never a second state text', async () => {
    const running = downloadSet([fileLine('text_to_video', 0, { received: 1_048_576 })])
    const capabilities = withModels(runB(), 'text_to_video', { download: running })
    await session.openSection({ capabilities })
    await findRow('text_to_video')
    expect(textOf(header('text_to_video'), 'mgwf.row.readiness')).toBe(ONE_MISSING)
    expect(occurrences(cardText('text_to_video'), ONE_MISSING)).toBe(1)
    expect(within(row('text_to_video')).getAllByTestId('mgwf.download.file')).toHaveLength(1)
    expectHeaderThenBodyThenList('text_to_video')
  })
})

const failedRead = (status: number, code: string) => ({ status, body: { error: { code, category: code, message: code, reason: code } } })
const UNREACHABLE = failedRead(503, 'forward_unreachable')
const READ_FAILED_KEY = 'mgwf.section.read_failed'
const READ_FAILED = 'Could not reach the media host. Check the link and try again.'

/** Every way the capabilities read can fail: each forwarding refusal, a local refusal, a server fault, and answers
 *  that carry no error code at all (IMPL-SF-5: the message is the same for every one). */
const FAILED_READS = [
  { name: 'forward_unreachable', answer: UNREACHABLE },
  { name: 'forward_forbidden', answer: failedRead(403, 'forward_forbidden') },
  { name: 'forward_not_configured', answer: failedRead(409, 'forward_not_configured') },
  { name: 'forward_refused', answer: failedRead(502, 'forward_refused') },
  { name: 'permission_denied', answer: failedRead(403, 'permission_denied') },
  { name: 'internal', answer: failedRead(500, 'internal') },
  { name: 'a 502 without an error body', answer: { status: 502, body: 'Bad Gateway' } },
  { name: 'a 500 with an empty body', answer: { status: 500, body: {} } },
]

/** Lets the page settle: the credential read and the capabilities read are sent and their answers rendered. */
async function settled(daemon: Parameters<typeof sent>[0]): Promise<void> {
  await waitFor(() => expect(sent(daemon, 'GET', '/capabilities').length).toBeGreaterThan(0))
  await new Promise((resolve) => setTimeout(resolve, 300))
}

describe('Workflows section when the capabilities read has not answered (SB-14, SB-15)', () => {
  it('SB-14 MGWF-C-060.3 a failed capabilities read shows the read-failed message with Try again, and Try again reads again and shows the four cards', async () => {
    const { daemon, user } = await session.openSection({ capabilities: freshCapabilities(), capabilitiesRead: UNREACHABLE })
    await settled(daemon)
    const message = await within(section()).findByTestId('mgwf.section.read_error', {}, { timeout: 3_000 })
    expect(normalised(message.textContent), 'IMPL-SF-5: the owner’s message, not the code').toBe(READ_FAILED)
    for (const mode of MODES) expect(within(section()).queryByTestId(`mgwf.row.${mode}`), mode).toBeNull()
    const retry = within(section()).getByTestId('mgwf.section.read_retry')
    expect(normalised(retry.textContent)).toBe(TRY_AGAIN)

    const reads = sent(daemon, 'GET', '/capabilities').length
    daemon.setCapabilitiesRead('live')
    await user.click(retry)
    await waitFor(() => expect(sent(daemon, 'GET', '/capabilities')).toHaveLength(reads + 1))
    for (const mode of MODES) await findRow(mode)
    expect(within(section()).queryByTestId('mgwf.section.read_error')).toBeNull()
  })

  it('SB-14 MGWF-C-060.3 the read-failed message comes from the key mgwf.section.read_failed of the strings catalogue', () => {
    expect(MGWF_STRINGS[READ_FAILED_KEY]).toBe(READ_FAILED)
  })

  it.each(FAILED_READS)('SB-14 MGWF-C-060.3 a capabilities read failing with $name shows exactly the read-failed message and Try again, and no card', async ({ answer }) => {
    const { daemon } = await session.openSection({ capabilities: freshCapabilities(), capabilitiesRead: answer })
    await settled(daemon)
    const message = await within(section()).findByTestId('mgwf.section.read_error', {}, { timeout: 3_000 })
    expect(normalised(message.textContent)).toBe(READ_FAILED)
    expect(normalised(within(section()).getByTestId('mgwf.section.read_retry').textContent)).toBe(TRY_AGAIN)
    for (const mode of MODES) expect(within(section()).queryByTestId(`mgwf.row.${mode}`), mode).toBeNull()
  })

  it('SB-15 MGWF-C-070 Import is not offered and a dropped file is ignored while the read is pending; once it confirms no media host, Import shows', async () => {
    const { daemon } = await session.openSection({ capabilities: freshCapabilities(), capabilitiesRead: 'held' })
    await settled(daemon)
    expect(screen.queryByTestId('mgwf.import.action'), 'no Import while the read is pending').toBeNull()
    expect(screen.queryByTestId('mgwf.import.file_input')).toBeNull()
    const file = graphFile('t2i-basic.json')
    fireEvent.drop(section(), { dataTransfer: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'] } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull()
    expect(sent(daemon, 'POST', '/imports')).toHaveLength(0)

    daemon.setCapabilitiesRead('live')
    await findRow('text_to_image')
    expect(await screen.findByTestId('mgwf.import.action', {}, { timeout: 3_000 }), 'control: the owner gets Import once the read says this is the media host').toBeInTheDocument()
  })

  it('SB-15 Import is not offered, and a drop does nothing, when the read fails', async () => {
    const { daemon } = await session.openSection({ capabilities: freshCapabilities(), capabilitiesRead: UNREACHABLE })
    await settled(daemon)
    expect(screen.queryByTestId('mgwf.import.action')).toBeNull()
    const file = graphFile('t2i-basic.json')
    fireEvent.drop(section(), { dataTransfer: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'] } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByTestId('mgwf.mapping.dialog')).toBeNull()
    expect(sent(daemon, 'POST', '/imports')).toHaveLength(0)
  })

  it('SB-15 MGWF-C-060.3 a read naming the media host offers no Import to an owner credential', async () => {
    const { daemon } = await session.openSection({ capabilities: { ...freshCapabilities(), host: 'studio-desk' } })
    await settled(daemon)
    await findRow('text_to_image')
    expect(screen.queryByTestId('mgwf.import.action')).toBeNull()
  })
})
