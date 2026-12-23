// Structure: inspect:rtmd-chat-entry-point (RTMD-C-014.8), inspect:rtmd-decision-home (RTMD-C-014.9),
// inspect:rtmd-code-entry-point (RTMD-C-014.2), inspect:rtmd-generate-steps (RTMD-C-014.3),
// inspect:rtmd-limits-from-profile, measure:rtmd-module-size (RTMD-C-014.4), measure:rtmd-function-complexity
// (RTMD-C-014.5) and inspect:rtmd-no-suppressions-lint (RTMD-C-014.6). Read from the source probe; on the base commit
// the routes live in the entry points, so every test but the profile one fails there.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import { CORPUS_DIR } from './test-support/corpus'
import { qualityLimits, type RoutePair } from './test-support/judges'
import { REPO_ROOT, rtmdValue } from './test-support/rtmd-spec'
import {
  CHAT_ENTRY,
  CODE_ENTRY,
  calledName,
  exportsOf,
  functionBody,
  importedNames,
  importsOf,
  parse,
  productionFilesMatching,
  routeRegistrations,
  sourceProbe,
  sourceText,
  testFilesMatching,
} from './test-support/source-probe'

const DECISION = 'chatCodeAuthorization'
/** The chat route groups of the Terms. */
const CHAT_GROUPS = 11
/** The Code route groups of the Terms (sessions, session history, git and commands, environment, turns). */
const CODE_GROUPS = 5
/** The shared helpers RTMD-C-102 names: the error answer, the in-flight refusal, the client view, the edit branch. */
const CHAT_HELPERS = ['inflightRefusal', 'forClient', 'branchEditedQuestion']
/** The generate steps in the base commit's order (RTMD-C-105), each matched by the name of the step function. */
const GENERATE_STEPS: [string, RegExp][] = [
  ['read and shape-guard the body', /body|read|shape/i],
  ['scope', /scope/i],
  ['idempotent replay', /replay|idempot/i],
  ['validation', /valid/i],
  ['chat reservation and lookup', /reserv|lookup|findChat|chat/i],
  ['hold wait and model refusal', /hold|model/i],
  ['context fit', /context|fit/i],
  ['limiter charge', /limit|charge/i],
  ['persist', /persist/i],
  ['start run', /start/i],
  ['respond', /respond/i],
]
const SUPPRESSION = new RegExp(['biome-', 'ignore|eslint-', 'disable|@ts-', 'ignore|@ts-', 'expect-error|@ts-', 'nocheck'].join(''))

const relToRepo = (file: string) => `turbollm/src/${file}`

/** Registration calls of `body`: the `register…(` statements, in order. */
function registrations(body: ts.NodeArray<ts.Statement>): string[] {
  return body.map(calledName).filter((name): name is string => name !== null && /^register\w*Routes$/.test(name))
}

