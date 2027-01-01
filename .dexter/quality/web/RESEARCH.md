# Quality research · web platform

Profile for the `web` platform: the TypeScript daemon in `turbollm/src` (Node 22+, Hono, tsx test runner) and the
React web UI in `turbollm/web/src`. Written for media-generation (target web-typescript, revision 1, contract
revision 38) and meant to be reused by the web targets of media-generation/chat, gallery, api, workflows and
nsfw-blur. All sources checked on 2026-12-21.

## 1. What the project already has

| Tool | Where | How it runs | On the base revision (cdc67d80) |
| --- | --- | --- | --- |
| TypeScript 5.9.3, strict, noUnusedLocals/Parameters, noFallthroughCasesInSwitch | `turbollm/tsconfig.json` | `npm run typecheck` (CI job "Typecheck & Lint", `scripts/check.mjs`) | passes |
| Biome 2.5.15, recommended, formatter off, three house-style rules off (noNonNullAssertion, noAssignInExpressions, noExplicitAny) | `turbollm/biome.jsonc` | `npm run lint` = `biome check src` (CI, check.mjs) | passes (exit 0; 54 warnings and 172 infos, which Biome does not fail on) |
| TypeScript 5.9.3 strict for the web UI, `jsx: react-jsx` | `turbollm/web/tsconfig.json` | `tsc` in `npm run build` (CI job "web"), `npx tsc` in check.mjs | passes |
| Daemon unit tests (node:test via tsx), web unit tests (vitest), Playwright | `turbollm/package.json`, `turbollm/web/package.json`, `.github/workflows/ci.yml` | CI, check.mjs | not quality checks; they belong to the test phase |
| Invariant tests | `src/util/atomic-write.call-sites.test.ts`, `src/fetch-timeouts.test.ts`, `src/server.held-streams.test.ts`, `src/util/no-unicode-property-regex.test.ts` | `npm test` | they pin existing call sites; nothing stops a new call site from skipping the invariant |
| Pre-push hook | `scripts/check.mjs --install-hook` | optional, per developer | runs the same commands |

The web UI has no linter today. No existing suppressions baseline file exists for any tool; Biome inline
`biome-ignore` comments and `eslint-disable` comments (left from an earlier ESLint setup) exist in the source and
are counted by the ratchet (rule R-G2).

Nothing existing is loosened: `typecheck`, `lint` and `web-typecheck` run unchanged as whole-project checks, and
`turbollm/biome.jsonc` and both tsconfigs are listed in `config_files`.

## 2. Versions in use

Daemon (`turbollm/package-lock.json`): hono 4.13.13, @hono/node-server 2.1.4, typescript 5.9.3, @biomejs/biome
2.5.15, @types/node 22, sql.js (chat store, `src/chat/store/sql-js-database.ts`), node:sqlite where available.
Web (`turbollm/web/package-lock.json`): react 19.3.0, react-dom 19.3.0, @tanstack/react-query 5.104.1, zustand 5.0.15,
react-router-dom 7.18.4, vite 7.3.7, vitest 5.0.3, typescript 5.9.3.

Added by this profile, pinned exactly in the package's own devDependencies:
- `turbollm/package.json`: `@ast-grep/cli` 0.51.4.
- `turbollm/web/package.json`: `eslint` 10.17.0, `eslint-plugin-react-hooks` 7.1.1, `@typescript-eslint/parser`
  8.76.0 (parser only, no typed rules), `@tanstack/eslint-plugin-query` 5.108.9, `eslint-formatter-unix` 9.0.1.
Both lockfiles still install with CI's npm 10 (`npx -y npm@10.9.9 ci --dry-run --ignore-scripts`, checked).

## 3. Findings: patterns and anti-patterns, with sources

Each finding names the rule that enforces it, or says why no tool can.

### Daemon (Node, Hono)

- **R-D1 Streams must end when the credential that admitted them is revoked.** `holdOpen` in `src/auth.ts`
  registers an SSE stream so `endStaleStreams` can abort it once its key is deleted, a key becomes required or the
  remote-access tunnel closes; `src/server.held-streams.test.ts` describes the bug it fixed (a LAN client kept
  receiving log lines after its key was deleted). Media generation adds job event streams reached by link tokens
  whose capability can be withdrawn (MGEN-C-070/071). Hono's own docs say a stream keeps running unless the loop
  checks `stream.aborted` or work is cleaned up in `stream.onAbort`, and that `onError` is not called for errors
  after streaming starts. Source: https://hono.dev/docs/helpers/streaming; project code `src/auth.ts` (holdOpen).
  Enforced by: `dexter-sse-hold-open` (every `streamSSE` callback is a `holdOpen(...)` call). 4 inherited findings
  (gateway.ts, ext/routes.runs.ts) are in the ratchet.
