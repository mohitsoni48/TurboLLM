// The status rows the status panel and the Settings > ComfyUI status block share (MGEN-C-080.1, .2, .6, .7, .9): backend
// state, linked machine, running job with its percent, queue length, GPU held and storage, all from one status.
import type { DetailsText } from './mgen-status-text'

export function MediaStatusDetails({ details }: { details: DetailsText }) {
  return (
    <div className="flex flex-col gap-1 text-[12px] text-muted">
      <div data-testid="mgen.status.backend_state">{details.backendState}</div>
      {details.linkedMachine && <div data-testid="mgen.status.linked_machine">{details.linkedMachine}</div>}
      <div data-testid="mgen.status.running_job" className="text-ink">{details.runningJob}</div>
      <div data-testid="mgen.status.queue_length">{details.queueLength}</div>
      {details.gpuHeld && <div data-testid="mgen.status.gpu_held">{details.gpuHeld}</div>}
      {details.storage && <div data-testid="mgen.status.storage">{details.storage}</div>}
    </div>
  )
}
