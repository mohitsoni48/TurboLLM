// The ComfyUI prompt graph (API format) of each mode's built-in default workflow, filled with a job's resolved
// parameters. Node "9" saves the result, as in ComfyUI's own default workflow. Which checkpoint and nodes a user's
// install has is media-generation/workflows' concern; these graphs name ComfyUI's stock nodes only.
import { makesVideo, type Mode, takesInputImage } from '../../domain/values'

export type ComfyGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>

const CHECKPOINT = 'v1-5-pruned-emaonly.safetensors'
const FRAMES_PER_SECOND = 8

/** The graph for `mode` with `resolved` parameters; `inputImage` is the uploaded input's name in ComfyUI. */
export function promptGraph(mode: Mode, resolved: Record<string, unknown>, inputImage: string | null): ComfyGraph {
  const steps = Number(resolved.steps)
  const graph: ComfyGraph = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: CHECKPOINT } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: String(resolved.prompt ?? ''), clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: String(resolved.negative_prompt ?? ''), clip: ['4', 1] } },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: resolved.seed,
        steps,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: takesInputImage(mode) ? 0.75 : 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  }
  graph['5'] = latentNode(mode, resolved, inputImage, graph)
  graph['9'] = makesVideo(mode)
    ? { class_type: 'SaveAnimatedWEBP', inputs: { images: ['8', 0], filename_prefix: 'TurboLLM', fps: FRAMES_PER_SECOND, lossless: false, quality: 90, method: 'default' } }
    : { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'TurboLLM' } }
  return graph
}

function latentNode(mode: Mode, resolved: Record<string, unknown>, inputImage: string | null, graph: ComfyGraph): ComfyGraph[string] {
  const frames = makesVideo(mode) ? Math.max(1, Number(resolved.length_s) * FRAMES_PER_SECOND) : 1
  if (!takesInputImage(mode) || inputImage === null) {
    return { class_type: 'EmptyLatentImage', inputs: { width: resolved.width, height: resolved.height, batch_size: frames } }
  }
  graph['10'] = { class_type: 'LoadImage', inputs: { image: inputImage } }
  graph['11'] = { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['4', 2] } }
  return { class_type: 'RepeatLatentBatch', inputs: { samples: ['11', 0], amount: frames } }
}
