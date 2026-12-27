// The manifest a daemon reads its defaults from (MGWF-C-102): the one bundled into the build, or, in a test build, the
// file `MediaBootOptions.workflowManifest` names (the checks' manifest seam).
//
// The bundled defaults are Z-Image Turbo (text to image), FLUX.2 klein 4B (image to image) and Wan 2.2 TI2V 5B (both
// video modes), with settings from ComfyUI's official templates and Apache-2.0 files pinned to a repository commit.
// They have not been rendered on reference hardware and the decision record is not signed (SF-27, MGWF-C-004).
import { readFileSync } from 'node:fs'
import { type Manifest, readManifest } from './domain/manifest'
import bundled from './manifest/default-workflows.json'

export function shippedManifest(path?: string): Manifest {
  return readManifest(path ? JSON.parse(readFileSync(path, 'utf8')) : bundled)
}
