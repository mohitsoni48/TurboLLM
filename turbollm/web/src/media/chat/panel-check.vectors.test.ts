// mgch_panel_check over the planned pure web module web/src/media/chat/panel-check.ts (seam plan section 2, web):
// which panel fields are shown, which are disabled as unused by the selected workflow, each field's range error, and
// whether Generate is enabled and sends. Same vector file as tools/reference/mgch_panel_check.py. Field names are the
// send's field names (`length_s`, `negative_prompt`, `input_image`); errors and the unused text are string keys.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface PanelFields {
  prompt?: string
  seed?: number | null
  steps?: number | null
  length_s?: number | null
}

interface PanelInput {
  mode: 'image' | 'video'
  advancedExpanded: boolean
  fields: PanelFields
  /** The selected workflow: the fields it maps, and the video length range it allows. */
  workflow: { maps: string[]; lengthRange: [number, number] }
}

interface PanelView {
  visible: string[]
  unused: string[]
  unusedText: string
  errors: Record<string, string>
  generateEnabled: boolean
  sends: boolean
}

interface VectorInput {
  mode: 'image' | 'video'
  advanced_expanded: boolean
  fields: PanelFields
  workflow: { maps: string[]; length_s: [number, number] }
}

interface VectorView {
  visible: string[]
  unused: string[]
  unused_text: string
  errors: Record<string, string>
  generate_enabled: boolean
  sends: boolean
}

const PLANNED_MODULE = './panel-check.ts'
const PLANNED_MODULES = import.meta.glob<{ panelCheck?: (panel: PanelInput) => PanelView }>('./panel-check.ts')
const vectors = loadChatVectors<VectorInput, VectorView>('mgch_panel_check')

async function plannedPanelCheck(criteria: string): Promise<(panel: PanelInput) => PanelView> {
  const load = PLANNED_MODULES[PLANNED_MODULE]
  expect(load, `${criteria}: the planned seam web/src/media/chat/panel-check.ts is missing`).toBeDefined()
  const { panelCheck } = await load()
  expect(panelCheck, `${criteria}: web/src/media/chat/panel-check.ts has no exported function panelCheck`).toBeTypeOf('function')
  return panelCheck as (panel: PanelInput) => PanelView
}

function vectorViewOf(view: PanelView): VectorView {
  return { visible: view.visible, unused: view.unused, unused_text: view.unusedText, errors: view.errors, generate_enabled: view.generateEnabled, sends: view.sends }
}

describe('mgch_panel_check (web panel-check.ts)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const panelCheck = await plannedPanelCheck(chatCaseCriteria(vectors, entry))
      const { mode, advanced_expanded, fields, workflow } = entry.input

      const view = panelCheck({ mode, advancedExpanded: advanced_expanded, fields, workflow: { maps: workflow.maps, lengthRange: workflow.length_s } })

      expect(vectorViewOf(view)).toEqual(entry.expect)
    })
  }
})
