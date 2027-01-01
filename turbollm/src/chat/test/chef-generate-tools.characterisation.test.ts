// The RP-56 change (CHEF-C-111) moves the turn tool call and outcome types of the generate tools module into the turn
// tool module. Characterisation of what the module offers, for CHEF-C-001.1 and CHEF-C-002.1: the same two tool
// definitions, with the names and parameters their domain definitions give. Passes on the base and after the move.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { generateToolDefinition } from '../media/domain/tool-definitions'
import { GENERATE_CATALOG_TOOLS } from '../media/generate-tools'

describe('the generate tools module offers the same tools (characterisation)', () => {
  it('CHEF-C-002.1 the generate tools module offers generate_image and generate_video with their domain definitions, unchanged by RP-56', () => {
    assert.deepEqual(GENERATE_CATALOG_TOOLS.map((tool) => tool.function.name), ['generate_image', 'generate_video'])
    for (const tool of GENERATE_CATALOG_TOOLS) {
      const { description, parameters } = generateToolDefinition(tool.function.name as 'generate_image' | 'generate_video')
      assert.deepEqual(tool, { type: 'function', function: { name: tool.function.name, description, parameters } })
    }
  })
})
