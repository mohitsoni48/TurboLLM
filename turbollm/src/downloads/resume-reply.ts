// What a reply says about the version of the file a .part holds (DLSF-C-001, DLSF-C-003, DLSF-C-004, DLSF-C-101): its
// validators, whether a 206 continues the .part, and the lengths its Content-Range names.
import type { FileVersion } from './download-types'

/** The response's strong validator, usable in If-Range (RFC 9110 §13.1.5): a strong ETag, or Last-Modified when there
 *  is no ETag at all. A weak ETag may not be sent there, and with one present a date may not stand in for it. */
export function strongValidator(h: Headers): string | undefined {
  const etag = h.get('etag')?.trim()
  if (etag) return etag.startsWith('W/') ? undefined : etag
  return h.get('last-modified')?.trim() || undefined
}

/** True when a 206 names another version of the file than `stored` (the strong validator the .part was written under).
 *  Only like is compared with like: a stored date with the 206's Last-Modified, a stored ETag with its strong ETag. */
export function validatorChanged(stored: string, h: Headers): boolean {
  let theirs: string | undefined
  // An HTTP-date starts with a day name and has a time; an ETag, quoted or not, has no space.
  if (/^[A-Za-z]{3,9},? .*\d{2}:\d{2}:\d{2}/.test(stored)) theirs = h.get('last-modified')?.trim()
  else {
    const etag = h.get('etag')?.trim()
    theirs = etag?.startsWith('W/') ? undefined : etag
  }
  return !!theirs && theirs !== stored
}

/** The {@link FileVersion} a reply names, or undefined when it carries neither header. */
export function fileVersionOf(h: Headers): FileVersion | undefined {
  const etag = h.get('etag')?.trim()
  const lastModified = h.get('last-modified')?.trim()
  if (!etag && !lastModified) return undefined
  return { ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) }
}

export function sameFileVersion(a: FileVersion | undefined, b: FileVersion | undefined): boolean {
  return a?.etag === b?.etag && a?.lastModified === b?.lastModified
}

/** True when a reply names another version of the file than `stored`: an ETag whose opaque-tag differs (compared
 *  weakly, RFC 9110 §8.8.3.2), or another Last-Modified, each only when both sides carry it. Two strong ETags that match
 *  name the same file and the date is not compared. */
export function versionChanged(stored: FileVersion, h: Headers): boolean {
  const etag = h.get('etag')?.trim()
  if (stored.etag && etag) {
    if (opaqueTag(stored.etag) !== opaqueTag(etag)) return true
    if (!stored.etag.startsWith('W/') && !etag.startsWith('W/')) return false
  }
  const lastModified = h.get('last-modified')?.trim()
  return !!stored.lastModified && !!lastModified && !sameHttpDate(stored.lastModified, lastModified)
}

function opaqueTag(etag: string): string {
  return etag.startsWith('W/') ? etag.slice(2) : etag
}

/** Two Last-Modified values name one time, compared as times when both parse, else as text. */
function sameHttpDate(a: string, b: string): boolean {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  return Number.isNaN(ta) || Number.isNaN(tb) ? a === b : ta === tb
}

/** True when a 206's Content-Range continues the .part to the end of the file: it starts at `startAt`, names the full
 *  length the row expects when both sides know it, and ends at the last byte when the full length is known. A 206
 *  without the header, or with one this cannot read, cannot be checked and is let through. */
export function rangeContinues(contentRange: string | null, startAt: number, total: number): boolean {
  const m = contentRange === null ? null : /^bytes[\s=]+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim())
  if (!m) return true
  if (Number(m[1]) !== startAt) return false
  const full = m[3] === '*' ? total : Number(m[3])
  if (total > 0 && full !== total) return false
  return full <= 0 || Number(m[2]) === full - 1
}

/** The full length a Content-Range names (`bytes a-b/N`), or 0 for `/*` or an unreadable header. */
export function contentRangeFull(contentRange: string | null): number {
  const m = contentRange === null ? null : /^bytes[\s=]+\d+-\d+\/(\d+)$/i.exec(contentRange.trim())
  return m ? Number(m[1]) : 0
}

/** The current length a 416 names (`bytes *\/N`, RFC 9110 §14.4), or 0 when it names none. */
export function unsatisfiedRangeLength(contentRange: string | null): number {
  const m = contentRange === null ? null : /^bytes[\s=]+\*\/(\d+)$/i.exec(contentRange.trim())
  return m ? Number(m[1]) : 0
}
