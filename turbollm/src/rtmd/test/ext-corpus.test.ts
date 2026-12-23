// contract:rtmd-ext-corpus-replay (RTMD-C-004.1, RTMD-C-004.4), the recorded 202 of contract:rtmd-ext-generate-202
// (RTMD-C-004.2) and the recorded scope refusal of contract:rtmd-ext-audit-then-scope (RTMD-C-001.5) — the External
// Chat API routes answer every case recorded on the base commit as they did there, the malformed-body cases excepted by
// RTMD-C-011 (judged in malformed-body.test.ts).
import { corpusTests } from './test-support/corpus-runner'
import { EXT_CASES } from './test-support/ext-cases'

corpusTests('contract:rtmd-ext-corpus-replay', 'ext', EXT_CASES, ['RTMD-C-004.1', 'RTMD-C-004.4', 'RTMD-C-004.2', 'RTMD-C-001.5'])
