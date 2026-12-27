// Reading a screen action out of a model reply: only the listed tools, with arguments a desktop can take.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopAction, isActivatingKey, MAX_TYPED, normalizeKey, parseScreenReply } from './desktop-actions'
import type { ModelReply } from './ports'

const reply = (name: string, args: Record<string, unknown>): ModelReply => ({
  content: '', toolCalls: [{ name, arguments: JSON.stringify(args) }],
})

test('a key is read as the desktop takes it, and anything not on the list is refused', () => {
  assert.equal(normalizeKey('Return'), 'Return')
  assert.equal(normalizeKey('enter'), 'Return')
  assert.equal(normalizeKey('ctrl+shift+S'), 'ctrl+shift+s')
  assert.equal(normalizeKey('Cmd+Enter'), 'super+Return')
  assert.equal(normalizeKey('option+Tab'), 'alt+Tab')
  assert.equal(normalizeKey('F5'), 'F5')
  assert.equal(normalizeKey('a'), 'a')
  for (const key of ['', 'hyper+q', 'ctrl+', 'shift+F13', 'Return; rm -rf /']) assert.equal(normalizeKey(key), null, key)
})

test('only Return submits: it is the press that asks', () => {
  assert.equal(isActivatingKey('Return'), true)
  assert.equal(isActivatingKey('ctrl+Return'), true)
  assert.equal(isActivatingKey('Tab'), false)
})

test('a click carries its point and a button, and a missing or impossible point is unusable', () => {
  const parsed = parseScreenReply(reply('screen_click', { x: 640, y: 400, reason: 'the button' }))
  assert.deepEqual(parsed.action, { tool: 'screen_click', x: 640, y: 400, button: 'left', reason: 'the button', risky: false })
  assert.equal(parseScreenReply(reply('screen_click', { x: 640, y: 400, button: 'right' })).action?.tool, 'screen_click')
  for (const args of [{ x: 640 }, { y: 1 }, { x: -1, y: 0 }, { x: 1.5, y: 2 }, { x: '10', y: 10 }, { x: 99_999, y: 0 }]) {
    assert.equal(parseScreenReply(reply('screen_click', args)).action, null, JSON.stringify(args))
  }
})

test('typing carries its text, and an empty or oversized text is unusable', () => {
  assert.deepEqual(parseScreenReply(reply('screen_type', { text: 'hello' })).action, {
    tool: 'screen_type', text: 'hello', reason: '', risky: false,
  })
  assert.equal(parseScreenReply(reply('screen_type', { text: '' })).action, null)
  assert.equal(parseScreenReply(reply('screen_type', { text: 'x'.repeat(MAX_TYPED + 1) })).action, null)
})

test('a key the desktop cannot press makes the reply unusable, and nothing is done for it', () => {
  assert.equal(parseScreenReply(reply('screen_key', { key: 'hyper+q' })).action, null)
  assert.equal(parseScreenReply(reply('screen_key', {})).action, null)
})

test('a browser tool is not a screen action, and text alone is never an action', () => {
  assert.equal(parseScreenReply(reply('click', { ref: 'e1' })).action, null)
  assert.equal(parseScreenReply({ content: 'I would click it.', toolCalls: [] }).action, null)
})

test('asking the user defaults to wanting an answer, and finishing ends with its answer', () => {
  assert.deepEqual(parseScreenReply(reply('ask_user', { question: 'Which file?' })).action, {
    tool: 'ask_user', question: 'Which file?', needs: 'answer', reason: '', risky: false,
  })
  assert.equal(parseScreenReply(reply('ask_user', { question: 'Sign in, then say continue', needs: 'window' })).action?.tool, 'ask_user')
  assert.deepEqual(parseScreenReply(reply('finish', { answer: 'done' })).action, {
    tool: 'finish', answer: 'done', reason: '', risky: false,
  })
})

test('only the first tool call is read, and the reply says how many were ignored', () => {
  const two: ModelReply = {
    content: '',
    toolCalls: [
      { name: 'screen_key', arguments: '{"key":"Tab"}' },
      { name: 'screen_type', arguments: '{"text":"ignored"}' },
    ],
  }
  const parsed = parseScreenReply(two)
  assert.equal(parsed.action?.tool, 'screen_key')
  assert.equal(parsed.ignored, 1)
})

test('what the desktop is told to do carries no reasoning', () => {
  const action = parseScreenReply(reply('screen_scroll', { direction: 'down' })).action
  assert.ok(action)
  assert.deepEqual(desktopAction(action), { type: 'scroll', direction: 'down', amount: 3 })
  assert.equal(desktopAction({ tool: 'finish', answer: 'x', reason: '', risky: false }), null)
})

test('a control character is a keyboard shortcut, not text: the reply is refused', () => {
  for (const text of ['\u0013', 'a\u0016', '\u001b', '\u0000', 'x\u007f']) {
    assert.equal(parseScreenReply(reply('screen_type', { text })).action, null, JSON.stringify(text))
  }
  assert.ok(parseScreenReply(reply('screen_type', { text: 'two\nlines\tand a tab' })).action)
})
