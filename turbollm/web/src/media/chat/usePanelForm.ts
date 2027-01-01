// The generation panel's form (MGCH-C-013 to MGCH-C-016): its values over the workflow defaults, the field checks shown
// once Generate was pressed, the daemon's field refusals on their fields, an input image from a file, and the one send
// each Generate makes: closed on acceptance, kept with its values on refusal.
import { useState } from 'react'
import type { GenerationRefusal } from '../../lib/mgch-api'
import { useWorkflowCapabilities } from '../../lib/mgwf-queries'
import { browserLocale, formatCount } from '../mgen-strings'
import { useMgchText } from './mgch-strings'
import { type PanelField, panelCheck, SEED_RANGE } from './panel-check'
import type { PanelSeed } from './panel-context'
import { checkedFields, panelGenerationMode, panelSendBody, type PanelValues } from './panel-form'
import { panelWorkflowView } from './panel-workflows'
import type { ForcedSend } from './useForcedSend'

/** The panel field a refusal names. */
const REFUSED_FIELD: Record<string, PanelField> = {
  prompt: 'prompt',
  input_image: 'input_image',
  width: 'size',
  height: 'size',
  size: 'size',
  length_s: 'length_s',
  length: 'length_s',
  seed: 'seed',
  steps: 'steps',
  negative_prompt: 'negative_prompt',
  workflow: 'workflow',
  workflow_id: 'workflow',
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** The outcome of the last Generate: the refusal (its fields go on theirs) or another failure's message. */
interface SendState {
  sending: boolean
  attempted: boolean
  refusal: GenerationRefusal | null
  failure: string | null
}

export function usePanelForm(seed: PanelSeed, onGenerate: ForcedSend, onAccepted: () => void) {
  const t = useMgchText()
  const capabilities = useWorkflowCapabilities().data
  const [values, setValues] = useState<PanelValues>({ mode: 'image', prompt: seed.prompt, size: null, length: '', input: seed.input, seed: '', steps: '', negativePrompt: '', workflow: null })
  const [advanced, setAdvanced] = useState(false)
  const [send, setSend] = useState<SendState>({ sending: false, attempted: false, refusal: null, failure: null })

  const mode = panelGenerationMode(values)
  const view = panelWorkflowView(capabilities, mode, values.workflow)
  const size = values.size ?? view.presets.find((preset) => preset.default)?.name ?? ''
  const length = values.length === '' && view.lengthDefault !== undefined ? String(view.lengthDefault) : values.length
  const shown: PanelValues = { ...values, size, length }
  const check = panelCheck({ mode: values.mode, advancedExpanded: advanced, fields: checkedFields(shown), workflow: { maps: view.maps, lengthRange: view.lengthRange, stepsRange: view.stepsRange } })
  const ranges: Partial<Record<PanelField, readonly [number, number]>> = { steps: view.stepsRange, seed: SEED_RANGE, length_s: view.lengthRange }

  const set = <K extends keyof PanelValues>(key: K, value: PanelValues[K]) => setValues((current) => ({ ...current, [key]: value }))

  /** The error a field shows: the daemon's refusal of it, or (after Generate) its range when it is out of it. */
  const errorOf = (field: PanelField, label: string): string | undefined => {
    const refused = send.refusal?.fields.find((entry) => REFUSED_FIELD[entry.field] === field)
    if (refused) return refused.reason
    const range = ranges[field]
    if (!send.attempted || !check.errors[field] || !range) return undefined
    const locale = browserLocale()
    return t('mgen.error.field_invalid', { field: label, rule: `${formatCount(range[0], locale)}–${formatCount(range[1], locale)}` })
  }

  const takeFile = async (file: File | null) => {
    if (file) set('input', { kind: 'file', dataUrl: await readImageFile(file) })
  }

  const generate = async () => {
    if (send.sending || !check.generateEnabled) return
    if (!check.sends) {
      setSend({ sending: false, attempted: true, refusal: null, failure: null })
      return
    }
    setSend({ sending: true, attempted: true, refusal: null, failure: null })
    const outcome = await onGenerate(panelSendBody(shown, view))
    if (outcome.accepted) {
      onAccepted()
      return
    }
    setSend({ sending: false, attempted: true, refusal: outcome.refusal, failure: outcome.refusal?.fields.length ? null : outcome.message })
  }

  return { values: shown, set, mode, view, check, advanced, setAdvanced, errorOf, takeFile, generate, sending: send.sending, failure: send.failure }
}
