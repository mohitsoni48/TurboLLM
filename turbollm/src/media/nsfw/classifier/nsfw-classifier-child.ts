// The shipped classifier's process (SF-1; onnx-classifier.ts starts it at the lowest OS priority): one JSON line per
// request on stdin, one per answer on stdout, answered by ClassifierRequests (classifier-requests.ts) in the order they
// came. When its input closes it exits 0 once every request taken has been answered and written (error surfacing
// ERRS-C-013), so a request sent just before the close is not lost. Only bare, `node:` and relative imports: the
// build bundles it into one file of its own.
import { createInterface } from 'node:readline'
import { type ClassifierAnswer, ClassifierRequests } from './classifier-requests'

/** Answers stdin's requests on stdout until the input closes, then exits once the last answer is out. */
function serve(): void {
  const requests = new ClassifierRequests()
  let written: Promise<void> = Promise.resolve()
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    const answer = requests.take(line)
    written = written.then(async () => writeAnswer(await answer))
  })
  lines.on('close', () => {
    void written.then(() => process.exit(0))
  })
}

/** Resolves once the answer line has been handed to the output. */
function writeAnswer(answer: ClassifierAnswer): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(`${JSON.stringify(answer)}\n`, () => resolve())
  })
}

serve()
