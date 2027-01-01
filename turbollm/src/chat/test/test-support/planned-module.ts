// Loads a daemon module the seam plan (docs/dexter/chat-engine-fixes-web-typescript-plan.md) adds, by its URL, so a
// test of it compiles before the module exists and fails at run time naming the missing module and the plan section,
// instead of breaking the type check of every other test.
import assert from 'node:assert/strict'

export async function plannedModule<T>(moduleUrl: URL, planSection: string): Promise<T> {
  try {
    return (await import(moduleUrl.href)) as T
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      assert.fail(`the module ${moduleUrl.pathname.replace(/^.*\/src\//, 'src/')} named by plan section ${planSection} does not exist yet`)
    }
    throw error
  }
}

/** The named export of a planned module, asserted to be a function or class. */
export function plannedExport<T>(module: Record<string, unknown>, name: string, planSection: string): T {
  assert.ok(module[name] !== undefined, `plan section ${planSection}: the module exports no ${name}`)
  return module[name] as T
}
