// Default model downloads on Windows go into the ComfyUI install, not the drive root (review of #447, point 8).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installFolder } from '../workflows/domain/destination'

test('the install folder is the custom nodes folder’s parent, whichever separator the path uses', () => {
  assert.equal(installFolder('C:\\AI\\ComfyUI\\custom_nodes', null), 'C:\\AI\\ComfyUI')
  assert.equal(installFolder('C:\\AI\\ComfyUI\\custom_nodes\\', null), 'C:\\AI\\ComfyUI')
  assert.equal(installFolder('D:\\custom_nodes', null), 'D:\\')
  assert.equal(installFolder('/opt/ComfyUI/custom_nodes/', null), '/opt/ComfyUI')
  assert.equal(installFolder(null, 'C:\\AI\\ComfyUI\\'), 'C:\\AI\\ComfyUI')
})
