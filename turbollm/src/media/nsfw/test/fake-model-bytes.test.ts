// The nsfw-blur test install writes its fake model as bytes (test-support TSUP-C-033.3; seam plan section 4.6):
// inspect:tsup-fake-model-bytes. Step 1 reads how fake-classifier.ts writes the model file, with the TypeScript type
// checker under the project's compiler options; step 2 runs the install and hashes the written model file.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { classifierInstall, FAKE_MODEL_FILE } from './test-support/fake-classifier'

const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
const FAKE_CLASSIFIER = join(TURBOLLM, 'src/media/nsfw/test/test-support/fake-classifier.ts')
const MANIFEST_FILE = 'classifier.json'

interface ModelWrite {
  line: number
  target: string
  dataType: string
  isText: boolean
}

function checkedProgram(): ts.Program {
  const configPath = join(TURBOLLM, 'tsconfig.json')
  const config = ts.readConfigFile(configPath, ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, TURBOLLM)
  return ts.createProgram([FAKE_CLASSIFIER], { ...options, noEmit: true })
}

/** Every writeFileAtomicSync call in fake-classifier.ts other than the manifest's, with the type of what it writes. */
function modelWrites(): ModelWrite[] {
  const program = checkedProgram()
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(FAKE_CLASSIFIER)
  assert.ok(source, 'fake-classifier.ts is in the program')
  const writes: ModelWrite[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'writeFileAtomicSync' && !node.arguments[0].getText(source).includes(MANIFEST_FILE)) {
      const data = checker.getTypeAtLocation(node.arguments[1])
      writes.push({
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        target: node.arguments[0].getText(source),
        dataType: checker.typeToString(data),
        isText: (data.flags & ts.TypeFlags.StringLike) !== 0,
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return writes
}

test('TSUP-C-033.3 inspect:tsup-fake-model-bytes fake-classifier.ts writes the model file only through writeFileAtomicSync, given bytes', () => {
  const text = readFileSync(FAKE_CLASSIFIER, 'utf8')
  assert.doesNotMatch(text, /\bwriteFileSync\b|\bappendFileSync\b|\bcreateWriteStream\b/, 'no raw file write in the install')
  const writes = modelWrites()
  assert.ok(
    writes.some((write) => write.target.includes('FAKE_MODEL_FILE')),
    `control: the model file is written (${writes.map((write) => write.target).join(', ')})`,
  )
  assert.deepEqual(
    writes.filter((write) => write.isText || !/Uint8Array|Buffer/.test(write.dataType)).map((write) => `line ${write.line}: ${write.target} given ${write.dataType}`),
    [],
    'model writes given text instead of bytes',
  )
})

test('TSUP-C-033.3 inspect:tsup-fake-model-bytes the installed model file’s SHA-256 equals the checksum its manifest lists', () => {
  const dir = join(classifierInstall(), 'nsfw')
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8')) as { model: string; sha256: string }
  assert.equal(manifest.model, FAKE_MODEL_FILE)
  const written = readFileSync(join(dir, manifest.model))
  assert.ok(written.length > 0, 'control: the model file holds bytes')
  assert.equal(createHash('sha256').update(written).digest('hex'), manifest.sha256)
})
