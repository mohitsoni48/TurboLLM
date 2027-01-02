// npm run build:dive: the pages, then the program. A daemon run from source finds it in dive/target/release; one that
// has been built (dist/) gets a copy beside its other native file.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const dive = join(import.meta.dirname, '..')
await import('./build-ui.mjs')
const { status, error } = spawnSync('cargo', ['build', '--release', '--locked', '-p', 'turbo-dive'], { cwd: dive, stdio: 'inherit' })
if (error) console.error(`cargo could not be run (${error.message}). Turbo Dive needs Rust: https://rustup.rs`)
if (status !== 0) process.exit(status ?? 1)

const name = process.platform === 'win32' ? 'turbo-dive.exe' : 'turbo-dive'
const dist = join(dive, '..', 'dist')
if (existsSync(join(dist, 'cli.js'))) {
  mkdirSync(join(dist, 'native'), { recursive: true })
  copyFileSync(join(dive, 'target', 'release', name), join(dist, 'native', name))
}
console.log(`built ${join('dive', 'target', 'release', name)}`)
