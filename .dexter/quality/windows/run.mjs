// node run.mjs <directory> "<command>": runs a project check there and prints its output as plain ASCII.
// Dexter reads check output with the Windows code page, and fails to record a profile on the UTF-8 marks that
// Biome, Vitest and the Node test runner print.
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { ROOT } from './lint.mjs'
import { asPlainText } from './plain-text.mjs'

const [directory, command] = process.argv.slice(2)
if (!directory || !command) throw new Error('usage: node run.mjs <directory> "<command>"')

const run = spawnSync(command, { cwd: resolve(ROOT, directory), shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
process.stdout.write(asPlainText(`${run.stdout ?? ''}${run.stderr ?? ''}`))
if (run.error) process.stdout.write(asPlainText(`${run.error.message}\n`))
process.exitCode = run.status ?? 1
