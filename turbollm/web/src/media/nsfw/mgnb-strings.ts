// media-generation/nsfw-blur's own text (MGNB-C-107, MGNB-C-013.4): the `mgnb.*` keys of its Strings table, in English.
// A translation gives its catalogue of every prefix through the parent's MgenStringsProvider; every blur surface and
// the setting read their text through useMgnbText, which falls back to the parent's keys.
import { useCallback } from 'react'
import { fillTemplate, type MgenText, useMgenText } from '../mgen-strings'

export const MGNB_STRINGS: Record<string, string> = {
  'mgnb.settings.blur': 'Blur NSFW results',
  'mgnb.settings.blur_help':
    'Images and videos that an on-device check flags are blurred until you choose to show them. Nothing is blocked, and nothing leaves this computer for the check.',
  'mgnb.settings.blur_help_forwarded':
    'Images and videos that the on-device check on {machine} flags are blurred until you choose to show them. Nothing is blocked, and nothing leaves your own computers for the check.',
  'mgnb.settings.classifier_state': 'On-device check: {state}',
  'mgnb.settings.classifier_state_host': 'On-device check on {machine}: {state}',
  'mgnb.state.off': 'off, because blur is off',
  'mgnb.state.ready': 'ready',
  'mgnb.state.checking': 'checking earlier items, {count} left',
  'mgnb.state.unavailable': 'unavailable, so new results are blurred as not checked',
  'mgnb.state.unreachable': 'not known while {machine} cannot be reached',
  'mgnb.overlay.flagged': 'May contain sensitive content',
  'mgnb.overlay.unchecked': 'Could not be checked',
  'mgnb.overlay.pending': 'Checking…',
  'mgnb.overlay.preview': 'Preview hidden while blur is on',
  'mgnb.action.reveal': 'Show',
  'mgnb.action.hide': 'Hide again',
  'mgnb.a11y.hidden': '{type} hidden: {reason}',
  'mgnb.a11y.type_image': 'Image',
  'mgnb.a11y.type_video': 'Video',
}

/** The value `value:mgnb.blur.strength`: the blur radius as a share of the item's shorter displayed side. */
export const BLUR_STRENGTH = 0.08

/** The text of an `mgnb.*` key (or a parent key) in the catalogue in force, its placeholders filled; the English text
 *  when the catalogue lacks the key. */
export function useMgnbText(): MgenText {
  const parentText = useMgenText()
  return useCallback(
    (key, values) => {
      const text = parentText(key, values)
      return text === key && MGNB_STRINGS[key] !== undefined ? fillTemplate(MGNB_STRINGS[key], values) : text
    },
    [parentText],
  )
}

/** The accessible name of a blurred item: its type and its overlay's text, nothing of what it shows (MGNB-C-013.1). */
export function hiddenName(t: MgenText, media: 'image' | 'video', overlayKey: string): string {
  return t('mgnb.a11y.hidden', { type: t(`mgnb.a11y.type_${media}`), reason: t(overlayKey) })
}
