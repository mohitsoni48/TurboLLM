// The gallery's Values table (specs/media-generation/gallery/common.md) and the address lifetimes of SF-4.

export const GALLERY_VALUES = {
  /** `value:mggl.page_size`: tiles per listing page. */
  pageSize: 60,
  /** `value:mggl.thumb.max_side`: longest side of a thumbnail, in pixels. */
  thumbMaxSide: 512,
  /** `value:mggl.import.max_bytes`: largest with-media export, written or accepted, and largest unpacked total. */
  importMaxBytes: 4_294_967_296,
  /** `value:mggl.import.max_entries`: most entries in one with-media export. */
  importMaxEntries: 1000,
  /** The largest JSON chat file an import reads (SF-17). */
  jsonImportMaxBytes: 64 * 1024 * 1024,
  /** SF-4: a download address is used once and lives 60 s. */
  downloadAddressMs: 60_000,
  /** SF-4: a view address may be reused for 10 minutes. */
  viewAddressMs: 600_000,
  /** The largest picture a thumbnail is decoded from (MGGL-C-102: decoded with a pixel limit). */
  thumbMaxSourcePixels: 64 * 1024 * 1024,
} as const

/** The entry name of the chat file in a with-media export (MGGL-C-105). */
export const CHAT_ENTRY = 'chat.turbollm-chat.json'