- **R-D2 Every outbound fetch carries a deadline.** `src/fetch-timeouts.test.ts`: "Non-engine fetches must carry
  their own deadline: the daemon's global dispatcher has no 300 s backstop." The ComfyUI backend (MGEN-C-106,
  MGEN-C-110 health check and start polling) talks to a local process that can stall. Source: project test above;
  Node `AbortSignal.timeout` / fetch `signal` option, https://nodejs.org/api/globals.html#static-method-abortsignaltimeoutdelay.
  Enforced by: `dexter-fetch-deadline` (a `fetch` with no options, or with an object literal lacking `signal`).
  Not detectable: options passed as a variable or a spread (the rule lets them pass).
- **R-D3 Files are replaced atomically.** `src/util/atomic-write.ts` exists because an in-place write that crashes
  leaves truncated JSON; MGEN-C-108 requires media files written to a temporary name and moved into place only
  when complete, and MGEN-C-050 "stored whole or not at all". Node: the promise fs APIs "are not synchronized or
  threadsafe. Care must be taken when performing multiple concurrent modifications on the same file or data
  corruption may occur." Source: https://nodejs.org/api/fs.html#promises-api; project code
  `src/util/atomic-write.ts`. Enforced by: `dexter-atomic-file-write` (writeFile / writeFileSync outside
  atomic-write.ts). 57 inherited findings are in the ratchet.
- **R-D4 Streams are connected with pipeline().** `readable.pipe()`: "if the Readable stream emits an error during
  processing, the Writable destination is not closed automatically ... it will be necessary to manually close each
  stream in order to prevent memory leaks." `stream.pipeline()` forwards errors, closes all streams when an error is
  raised and accepts an AbortSignal. Relevant to outputs "streamed to a temporary file and abandoned at the cap"
  (MGEN-C-113) and cancel (MGEN-C-043). Source: https://nodejs.org/api/stream.html#streampipelinesource-transforms-destination-options
  and https://nodejs.org/api/stream.html#readablepipedestination-options. Enforced by: `dexter-stream-pipeline`.
- **R-D5 Large media are streamed, not buffered.** `fs.readFile` reads the whole file into memory and fails with
  `ERR_FS_FILE_TOO_LARGE` above 2 GiB ("For handling larger files, consider using fs.createReadStream()"); the
  synchronous APIs "block the Node.js event loop and further JavaScript execution until the operation is complete".
  Media items reach the shared 2 GiB cap (MGEN-C-051) and media/api serves byte ranges. Sources:
  https://nodejs.org/api/errors.html#err_fs_file_too_large, https://nodejs.org/api/fs.html#synchronous-example,
  https://nodejs.org/api/fs.html#performance-considerations. Enforced by: `dexter-stream-file-response` (a
  `new Response(...)` or `c.body(...)` whose argument is a readFile/readFileSync result). 1 inherited finding
  (server.ts static file). Not detectable: a whole-file read stored in a variable first and sent later.
- **R-D6 Promises are handled.** A floating promise loses its rejection (Node then terminates on an unhandled
  rejection by default) and races the code after it; queue transitions applied "by one owner in order"
  (MGEN-C-102) need awaited steps. Sources: https://biomejs.dev/linter/rules/no-floating-promises/,
  https://biomejs.dev/linter/rules/no-misused-promises/, https://nodejs.org/api/cli.html#--unhandled-rejectionsmode.
  Enforced by: Biome `nursery/noFloatingPromises`, `nursery/noMisusedPromises` (error) in the `biome` check.
  Limit found while proving it: Biome's inference does not type Node built-ins, so an unawaited
  `writeFile()` from `node:fs/promises` is not reported; project functions (also across modules) are.
- **R-D7 Synchronous SQLite.** node:sqlite: "All APIs exposed by this class execute synchronously" (sql.js is
  synchronous as well), so a long query blocks every request. Source: https://nodejs.org/api/sqlite.html.
  Not mechanically detectable: whether a query is long depends on data size; paging (MGEN-C-056) and the reference
  index (MGEN-C-108) are behaviour covered by tests.
- **R-D8 Sequential awaits are intended in the queue.** One render at a time (MGEN-C-020/103) means `await` in a
  loop is correct there, so Biome `performance/noAwaitInLoops` is not adopted (see candidates).

### Web UI (React 19, TanStack Query 5, Zustand 5)

