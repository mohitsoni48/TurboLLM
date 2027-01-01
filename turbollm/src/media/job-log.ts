// One daemon log line per job state change (MGEN-C-081.3, MGEN-C-112): job ID, state, origin kind, mode, time in the
// previous state and, for a failure, its category. A job running a media-generation/workflows workflow also names its
// workflow ID and version (MGWF-C-071.1, MGWF-C-109), never its name or graph. The prompt is logged only while
// "Log prompts and responses" (request-body logging) is on.
import type { JobRecord } from './queue/job-record'

export interface JobLogOptions {
  /** Whether request bodies may be logged (config `requestLog.captureBodies`). */
  capturesBodies(): boolean
  write(line: string): void
}

export class JobLog {
  constructor(private readonly options: JobLogOptions) {}

  stateChanged(record: JobRecord, previousAt: number | null, now: number): void {
    const parts = [`[media] job ${record.id} ${record.state}`, `origin=${String(record.origin.kind)}`, `mode=${record.mode}`]
    if (record.workflow?.id) parts.push(`workflow=${record.workflow.id}`, `version=${record.workflow.version}`)
    if (previousAt !== null) parts.push(`after=${now - previousAt}ms`)
    if (record.category) parts.push(`category=${record.category}`)
    if (this.options.capturesBodies() && record.state === 'queued') parts.push(`prompt=${JSON.stringify(record.requested.prompt ?? '')}`)
    this.options.write(parts.join(' '))
  }
}
