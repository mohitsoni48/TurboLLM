// Its own file, so the shared base repo is built inside this test (git-repo.ts builds it once per process).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpGitRepo } from './git-repo'
import { tmpDir } from './tmp'

// Since git 2.47 every commit starts `git maintenance run --auto --detach`, which takes .git/objects/maintenance.lock
// in the background. Copying the base repo while it holds the lock failed on macOS CI: cpSync listed the lock file,
// git removed it, and the copy failed with ENOENT on <copy>/.git/objects (4 of 4 macOS tether runs, 2026-12).
test('building the base repo starts no background git maintenance that could race the copies', () => {
  const trace = join(tmpDir('git-trace-'), 'trace.txt')
  const previous = process.env.GIT_TRACE
  process.env.GIT_TRACE = trace
  try {
    tmpGitRepo('git-base-build-')
  } finally {
    if (previous === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = previous
  }

  const commands = readFileSync(trace, 'utf8')
  assert.match(commands, /built-in: git commit/, 'the trace saw the base repo being built')
  assert.doesNotMatch(commands, /maintenance run|gc --auto/)
})
