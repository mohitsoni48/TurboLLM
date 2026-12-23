// The manifest workflow of CHEF-C-070 and CHEF-C-071 (checks.md contract:chef-unmapped-recorded): a text to image
// workflow `no-negative`, version 1, that leaves negative prompt unmapped, given through the workflows manifest seam
// (`MediaBootOptions.workflowManifest`) in place of the boot-time workflow list the change removes, and made ready on
// comfy-stub: its model file placed in a ComfyUI install the stub lists. Its graph and other mappings are the committed
// manifest-v1 text to image default's. The parent tests moved to the manifest seam (CHEF-C-070.3) give the workflow
// their own name and version, and a steps default where they assert one.
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { fixtureManifest, type Graph, type Manifest, type ManifestEntry, objectInfo } from '../../workflows/test/test-support/mgwf-spec'
import { ComfyInstall, manifestModels } from '../../workflows/test/test-support/workflow-world'
import { ComfyStub } from './comfy-stub'

/** The ID the manifest format allows for the text to image default: `default.<mode>` (domain/manifest.ts). */
export const TEXT_TO_IMAGE_DEFAULT_ID = 'default.text_to_image'

/** A manifest default's ID is `default.<mode>` (domain/manifest.ts), so only its name and version are its own. */
export const NO_NEGATIVE = { name: 'no-negative', version: 1 } as const

/** The text to image default's own name and version and, when given, the steps value of its graph (the steps default
 *  a job that names none resolves to). */
export interface NoNegativeWorkflow {
  name: string
  version: number | string
  steps?: number
}

/** manifest-v1 with its text to image default replaced by `workflow`, which leaves negative prompt unmapped; the
 *  file's path. */
export function noNegativeManifest(workflow: NoNegativeWorkflow = NO_NEGATIVE): string {
  const manifest = fixtureManifest('manifest-v1.json')
  const defaults = manifest.defaults.map((entry) => {
    if (entry.id !== TEXT_TO_IMAGE_DEFAULT_ID) return entry
    const { negative_prompt: _unmapped, ...mapping } = entry.mapping
    return { ...entry, name: workflow.name, version: Number(workflow.version), graph: withSteps(entry, workflow.steps), mapping }
  })
  const path = join(tmpDir('tllm-chef-manifest-'), 'manifest-no-negative.json')
  writeFileAtomicSync(path, JSON.stringify({ ...manifest, defaults } satisfies Manifest))
  return path
}

function withSteps(entry: ManifestEntry, steps: number | undefined): Graph {
  if (steps === undefined) return entry.graph
  const graph = structuredClone(entry.graph)
  for (const [node, input] of entry.mapping.steps ?? []) graph[node].inputs[input] = steps
  return graph
}

export interface ReadyEngine {
  stub: ComfyStub
  install: ComfyInstall
  manifestPath: string
}

/** comfy-stub listing a ComfyUI install that holds every model file of the manifest with `workflow`; stopped when the
 *  test ends. */
export async function readyNoNegativeEngine(t: TestContext, workflow: NoNegativeWorkflow = NO_NEGATIVE): Promise<ReadyEngine> {
  const manifestPath = noNegativeManifest(workflow)
  const install = new ComfyInstall()
  for (const model of manifestModels(fixtureManifest('manifest-v1.json'))) install.place(model)
  const stub = await new ComfyStub().serveListing(objectInfo(), install.dir).start()
  t.after(() => stub.stop())
  return { stub, install, manifestPath }
}
