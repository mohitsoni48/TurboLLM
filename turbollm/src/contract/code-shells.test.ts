// The shell contract's shape is checked by tsc: the `satisfies` lists below fail to compile if a declared key is
// missing or an undeclared one is added. The runtime tests pin how a client narrows a validation answer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CodeShellsResponse, ShellFamily, ShellOption, ValidateShellRequest, ValidateShellResponse } from './code-shells'

const FAMILIES = { auto: 1, posix: 1, msys: 1, wsl: 1, powershell: 1 } satisfies Record<ShellFamily, 1>
const OPTION_KEYS = { ref: 1, label: 1, family: 1, os: 1, detail: 1, isLoginShell: 1 } satisfies Record<keyof ShellOption, 1>
const RESPONSE_KEYS = { shells: 1, default: 1, defaultAvailable: 1, canUseCustom: 1 } satisfies Record<keyof CodeShellsResponse, 1>
const REQUEST_KEYS = { path: 1 } satisfies Record<keyof ValidateShellRequest, 1>

const ARCH: ShellOption = { ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows' }

/** What a client shows for a validation answer: the option's label, or the refusal's code and message. */
function shownText(answer: ValidateShellResponse): string {
  return answer.ok ? answer.option.label : `${answer.code}: ${answer.message}`
}

test('the contract declares the five shell families and the fields the architecture names', () => {
  assert.deepEqual(Object.keys(FAMILIES), ['auto', 'posix', 'msys', 'wsl', 'powershell'])
  assert.equal(Object.keys(OPTION_KEYS).length, 6)
  assert.equal(Object.keys(RESPONSE_KEYS).length, 4)
  assert.deepEqual(Object.keys(REQUEST_KEYS), ['path'])
})

test('a client narrows a validation answer to its option or its refusal', () => {
  assert.equal(shownText({ ok: true, option: ARCH }), 'WSL: Arch')
  assert.equal(shownText({ ok: false, code: 'not_found', message: 'No file there.' }), 'not_found: No file there.')
})

test('a shells listing starts with the automatic option and names the default', () => {
  const auto: ShellOption = { ref: 'auto', label: 'Automatic', family: 'auto', os: 'Linux' }
  const listing: CodeShellsResponse = { shells: [auto, ARCH], default: 'auto', defaultAvailable: true, canUseCustom: false }
  assert.equal(listing.shells[0]?.family, 'auto')
})
