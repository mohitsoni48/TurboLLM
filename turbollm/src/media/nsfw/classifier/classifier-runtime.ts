// The classifier port (plan section 2 and 5.4): the judge worker hands it decoded frames and reads one score per frame.
// The shipped runtime is onnx-classifier.ts; tests hand the boot seam a fake. The install check (classifier-install.ts)
// runs before any load, so a missing or changed model file never reaches a runtime.

/** A decoded frame at the model's input size: raw pixels, three (RGB) or four (RGBA) channels per pixel. */
export interface RgbFrame {
  width: number
  height: number
  data: Uint8Array
}

/** The install manifest beside the model file (`<install>/nsfw/classifier.json`). */
export interface ClassifierManifest {
  version: string
  /** The model file's name in the same folder. */
  model: string
  /** SHA-256 of the model file, hex. */
  sha256: string
  /** The side of the square frame the model takes. */
  input_size: number
  /** Which output classes make up the score (`score`), and any others the model names. */
  classes: Record<string, string[]>
}

export interface LoadedClassifier {
  /** The frame's score from 0 to 1; rejects when `signal` aborts. */
  score(frame: RgbFrame, signal?: AbortSignal): Promise<number>
  unload(): Promise<void>
}

export interface ClassifierRuntime {
  load(modelPath: string, manifest: ClassifierManifest): Promise<LoadedClassifier>
}
