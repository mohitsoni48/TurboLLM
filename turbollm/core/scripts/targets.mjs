// The one table of npm targets for the native core (rust-core plan P-9). The build, stage and
// publish scripts and the CI workflow test read it; src/native/load.ts's SUPPORTED_TARGETS must
// list the same suffixes in the same order (load.test.ts checks).
//
// suffix: the npm package suffix and the `.node` file infix (`@turbollm/core-<suffix>`).
// os, cpu, libc: the platform package's package.json fields (libc only narrows Linux).
// runner: the GitHub-hosted runner that builds this target natively, or the cross-build host (core-build.yml's
// node-addon matrix must name the same runner; workflows.test.ts checks).

// ci: how core-build.yml's node-addon job builds and tests the target. crossBuild: 'zig' (cargo-zigbuild, glibc targets
// against GLIBC_FLOOR, musl with -crt-static) or 'ndk'; tests: 'host' (on the runner itself), 'alpine' (in a
// node:22-alpine container on the same-arch runner) or 'none' (build only: the runner cannot execute the binary);
// nodeArch: the Node the runner installs to load the binary, when it is not the runner's own.
export const NPM_TARGETS = Object.freeze([
  { suffix: 'win32-x64-msvc', triple: 'x86_64-pc-windows-msvc', os: 'win32', cpu: 'x64', libc: null, runner: 'windows-latest', ci: { tests: 'host' } },
  // Native Windows on Arm runner. Fallback if it is ever unavailable: build only, cross from windows-latest.
  { suffix: 'win32-arm64-msvc', triple: 'aarch64-pc-windows-msvc', os: 'win32', cpu: 'arm64', libc: null, runner: 'windows-11-arm', ci: { tests: 'host' } },
  // Cross-built on Apple silicon; the tests run under Rosetta with an x64 Node. Fallback if a runner image ever lacks
  // Rosetta: tests 'none'.
  { suffix: 'darwin-x64', triple: 'x86_64-apple-darwin', os: 'darwin', cpu: 'x64', libc: null, runner: 'macos-latest', ci: { tests: 'host', nodeArch: 'x64' } },
  { suffix: 'darwin-arm64', triple: 'aarch64-apple-darwin', os: 'darwin', cpu: 'arm64', libc: null, runner: 'macos-latest', ci: { tests: 'host' } },
  { suffix: 'linux-x64-gnu', triple: 'x86_64-unknown-linux-gnu', os: 'linux', cpu: 'x64', libc: 'glibc', runner: 'ubuntu-latest', ci: { tests: 'host', crossBuild: 'zig' } },
  { suffix: 'linux-arm64-gnu', triple: 'aarch64-unknown-linux-gnu', os: 'linux', cpu: 'arm64', libc: 'glibc', runner: 'ubuntu-24.04-arm', ci: { tests: 'host', crossBuild: 'zig' } },
  { suffix: 'linux-x64-musl', triple: 'x86_64-unknown-linux-musl', os: 'linux', cpu: 'x64', libc: 'musl', runner: 'ubuntu-latest', ci: { tests: 'alpine', crossBuild: 'zig' } },
  { suffix: 'linux-arm64-musl', triple: 'aarch64-unknown-linux-musl', os: 'linux', cpu: 'arm64', libc: 'musl', runner: 'ubuntu-24.04-arm', ci: { tests: 'alpine', crossBuild: 'zig' } },
  // Termux (npm path): links no libnode.so; on a phone only (Z-7).
  { suffix: 'android-arm64', triple: 'aarch64-linux-android', os: 'android', cpu: 'arm64', libc: null, runner: 'ubuntu-latest', ci: { tests: 'none', crossBuild: 'ndk' } },
])

/**
 * The targets a PR builds: the binaries ci.yml's test jobs load on their runners (ubuntu, windows and macos-latest).
 * Every other target is built only by the release and the release rehearsal (workflows.test.ts checks the lists).
 * macOS has its own list and its own build job, so that a missing macOS runner holds up only the macOS tests.
 */
export const PR_CHECK_TARGETS = Object.freeze(['win32-x64-msvc', 'linux-x64-gnu'])
export const MACOS_PR_CHECK_TARGETS = Object.freeze(['darwin-arm64'])

/** core-build.yml's node-addon matrix `include` for these targets, in the key names its steps read. */
export function nodeAddonMatrix(targets) {
  return targets.map(({ suffix, triple, runner, ci }) => ({
    target: suffix,
    triple,
    runner,
    tests: ci.tests,
    ...(ci.crossBuild && { [ci.crossBuild]: true }),
    ...(ci.nodeArch && { 'node-arch': ci.nodeArch }),
  }))
}

/** The oldest glibc a linux-*-gnu binary may need (arch 2.7); `cargo xtask check-glibc --max` enforces it in CI. */
export const GLIBC_FLOOR = '2.28'

/**
 * The --target cargo-zigbuild gets for a Linux target: a glibc target carries the floor as a suffix, which zig reads
 * as the glibc version to link against; musl has no version to pin.
 */
export function crossCompileTriple(target) {
  return target.libc === 'glibc' ? `${target.triple}.${GLIBC_FLOOR}` : target.triple
}

/** The target this machine runs, or undefined when no npm target matches it. */
export function hostTarget() {
  const libc = process.platform === 'linux' ? hostLibc() : null
  return NPM_TARGETS.find((t) => t.os === process.platform && t.cpu === process.arch && t.libc === libc)
}

function hostLibc() {
  return process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'
}

/** The npm package that ships one target's binary. */
export function platformPackageName(suffix) {
  return `@turbollm/core-${suffix}`
}

/** The binary's file name, in the CI artifact and in the platform package. */
export function binaryFileName(suffix) {
  return `turbollm-core.${suffix}.node`
}
