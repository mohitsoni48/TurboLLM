// Project invariants that Biome has no rule for, on the TypeScript compiler API the project already pins.
// Each rule has failing and passing examples in check.test.mjs.
import { createRequire } from 'node:module'

const ts = createRequire(new URL('../../../turbollm/package.json', import.meta.url))('typescript')

const SANCTIONED_PORTS = new Set([0, 6996, 6997])
const LOCAL_ADDRESS = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/
const WINDOWS_EXTENSION = /\.(?:exe|cmd|bat|ps1)$/i
const DRIVE_LETTER = /^[A-Za-z]:[\\/]/
const UNPROTECTED_BROWSER = /^--(?:no-sandbox|disable-setuid-sandbox|disable-web-security|remote-debugging-port|remote-debugging-address|ignore-certificate-errors)\b/
const PLATFORM_GUARD = /win32|\bisWin|[a-z]Win(?:dows|\b|[A-Z])|^win(?:dows)?(?:$|[A-Z_])|WINDOWS/
const SUPPRESSION = /(?:\/\/|\/\*)\s*(?:biome-ignore|@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable)/
const MAX_FILE_LINES = 600

export const isTestFile = (path) => /\.test\.[cm]?[jt]sx?$|(^|\/)(test-support|test-fixtures|fixtures|src\/test)\/|\.fixtures\.ts$/.test(path)

export function customFindings(path, text) {
  const findings = []
  const report = (line, rule, message) => findings.push({ path, line, rule: `tllm/${rule}`, message })

  text.split('\n').forEach((line, index) => {
    if (SUPPRESSION.test(line)) report(index + 1, 'no-suppression', 'Fix the finding instead of suppressing it.')
  })
  if (isTestFile(path)) return findings

  const lineCount = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  if (lineCount > MAX_FILE_LINES) report(1, 'file-too-long', `${lineCount} lines; the limit is ${MAX_FILE_LINES}.`)

  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path))
  const at = (node, rule, message) => report(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, rule, message)

  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement) && !(statement.declarationList.flags & ts.NodeFlags.Const)) {
      at(statement, 'mutable-global', 'Module-level let/var is global mutable state; hold it in an owned instance.')
    }
  }

  const checkString = (node) => {
    const value = node.text
    const port = LOCAL_ADDRESS.exec(value)
    if (port && !SANCTIONED_PORTS.has(Number(port[1]))) at(node, 'unsanctioned-port', `Hardcoded local port ${port[1]}.`)
    if (DRIVE_LETTER.test(value)) at(node, 'drive-letter', 'Hardcoded drive letter; resolve the path at run time.')
    if (WINDOWS_EXTENSION.test(value) && !isPlatformGuarded(node)) {
      at(node, 'platform-extension', 'Windows-only file extension outside a platform guard.')
    }
    if (UNPROTECTED_BROWSER.test(value)) at(node, 'browser-protection', `${value} removes a browser protection (CU-C-025.5).`)
  }

  const visit = (node) => {
    if (isStringPart(node)) checkString(node)
    if (isLiteralPort(node)) at(node, 'unsanctioned-port', 'Only ports 6996 and 6997 may be hardcoded; use 0 or configuration.')
    if (isUrlPathname(node)) at(node, 'url-pathname', 'URL.pathname is not a file path on Windows; use fileURLToPath.')
    ts.forEachChild(node, visit)
  }

  visit(source)
  return findings
}

function scriptKind(path) {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX
  return /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS
}

function isStringPart(node) {
  return ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
}

function isLiteralPort(node) {
  if (ts.isPropertyAssignment(node)) {
    return node.name.getText() === 'port' && isUnsanctionedNumber(node.initializer)
  }
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 'listen' && node.arguments.length > 0 && isUnsanctionedNumber(node.arguments[0])
}

function isUnsanctionedNumber(node) {
  return ts.isNumericLiteral(node) && !SANCTIONED_PORTS.has(Number(node.text))
}

function isUrlPathname(node) {
  return ts.isPropertyAccessExpression(node) && node.name.text === 'pathname'
    && ts.isNewExpression(node.expression) && node.expression.arguments?.[1]?.getText() === 'import.meta.url'
}

// Guarded: under an if/ternary/case whose condition names Windows, or inside a function, constant or property named for Windows.
function isPlatformGuarded(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isIfStatement(parent) && PLATFORM_GUARD.test(parent.expression.getText())) return true
    if (ts.isConditionalExpression(parent) && PLATFORM_GUARD.test(parent.condition.getText())) return true
    if (ts.isCaseClause(parent) && PLATFORM_GUARD.test(parent.expression.getText())) return true
    const named = ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isVariableDeclaration(parent)
      || ts.isPropertyAssignment(parent)
    if (named && parent.name && PLATFORM_GUARD.test(parent.name.getText())) return true
  }
  return false
}
