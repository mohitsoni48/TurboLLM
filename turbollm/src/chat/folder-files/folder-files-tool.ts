// read_folder_file (GitHub #341): a chat tool, built per turn (ADR-232), that lets the model read a file the user
// added to the chat's folder. Its description carries the folder's file list, so wherever the tool is not offered the
// list is not either. It reads through a narrow reader that FolderFileService satisfies structurally.
import type { FolderFile, FolderFilesList } from '../../contract/folder-files'
import type { ToolDefinition } from '../../tools/tool-registry'
import type { TurnTool } from '../../tools/turn-tool'
import { isControl, isInvisibleOrSeparator } from '../../util/invisible-chars'
import { formatFileSize } from './file-type-policy'

export const READ_FOLDER_FILE = 'read_folder_file'

export const READ_FOLDER_FILE_UNAVAILABLE = 'Error: read_folder_file only works in a chat that is in a folder with files.'

/** What the tool needs from the folder-file store: the folder's files, and one file's text for the model. */
export interface FolderFileReader {
  list(folderId: string): FolderFilesList | null
  readForModel(folderId: string, name: string, window: { offset?: number; limit?: number }, budgetChars: number): Promise<string>
}

const PURPOSE = "Read a file the user added to this chat's folder."
const PAGING_RULE = 'Long files come back in pieces: call again with the offset the result names.'
const NAME_REQUIRED = 'Error: name is required.'

const PARAMETERS = {
  type: 'object',
  properties: {
    name: { type: 'string', description: "The file's name, exactly as listed." },
    offset: { type: 'integer', minimum: 1, description: 'First line to read (default 1).' },
    limit: { type: 'integer', minimum: 1, description: 'How many lines (default: as many as fit).' },
  },
  required: ['name'],
}

/** The catalog entry (GET /api/v1/tools): the same tool, with no folder's file list. */
export const READ_FOLDER_FILE_CATALOG_TOOL: ToolDefinition = readFolderFileDefinition(`${PURPOSE}\n${PAGING_RULE}`)

/** The tool for one turn of a chat in `folder`, or undefined when the chat is in no folder or its folder has no files. */
export function folderFilesTurnTool(o: {
  service: FolderFileReader
  folder: { id: string; name: string } | null
  budgetChars: () => number
}): TurnTool | undefined {
  const { service, folder, budgetChars } = o
  if (!folder) return undefined
  const files = service.list(folder.id)?.files ?? []
  if (files.length === 0) return undefined
  return {
    name: READ_FOLDER_FILE,
    definition: () => readFolderFileDefinition(folderDescription(folder.name, files)),
    run: async (args) => {
      if (typeof args.name !== 'string' || args.name === '') return { result: NAME_REQUIRED }
      const offset = positiveInteger(args.offset)
      const limit = positiveInteger(args.limit)
      if (offset === null) return { result: notAPositiveInteger('offset', args.offset) }
      if (limit === null) return { result: notAPositiveInteger('limit', args.limit) }
      const window = { offset, limit }
      return { result: await service.readForModel(folder.id, args.name, window, budgetChars()) }
    },
  }
}

function readFolderFileDefinition(description: string): ToolDefinition {
  return { type: 'function', function: { name: READ_FOLDER_FILE, description, parameters: PARAMETERS } }
}

function folderDescription(folderName: string, files: FolderFile[]): string {
  const listing = files.map((f) => `- ${modelSafe(f.name)} (${f.kind}, ${formatFileSize(f.sizeBytes)})`)
  return [`${PURPOSE} Files in this chat's folder "${modelSafe(folderName)}":`, ...listing, PAGING_RULE].join('\n')
}

/** User text going into a model-facing string: no control, format (bidi) or line/paragraph separator characters, so
 *  no line break can forge a listing line and no override can disguise a name (the set downloadFileName strips).
 *  Code-point checks, not a Unicode-property regex: nodejs-mobile cannot parse one (no-unicode-property-regex.test). */
function modelSafe(userText: string): string {
  return Array.from(userText, (ch) => (isControl(ch) || isInvisibleOrSeparator(ch) ? '' : ch)).join('')
}

/** A window argument: undefined when absent, null when present but not a positive whole number. A number written as a
 *  string (`"offset": "201"`) is read as that number: models send them, and ignoring one silently re-read line 1, so a
 *  model paging through a file could loop. */
function positiveInteger(value: unknown): number | undefined | null {
  if (value === undefined || value === null) return undefined
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value
  return Number.isInteger(n) && (n as number) > 0 ? (n as number) : null
}

function notAPositiveInteger(name: string, value: unknown): string {
  return `Error: ${name} must be a positive whole number (got ${JSON.stringify(value)}). Call read_folder_file again with ${name} as a number, or without it.`
}
