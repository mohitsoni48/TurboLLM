// A node:test reporter for CI: one GitHub error annotation per failed test, so a red job names what failed on its run
// page, which shows annotations to readers who cannot open the job's log. Used beside the normal reporter.
import { relative } from 'node:path'

const escape = (text) => String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escapeProperty = (text) => escape(text).replace(/:/g, '%3A').replace(/,/g, '%2C')

export default async function* githubAnnotations(source) {
  for await (const event of source) {
    // A suite that failed only because a test in it did is not a failure of its own; a TODO test does not fail a run.
    if (event.type !== 'test:fail' || event.data.todo !== undefined) continue
    const { name, file, line, details } = event.data
    if (details?.error?.failureType === 'subtestsFailed') continue
    const at = file ? `file=${escapeProperty(relative(process.env.GITHUB_WORKSPACE ?? process.cwd(), file).replaceAll('\\', '/'))},line=${line ?? 1},` : ''
    const reason = details?.error?.cause?.message ?? details?.error?.message ?? 'failed'
    yield `::error ${at}title=${escapeProperty(name.slice(0, 120))}::${escape(String(reason).slice(0, 600))}\n`
  }
}
