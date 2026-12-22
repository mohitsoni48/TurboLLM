// Job acceptance as the routes and chat reach it (MGEN-C-010, MGWF-C-106, MGWF-C-111): a received submission checked,
// resolved against its workflow and handed to the jobs, all under the acceptance lock, so a model removal never
// deletes a file a job was just accepted against.
import type { JobService, SubmitOutcome } from '../job-service'
import type { AcceptanceLock } from './acceptance-lock'
import { type IntakeRules, type ReceivedImage, takeSubmission } from './submission-intake'

export type AcceptOutcome = SubmitOutcome

export class JobIntake {
  constructor(private readonly deps: { rules: IntakeRules; jobs: JobService; lock: AcceptanceLock }) {}

  /** Checks, resolves and submits one job; `originOf` turns the submitted origin into the one recorded. */
  accept(
    body: Record<string, unknown>,
    image: ReceivedImage | null,
    credential: string,
    originOf: (origin: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<AcceptOutcome> {
    return this.deps.lock.hold(async () => {
      const intake = await takeSubmission(body, image, this.deps.rules)
      if (!intake.ok) return { ok: false, category: 'invalid_input', fields: intake.fields }
      return this.deps.jobs.submit({ ...intake.request, origin: originOf(intake.request.origin) }, credential)
    })
  }
}
