// A turn that offers the generate tools names each attached image by its `attachment:<id>` reference, so the model can
// pass it as `input_image`: in the turn that attaches it and in later turns, where the image itself is not resent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { attachInputImage } from './test-support/tool-flow'

function textOf(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content)
}

test('the model reads an attached image’s reference in the turn that attaches it and in later turns', async (t) => {
  const rig = await ChatMediaRig.boot(t, { criterion: 'review-image-named', autoAllow: true })
  const chat = await rig.conversation()
  const before = rig.script.requests.length
  const reference = await attachInputImage(rig, chat)
  const users = (index: number) => rig.script.requests[index].messages.filter((m) => m.role === 'user').map((m) => textOf(m.content))
  assert.ok(users(before)[0].includes(reference), 'the sending turn names the reference')

  const later = rig.script.requests.length
  rig.script.next({ text: 'ok' })
  await rig.send(chat, { content: 'make it move' }).finished()
  assert.ok(users(later)[0].includes(reference), 'a later turn names the reference')
  assert.ok(!users(later)[1].includes('attachment:'), 'a message without an image names none')
})
