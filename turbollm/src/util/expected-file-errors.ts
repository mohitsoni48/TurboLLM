// The file errors a best-effort read, a skill import or a folder learn expects (CHEF-C-040, CHEF-C-044, CHEF-C-104):
// the file or folder is missing or gone, may not be read or written, or a path part is not a folder. Anything else is
// unexpected for those callers.

const EXPECTED_CODES: ReadonlySet<string> = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'])

export function isExpectedFileError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && EXPECTED_CODES.has(code)
}

/** `read`'s answer, or null when it failed with an expected file error (the entry is skipped); any other failure is
 *  thrown. */
export function skippingExpected<T>(read: () => T): T | null {
  try {
    return read()
  } catch (error) {
    if (isExpectedFileError(error)) return null
    throw error
  }
}
