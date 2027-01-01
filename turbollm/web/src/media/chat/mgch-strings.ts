// The chat side's own text (MGCH-C-070): the `mgch.*` keys of media-generation/chat's Strings table, in English. A
// translation gives its catalogue of both prefixes through the parent's MgenStringsProvider; the chat surfaces read
// every text through useMgchText, never as a literal.
import { useCallback } from 'react'
import { fillTemplate, type MgenText, useMgenText } from '../mgen-strings'

export const MGCH_STRINGS: Record<string, string> = {
  'mgch.command.image': "/image",
  'mgch.command.image_hint': "Generate an image from a prompt (attach an image to edit it)",
  'mgch.command.video': "/video",
  'mgch.command.video_hint': "Generate a video from a prompt (attach an image to animate it)",
  'mgch.command.needs_prompt': "Add a prompt after {command}.",
  'mgch.input.one_image': "Use one input image. Remove the others or pick one.",
  'mgch.panel.open': "Generate image or video",
  'mgch.panel.mode_image': "Image",
  'mgch.panel.mode_video': "Video",
  'mgch.panel.prompt': "Prompt",
  'mgch.panel.size': "Aspect ratio or size",
  'mgch.panel.length': "Length (seconds)",
  'mgch.panel.input_image': "Input image (optional)",
  'mgch.panel.input_add': "Add an image",
  'mgch.panel.input_remove': "Remove input image",
  'mgch.panel.advanced': "Advanced",
  'mgch.panel.seed': "Seed",
  'mgch.panel.seed_random': "Random",
  'mgch.panel.steps': "Steps",
  'mgch.panel.negative_prompt': "Negative prompt",
  'mgch.panel.workflow': "Model or workflow",
  'mgch.panel.field_unused': "Not used by this workflow",
  'mgch.panel.generate': "Generate",
  'mgch.panel.close': "Close",
  'mgch.card.cancel': "Cancel",
  'mgch.card.retry': "Retry",
  'mgch.card.percent': "{percent}%",
  'mgch.card.preview_alt': "Live preview of the {kind} being generated",
  'mgch.card.title_image': "Generating an image",
  'mgch.card.title_video': "Generating a video",
  'mgch.card.title_image_done': "Image",
  'mgch.card.title_video_done': "Video",
  'mgch.result.image_alt': "Generated image: {prompt}",
  'mgch.result.video_label': "Generated video: {prompt}",
  'mgch.result.details': "Details",
  'mgch.result.details_failed': "Could not load the details. Select Details to try again.",
  'mgch.result.use_as_input': "Use as input",
  'mgch.tool.approval_image': "Generate an image: {prompt}",
  'mgch.tool.approval_video': "Generate a video: {prompt}",
  'mgch.tool.approval_edit': "Edit an image: {prompt}",
  'mgch.tool.approval_animate': "Animate an image: {prompt}",
  'mgch.tool.not_run_expired': "Not run (expired)",
  'mgch.tool.not_run_declined': "Not run (declined)",
  'mgch.tool.not_run_stopped': "Not run (stopped)",
  'mgch.wait.failed_ahead': "A generation ahead of this message failed: {reason}",
  'mgch.skill.reserved_id': "\"{id}\" is reserved for the /{id} command. Choose another skill ID.",
}

/** The text of an `mgch.*` or `mgen.*` key in the catalogue in force, its placeholders filled; the English text when
 *  the catalogue lacks the key. */
export function useMgchText(): MgenText {
  const mgenText = useMgenText()
  return useCallback((key, values) => {
    const text = mgenText(key, values)
    const english = MGCH_STRINGS[key]
    return text === key && english !== undefined ? fillTemplate(english, values) : text
  }, [mgenText])
}
