// The judges the flows apply to captured logs, held to their own vector cases (self-check): mgnb_worker_judge
// (wj-001 to wj-015) and mgnb_notice_judge (nj-001 to nj-008), ported in test-support/nsfw-judges.ts from
// tools/reference. These check the harness, not the daemon: they pass before the feature exists, and a flow that uses
// a judge fails on its own when the daemon breaks the rule the judge encodes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type JudgeVerdict, judgeNoticeLog, judgeWorkerLog, type NoticeEvent, type WorkerLog } from './test-support/nsfw-judges'
import { loadNsfwVectors, nsfwVectorTestName } from './test-support/nsfw-spec'

const workerCases = loadNsfwVectors<WorkerLog, JudgeVerdict>('mgnb_worker_judge')
for (const entry of workerCases.cases) {
  test(nsfwVectorTestName(workerCases, entry, 'judge self-check'), () => {
    assert.deepEqual(judgeWorkerLog(entry.input), entry.expect)
  })
}

const noticeCases = loadNsfwVectors<{ events: NoticeEvent[] }, JudgeVerdict>('mgnb_notice_judge')
for (const entry of noticeCases.cases) {
  test(nsfwVectorTestName(noticeCases, entry, 'judge self-check'), () => {
    assert.deepEqual(judgeNoticeLog(entry.input), entry.expect)
  })
}
