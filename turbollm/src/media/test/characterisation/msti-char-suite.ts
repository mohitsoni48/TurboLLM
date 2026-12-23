// The characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-001.2, MSTI-C-107): today's outcomes of
// the media store, its delete paths, its three serve routes, the API's delete and visibility, and the chat and gallery
// screens, pinned before the store is refactored. It runs green on `base` and must stay green, unchanged, on every
// commit after `pinned` (inspect:msti-characterisation-first, inspect:msti-characterisation-unchanged).
//
// base: 4b04a399
// pinned: the commit that added this file (`git log --diff-filter=A --format=%H -- <this file>`); every file listed
//   below was added in that same commit, and none changes after it.
//
// Run, from turbollm/:
//   TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/characterisation/*.test.ts
//   TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=0 src/media/test/characterisation/msti-char-memory.measure.ts
//   cd web && TURBOLLM_CORE_PATH=<core> npx playwright test --config e2e/msti/test/playwright.msti.config.ts msti-char-
// The browser checks need Chrome and ffmpeg (video-seek.mp4); the memory measure writes a 1 GiB file.

export const CHARACTERISATION_BASE = '4b04a399'

/** Every file of the suite, relative to turbollm/. */
export const CHARACTERISATION_FILES = [
  'src/media/test/characterisation/msti-char-suite.ts',
  'src/media/test/characterisation/msti-char-store.test.ts',
  'src/media/test/characterisation/msti-char-delete.test.ts',
  'src/media/test/characterisation/msti-char-serve.test.ts',
  'src/media/test/characterisation/msti-char-api.test.ts',
  'src/media/test/characterisation/msti-char-memory.measure.ts',
  'src/media/test/characterisation/test-support/char-checks.ts',
  'src/media/test/characterisation/test-support/char-deletes.ts',
  'web/e2e/msti/test/msti-char-chat.e2e.ts',
  'web/e2e/msti/test/msti-char-gallery.e2e.ts',
] as const

/** The checks that reach the daemon or the browser UI, by file (the files above that hold tests). */
export const CHARACTERISATION_CHECK_FILES = CHARACTERISATION_FILES.filter((file) => /\.(test|measure|e2e)\.ts$/.test(file))
