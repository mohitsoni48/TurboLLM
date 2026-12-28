// Puts the bar's pages together in ui/dist, from where the program takes them
// in when it is built. esbuild comes with TurboLLM's own packages.
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const ui = join(import.meta.dirname, '..', 'ui')
const dist = join(ui, 'dist')
rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

const pages = ['bar', 'overlay', 'confirm', 'agree']
for (const page of pages) copyFileSync(join(ui, `${page}.html`), join(dist, `${page}.html`))
for (const css of ['style.css', 'overlay.css']) copyFileSync(join(ui, 'src', css), join(dist, css))
await build({ entryPoints: pages.map((p) => join(ui, 'src', `${p}.ts`)), outdir: dist, bundle: true, minify: true, format: 'esm', target: 'es2022', logLevel: 'warning' })
