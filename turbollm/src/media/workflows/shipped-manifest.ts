// The manifest a daemon reads its defaults from (MGWF-C-102): the one bundled into the build, or, in a test build, the
// file `MediaBootOptions.workflowManifest` names (the checks' manifest seam).
//
// The bundled manifest is a placeholder until the owner signs off the default models (SF-27): it carries the parent's
// own built-in graphs and no model files to download, so nothing changes for users until the decision record exists.
import { readFileSync } from 'node:fs'
import { type Manifest, readManifest } from './domain/manifest'
import bundled from './manifest/default-workflows.json'

export function shippedManifest(path?: string): Manifest {
  return readManifest(path ? JSON.parse(readFileSync(path, 'utf8')) : bundled)
}
