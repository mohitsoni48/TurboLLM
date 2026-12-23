# Windows quality profile: research

Target `windows-node` of `computer-use/browser-agent`. All sources checked 2026-12-23. The same code ships on Windows,
macOS and Linux, so the rules also guard cross-platform behaviour.

## What existed

| Check | Where | State on base `7aa9a2b8` |
|---|---|---|
| Daemon type check (strict, unused locals and parameters) | `turbollm/tsconfig.json`, `npm run typecheck`, CI | passes |
| Web type check (strict) | `turbollm/web/tsconfig.json`, part of the web build in CI | passes |
| Biome 2.5.15 lint, daemon `src/**/*.ts` only | `turbollm/biome.jsonc`, `npm run lint`, CI | passes, with warnings |
| Guard tests: raw spawns, raw temp directories, test shards | `turbollm/src/test-support/*guard*.test.ts`, `test-shards.test.ts`, CI | pass |
| Web unit tests (Vitest) | `turbollm/web`, `npm test`, CI | 338 files, 5032 tests pass |
| Daemon unit tests, Playwright e2e, Rust checks | CI | not run here (see `candidates`) |

There is no ESLint and no formatter; the web app had no linter.

## Findings and the rule that catches each

| Anti-pattern | Source | Enforced by |
|---|---|---|
| Unhandled or misplaced promise (lost errors, unscoped work) | https://biomejs.dev/linter/rules/no-floating-promises/ , https://biomejs.dev/linter/domains/ | `lint/nursery/noFloatingPromises`, `noMisusedPromises` (non-test files) |
| Hook called conditionally; effect with stale or missing dependencies | https://react.dev/reference/eslint-plugin-react-hooks , https://biomejs.dev/linter/domains/ | `useHookAtTopLevel`, `useExhaustiveDependencies` |
| Page content rendered as HTML (CU-C-020.3) | https://biomejs.dev/linter/javascript/rules/ | `noDangerouslySetInnerHtml`. Not caught: `rehype-raw` without sanitising, `innerHTML` assignment |
| Swallowed errors (empty block) | Dexter code-quality standard | `noEmptyBlockStatements`. A block with only a comment passes: not mechanically detectable |
| Debug output in production code | Dexter code-quality standard | `noConsole` (`error`, `warn`, `info` allowed) |
| Oversized functions, files, complexity | Dexter code-quality standard, https://biomejs.dev/linter/javascript/rules/ | `noExcessiveLinesPerFunction` (80), `noExcessiveCognitiveComplexity` (default), `tllm/file-too-long` (600) |
| Suppressions | Dexter code-quality standard | `tllm/no-suppression` |
| Mutable globals | Dexter code-quality standard | `tllm/mutable-global` (module-level `let`/`var`). Mutating a module-level `const` collection is not detected |
| Downloading a browser (CU-C-006.3) | spec; `puppeteer-core` is already the dependency | `noRestrictedImports` for `puppeteer` and `@puppeteer/browsers` |
| Browser started with protections off (CU-C-025.5) | https://pptr.dev/troubleshooting | `tllm/browser-protection` |
| Debugging exposed on a port instead of a pipe (CU-C-021) | https://pptr.dev/api/puppeteer.launchoptions (`pipe`), https://developer.chrome.com/blog/remote-debugging-port | `tllm/browser-protection`, `tllm/unsanctioned-port` |
| Debugging an everyday profile (ignored since Chrome 136) | https://developer.chrome.com/blog/remote-debugging-port | not mechanically detectable: the profile path is a run-time value. Validation must cover CU-C-007.1 |
| `.pathname` used as a file path on Windows | https://nodejs.org/docs/latest-v22.x/api/url.html | `tllm/url-pathname` (the direct `new URL(x, import.meta.url).pathname` form only) |
| `.exe`, `.cmd`, `.bat`, `.ps1` outside a platform guard | https://nodejs.org/docs/latest-v22.x/api/child_process.html , project rule | `tllm/platform-extension` |
| Hardcoded drive letter | project rule (cross-platform) | `tllm/drive-letter` |
| Hardcoded port other than 6996, 6997 or 0 | project rule | `tllm/unsanctioned-port` (loopback URLs, `port:` literals, `.listen(n)`); a port held in a named constant is not detected |
| Child process that outlives the daemon (CU-C-025) | https://nodejs.org/docs/latest-v22.x/api/child_process.html | existing raw-spawn guard. Puppeteer's own `launch` spawns inside the library, so the guard does not see it: validation must cover CU-C-025.1 and CU-W-002.1 |
| Request interception: a request neither continued nor aborted stalls; double handling throws | https://pptr.dev/guides/network-interception | not mechanically detectable; validation of CU-C-021 |
| `node:sqlite` calls are synchronous and block the daemon; the module is still in active development on Node 22 | https://nodejs.org/docs/latest-v22.x/api/sqlite.html | not mechanically detectable (query cost) |
| WebSocket without an `error` listener; no liveness check | https://github.com/websockets/ws | not mechanically detectable with these tools |
| CSRF middleware only checks form content types and unsafe methods, so it is not authentication (CU-C-001.3, CU-C-029) | https://hono.dev/docs/middleware/builtin/csrf | not mechanically detectable; validation |
| Query key and query-client pitfalls (TanStack Query) | https://tanstack.com/query/latest/docs/eslint/eslint-plugin-query | not enforced (ESLint only) |
| Secrets or page content in logs and telemetry (CU-C-028) | spec | not mechanically detectable; validation |
| Null as a signal | Dexter code-quality standard | not mechanically detectable without flagging idiomatic TypeScript |

No documentation was retrieved for zustand or xterm; no rule rests on either.

## How the ratchet works

`check.mjs` counts findings per file and rule and compares them with `baseline.json`. A new file has no allowance. An
old file may not gain findings of a rule; fixing one and adding another of the same rule in the same file passes.

Dexter's built-in `{files}` ratchet is not used for this: it puts every tracked file on one command line, which `cmd.exe`
refuses beyond 8191 characters (reproduced here with 200 paths). So `rules` scans the whole working tree, and
`edit-rules` (which matches no file at profile time or on submit) exists only for the per-edit hook.

`turbollm/biome.dexter.jsonc` sits outside this folder because Biome's type-aware rules reported nothing when the
configuration was outside the linted project (reproduced with a floating promise).

The guard tests' allowlists (for example `RAW_SPAWN_SITES`) are not part of the approved digest, because features
legitimately add entries. A reviewer must read changes to them.

`run.mjs` runs the project checks and prints plain ASCII: Dexter decodes check output with the Windows code page
and crashed on the UTF-8 marks Biome prints.
