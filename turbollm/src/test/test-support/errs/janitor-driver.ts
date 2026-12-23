// The chat DB fixture of checks.md (Harness): message rows written straight into a real chat database (the only way to
// store an attachments value a chat write never produces), attachment files with set ages in its attachment folder,
// and one attachment cleanup run (AttachmentJanitor, wired as the daemon wires it in boot.ts: info lines through
// `log` on standard output, failures through `warn` on standard error) with recording media, folder-file and
// thumbnail sweeps. Rows of errs_attachment_collect cases name files `f1.png`...; the store only keeps files named by
// a 64-digit hex id, so each case name maps to one such name. A malformed value also carries the planted contents.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { AttachmentJanitor, type AttachmentJanitorDeps, type AttachmentJanitorSummary } from '../../../chat/attachment-janitor'
import { ConversationStore } from '../../../chat/db'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { PLANTED } from './warn-lines'

export interface CaseRow {
  id: string
  attachments: string
  local: boolean
}

export interface CaseFile {
  name: string
  age_s: number
}

export interface CollectInput {
  rows: CaseRow[]
  files: CaseFile[]
  grace_s: number
}

export interface CollectExpect {
  deleted: string[]
  warned: string[]
  unchanged: string[]
  sweeps_ran: boolean
}

/** The stored file name standing for a case's `f1.png`. */
export function storedName(caseName: string): string {
  const [stem, extension] = caseName.split('.')
  return `${createHash('sha256').update(stem).digest('hex')}.${extension}`
}

/** `text` with every `attachment:<case name>` naming the stored file instead. */
function withStoredNames(text: string): string {
  return text.replace(/attachment:(f\d+\.png)/g, (_, name: string) => `attachment:${storedName(name)}`)
}

/** A malformed value with the planted contents inside it, kept malformed of the same kind. */
export function withPlantedContents(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text)
    if (Array.isArray(parsed)) return JSON.stringify([PLANTED.content, ...parsed])
    if (parsed !== null && typeof parsed === 'object') return JSON.stringify({ [PLANTED.content]: 1, ...parsed })
    return `${text} ${PLANTED.content}`
  } catch {
    return `${text} "${PLANTED.content}"`
  }
}

export class JanitorFixture {
  readonly sweeps = { media: 0, folderFiles: 0, thumbnails: 0 }
  /** The attachments text written for each row, as stored. */
  readonly written = new Map<string, string>()
  private readonly conversationId: string
  private seq = 0

  private constructor(
    readonly dir: string,
    readonly store: ConversationStore,
    private readonly graceS: number,
  ) {
    this.conversationId = store.createConversation().id
  }

  /** A store holding `input`'s rows and files; rows named in `malformed` carry the planted contents. */
  static create(input: CollectInput, malformed: readonly string[] = []): JanitorFixture {
    const dir = tmpDir('tllm-errs-janitor-')
    const fixture = new JanitorFixture(dir, new ConversationStore(dir), input.grace_s)
    for (const row of input.rows) fixture.writeRow(row, malformed.includes(row.id))
    for (const file of input.files) fixture.plantAttachmentFile(file)
    return fixture
  }

  writeRow(row: CaseRow, plantContents = false): void {
    const text = withStoredNames(plantContents ? withPlantedContents(row.attachments) : row.attachments)
    const scope = row.local ? { tenant: 'local', owner: 'default' } : { tenant: 'acme', owner: 'bob' }
    this.store.handle
      .prepare('INSERT INTO messages (id,conv_id,seq,role,content,attachments,stats,created_at,tenant,owner) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(row.id, this.conversationId, ++this.seq, 'user', `message ${row.id}`, text, '{}', new Date().toISOString(), scope.tenant, scope.owner)
    this.written.set(row.id, text)
  }

  /** The row's attachments value set to `text` (a repair). */
  repairRow(id: string, text: string): void {
    const stored = withStoredNames(text)
    this.store.handle.prepare('UPDATE messages SET attachments = ? WHERE id = ?').run(stored, id)
    this.written.set(id, stored)
  }

  deleteRow(id: string): void {
    this.store.handle.prepare('DELETE FROM messages WHERE id = ?').run(id)
    this.written.delete(id)
  }

  plantAttachmentFile(file: CaseFile): void {
    const folder = join(this.dir, 'attachments')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, storedName(file.name))
    writeFileAtomicSync(path, `bytes of ${file.name}`)
    const at = (Date.now() - file.age_s * 1000) / 1000
    utimesSync(path, at, at)
  }

  /** The case names of the attachment files still on disk. */
  caseFilesLeft(names: readonly string[]): string[] {
    const folder = join(this.dir, 'attachments')
    const present = existsSync(folder) ? new Set(readdirSync(folder)) : new Set<string>()
    return names.filter((name) => present.has(storedName(name))).sort()
  }

  storedText(id: string): string | null {
    return this.store.messageAttachmentsJson(id)
  }

  /** One cleanup run, wired as boot.ts wires the daemon's janitor. */
  run(): Promise<AttachmentJanitorSummary | null> {
    const deps = {
      db: this.store,
      graceMs: this.graceS * 1000,
      scanWindow: 4,
      folderFiles: { sweepOrphans: async () => this.count('folderFiles') },
      media: { sweepOrphans: async () => this.count('media') },
      thumbnails: { sweepOrphans: async () => this.count('thumbnails') },
      log: (line: string) => console.log(line),
      warn: (line: string) => console.warn(line),
    }
    return new AttachmentJanitor(deps as AttachmentJanitorDeps).run()
  }

  close(): void {
    this.store.close()
    rmSync(this.dir, { recursive: true, force: true })
  }

  private count(sweep: keyof JanitorFixture['sweeps']): number {
    this.sweeps[sweep]++
    return 0
  }
}
