// What a screen action asks about before it runs. No real desktop: the window is the one the desktop would report.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DesktopWindow } from './desktop'
import { assessDesktopRisk, typesIntoSecret } from './desktop-risk'

const notes: DesktopWindow = { id: 'w1', title: 'Notes — shopping list', app: 'notes' }
const installer: DesktopWindow = { id: 'w2', title: 'Install Turbo Thing', app: 'installer' }
const vault: DesktopWindow = { id: 'w4', title: '1Password', app: '1password' }
const bank: DesktopWindow = { id: 'w3', title: 'Bank — sign in', app: 'firefox' }

test('a click in an ordinary window does not ask', () => {
  assert.deepEqual(assessDesktopRisk({ tool: 'screen_click', window: notes, modelMarks: false }), { asks: false, signals: [] })
})

test('a press of Return asks: it submits what has the focus', () => {
  assert.deepEqual(assessDesktopRisk({ tool: 'screen_key', key: 'Return', window: notes, modelMarks: false }), {
    asks: true, signals: ['form'],
  })
  assert.equal(assessDesktopRisk({ tool: 'screen_key', key: 'ctrl+Return', window: notes, modelMarks: false }).asks, true)
})

test('other keys do not ask on their own account', () => {
  for (const key of ['Tab', 'Escape', 'BackSpace', 'ctrl+s', 'a']) {
    assert.equal(assessDesktopRisk({ tool: 'screen_key', key, window: notes, modelMarks: false }).asks, false, key)
  }
})

test('a window whose name means a risky action asks, whatever the action is', () => {
  for (const tool of ['screen_click', 'screen_double_click', 'screen_scroll', 'screen_type', 'screen_key']) {
    const verdict = assessDesktopRisk({ tool, key: 'Tab', window: installer, modelMarks: false })
    assert.equal(verdict.asks, true, tool)
    assert.ok(verdict.signals.includes('name'), tool)
  }
})

test('typing into a window that reads as a sign-in or payment surface asks, and is marked sensitive', () => {
  const verdict = assessDesktopRisk({ tool: 'screen_type', window: bank, modelMarks: false })
  assert.deepEqual(verdict, { asks: true, signals: ['sensitive-field'] })
  assert.equal(typesIntoSecret(bank), true)
  assert.equal(typesIntoSecret(vault), true)
  assert.equal(typesIntoSecret(notes), false)
})

test('the model can add a risk signal and can never remove one', () => {
  assert.deepEqual(assessDesktopRisk({ tool: 'screen_click', window: notes, modelMarks: true }), {
    asks: true, signals: ['model-marked'],
  })
  // Marked safe, or unmarked, the window's own name still asks.
  assert.equal(assessDesktopRisk({ tool: 'screen_click', window: installer, modelMarks: false }).asks, true)
})

test('with no window to read, only the action itself and the model can ask', () => {
  assert.equal(assessDesktopRisk({ tool: 'screen_click', window: null, modelMarks: false }).asks, false)
  assert.equal(assessDesktopRisk({ tool: 'screen_key', key: 'Return', window: null, modelMarks: false }).asks, true)
})

test('typed text that presses Enter or Tab asks: it can submit, or move to a button and press it', () => {
  for (const text of ['rm notes.txt\n', 'a\r\nb', '\t ']) {
    const verdict = assessDesktopRisk({ tool: 'screen_type', text, window: notes, modelMarks: false })
    assert.deepEqual(verdict, { asks: true, signals: ['form'] }, JSON.stringify(text))
  }
  assert.equal(assessDesktopRisk({ tool: 'screen_type', text: 'plain words', window: notes, modelMarks: false }).asks, false)
})

test('Space presses the focused button, so it asks as Return does', () => {
  assert.equal(assessDesktopRisk({ tool: 'screen_key', key: 'space', window: notes, modelMarks: false }).asks, true)
})
