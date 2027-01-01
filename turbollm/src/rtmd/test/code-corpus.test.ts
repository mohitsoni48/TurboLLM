// contract:rtmd-code-corpus-replay (RTMD-C-003.1 to RTMD-C-003.5) and the desktop half of
// contract:rtmd-code-routes-presence (RTMD-C-001.7) — the Code routes answer every case recorded on the base commit as
// they did there, the malformed-body cases excepted by RTMD-C-011 (judged in malformed-body.test.ts).
import { CODE_CASES } from './test-support/code-cases'
import { corpusTests } from './test-support/corpus-runner'

corpusTests('contract:rtmd-code-corpus-replay', 'code', CODE_CASES, ['RTMD-C-003.1', 'RTMD-C-003.2', 'RTMD-C-003.3', 'RTMD-C-003.4', 'RTMD-C-003.5', 'RTMD-C-001.7'])
