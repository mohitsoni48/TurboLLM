// The English catalogue of chat-engine-fixes' page string keys (specs/chat-engine-fixes/common.md, Strings). The
// parent's MgenStringsProvider catalogue covers these keys too (mgen-strings.ts falls back to this table), so one
// provided catalogue translates them with the rest (CHEF-C-098.10).

export const CHEF_STRINGS: Record<string, string> = {
  'chef.reply.empty':
    'The model ended without an answer. It may have used its whole reply length on reasoning. Try Regenerate, or raise Max response tokens in Settings. (Assumption: wording)',
}
