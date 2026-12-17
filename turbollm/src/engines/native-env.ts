// The environment a native engine binary (llama.cpp, koboldcpp, llamafile and their forks) is run with, in one place.
//
// Unlike Windows, the Linux and macOS dynamic loaders do not search the executable's own folder. Builds that carry
// their libraries beside the binary without a self-referential rpath need that folder on the search path: zip installs
// flatten a fork's libraries into one folder (zip-install.ts), source builds copy the CUDA runtime beside the binary
// (build-runner.ts), and Android NDK builds ship the whole runtime with no RPATH at all (GitHub #52 item 6). Launching
// (manager.ts pyEngineEnv), probing (probe.ts) and asking `ldd` what is missing (host-deps.ts) all run the same binary,
// so they share this one function: three copies drifted apart twice (the probe once lacked it, and so did ldd in the
// first version of #388), and each time a library sitting next to the binary was reported missing.
import { dirname } from 'node:path'

/** `base` with the binary's folder put first on the library search path (LD_LIBRARY_PATH, and on macOS also
 *  DYLD_LIBRARY_PATH, which dyld reads instead; not stripped by SIP, which only does that for hardened system
 *  binaries). An existing value is kept after it, and only when non-empty: glibc reads an empty entry (a bare trailing
 *  ':') as "search the current directory". Undefined on Windows, which searches the binary's folder already and
 *  inherits the daemon's environment unchanged. */
export function nativeEngineEnv(
  bin: string,
  platform: NodeJS.Platform = process.platform,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  if (platform === 'win32') return undefined
  const dir = dirname(bin)
  const env: NodeJS.ProcessEnv = { ...base }
  env.LD_LIBRARY_PATH = base.LD_LIBRARY_PATH ? `${dir}:${base.LD_LIBRARY_PATH}` : dir
  if (platform === 'darwin') env.DYLD_LIBRARY_PATH = base.DYLD_LIBRARY_PATH ? `${dir}:${base.DYLD_LIBRARY_PATH}` : dir
  return env
}