- **R-W1 The browser talks only to the daemon, through the lib clients.** `web/src/lib/api.ts` adds the credential
  (`authHeaders`), `web/src/lib/sse.ts` is "the one Server-Sent Events parser every fetch-based stream in the web UI
  shares", and MGEN-W-003 requires that no browser request ever goes to the ComfyUI address. TanStack Query puts
  network calls in query functions, which the lib modules provide. Sources: project code above;
  https://tanstack.com/query/latest/docs/framework/react/guides/query-functions. Enforced by:
  `dexter-web-network-in-lib-*` (no fetch, EventSource, WebSocket or XMLHttpRequest in components/ or screens/).
  8 inherited findings in the ratchet.
- **R-W2 Effects that subscribe clean up.** "If your Effect subscribes to something, the cleanup function should
  unsubscribe"; "React will call your cleanup function each time before the Effect runs again, and one final time
  when the component unmounts"; Strict Mode remounts every component once in development to expose missing
  cleanups. A job-progress or event-channel subscription without cleanup duplicates on every reconnect
  (MGEN-W-002). Source: https://react.dev/learn/synchronizing-with-effects. Enforced by: `dexter-effect-cleanup-*`
  (a useEffect/useLayoutEffect body that calls addEventListener, setInterval, subscribe, observe, new EventSource or
  new WebSocket must return a value). No inherited findings. Not detectable: a returned cleanup that does not undo
  the subscription.
- **R-W3 Rules of hooks, dependency arrays, purity, refs, state in effects.** The React team's
  eslint-plugin-react-hooks 7 recommended preset covers `rules-of-hooks`, `exhaustive-deps` and the React Compiler
  diagnostics (`set-state-in-effect`, `set-state-in-render`, `refs`, `purity`, `immutability`, `globals`,
  `static-components`, ...): "React Compiler diagnostics are automatically surfaced by this ESLint plugin, and can be
  used even if your app hasn't adopted the compiler yet." Stale closures and setState in effects cause the lost or
  late updates the job status chip and progress card must avoid (MGEN-C-105, MGEN-C-112). Source:
  https://react.dev/reference/eslint-plugin-react-hooks. Enforced by: the `react` check (every recommended rule set
  to error), plus Biome `useHookAtTopLevel` and `useExhaustiveDependencies` in the `biome` check. 16 rules in 7.1.1.
- **R-W4 Query keys and the query client.** TanStack's plugin enforces that query keys include every variable the
  query function uses (`exhaustive-deps`; otherwise a gallery page or a job status read is served from the wrong
  cache entry), a stable QueryClient (`stable-query-client`), no unstable query results in hook dependencies and
  query functions that return a value. Source: https://tanstack.com/query/latest/docs/eslint/eslint-plugin-query.
  Enforced by: the `react` check (`flat/recommended`, every rule as error, including `no-rest-destructuring`, which
  the preset only warns on).
- **R-W5 Keys and nested components.** Array index keys reuse the wrong item's state when a list reorders (gallery,
  queue); a component defined inside another remounts on every render. Sources:
  https://biomejs.dev/linter/rules/no-array-index-key/,
  https://biomejs.dev/linter/rules/no-nested-component-definitions/, https://biomejs.dev/linter/domains/ (react
  domain). Enforced by: Biome `noArrayIndexKey`, `noNestedComponentDefinitions`, `noReactPropAssignments` (error).
- **R-W6 Accessibility.** MGEN-C-114 requires every control to be a labelled, focusable element. Biome recommended
  includes the a11y group (for example `useButtonType`, `noLabelWithoutControl`, `useKeyWithClickEvents`), run as
  errors through `--error-on-warnings`. Source: https://biomejs.dev/linter/rules/#a11y. Not detectable: the polite
  live region announcing only on change, and locale number formatting (MGEN-C-085), are behaviour for tests.

### Both (Dexter code-quality standard)

- **R-G1 Mutable globals.** Module-level `let` is shared by every caller and test in the process. Enforced by:
  `dexter-no-module-let-*` (78 inherited findings). Module-level `const` holding a mutable Map or Set is not
  detectable without type and usage analysis; not enforced.
- **R-G2 Suppressions.** `biome-ignore`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `eslint-disable` and
  `ast-grep-ignore` comments switch checks off. ast-grep documents that "The magic word ast-grep-ignore alone will
  suppress all kinds of diagnostics", so its own suppression comment is also forbidden. ESLint runs with
  `noInlineConfig: true` ("To disable all inline config comments, use the noInlineConfig setting"), so an
  eslint-disable comment has no effect and is reported. Biome `noTsIgnore` is on. Sources:
  https://ast-grep.github.io/guide/project/severity.html, https://eslint.org/docs/latest/use/configure/rules#disabling-inline-comments,
  https://biomejs.dev/linter/rules/no-ts-ignore/. Enforced by: `dexter-no-suppression-*` (production code; 48
  inherited findings), `react` check (noInlineConfig). Tests may use `@ts-expect-error` for negative type cases.
