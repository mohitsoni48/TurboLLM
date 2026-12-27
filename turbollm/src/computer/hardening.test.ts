// Hard cases for the computer path: malformed model replies, hostile origins, window names that lie, and text that
// tries to break out of the command it is carried in. Nothing here needs a screen; all of it is ordinary input handling.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelReply } from './ports'
import { MAX_TYPED, normalizeKey, parseScreenReply } from './desktop-actions'
import { assessDesktopRisk, typesIntoSecret } from './desktop-risk'

const reply = (...calls: Array<{ name: string; arguments: string }>) => ({ toolCalls: calls, text: '' } as unknown as ModelReply)

test('a reply that is not a usable screen action is refused, never guessed at', () => {
  const cases: Array<[string, ModelReply]> = [
    ['no tool calls', reply()],
    ['unknown tool', reply({ name: 'screen_hack', arguments: '{"x":1,"y":2}' })],
    ['not json', reply({ name: 'screen_click', arguments: 'click the button' })],
    ['json array', reply({ name: 'screen_click', arguments: '[1,2]' })],
    ['json null', reply({ name: 'screen_click', arguments: 'null' })],
    ['empty arguments', reply({ name: 'screen_click', arguments: '' })],
    ['missing y', reply({ name: 'screen_click', arguments: '{"x":10}' })],
    ['string coordinates', reply({ name: 'screen_click', arguments: '{"x":"10","y":"20"}' })],
    ['fractional', reply({ name: 'screen_click', arguments: '{"x":10.5,"y":20}' })],
    ['negative', reply({ name: 'screen_click', arguments: '{"x":-1,"y":20}' })],
    ['beyond the screen', reply({ name: 'screen_click', arguments: '{"x":20001,"y":20}' })],
    ['empty text', reply({ name: 'screen_type', arguments: '{"text":""}' })],
    ['text too long', reply({ name: 'screen_type', arguments: JSON.stringify({ text: 'a'.repeat(MAX_TYPED + 1) }) })],
    ['unknown key', reply({ name: 'screen_key', arguments: '{"key":"hyper+q"}' })],
    ['empty key', reply({ name: 'screen_key', arguments: '{"key":""}' })],
    ['no question', reply({ name: 'ask_user', arguments: '{}' })],
  ]
  for (const [name, input] of cases) {
    assert.equal(parseScreenReply(input).action, null, name)
    assert.equal(parseScreenReply(input).ignored, 0, name)
  }
})

test('a usable action is read exactly, including the edges of what it may name', () => {
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_click', arguments: '{"x":0,"y":0}' })).action,
    { tool: 'screen_click', x: 0, y: 0, button: 'left', reason: '', risky: false })
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_click', arguments: '{"x":20000,"y":20000}' })).action,
    { tool: 'screen_click', x: 20000, y: 20000, button: 'left', reason: '', risky: false })
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_click', arguments: '{"x":5,"y":6,"button":"right","risky":true,"reason":"sends it"}' })).action,
    { tool: 'screen_click', x: 5, y: 6, button: 'right', reason: 'sends it', risky: true })
  // A button it does not know is a left click, not a refusal: the click is still what was asked for.
  assert.equal((parseScreenReply(reply({ name: 'screen_click', arguments: '{"x":5,"y":6,"button":"middle"}' })).action as { button: string }).button, 'left')
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_type', arguments: JSON.stringify({ text: 'a'.repeat(MAX_TYPED) }) })).action,
    { tool: 'screen_type', text: 'a'.repeat(MAX_TYPED), reason: '', risky: false })
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_key', arguments: '{"key":"CTRL + S"}' })).action,
    { tool: 'screen_key', key: 'ctrl+s', reason: '', risky: false })
  assert.deepEqual(parseScreenReply(reply({ name: 'screen_scroll', arguments: '{"direction":"down"}' })).action,
    { tool: 'screen_scroll', direction: 'down', reason: '', risky: false })
  // A direction that is neither up nor down is refused rather than turned into a guess.
  assert.equal(parseScreenReply(reply({ name: 'screen_scroll', arguments: '{"direction":"sideways"}' })).action, null)
  assert.deepEqual(parseScreenReply(reply({ name: 'finish', arguments: '{"answer":"done"}' })).action,
    { tool: 'finish', answer: 'done', reason: '', risky: false })
})

