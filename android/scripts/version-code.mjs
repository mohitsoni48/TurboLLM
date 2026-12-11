// The single Android version-code rule (architecture section 3).
// code = block * 10000 + slot, block = major*10000 + minor*100 + patch.
//   release: the version's own block, slots 9000-9999
//   testing: the next patch's block (block + 1), slots 1-8999
// Pure functions: no files, no environment, no network, no counters.

const SLOT_SPAN = 10000;
const RELEASE_SLOTS = { min: 9000, max: 9999 };
const TESTING_SLOTS = { min: 1, max: 8999 };
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

function blockOf(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`Version must be X.Y.Z, got "${version}"`);
  const [major, minor, patch] = match.slice(1).map(Number);
  return major * 10000 + minor * 100 + patch;
}

function nextSlot(usedCodes, block, { min, max }) {
  const slots = usedCodes
    .filter((code) => Math.floor(code / SLOT_SPAN) === block)
    .map((code) => code % SLOT_SPAN)
    .filter((slot) => slot >= min && slot <= max);
  const slot = slots.length === 0 ? min : Math.max(...slots) + 1;
  if (slot > max) {
    throw new Error(`Version-code band is full for block ${block} (slots ${min}-${max})`);
  }
  return block * SLOT_SPAN + slot;
}

export function versionCodeFor({ version, channel, usedCodes = [] }) {
  const block = blockOf(version);
  if (channel === 'testing') {
    return nextSlot(usedCodes, block + 1, TESTING_SLOTS);
  }
  if (channel !== 'release') {
    throw new Error(`Channel must be "release" or "testing", got "${channel}"`);
  }
  const code = nextSlot(usedCodes, block, RELEASE_SLOTS);
  const highest = Math.max(0, ...usedCodes);
  if (code < highest) {
    throw new Error(`Release code ${code} would sit below the already used code ${highest}`);
  }
  return code;
}

export function bandOf(code, version) {
  const block = blockOf(version);
  const codeBlock = Math.floor(code / SLOT_SPAN);
  const slot = code % SLOT_SPAN;
  if (codeBlock === block && slot >= RELEASE_SLOTS.min) return 'release';
  if (codeBlock === block + 1 && slot >= TESTING_SLOTS.min && slot <= TESTING_SLOTS.max) return 'testing';
  return 'foreign';
}
