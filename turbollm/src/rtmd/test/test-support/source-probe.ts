// The source probe (checks.md Terms): the candidate's route module files and the two registration entry points, read
// as TypeScript syntax trees. Paths are relative to turbollm/src.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { REPO_ROOT } from './rtmd-spec'

export const SRC = join(REPO_ROOT, 'turbollm', 'src')
export const CHAT_ENTRY = 'chat/chat-routes.ts'
export const CODE_ENTRY = 'code/code-routes.ts'
export const EXT_ROUTE_MODULES = ['ext/routes.runs.ts', 'ext/routes.chats.ts']

function modulesIn(dir: string): string[] {
  const full = join(SRC, dir)
  if (!existsSync(full)) return []
  return readdirSync(full)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => `${dir}/${name}`)
    .sort()
}

/** Every route module of the source probe, the two entry points included. */
export function sourceProbe(): { chat: string[]; code: string[]; ext: string[]; all: string[] } {
  const chat = [CHAT_ENTRY, ...modulesIn('chat/routes')]
  const code = [CODE_ENTRY, ...modulesIn('code/routes')]
  const ext = EXT_ROUTE_MODULES
  return { chat, code, ext, all: [...chat, ...code, ...ext] }
}

export function sourceText(file: string): string {
  return readFileSync(join(SRC, file), 'utf8')
}

export function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, sourceText(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

/** The body statements of the top-level function `name` of `file` (a declaration or an exported const arrow). */
export function functionBody(source: ts.SourceFile, name: string): ts.NodeArray<ts.Statement> | null {
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body) return statement.body.statements
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isBlock(init.body)) return init.body.statements
      }
    }
  }
  return null
}

/** The callee text of a statement that is one call (awaited or not), else null. */
export function calledName(statement: ts.Statement): string | null {
  if (!ts.isExpressionStatement(statement)) return null
  let expression = statement.expression
  if (ts.isAwaitExpression(expression)) expression = expression.expression
  return ts.isCallExpression(expression) ? expression.expression.getText() : null
}

/** Each route registration (`app.get(...)` and the other verbs) anywhere in `node`. */
export function routeRegistrations(node: ts.Node): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child) && /^app\.(get|post|put|patch|delete)$/.test(child.expression.getText())) found.push(child)
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

/** The module each imported name of `source` comes from. */
export function importsOf(source: ts.SourceFile): Map<string, string> {
  const imports = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) imports.set(element.name.text, statement.moduleSpecifier.text)
  }
  return imports
}

/** One name a file imports: the name its module exports (not a local alias) and the module specifier. */
export interface ImportedName {
  name: string
  from: string
}

/** Every name `source` imports, by an import statement or by destructuring an `await import('…')` anywhere in it. */
export function importedNames(source: ts.SourceFile): ImportedName[] {
  const found: ImportedName[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) found.push({ name: (element.propertyName ?? element.name).text, from: node.moduleSpecifier.text })
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      const from = dynamicImportSpecifier(node.initializer)
      for (const element of from ? node.name.elements : []) {
        const exported = element.propertyName ?? element.name
        if (ts.isIdentifier(exported)) found.push({ name: exported.text, from: from as string })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** The module an `await import('…')` loads (through parentheses and `as`), or null for any other expression. */
function dynamicImportSpecifier(expression: ts.Expression): string | null {
  let inner = expression
  while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isAwaitExpression(inner)) inner = inner.expression
  if (!ts.isCallExpression(inner) || inner.expression.kind !== ts.SyntaxKind.ImportKeyword) return null
  const [specifier] = inner.arguments
  return specifier && ts.isStringLiteralLike(specifier) ? specifier.text : null
}

/** The names `source` exports: its own declarations and re-exports. */
export function exportsOf(source: ts.SourceFile): string[] {
  const names: string[] = []
  const exported = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) names.push(...statement.exportClause.elements.map((e) => e.name.text))
    else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && exported(statement) && statement.name) names.push(statement.name.text)
    else if (ts.isVariableStatement(statement) && exported(statement)) for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text)
  }
  return names
}

/** Every non-test production file under src that matches `pattern`. */
export function productionFilesMatching(pattern: RegExp, dir = ''): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(SRC, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (entry.name !== 'test' && entry.name !== 'test-support' && entry.name !== 'node_modules') found.push(...productionFilesMatching(pattern, rel))
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && pattern.test(sourceText(rel))) found.push(rel)
  }
  return found
}

/** Every test file under src that matches `pattern`. */
export function testFilesMatching(pattern: RegExp, dir = ''): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(SRC, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...testFilesMatching(pattern, rel))
    } else if (/\.test\.tsx?$/.test(entry.name) && pattern.test(sourceText(rel))) found.push(rel)
  }
  return found
}
