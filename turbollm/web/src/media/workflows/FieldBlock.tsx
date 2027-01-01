// One field of the mapping step (MGWF-C-043-046, MGWF-C-071.2): its targets (node label shown as text, node ID and
// input), remove and add with a picker of every node input, the unmapped text, the range inputs of a mapped ranged
// field, the frames per second and frame rule for length in a video mode, and the daemon's problems for the field.
import type { WorkflowField } from '@contract/media-workflows'
import { useState } from 'react'
import { Button } from '../../components/ui/button'
import type { FrameSettings, NodeList } from '../../lib/mgwf-api'
import { type MappingForm, nodeLabel, RANGED, type RangeText, targetChoices } from './mapping-form'
import type { MgwfText, Problem } from './mgwf-text'

export interface FieldBlockProps {
  field: WorkflowField
  form: MappingForm
  nodes: NodeList
  frames: FrameSettings | null
  problems: Problem[]
  text: MgwfText
  onAdd(target: [string, string]): void
  onRemove(target: [string, string]): void
  onRange(part: keyof RangeText, value: string): void
  onFps(value: string): void
}

export function FieldBlock(props: FieldBlockProps) {
  const { field, form, nodes, text } = props
  const targets = form.mapping[field]
  const name = text.field(field)
  return (
    <fieldset data-testid={`mgwf.mapping.field.${field}`} className="rounded-md border border-border p-3">
      <legend className="px-1 text-[13px] font-medium text-ink">{name}</legend>
      {targets.length === 0 && (
        <p data-testid="mgwf.mapping.unmapped" className="text-[12px] text-muted">
          {text.t('mgwf.mapping.unmapped')}
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {targets.map(([node, input]) => (
          <li key={`${node}/${input}`} data-testid="mgwf.mapping.target" data-node={node} data-input={input} className="flex items-center gap-2 text-[12px] text-ink">
            <span data-testid="mgwf.mapping.node_label">{nodeLabel(nodes, node)}</span>{' '}
            <span className="text-muted">
              {node} · {input}
            </span>{' '}
            <Button data-testid="mgwf.mapping.target.remove" size="sm" variant="outline" onClick={() => props.onRemove([node, input])} aria-label={`${text.t('mgwf.remove.accept')}: ${name} ${node} ${input}`}>
              {text.t('mgwf.remove.accept')}
            </Button>
          </li>
        ))}
      </ul>
      <TargetPicker field={field} nodes={nodes} text={text} onAdd={props.onAdd} />
      {RANGED.includes(field) && targets.length > 0 && <RangeInputs {...props} />}
      <FieldProblems problems={props.problems} text={text} />
    </fieldset>
  )
}

function TargetPicker({ field, nodes, text, onAdd }: { field: WorkflowField; nodes: NodeList; text: MgwfText; onAdd(target: [string, string]): void }) {
  const [open, setOpen] = useState(false)
  const label = `${text.t('mgwf.mapping.add_target')}: ${text.field(field)}`
  if (!open) {
    return (
      <Button data-testid="mgwf.mapping.add_target" size="sm" variant="outline" className="mt-1.5" onClick={() => setOpen(true)} aria-label={label}>
        {text.t('mgwf.mapping.add_target')}
      </Button>
    )
  }
  return (
    <select
      data-testid="mgwf.mapping.target.picker"
      aria-label={label}
      className="mt-1.5 rounded border border-border bg-panel px-2 py-1 text-[12px]"
      defaultValue=""
      onChange={(event) => {
        const [node, input] = JSON.parse(event.target.value) as [string, string]
        onAdd([node, input])
        setOpen(false)
      }}
    >
      <option value="" disabled>
        {text.t('mgwf.mapping.add_target')}
      </option>
      {targetChoices(nodes).map((choice) => (
        <option key={`${choice.node}/${choice.input}`} value={JSON.stringify([choice.node, choice.input])}>
          {choice.label}
        </option>
      ))}
    </select>
  )
}

function RangeInputs({ field, form, frames, text, onRange, onFps, problems }: FieldBlockProps) {
  const range = form.ranges[field] ?? { min: '', max: '', default: '' }
  const name = text.field(field)
  const showFrames = field === 'length' && frames !== null
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2 text-[12px]">
      {(['min', 'max', 'default'] as const).map((part) => (
        <label key={part} className="flex flex-col gap-0.5">
          <span className="text-muted">{text.t(`mgwf.range.${part}`)}</span>
          <input
            data-testid={`mgwf.range.${part}`}
            type="number"
            aria-label={`${name}: ${text.t(`mgwf.range.${part}`)}`}
            className="w-28 rounded border border-border bg-panel px-2 py-1"
            value={range[part]}
            onChange={(event) => onRange(part, event.target.value)}
          />
        </label>
      ))}
      {showFrames && <FrameInputs fps={form.fps} frames={frames} text={text} onFps={onFps} />}
      {problems
        .filter((problem) => problem.code.startsWith('mgwf.range.'))
        .map((problem) => (
          <p key={problem.code} data-testid="mgwf.range.error" role="alert" className="basis-full text-[var(--err)]">
            {text.problem(problem)}
          </p>
        ))}
    </div>
  )
}

function FrameInputs({ fps, frames, text, onFps }: { fps: string; frames: FrameSettings; text: MgwfText; onFps(value: string): void }) {
  return (
    <>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted">{text.t('mgwf.range.fps')}</span>
        <input data-testid="mgwf.range.fps" type="number" aria-label={text.t('mgwf.range.fps')} className="w-24 rounded border border-border bg-panel px-2 py-1" value={fps} onChange={(event) => onFps(event.target.value)} />
      </label>
      <p data-testid="mgwf.range.frame_rule" className="text-muted">
        {text.t('mgwf.range.frame_rule', { n: frames.rule.multiple, offset: frames.rule.offset })}
      </p>
    </>
  )
}

function FieldProblems({ problems, text }: { problems: Problem[]; text: MgwfText }) {
  return (
    <>
      {problems
        .filter((problem) => !problem.code.startsWith('mgwf.range.'))
        .map((problem) => (
          <p key={`${problem.code}${JSON.stringify(problem.params ?? {})}`} data-testid="mgwf.mapping.error" role="alert" className="mt-1 text-[12px] text-[var(--err)]">
            {text.problem(problem)}
          </p>
        ))}
    </>
  )
}
