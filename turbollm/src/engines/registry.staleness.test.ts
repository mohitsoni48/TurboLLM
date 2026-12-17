// Auto-reprobe staleness detection (GitHub #43 follow-up): installing a fixed
// TurboLLM build does NOT retroactively fix an already-cached, mis-probed engine —
// ensureProbed() must recognize the stale signature and reprobe it automatically.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isStaleCapabilities, isStaleProbeFormat } from './registry'
import { PROBE_FORMAT } from './probe'

test('does NOT flag an engine that only has removed draft flags (genuinely old build)', () => {
  // A genuinely-old llama.cpp really supports --draft-max/--draft-min.
  // The reprobe would re-capture the same flags, so it's a no-op — don't waste ~15s.
  assert.equal(isStaleCapabilities(['--mtp-head', '--draft-max', '--draft-min'], []), false)
})

test('does NOT flag an engine carrying only one removed draft-family flag (genuinely old build)', () => {
  // Only a mis-probed *new* build has both a removed flag AND a successor flag.
  // A genuinely-old build has the removed flag but not the successor.
  assert.equal(isStaleCapabilities(['--draft'], []), false)
  assert.equal(isStaleCapabilities(['--draft-n'], []), false)
  assert.equal(isStaleCapabilities(['--draft-n-min'], []), false)
})

test('flags an engine carrying BOTH a removed AND a successor draft flag (mis-probed new build)', () => {
  // Only a mis-probed new build has both — the removed flag from old-era probing
  // and the successor from a later reprobe. This NEEDS a fresh probe.
  assert.equal(isStaleCapabilities(['--draft', '--spec-draft-n-max'], []), true)
  assert.equal(isStaleCapabilities(['--draft-max', '--draft-min', '--spec-draft-n-max', '--spec-draft-n-min'], []), true)
  assert.equal(isStaleCapabilities(['--draft', '--draft-n', '--spec-draft-n-min'], []), true)
})

test('flags the pre-existing spec-type-without-enum staleness case', () => {
  assert.equal(isStaleCapabilities(['--spec-type', '--mtp-head'], []), true)
})

test('does not flag a fresh, fully-probed modern engine', () => {
  assert.equal(
    isStaleCapabilities(
      ['--mtp-head', '--spec-draft-n-max', '--spec-draft-n-min', '--spec-type', 'spec-type:draft-mtp'],
      [{ name: '--mtp-head', kind: 'valued' }],
    ),
    false,
  )
})

test('does not flag an engine with no speculative-decoding flags at all', () => {
  assert.equal(isStaleCapabilities(['--parallel', '--cache-type-k'], []), false)
})

test('flags an engine probed before flagInfo existed (undefined), even with otherwise-modern flags', () => {
  assert.equal(
    isStaleCapabilities(['--mtp-head', '--spec-draft-n-max', '--spec-draft-n-min', '--spec-type', 'spec-type:draft-mtp'], undefined),
    true,
  )
})

test('does not flag an engine that has flagInfo, even if it is an empty array (genuinely no extra flags)', () => {
  assert.equal(isStaleCapabilities(['--parallel'], []), false)
})

// ── Probe-format stamp: a re-probe once after an upgrade that changed what the probe can read ──

test('the stored shape from before the bullet-list classifier (flagInfo present, --lazy-mode valued, no stamp) is stale', () => {
  const stored = { flags: ['--lazy-mode', '--load-mode'], flagInfo: [{ name: '--lazy-mode', kind: 'valued' as const }], probeFormat: undefined }
  assert.equal(isStaleCapabilities(stored.flags, stored.flagInfo), false) // flags alone cannot tell
  assert.equal(isStaleProbeFormat(stored.probeFormat), true)
})

test('capabilities carrying the current probe-format stamp are not stale, so a re-probe happens once, not every startup', () => {
  assert.equal(isStaleProbeFormat(PROBE_FORMAT), false)
})

test('a stamp older than the current probe format is stale; a newer one (downgrade) is left alone', () => {
  assert.equal(isStaleProbeFormat(PROBE_FORMAT - 1), true)
  assert.equal(isStaleProbeFormat(PROBE_FORMAT + 1), false)
})
