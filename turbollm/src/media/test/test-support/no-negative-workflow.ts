// The manifest workflow of CHEF-C-070 and CHEF-C-071 (checks.md contract:chef-unmapped-recorded): a text to image
// workflow `no-negative`, version 1, that leaves negative prompt unmapped, given through the workflows manifest seam
// (`MediaBootOptions.workflowManifest`) in place of the boot-time workflow list the change removes, and made ready on
// comfy-stub: its model file placed in a ComfyUI install the stub lists. Its graph and other mappings are the committed
// manifest-v1 text to image default's.
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { fixtureManifest, type Manifest, objectInfo } from '../../workflows/test/test-support/mgwf-spec'
import { ComfyInstall, manifestModels } from '../../workflows/test/test-support/workflow-world'
import { ComfyStub } from './comfy-stub'

/** A manifest default's ID is `default.<mode>` (domain/manifest.ts), so only its name and version are its own. */
export const NO_NEGATIVE = { name: 'no-negative', version: 1 } as const

/** manifest-v1 with its text to image default replaced by `no-negative`; the file's path. */
export function noNegativeManifest(): string {
  const manifest = fixtureManifest('manifest-v1.json')
  const defaults = manifest.defaults.map((entry) => {
    if (entry.id !== 'default.text_to_image') return entry
    const { negative_prompt: _unmapped, ...mapping } = entry.mapping
    return { ...entry, ...NO_NEGATIVE, mapping }
  })
  const path = join(tmpDir('tllm-chef-manifest-'), 'manifest-no-negative.json')
  writeFileAtomicSync(path, JSON.stringify({ ...manifest, defaults } satisfies Manifest))
  return path
}

export interface ReadyEngine {
  stub: ComfyStub
  install: ComfyInstall
  manifestPath: string
}

/** comfy-stub listing a ComfyUI install that holds every model file of the `no-negative` manifest; stopped when the
 *  test ends. */
export async function readyNoNegativeEngine(t: TestContext): Promise<ReadyEngine> {
  const manifestPath = noNegativeManifest()
  const install = new ComfyInstall()
  for (const model of manifestModels(fixtureManifest('manifest-v1.json'))) install.place(model)
  const stub = await new ComfyStub().serveListing(objectInfo(), install.dir).start()
  t.after(() => stub.stop())
  return { stub, install, manifestPath }
}
