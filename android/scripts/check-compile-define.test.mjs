import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkDefine } from './check-compile-define.mjs'

const DEFINE = 'SUBPROCESS_SPAWN_VIA_FORK=1'
const files = {
  '/src/vendor/subprocess.h': '// the header',
  '/src/common/process.h': '#include "subprocess.h"\n',
  '/src/tools/server.cpp': '#include <subprocess.h>\nint main() {}\n',
  '/src/tools/uses-wrapper.cpp': '#include "process.h"\n',
  '/src/tools/unrelated.cpp': '#include <vector>\n',
}
const readFile = (path) => {
  if (!(path in files)) throw new Error(`no ${path}`)
  return files[path]
}
const entry = (file, define = true) => ({ directory: '/build', file, command: `clang++ ${define ? `-D${DEFINE}` : ''} -c ${file}` })

test('passes when every compiled file that includes the header gets the define', () => {
  const result = checkDefine({
    compileCommands: [entry('/src/tools/server.cpp'), entry('/src/tools/unrelated.cpp', false)],
    header: 'subprocess.h',
    define: DEFINE,
    readFile,
    listFiles: () => Object.keys(files),
  })
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.checked, ['/src/tools/server.cpp'])
})

test('follows one header hop: a source that includes a header that includes subprocess.h is checked', () => {
  const result = checkDefine({
    compileCommands: [entry('/src/tools/uses-wrapper.cpp', false)],
    header: 'subprocess.h',
    define: DEFINE,
    readFile,
    listFiles: () => Object.keys(files),
  })
  assert.equal(result.problems.length, 1)
  assert.match(result.problems[0], /uses-wrapper\.cpp/)
})

test('fails when the define does not reach a file that includes the header', () => {
  const result = checkDefine({
    compileCommands: [entry('/src/tools/server.cpp', false)],
    header: 'subprocess.h',
    define: DEFINE,
    readFile,
    listFiles: () => Object.keys(files),
  })
  assert.match(result.problems[0], /server\.cpp/)
})

test('fails when no compiled file includes the header at all (the check would be vacuous)', () => {
  const result = checkDefine({
    compileCommands: [entry('/src/tools/unrelated.cpp')],
    header: 'subprocess.h',
    define: DEFINE,
    readFile,
    listFiles: () => Object.keys(files),
  })
  assert.match(result.problems[0], /no compiled file includes subprocess\.h/)
})

test('reads the arguments form of a compile command, and only matches the exact define token', () => {
  const withArguments = { directory: '/build', file: '/src/tools/server.cpp', arguments: ['clang++', `-D${DEFINE}`, '-c', 'x'] }
  const wrongValue = { directory: '/build', file: '/src/tools/server.cpp', arguments: ['clang++', '-DSUBPROCESS_SPAWN_VIA_FORK=10', '-c', 'x'] }
  const run = (compileCommands) => checkDefine({ compileCommands, header: 'subprocess.h', define: DEFINE, readFile, listFiles: () => Object.keys(files) })
  assert.deepEqual(run([withArguments]).problems, [])
  assert.equal(run([wrongValue]).problems.length, 1)
})