- **R-G3 Empty catch blocks.** An empty catch hides the failure category and reason every failed job must carry
  (MGEN-C-014). Biome `noEmptyBlockStatements` "ignores block statements or static blocks which contain a comment"
  but also flags every empty function body (1450 findings here, nearly all no-op callbacks), so a narrower project
  rule is used. Source: https://biomejs.dev/linter/rules/no-empty-block-statements/. Enforced by:
  `dexter-no-empty-catch-*` (a catch body with neither code nor a comment; 1 inherited finding).
- **R-G4 Debug output.** Biome `noConsole`: "console calls should generally be removed before code ships to
  production". The daemon's operational log is stdout (`console.log`/`warn`/`error` with `[area]` prefixes; MGEN-C-112
  log lines go there), so the daemon allows log, info, warn and error and forbids debug, trace, dir, table and the
  rest; the web UI allows only warn and error. Source: https://biomejs.dev/linter/rules/no-console/. Enforced by:
  Biome `noConsole` (error) with those `allow` lists; off in tests.
- **R-G5 Oversized functions and files, complexity.** Biome defaults: `noExcessiveLinesPerFunction` maxLines 50,
  `noExcessiveLinesPerFile` maxLines 300, `noExcessiveCognitiveComplexity` 15. Blank lines are not counted.
  Sources: https://biomejs.dev/linter/rules/no-excessive-lines-per-function/,
  https://biomejs.dev/linter/rules/no-excessive-lines-per-file/,
  https://biomejs.dev/linter/rules/no-excessive-cognitive-complexity/. Enforced by: Biome (error, production code
  only). Inherited findings (202 functions, 83 files, 403 complex functions) are in the ratchet: an existing large
  file may not gain another oversized function, and new files must be within the limits.
- **R-G6 Throwing non-errors.** Throwing a string loses the stack and the failure category. Enforced by Biome
  `useThrowOnlyError` (error). Source: https://biomejs.dev/linter/rules/use-throw-only-error/.
- **R-G7 Null as a signal.** Not mechanically detectable: whether `null` means "absent" or "failed" is a meaning,
  not a syntax. tsc strictNullChecks forces callers to handle it; reviewers judge the rest.

## 4. How the checks run

- `typecheck`, `lint`, `web-typecheck`: unchanged project commands, whole project, must pass (they do on base).
- `biome` (`biome.sh`): Biome 2.5.15 with `.dexter/quality/web/biome.jsonc`, run from `turbollm/` with a relative
  `--config-path` (from the repository root Biome refuses the nested `turbollm/biome.jsonc` root; with an absolute
  config path it skips the project scan and the type-aware rules report nothing, verified on a probe). GitHub
  reporter, one line per finding with the absolute path; `--error-on-warnings`. About 0.8 s per file.
- `react` (`eslint.sh`): ESLint 10.17.0 from `turbollm/web` with `.dexter/quality/web/eslint.config.mjs`, unix
  format (ESLint 9 moved it to `eslint-formatter-unix`: https://eslint.org/docs/latest/use/migrate-to-9.0.0).
  React Compiler findings print a code frame whose header repeats the path, so such a finding counts twice in the
  per-file ratchet; the count is consistent, so new findings still raise it. About 1.3 s per file.
- `rules` / `rule-tests`: ast-grep 0.51.4; every rule has a test with passing and failing examples
  (`rule-tests/`, snapshots in `rule-tests/__snapshots__`). A scan of all 1,900 files takes under a second.
- Per-edit: `rules` for every .ts/.tsx, `biome` for daemon and web sources, `react` for web sources.

## 5. Gaps (not mechanically enforced)

- Cancel/complete races, absorbing end states, one owner for transitions (MGEN-C-044, MGEN-C-102): behaviour;
  tests.
- Preview latest-wins and rate cap (MGEN-C-042), percent never decreasing and rounded down only where shown
  (MGEN-C-085): behaviour; tests.
- Notices sent only after commit (MGEN-C-057), reference index updated in the same step as the chat write
  (MGEN-C-108): transaction ordering is not visible to a linter.
- Logging of prompt text or credentials (MGEN-C-081, MGEN-C-112): whether a logged value is sensitive is not
  decidable from syntax.
- Unbounded in-memory caches: a Map that grows without eviction cannot be told from a bounded one structurally.
- Timer and listener leaks in the daemon (setInterval without clear, bus subscriptions without unsubscribe): the
  release can live in another function or object; only the React effect case (R-W2) is checked.
