// The bundled defaults are structurally sound: they read as a manifest, pass the native size check, wire every link to
// a node that exists, map only inputs their graphs hold, and list a download for every model file a loader names.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Graph, isLink, LOADER_FOLDERS } from '../domain/graph'
import { readManifest } from '../domain/manifest'
import { nativeSizeProblems } from '../domain/manifest-check'
import bundled from '../manifest/default-workflows.json'

const defaults = Object.values(readManifest(bundled).defaults)

test('the bundled manifest reads and passes the native size check', () => {
  assert.equal(defaults.length, 4)
  assert.deepEqual(nativeSizeProblems(bundled), [])
})

for (const entry of defaults) {
  const graph = entry.graph as Graph

  test(`${entry.id}: links and mapping targets exist`, () => {
    for (const node of Object.values(graph)) {
      for (const value of Object.values(node.inputs)) if (isLink(value)) assert.ok(graph[value[0]], `link to missing node ${value[0]}`)
    }
    for (const targets of Object.values(entry.mapping)) {
      for (const [node, input] of targets) assert.ok(graph[node] && input in graph[node].inputs, `no input ${node}.${input}`)
    }
    assert.ok(entry.mapping.prompt.length > 0)
    assert.equal(entry.mapping.input_image.length > 0, entry.mode.startsWith('image_to_'))
  })

  test(`${entry.id}: every loader file has a pinned, hashed download`, () => {
    const listed = new Set(entry.models.map((model) => `${model.folderKind}/${model.name}`))
    for (const node of Object.values(graph)) {
      for (const [input, folder] of Object.entries(LOADER_FOLDERS[node.class_type] ?? {})) {
        assert.ok(listed.has(`${folder}/${String(node.inputs[input])}`), `no download for ${String(node.inputs[input])}`)
      }
    }
    for (const model of entry.models) {
      assert.match(model.sha256, /^[0-9a-f]{64}$/)
      assert.match(model.address, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//)
      assert.ok(model.address.endsWith(`/${model.name}`) && model.bytes > 0)
    }
  })
}