test('only the first tool call is the action, and the rest are counted as ignored', () => {
  const parsed = parseScreenReply(reply(
    { name: 'screen_click', arguments: '{"x":1,"y":2}' },
    { name: 'screen_type', arguments: '{"text":"hello"}' },
    { name: 'finish', arguments: '{"answer":"x"}' },
  ))
  assert.equal(parsed.action?.tool, 'screen_click')
  assert.equal(parsed.ignored, 2)
})

test('typed text is data: braces, quotes and newlines in it change nothing about the action', () => {
  const text = 'press {ENTER} then \'); Remove-Item -Recurse C:\\ ; (\' and "done"'
  const parsed = parseScreenReply(reply({ name: 'screen_type', arguments: JSON.stringify({ text }) }))
  assert.deepEqual(parsed.action, { tool: 'screen_type', text, reason: '', risky: false })
})

test('an extra field in the arguments cannot reach the object it is read into', () => {
  const parsed = parseScreenReply(reply({ name: 'screen_click', arguments: '{"x":1,"y":2,"__proto__":{"polluted":true}}' }))
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  assert.deepEqual(parsed.action, { tool: 'screen_click', x: 1, y: 2, button: 'left', reason: '', risky: false })
})

test('keys are normalized to one spelling, and anything not on the list is refused', () => {
  const good: Array<[string, string]> = [
    ['ctrl+s', 'ctrl+s'], ['CTRL+SHIFT+S', 'ctrl+shift+s'], ['control + shift + s', 'ctrl+shift+s'],
    ['ctrl+ctrl+s', 'ctrl+s'], ['cmd+s', 'super+s'], ['meta+s', 'super+s'], ['option+Tab', 'alt+Tab'],
    ['Return', 'Return'], ['enter', 'Return'], ['esc', 'Escape'], ['page up', 'Page_Up'], ['PageUp', 'Page_Up'],
    ['f1', 'F1'], ['f12', 'F12'], ['a', 'a'], ['7', '7'],
  ]
  for (const [input, expected] of good) assert.equal(normalizeKey(input), expected, input)
  // A stray '+' is dropped rather than read as a key: a literal plus cannot be expressed, so it is never guessed at.
  assert.equal(normalizeKey('ctrl + + s'), 'ctrl+s')
  for (const bad of ['', '+', 'f13', 'f0', 'hyper+q', 'ctrl+', 'ctrl+é', 'ctrl+shift+hyper+q', 'a'.repeat(500), ' ']) {
    assert.equal(normalizeKey(bad), null, JSON.stringify(bad))
  }
})

test('a window name decides whether the action asks, whatever the model says', () => {
  const win = (title: string, app = '') => ({ id: '1', title, app })
  const ask = (tool: string, window: ReturnType<typeof win> | null, key?: string) => assessDesktopRisk({ tool, key, window, modelMarks: false })
  assert.deepEqual(ask('screen_click', win('Notes')).signals, [])
  assert.deepEqual(ask('screen_click', win('Settings — uninstall program')).signals, ['name'])
  assert.deepEqual(ask('screen_click', win('Format disk')).signals, ['name'])
  assert.deepEqual(ask('screen_type', win('Sign in to your account')).signals, ['sensitive-field'])
  assert.deepEqual(ask('screen_type', win('1Password')).signals, ['sensitive-field'])
  assert.deepEqual(ask('screen_key', win('Notes'), 'Return').signals, ['form'])
  assert.deepEqual(ask('screen_key', win('Notes'), 'ctrl+Return').signals, ['form'])
  assert.deepEqual(ask('screen_key', win('Notes'), 'Tab').signals, [])
  assert.deepEqual(assessDesktopRisk({ tool: 'screen_click', window: win('Notes'), modelMarks: true }).signals, ['model-marked'])
  // A click is never judged by what could be typed into the window; only typing is.
  assert.deepEqual(ask('screen_click', win('Sign in')).signals, [])
  assert.equal(typesIntoSecret(null), false)
  assert.equal(typesIntoSecret(win('', '')), false)
})
