const LEADING_MTP = /^mtp(?=[-_.]|$)/i
const COMPANION_TOKEN = /(?:^|[-_.])(?:draft|drafter|dflash|eagle3|mtp[-_]assistant)(?=[-_.]|$)/i

/** Whether a GGUF is named as a speculative-decoding companion: a draft model or an MTP head, which speeds a model up
 *  and cannot chat on its own. Matched narrowly, since a false match takes a real model out of the automatic pick: a
 *  bare "mtp" later in a name is a full model with its head built in, and "eagle" alone is also a family of chat models. */
export function isSpeculativeCompanion(fileName: string): boolean {
  const stem = fileName.slice(fileName.lastIndexOf('/') + 1).replace(/\.gguf$/i, '')
  return LEADING_MTP.test(stem) || COMPANION_TOKEN.test(stem)
}
