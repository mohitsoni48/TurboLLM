// Dexter `react` check: the React team's eslint-plugin-react-hooks (rules of hooks, exhaustive deps and the React
// Compiler diagnostics) and TanStack's eslint-plugin-query, on the web UI's TypeScript. Biome covers everything else.
// ESLint runs from turbollm/web (eslint.sh), so the plugins are resolved from turbollm/web/node_modules, where
// their exact versions are pinned. Every rule is an error. Sources: .dexter/quality/web/RESEARCH.md.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const webRequire = createRequire(new URL('../../../turbollm/web/package.json', import.meta.url))
const load = async (name) => (await import(pathToFileURL(webRequire.resolve(name)).href)).default

const tsParser = await load('@typescript-eslint/parser')
const reactHooks = await load('eslint-plugin-react-hooks')
const query = await load('@tanstack/eslint-plugin-query')

const asErrors = (rules) => Object.fromEntries(Object.keys(rules).map((name) => [name, 'error']))

export default [
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error', noInlineConfig: true },
    plugins: { 'react-hooks': reactHooks, '@tanstack/query': query },
    rules: {
      ...asErrors(reactHooks.configs.flat.recommended.rules),
      ...asErrors(query.configs['flat/recommended'][0].rules),
    },
  },
]
