# Stack decision

Recorded for an existing product: the stack below is what TurboLLM already ships. This file was started during
media-generation · web-typescript (implementation rev 8) and so far records only the capabilities that feature's
changes needed; earlier choices are not yet written down here.

## Stack
TurboLLM daemon and web UI. UI toolkit: React 19 (Vite). Language: TypeScript (strict). Runtime: Node.js (daemon), the
browser (web UI). Build tools: tsc, Vite, tsx.
Source: turbollm/src, turbollm/web/src

## Versions
| Part | Version (as pinned in the build files) |
|---|---|
| Node.js | >=22.13.0 (turbollm/package.json engines) |
| TypeScript | ^5.7.0 |
| hono | ^4.13.13 |
| React | ^19.0.0 |
| Vite | ^7.0.0 |
| @tanstack/react-query | ^5.101.0 |
| Vitest (web) | ^5.0.3 |
| Biome | ^2.5.15 |
| axe-core (web tests only) | 4.14.1 |

## Approval
Approved by: pending product owner

## Capabilities

### Width, height and duration of a stored video (MGEN-C-050.3, MGEN-C-108)
How: the daemon reads the container headers itself through the media store's positional reader: MP4 (ISO base media
file format: `moov` > `mvhd` for the duration, the first `vide` track's `tkhd` for the size) in
`src/media/store/mp4-facts.ts`, WebM/Matroska (Segment > Info Duration and TimecodeScale, Tracks > TrackEntry > Video
PixelWidth/PixelHeight) in `src/media/store/webm-facts.ts`. These are the two video types the output sniffer accepts
(`src/media/domain/content-type.ts`). No ffprobe or other program is needed at runtime, and no dependency was added; the
file is never loaded whole and the media data is skipped.
Evidence: `src/media/test/progress-outputs.test.ts` MGEN-C-050.3 (16x8, 2.000 s H.264 MP4 through comfy-stub); a manual
check during this pass on ffmpeg-made 24x10, 3 s files: VP9 WebM and an MP4 whose `moov` sits after `mdat`, each read
as 24x10, 3 s.

### A workflow given by a test build (MGEN-C-013.4)
How: `MediaBootOptions.workflows` (`src/media/media-boot.ts`) puts a workflow in place of its mode's built-in default
through `workflowCatalogue` (`src/media/queue/workflows.ts`); the submission intake asks the catalogue for the job's
workflow. A field the workflow does not read is listed in `ignored_fields` and not resolved, so it is never sent to the
backend.
Evidence: `src/media/test/jobs-lifecycle.test.ts` MGEN-C-013.4 (comfy-stub run).

### Chat-model requests held while the GPU is held for media generation (MGEN-C-031)
How: `src/chat/held-chat-model.ts` waits on the ComfyUI guard's `whenFree` and then on the engine manager's
`whenModalitiesKnown` (so a voice turn released at the reload reads the reloaded model's audio answer), then the request
decides on the model that came back. Chat sends, /continue, chat compact, the voice and agent-run title and memory
calls, Code session turns and compact, and the External Chat API generate use it.
Evidence: `src/media/test/gpu-model-hold-requests.test.ts`, `src/media/test/gpu-model-hold.test.ts`.

### Whether the browser runs on the daemon's computer (MGEN-C-003.8)
How: the existing `GET /api/v1/settings/network` `isHost` (`useNetworkInfo`), which the daemon answers from the same
local-request test that refuses a remote change of the ComfyUI start fields.
Evidence: `web/src/screens/SettingsScreen.media-generation.test.tsx` MGEN-C-003.8, MGEN-C-084.6.
