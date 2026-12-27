// Kept free of imports: the telemetry Worker bundles this through models/offload.ts and cannot load config.ts.

/** VRAM headroom slider bounds (MB) for auto-tune's spill-safety margin (see
 *  `Config.vramHeadroomMb` and `bench.ts`'s `overHeadroom`). */
export const VRAM_HEADROOM_MIN_MB = 300
export const VRAM_HEADROOM_MAX_MB = 2048
export const VRAM_HEADROOM_DEFAULT_MB = 1024
/** Special sentinel, distinct from the {@link VRAM_HEADROOM_MIN_MB}–{@link VRAM_HEADROOM_MAX_MB}
 *  safety-margin range: an explicit opt-in to let auto-tune spill PAST all VRAM headroom during
 *  its MoE hill-climb search (`bench.ts`'s `moeSearch`), trading the safety margin for a real
 *  measured tok/s gain when one exists. Founder call, 2026-07-17 (after live-testing the
 *  hill-climb unconditionally): the hill-climb must never silently override a user's configured
 *  safety margin, so it's gated on this exact value — anything in 1–299 is invalid, same as
 *  before. The Settings slider snaps straight from {@link VRAM_HEADROOM_MIN_MB} to this value. */
export const VRAM_HEADROOM_SPILL_MB = 0