test('RTMD-C-014.8 inspect:rtmd-chat-entry-point: the chat entry point holds the reconcile, the gate, one registration per chat route group into its own module, the import route last, and no handler', () => {
  const source = parse(CHAT_ENTRY)
  const body = functionBody(source, 'registerChatRoutes')
  assert.ok(body, 'registerChatRoutes is the chat entry point')
  const problems: string[] = []
  if (routeRegistrations(source).length > 0) problems.push(`${routeRegistrations(source).length} route handlers registered inline`)
  const text = body.map((s) => s.getText())
  if (!text.some((s) => s.includes('abortUnfinishedReplies()'))) problems.push('no startup reconcile')
  const gateAt = text.findIndex((s) => /app\.use\(\s*'\/api\/v1\/conversations\/:id'/.test(s))
  const gateSubAt = text.findIndex((s) => /app\.use\(\s*'\/api\/v1\/conversations\/:id\/\*'/.test(s))
  if (gateAt < 0 || gateSubAt < 0) problems.push('the gate is not registered on the conversation path and its sub-paths')
  const calls = registrations(body)
  const last = calledName(body[body.length - 1])
  if (last !== 'registerChatImportRoutes') problems.push(`the last statement is ${last ?? body[body.length - 1].getText().slice(0, 60)}, not the import route's registration`)
  const groups = calls.filter((name) => name !== 'registerChatImportRoutes')
  const imports = importsOf(source)
  const groupModules = new Set(groups.map((name) => imports.get(name) ?? '(defined in the entry point)'))
  if (groups.length !== CHAT_GROUPS || groupModules.size !== CHAT_GROUPS || groupModules.has('(defined in the entry point)')) problems.push(`${groups.length} group registrations from ${groupModules.size} modules: ${[...groupModules]}`)
  const conversationGroupsAt = body.flatMap((statement, index) => {
    const name = calledName(statement)
    const from = name ? imports.get(name) : undefined
    if (!from?.startsWith('.')) return []
    const file = join('chat', from.replace(/\.js$/, '.ts'))
    return /'\/api\/v1\/conversations\/:id/.test(safeText(file)) ? [index] : []
  })
  if (gateAt >= 0 && conversationGroupsAt.some((index) => index < Math.max(gateAt, gateSubAt))) problems.push('a group with conversation routes is registered before the gate')
  const allowed = body.filter((statement, index) => {
    if (index === gateAt || index === gateSubAt || calledName(statement)?.match(/^register\w*Routes$/)) return false
    return !/abortUnfinishedReplies|cutOff|const \{ db \} = d/.test(statement.getText())
  })
  if (allowed.length > 0) problems.push(`other statements: ${allowed.map((s) => s.getText().split('\n')[0]).join(' | ')}`)
  const helperHomes = new Set(CHAT_HELPERS.flatMap((name) => productionFilesMatching(new RegExp(`function ${name}\\b|const ${name} =`), 'chat')))
  if (helperHomes.size !== 1 || helperHomes.has(CHAT_ENTRY)) problems.push(`the shared helpers live in ${[...helperHomes]}`)
  assert.deepEqual(problems, [])
})

function safeText(file: string): string {
  try {
    return sourceText(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

/** The test files that import `name` from `module` (a path under src without its extension), statically or by
 *  destructuring an `await import(…)`. */
function testsImporting(name: string, module: string): string[] {
  return testFilesMatching(new RegExp(`\\b${name}\\b`)).filter((file) => importedNames(parse(file)).some((imported) => imported.name === name && moduleOf(file, imported.from) === module))
}

/** The modules `file` imports `name` from, as paths under src without their extension. */
function modulesImportedFrom(file: string, name: string): string[] {
  return importedNames(parse(file)).filter((imported) => imported.name === name).map((imported) => moduleOf(file, imported.from))
}

function moduleOf(file: string, specifier: string): string {
  return join(file, '..', specifier).replace(/\.(js|ts)$/, '')
}

test('RTMD-C-014.9 inspect:rtmd-decision-home: the code-routine decision is defined once, outside the chat entry point, called and imported in tests only from that module, and the entry points re-export only names tests import', () => {
  const homes = productionFilesMatching(new RegExp(`export (async )?function ${DECISION}\\b|export const ${DECISION}\\b`))
  assert.equal(homes.length, 1, `defined in ${homes}`)
  const [home] = homes
  assert.notEqual(home, CHAT_ENTRY, 'the decision is defined in the chat entry point')
  assert.ok(!sourceText(CHAT_ENTRY).includes(DECISION), 'the chat entry point names the decision (a definition, re-export or alias)')
  const homeModule = home.replace(/\.ts$/, '')
  const importsFrom = (file: string) => {
    const from = importsOf(parse(file)).get(DECISION)
    return from ? join(file, '..', from).replace(/\.js$/, '') : null
  }
  for (const caller of productionFilesMatching(new RegExp(`\\b${DECISION}\\(`)).filter((file) => file !== home)) assert.equal(importsFrom(caller), homeModule, `${caller} calls a decision of its own`)
  for (const testFile of testFilesMatching(new RegExp(`\\b${DECISION}\\b`))) {
    for (const module of modulesImportedFrom(testFile, DECISION)) assert.equal(module, homeModule, `${testFile} imports the decision from elsewhere`)
  }
  for (const entry of [CHAT_ENTRY, CODE_ENTRY]) {
    const source = parse(entry)
    const reexported = source.statements.filter(ts.isExportDeclaration).flatMap((s) => (s.exportClause && ts.isNamedExports(s.exportClause) ? s.exportClause.elements.map((e) => e.name.text) : []))
    const entryModule = entry.replace(/\.ts$/, '')
    for (const name of reexported) {
      assert.ok(testsImporting(name, entryModule).length > 0, `${entry} re-exports ${name}, which no existing test imports from it`)
    }
    assert.ok(exportsOf(source).length > 0)
  }
})

test('RTMD-C-014.2 inspect:rtmd-code-entry-point: the Code entry point holds one registration per Code route group into its own module, passes the run manager and worktree seam, and no handler', () => {
  const source = parse(CODE_ENTRY)
  const body = functionBody(source, 'registerCodeRoutes')
  assert.ok(body, 'registerCodeRoutes is the Code entry point')
  assert.equal(routeRegistrations(source).length, 0, 'route handlers are registered inline in the Code entry point')
  const calls = registrations(body)
  const imports = importsOf(source)
  const modules = new Set(calls.map((name) => imports.get(name) ?? '(defined in the entry point)'))
  assert.equal(calls.length, CODE_GROUPS, `registrations: ${calls}`)
  assert.equal(modules.size, CODE_GROUPS, `from modules: ${[...modules]}`)
  assert.ok(!modules.has('(defined in the entry point)'))
  const text = body.map((s) => s.getText()).join('\n')
  assert.match(text, /reconcileOnStartup\(\)/)
  assert.match(text, /removeSessionWorktree|removeWorktree/, 'the worktree removal seam is passed in')
  assert.match(text, /\bruns\b|codeRuns/, 'the run manager is passed in')
})

test('RTMD-C-014.3 inspect:rtmd-generate-steps: generate runs named steps in the base order, both ext streams go through one writer wrapped in the credential hold, and audit stays before scope', () => {
  const source = parse('ext/routes.runs.ts')
  const generate = routeRegistrations(source).find((call) => call.arguments[0]?.getText().includes('/chats/:id/messages/generate'))
  assert.ok(generate, 'the generate registration')
  const args = generate.arguments.map((a) => a.getText())
  assert.ok(args.findIndex((a) => a.startsWith('auditMiddleware')) < args.findIndex((a) => a.startsWith('requireScope')), 'audit before scope')
  const handler = generate.arguments[generate.arguments.length - 1]
  const stepCalls: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) stepCalls.push(node.expression.text)
    ts.forEachChild(node, visit)
  }
  // The handler, or the one function it delegates to.
  visit(handler)
  const delegate = stepCalls.length <= 2 ? stepCalls.find((name) => name !== 'extError') : undefined
  if (delegate) {
    stepCalls.length = 0
    const home = productionFilesMatching(new RegExp(`function ${delegate}\\b|const ${delegate} =`), 'ext')[0]
    assert.ok(home, `the generate handler delegates to ${delegate}, which is not found`)
    const body = functionBody(parse(home), delegate)
    assert.ok(body)
    for (const statement of body) visit(statement)
  }
  let at = 0
  const missing: string[] = []
  for (const [step, name] of GENERATE_STEPS) {
    const found = stepCalls.findIndex((call, index) => index >= at && name.test(call))
    if (found < 0) missing.push(step)
    else at = found + 1
  }
  assert.deepEqual(missing, [], `generate's step calls, in order: ${stepCalls}`)
  const writers = ['ext/routes.runs.ts', 'ext/routes.chats.ts', ...productionFilesMatching(/streamSSE\(/, 'ext')].filter((file, i, all) => all.indexOf(file) === i)
  const streamCalls = writers.flatMap((file) => (sourceText(file).match(/streamSSE\(/g) ?? []).map(() => file))
  assert.equal(streamCalls.length, 1, `the ext streams are written in ${streamCalls.length} places: ${streamCalls}`)
  assert.match(sourceText(streamCalls[0]), /streamSSE\(\s*c,\s*holdOpen\(/, 'the stream writer is wrapped in the credential hold')
})

/** The profile's linter rules (JSONC: comments stripped). */
function profileRules(): Record<string, Record<string, never>> {
  const text = readFileSync(join(REPO_ROOT, '.dexter/quality/web/biome.jsonc'), 'utf8')
  const json = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, literal: string | undefined) => literal ?? '').replace(/,(\s*[}\]])/g, '$1')
  return (JSON.parse(json) as { linter: { rules: Record<string, Record<string, never>> } }).linter.rules
}

test('RTMD-C-014.4 RTMD-C-014.5 inspect:rtmd-limits-from-profile: the approved profile caps a route module at the spec\'s non-blank lines and a function at its cognitive complexity', () => {
  const limits = qualityLimits({ rules: profileRules() })
  assert.equal(limits.agreesWithSpec, true, JSON.stringify(limits))
})

/** The profile's biome check over `files`, as GitHub-format finding lines. */
function biomeFindings(files: string[]): string[] {
  const run = spawnSync('sh', ['.dexter/quality/web/biome.sh', ...files.map(relToRepo)], { cwd: REPO_ROOT, encoding: 'utf8' })
  return `${run.stdout}\n${run.stderr}`.split('\n').filter((line) => line.startsWith('::'))
}

/** The routes in the inventory that Scope keeps in their own modules, outside the route group modules: the conversation
 *  import route and the folder file routes (Not in scope, covered only by the inventory check), and the routes under
 *  `/api/v1/conversations/{id}` the chat registration does not own (Scope: "every route … that registration owns"), the
 *  message-part retry and details routes of chat media and the with-media export plan and address of the gallery. */
const OWN_MODULE_ROUTES: { paths: RegExp; module: string }[] = [
  { paths: /^\/api\/v1\/conversations\/import$/, module: 'chat/chat-import-routes.ts' },
  { paths: /^\/api\/v1\/folders\/:id\/(files(\/:fileId(\/content)?)?|delete-preview)$/, module: 'chat/folder-file-routes.ts' },
  { paths: /^\/api\/v1\/conversations\/:id\/messages\/:msgId\/parts\/:partId\/(retry|details)$/, module: 'chat/media/chat-media-routes.ts' },
  { paths: /^\/api\/v1\/conversations\/:id\/export-(plan|address)$/, module: 'media/gallery/export/export-routes.ts' },
]

test('RTMD-C-014.4 measure:rtmd-module-size: no route module of the source probe has more non-blank lines than the profile allows, and every route in scope is registered from a listed module', () => {
  const probe = sourceProbe().all
  const cap = qualityLimits({ rules: profileRules() }).moduleMaxLines ?? rtmdValue('rtmd.module_max_lines')
  const over = probe.map((file) => [file, sourceText(file).split('\n').filter((line) => line.trim() !== '').length] as const).filter(([, lines]) => lines > cap)
  assert.deepEqual(over, [], `modules over ${cap} non-blank lines`)
  assert.deepEqual(biomeFindings(probe).filter((line) => line.includes('noExcessiveLinesPerFile')), [])
  const inventory = (JSON.parse(readFileSync(join(CORPUS_DIR, 'inventory.json'), 'utf8')) as { routes: RoutePair[] }).routes
  const texts = probe.map(sourceText).join('\n')
  const unlisted = inventory.filter(([, path]) => !texts.includes(`'${path}'`) && !texts.includes(path.replace('/api/ext/v1', ['$', '{BASE}'].join(''))))
  const outside = unlisted.map(([method, path]) => [method, path, OWN_MODULE_ROUTES.find(({ paths }) => paths.test(path))?.module] as const)
  assert.deepEqual(outside.filter(([, , module]) => module === undefined), [], 'routes registered from a module outside the source probe')
  const misplaced = outside.filter(([, path, module]) => module !== undefined && !sourceText(module).includes(`/${path.split('/').at(-1)}`))
  assert.deepEqual(misplaced, [], 'routes Scope keeps in their own module that the module no longer registers')
})

test('RTMD-C-014.5 measure:rtmd-function-complexity: no function in the route modules exceeds the profile\'s cognitive complexity', () => {
  assert.deepEqual(biomeFindings(sourceProbe().all).filter((line) => line.includes('noExcessiveCognitiveComplexity')), [])
})

test('RTMD-C-014.6 inspect:rtmd-no-suppressions-lint: the route modules carry no suppression comment and the profile checks report nothing in them', () => {
  const probe = sourceProbe().all
  assert.deepEqual(probe.filter((file) => SUPPRESSION.test(sourceText(file))), [], 'route modules with a suppression comment')
  assert.deepEqual(biomeFindings(probe), [], 'biome findings')
  const rules = spawnSync('turbollm/node_modules/.bin/ast-grep', ['scan', '--config', '.dexter/quality/web/sgconfig.yml', '--report-style', 'short', ...probe.map(relToRepo)], { cwd: REPO_ROOT, encoding: 'utf8' })
  assert.equal(rules.status, 0, `rules findings:\n${rules.stdout}${rules.stderr}`)
  const lint = spawnSync('node_modules/.bin/biome', ['check', ...probe.map((file) => `src/${file}`)], { cwd: join(REPO_ROOT, 'turbollm'), encoding: 'utf8' })
  assert.equal(lint.status, 0, `lint findings:\n${lint.stdout}${lint.stderr}`)
  const typecheck = spawnSync('node_modules/.bin/tsc', ['--noEmit'], { cwd: join(REPO_ROOT, 'turbollm'), encoding: 'utf8' })
  const inProbe = typecheck.stdout.split('\n').filter((line) => probe.some((file) => line.startsWith(`src/${file}`)))
  assert.deepEqual(inProbe, [], 'typecheck findings')
})
