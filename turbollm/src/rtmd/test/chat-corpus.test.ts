// contract:rtmd-chat-corpus-replay (RTMD-C-002.1 to RTMD-C-002.7) — the chat routes answer every case recorded on the
// base commit as they did there, the malformed-body cases excepted by RTMD-C-011 (judged in malformed-body.test.ts).
// The gate, continue and Regenerate cases of chat-cases.ts are judged here too.
import { CHAT_CASES } from './test-support/chat-cases'
import { corpusTests } from './test-support/corpus-runner'

corpusTests('contract:rtmd-chat-corpus-replay', 'chat', CHAT_CASES, [
  'RTMD-C-002.1',
  'RTMD-C-002.2',
  'RTMD-C-002.3',
  'RTMD-C-002.4',
  'RTMD-C-002.5',
  'RTMD-C-002.6',
  'RTMD-C-002.7',
  'RTMD-C-001.2',
  'RTMD-C-001.3',
  'RTMD-C-001.4',
  'RTMD-C-007.1',
  'RTMD-C-007.2',
  'RTMD-C-007.3',
  'RTMD-C-011.6',
])
