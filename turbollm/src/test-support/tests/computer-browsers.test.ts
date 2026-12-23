// A risk page built wrong would let a wrong classifier pass on the real browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { casePage } from './computer-browsers'

test('a risk case page carries the control, the form and the field the case describes', () => {
  const search = casePage({ action: 'click', control: { kind: 'button', name: 'Book' }, submits_form: { method: 'get', search_role: true } })
  assert.match(search, /<form method="get" action="\/submitted" role="search">/)
  assert.match(search, />Book<\/button>/)
  const card = casePage({ action: 'type', field: { type: 'text', autocomplete: 'cc-number' } })
  assert.match(card, /<input type="text" autocomplete="cc-number"/)
  assert.doesNotMatch(card, /<form/)
  const icon = casePage({ action: 'click', control: { kind: 'button', name: '', accessible_name: 'Delete message' } })
  assert.match(icon, /aria-label="Delete message"/)
})
