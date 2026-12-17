#!/usr/bin/env node
// Fails unless a compile definition reaches every compiled file that (directly, or through one header) includes a
// given header. Used for -DSUBPROCESS_SPAWN_VIA_FORK=1: passing it as a bare cmake -D only sets a cache variable, and a
// build that silently lacks the macro would ship an engine that cannot spawn on Android API < 28.
//   node android/scripts/check-compile-define.mjs --compile-commands <compile_commands.json> --source-root <dir> \
//        --header subprocess.h --define SUBPROCESS_SPAWN_VIA_FORK=1
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const INCLUDE = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm
const SOURCE_EXTENSIONS = /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl)$/

const includedNames = (text) => [...text.matchAll(INCLUDE)].map((match) => basename(match[1]))

function tokensOf(entry) {
  return entry.arguments ?? entry.command.split(/\s+/)
}

/**
 * compileCommands: parsed compile_commands.json. listFiles(): every source/header path under the source root;
 * readFile(path): its text. Returns { checked, problems }.
 */
export function checkDefine({ compileCommands, header, define, readFile, listFiles }) {
  const headerName = basename(header)
  const files = listFiles().filter((path) => SOURCE_EXTENSIONS.test(path))
  const includes = new Map(files.map((path) => [path, includedNames(readFile(path))]))
  const wrappers = new Set(files.filter((path) => includes.get(path).includes(headerName)).map((path) => basename(path)))
  const reaches = (file) => (includes.get(file) ?? []).some((name) => name === headerName || wrappers.has(name))

  const affected = compileCommands.filter((entry) => reaches(entry.file))
  if (affected.length === 0) {
    return { checked: [], problems: [`no compiled file includes ${headerName}, so the ${define} check would prove nothing`] }
  }
  const problems = affected
    .filter((entry) => !tokensOf(entry).includes(`-D${define}`))
    .map((entry) => `-D${define} is not in the compile command of ${entry.file}`)
  return { checked: affected.map((entry) => entry.file), problems }
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name)
    if (item.isDirectory()) return item.name === '.git' ? [] : walk(path)
    return [path]
  })
}

function readOptions(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, '')] = argv[i + 1]
  for (const key of ['compile-commands', 'source-root', 'header', 'define']) if (!options[key]) throw new Error(`missing --${key}`)
  return options
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const options = readOptions(process.argv.slice(2))
    const compileCommands = JSON.parse(readFileSync(options['compile-commands'], 'utf8')).map((entry) => ({
      ...entry,
      file: entry.file.startsWith('/') || /^[A-Za-z]:/.test(entry.file) ? entry.file : join(entry.directory, entry.file),
    }))
    const { checked, problems } = checkDefine({
      compileCommands,
      header: options.header,
      define: options.define,
      readFile: (path) => readFileSync(path, 'utf8'),
      listFiles: () => walk(options['source-root']),
    })
    for (const problem of problems) console.error(`::error::${problem}`)
    if (problems.length === 0) console.log(`ok: -D${options.define} reaches ${checked.length} compiled file(s) that include ${options.header}`)
    process.exitCode = problems.length === 0 ? 0 : 1
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
