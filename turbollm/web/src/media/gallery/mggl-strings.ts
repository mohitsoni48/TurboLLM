// The gallery's own text (MGGL-C-061): the `mggl.*` keys of media-generation/gallery's Strings table, in English. A
// translation gives its catalogue of every prefix through the parent's MgenStringsProvider; gallery surfaces read every
// text through useMgglText, which falls back to the chat's and the parent's keys.
import { useCallback } from 'react'
import { useMgchText } from '../chat/mgch-strings'
import { browserLocale, fillTemplate, type MgenText } from '../mgen-strings'
import { countText, type MgglCountText } from './count-text'

export const MGGL_STRINGS: Record<string, string> = {
  'mggl.title': "Media",
  'mggl.empty': "No generated images or videos yet.",
  'mggl.no_match': "Nothing matches these filters.",
  'mggl.clear_filters': "Clear filters",
  'mggl.filter.type': "Type",
  'mggl.filter.type_all': "All",
  'mggl.filter.type_images': "Images",
  'mggl.filter.type_videos': "Videos",
  'mggl.filter.chat': "Chat",
  'mggl.filter.chat_all': "All chats",
  'mggl.result_count': "one: {count} item / other: {count} items",
  'mggl.storage': "one: {size} used by {count} item / other: {size} used by {count} items",
  'mggl.storage_remote': "one: {size} stored on {machine} ({count} item) / other: {size} stored on {machine} ({count} items)",
  'mggl.mode.text_to_image': "Text to image",
  'mggl.mode.text_to_video': "Text to video",
  'mggl.mode.image_to_image': "Image to image",
  'mggl.mode.image_to_video': "Image to video",
  'mggl.origin.api': "Made through the API",
  'mggl.origin.forwarded': "From {device}",
  'mggl.tile.label': "{type}, {mode}, {prompt}, {date}",
  'mggl.tile.duration': "one: {seconds} second / other: {seconds} seconds",
  'mggl.type.image': "image",
  'mggl.type.video': "video",
  'mggl.thumb_unavailable': "Preview unavailable",
  'mggl.action.download': "Download",
  'mggl.action.open_in_chat': "Open in chat",
  'mggl.action.delete': "Delete",
  'mggl.action.select': "Select",
  'mggl.delete.title_one': "Delete this {type}?",
  'mggl.delete.body_one': "It is also removed from \"{chat}\". This cannot be undone.",
  'mggl.delete.body_count': "one: It is also removed from {count} chat. This cannot be undone. / other: It is also removed from {count} chats. This cannot be undone.",
  'mggl.delete.body_no_chat': "This cannot be undone.",
  'mggl.delete.title_many': "one: Delete {count} item? / other: Delete {count} items?",
  'mggl.delete.body_many': "They are also removed from the chats they appear in. This cannot be undone.",
  'mggl.delete.confirm': "Delete",
  'mggl.delete.cancel': "Cancel",
  'mggl.selected_count': "one: {count} selected / other: {count} selected",
  'mggl.deleted_announce': "one: {count} deleted / other: {count} deleted",
  'mggl.viewer.type': "Type",
  'mggl.viewer.mode': "Mode",
  'mggl.viewer.prompt': "Prompt",
  'mggl.viewer.negative_prompt': "Negative prompt",
  'mggl.viewer.size': "Size",
  'mggl.viewer.length': "Length",
  'mggl.viewer.seed': "Seed",
  'mggl.viewer.steps': "Steps",
  'mggl.viewer.workflow': "Workflow",
  'mggl.viewer.chat': "Chat",
  'mggl.viewer.origin': "Source",
  'mggl.viewer.created': "Created",
  'mggl.viewer.file_size': "File size",
  'mggl.metadata_notice': "Downloaded and exported files include the prompt and workflow used to make them.",
  'mggl.export.title': "Export chat",
  'mggl.export.include_media': "Include generated media",
  'mggl.export.include_media_detail': "one: {count} file, about {size}. Uploaded attachments are never included. / other: {count} files, about {size}. Uploaded attachments are never included.",
  'mggl.export.no_media': "This chat has no generated media.",
  'mggl.export.host_unreachable': "The generated media are on {machine}, which cannot be reached. Export without them, or try again later.",
  'mggl.export.without_media': "Export without media",
  'mggl.export.start': "Export",
  'mggl.export.too_large': "one: The generated media in this chat are more than one export can hold ({size} or {count} file). Export without media, or delete some media first. / other: The generated media in this chat are more than one export can hold ({size} or {count} files). Export without media, or delete some media first.",
  'mggl.import.not_included': "Generated {type} not included in the export: {prompt}",
  'mggl.import.skipped': "one: {count} media file could not be imported and was left out. / other: {count} media files could not be imported and were left out.",
  'mggl.import.too_large': "one: This file is more than one import can hold ({size} or {count} file) and cannot be imported. / other: This file is more than one import can hold ({size} or {count} files) and cannot be imported.",
  'mggl.import.invalid': "This file is not a TurboLLM chat export.",
  'mggl.import.media_unreachable': "The media in this export are stored on {machine}, which cannot be reached now. Import without media, or try again when it can be reached.",
  'mggl.import.media_not_linked': "No TurboLLM computer is linked to store the media in this export. Import without media, or link a computer and try again.",
  'mggl.import.media_forbidden': "{machine} does not allow media from this device. Import without media, or allow media generation for this link on {machine}.",
  'mggl.import.without_media': "Import without media",
  'mggl.import.retry': "Try again",
  'mggl.import.cancel': "Cancel",
  'mggl.sidebar.more': "More actions",
  // Owner decision MGGL-R26-SF-2 (clarify of revision 26): the tile menu button's name; not yet in common.md's table.
  'mggl.tile.menu_label': "More actions for {title}",
  // Provisional keys the viewer's controls need and common.md's table does not have (SPEC-FEEDBACK gallery SF-37).
  'mggl.viewer.previous': "Previous",
  'mggl.viewer.next': "Next",
  'mggl.viewer.play': "Play",
  'mggl.viewer.pause': "Pause",
  'mggl.viewer.seek': "Position",
  'mggl.viewer.volume': "Volume",
}

/** The text of a `mggl.*`, `mgch.*` or `mgen.*` key in the catalogue in force, its placeholders filled; the English
 *  text when the catalogue lacks the key. */
export function useMgglText(): MgenText {
  const chatText = useMgchText()
  return useCallback(
    (key, values) => {
      const text = chatText(key, values)
      const english = MGGL_STRINGS[key]
      return text === key && english !== undefined ? fillTemplate(english, values) : text
    },
    [chatText],
  )
}

/** Every gallery count string goes through this one lookup, for the screen and the live region alike. */
export function useMgglCountText(): MgglCountText {
  const t = useMgglText()
  return useCallback((key, count, values = {}) => countText((raw) => t(raw), key, count, values, browserLocale()), [t])
}
