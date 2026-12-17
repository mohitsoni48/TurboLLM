// Files kept in a chat folder (GitHub #341). Types only: the limits' numbers live in file-type-policy.ts.

export type FolderFileKind = 'text' | 'image' | 'pdf'

export interface FolderFile {
  id: string
  folderId: string
  name: string
  kind: FolderFileKind
  ext: string
  mime: string
  sizeBytes: number
  createdAt: string
}

export interface FolderFileLimits {
  maxFiles: number
  maxFolderBytes: number
  maxBytesByKind: Record<FolderFileKind, number>
  /** Every extension (lowercase, no dot) a folder may keep, for the upload picker. */
  acceptedExts: string[]
}

export interface FolderFilesList {
  files: FolderFile[]
  totalBytes: number
  limits: FolderFileLimits
}

export type FolderFileRefusal =
  | 'type_not_allowed'
  | 'not_utf8_text'
  | 'content_mismatch'
  | 'file_too_large'
  | 'folder_full'
  | 'folder_too_large'
  | 'name_conflict'
  | 'folder_gone'
  | 'write_failed'

export interface FolderFilesUploadResult {
  stored: FolderFile[]
  refused: Array<{ name: string; reason: FolderFileRefusal; message: string }>
}

/** What deleting a folder would touch, counted by the server for the confirm dialog. */
export interface FolderDeletePreview {
  chats: number
  files: number
}
