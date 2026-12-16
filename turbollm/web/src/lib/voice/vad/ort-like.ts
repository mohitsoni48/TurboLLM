// The slice of onnxruntime-web the speech-detection wrappers use. The worker hands in the real runtime; tests hand in
// fakes, so no file a unit test imports has to load the WASM runtime.

export interface OrtTensorLike {
  readonly data: unknown
  readonly dims: readonly number[]
}

export interface OrtSessionLike {
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>
}

export interface OrtRuntimeLike {
  /** An inference session for the model at [url] (same-origin in the worker). */
  createSession(url: string): Promise<OrtSessionLike>
  tensor(type: 'float32', data: Float32Array, dims: number[]): OrtTensorLike
  tensor(type: 'int64', data: BigInt64Array, dims: number[]): OrtTensorLike
}

/** The first value of a model output that must be a float32 tensor. */
export function firstFloat(output: OrtTensorLike | undefined, name: string): number {
  if (!(output?.data instanceof Float32Array) || output.data.length === 0) {
    throw new Error(`the model gave no float32 output named ${name}`)
  }
  return output.data[0]
}
