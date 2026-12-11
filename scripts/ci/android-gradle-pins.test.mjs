// The core module builds with its own copy of the Gradle plugin pins; they must equal the app's.
//   node --test scripts/ci/android-gradle-pins.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const catalog = read('../../android/gradle/libs.versions.toml')
const coreBuild = read('../../turbollm/core/bindings/android/build.gradle.kts')

const catalogVersion = (key) => {
  const match = catalog.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, 'm'))
  assert.ok(match, `libs.versions.toml has no [versions] ${key}`)
  return match[1]
}
const corePluginVersion = (id) => {
  const escaped = id.replaceAll('.', '\\.')
  const match = coreBuild.match(new RegExp(`id\\("${escaped}"\\)\\s+version\\s+"([^"]+)"`))
  assert.ok(match, `core build.gradle.kts declares no versioned plugin ${id}`)
  return match[1]
}

test('core com.android.application and com.android.library equal the app AGP version', () => {
  const agp = catalogVersion('agp')
  assert.equal(corePluginVersion('com.android.application'), agp)
  assert.equal(corePluginVersion('com.android.library'), agp)
})

test('core org.jetbrains.kotlin.android equals the app Kotlin version', () => {
  assert.equal(corePluginVersion('org.jetbrains.kotlin.android'), catalogVersion('kotlin'))
})
