// Built-in tool definitions and execution (v0.7.0).
// Tools: web_search (Tavily), fetch_url, run_code (Node vm sandbox, isolated in a worker thread).
import { Worker } from 'node:worker_threads'
import { fetchWithSsrfCheck } from './security.js'
import { extractPdfText, isPdfResponse } from './pdf-text.js'
import { RUN_CODE_TIMEOUT_MS } from './run-code-sandbox.js'
import type { SearchConfig } from './search-providers.js'
import {
  ageInDays, aggregatorPenalty, currentnessMultiplier, freshnessSignal, officialDocsBoost,
  officialSourceBoost, research, type ResearchResult,
} from './research-service.js'

// ── Tool JSON-schema definitions (OpenAI tool format) ─────────────────────

/**
 * Build the web_search tool definition, stamped with the CURRENT date.
 *
 * Built per request rather than defined once as a const, for two reasons. A daemon can run for
 * weeks, so a date captured at module load would go stale exactly the way the conversation's
 * frozen system prompt did. And more importantly, the date has to appear HERE: a traced run
 * showed a model with `Today's date is 2026-07-20` in its system prompt still searching
 * "...16GB VRAM 2025" twice, because the schema it reads while composing a query sat thousands
 * of characters away from that line — and the schema's own example said "2025".
 */
export function webSearchTool(today: string = todayIso()) {
  const year = today.slice(0, 4)
  return {
    type: 'function' as const,
    function: {
      name: 'web_search',
      description:
        `Search the web for real-time information. TODAY IS ${today}. ` +
        'Call this BEFORE answering any question that depends on current events, recent data, prices, specific facts, or anything your training data may not cover accurately. ' +
        // The failure this addresses, observed in a real run: asked for the best current option in
        // a category, the model searched for the specific products it remembered — all superseded —
        // and got accurate pages about obsolete things. Retrieval cannot correct a stale question.
        'DISCOVERY BEFORE RECALL: when you need what is best/current/latest in some category, your FIRST search must NOT name a specific product, model, version, brand or person you are recalling from memory — what you remember may have been replaced, and a search only returns what you ask about. ' +
        `Search the category itself plus the current year (e.g. "<category> ${year}", "latest <category> released"), read which names actually exist now, and only THEN search those names. ` +
        'Run multiple focused searches rather than one broad one for complex questions. ' +
        'Returns up to 8 pre-ranked results. Each entry carries a substantial excerpt from the page — not a one-line snippet — plus a relevanceScore (0–1), a source URL, and the publication date when the source reports one. ' +
        'Judge sources by authority, not only by how closely their wording echoes the question: prefer primary and official sources — the organisation\'s own site, official documentation, the original announcement, report, filing, or paper — over roundups, listicles and "best of" articles, which are often re-titled stale content dressed up as current. ' +
        'When an excerpt reads as authoritative but is too thin to answer from, call fetch_url on that result to read the full page rather than filling the gap from memory.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'A precise, specific search query. Use key terms and identifiers. ' +
              // Examples carry the live year deliberately: the previous hardcoded "2025" was
              // teaching every model to date its queries to a year that is no longer current.
              `When recency matters use ${year} — never a year you recall from training, which is how a search silently returns correct answers about superseded things. ` +
              `Good: "Python 3.13 release date new features". Bad: "Python new stuff". ` +
              `Good: "NVIDIA RTX 5090 benchmark ${year}". Bad: "new GPU benchmarks".`,
          },
          intent: {
            type: 'string',
            enum: ['factual', 'recent_news', 'comparison', 'how_to'],
            description: 'Optional: the type of answer needed. Helps the retrieval service weight results appropriately.',
          },
          freshness: {
            type: 'string',
            enum: ['current', 'any'],
            description:
              'Optional: "current" asks the search provider for recent results and penalises sources published more than 90 days ago. ' +
              'Pass "current" whenever the answer can go stale: questions using latest/newest/current/right now/this year, ' +
              'software releases and version numbers, prices, benchmarks, rankings, ongoing events, and news. ' +
              'Omit it (or pass "any") for timeless background facts such as definitions, history, or how something works.',
          },
        },
        required: ['query'],
      },
    },
  }
}

export const FETCH_URL_TOOL = {
  type: 'function' as const,
  function: {
    name: 'fetch_url',
    description: 'Fetch the text content of a URL. Returns the main text of the page, stripped of HTML. PDF documents are read too when PDF reading is enabled in Settings: their text layer is extracted like page text, and scanned pages are read by text recognition (OCR, English only, first 10 scanned pages).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to fetch.' },
      },
      required: ['url'],
    },
  },
}

export const RUN_CODE_TOOL = {
  type: 'function' as const,
  function: {
    name: 'run_code',
    description: 'Execute a JavaScript snippet and return the result. Useful for calculations, data transformation, and logic. No network, file, or process access.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'JavaScript code to execute, run as a function body: use a `return` statement for the result (e.g. `return 21 * 2`) — a bare last expression is discarded. console.log output is also captured.' },
      },
      required: ['code'],
    },
  },
}

// ── Web search — F-021 retrieval service ──────────────────────────────────────

export type { ResearchResult }

/** PURE: today's date as 'YYYY-MM-DD' (UTC), stamped on results so the model can tell how old
 *  a source is instead of guessing from its training cutoff. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

/** PURE: accept only a strict, real 'YYYY-MM-DD' calendar date in a sane range, else undefined.
 *  Every date rendered by this module comes from remote pages or search providers, so this is the
 *  single choke point that keeps untrusted text out of the result block — nothing containing a
 *  '|' or a newline can survive it, so a hostile page cannot forge extra fields or result entries. */
export function normalizeIsoDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const match = /\d{4}-\d{2}-\d{2}/.exec(raw)
  if (!match) return undefined
  const iso = match[0]
  const ms = Date.parse(`${iso}T00:00:00Z`)
  if (Number.isNaN(ms)) return undefined
  // Rejects calendar-invalid dates that would otherwise roll over (e.g. 2026-02-31).
  if (new Date(ms).toISOString().slice(0, 10) !== iso) return undefined
  const year = Number(iso.slice(0, 4))
  // Absurd dates: pre-web, or far enough ahead to be a broken clock rather than a scheduled post.
  if (year < 1990 || year > new Date().getUTCFullYear() + 1) return undefined
  return iso
}

/** PURE: flatten remote text to a single line. The result block is newline-delimited and
 *  re-parsed by chat-routes.ts, so any page-controlled field that is allowed to contain a
 *  newline can forge an entire extra `[N]` source entry (F-019).
 *
 *  Two classes of character need handling beyond a plain `\s` collapse. Both were found by
 *  replaying a hostile fixture through the real chat-routes parser, and both matter more now
 *  that a passage is a multi-sentence excerpt rather than one sentence — more attacker-chosen
 *  text per result is more room to hide them:
 *   - U+0085 (NEL) is a Unicode line terminator that JavaScript's `\s` does NOT cover, so it
 *     survived the old collapse. It cannot forge a block on its own (the parser keys off a
 *     literal `\n`), but it still reaches the model and the sources panel as a live break.
 *   - Bidi and invisible formatting controls cannot forge a block either, but they let a
 *     hostile title or excerpt RENDER in the panel as text it does not contain — visually
 *     reordered, or with segments hidden. They are dropped rather than collapsed because they
 *     are zero-width: turning them into spaces would corrupt legitimate text. U+200C/U+200D
 *     (ZWNJ/ZWJ) are deliberately NOT dropped — they are load-bearing in Indic, Persian and
 *     Arabic script and in emoji sequences, and this app is general-purpose. */
function oneLine(s: string): string {
  return s
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\s\u0085]+/g, ' ')
    .trim()
}

/** PURE: render a result's publication date for the model, e.g. "2026-07-14 (6 days ago)".
 *  Says "unknown" rather than staying silent — an absent date must not read as a fresh one. */
function publishedLabel(r: ResearchResult): string {
  const iso = normalizeIsoDate(r.publishedDate)
  if (!iso) return 'unknown'
  const age = r.ageDays
  if (typeof age !== 'number' || !Number.isFinite(age) || age < 0) return iso
  if (age === 0) return `${iso} (today)`
  return `${iso} (${age === 1 ? '1 day' : `${age} days`} ago)`
}

/** PURE: the schema declares a single required `query: string`, but a model sometimes emits
 *  `queries: string[]` instead (seen from a small local model whose tool-calling drifted from
 *  the declared schema) — fall back to the first entry rather than silently treating the call
 *  as query-less. */
export function resolveSearchQuery(args: Record<string, unknown>): string {
  if (typeof args.query === 'string') return args.query
  if (Array.isArray(args.queries) && typeof args.queries[0] === 'string') return args.queries[0]
  return ''
}

/** Ceiling on bytes read per date probe. Publication metadata lives in <head>, so the first
 *  chunk is enough — and a cap is what stops a hostile or merely enormous page from tying up
 *  the search. */
const DATE_PROBE_MAX_BYTES = 96_000
/** Per-probe timeout. Short on purpose: a missing date costs a "Published: unknown" label,
 *  which is honest, whereas a slow probe costs the whole research turn. */
const DATE_PROBE_TIMEOUT_MS = 4_000

/**
 * Fill in publication dates the search provider did not supply, by reading each page's own
 * metadata. Measured motivation: across 8 real searches the provider returned a date for
 * 0 of 80 results (Tavily only emits `published_date` on `topic:'news'`), so `freshnessSignal`
 * was permanently 'unknown' and the 0.2 freshness weight was inert — the model could not tell
 * a 2025 page from a 2026 one, which is precisely the reported "gives me stale data" symptom.
 *
 * Deliberately best-effort and non-fatal: probes run concurrently, each is SSRF-checked,
 * byte-capped and short-timeout'd, and ANY failure simply leaves the result's date unknown.
 * A research turn must never fail, hang, or lose results because a source was slow.
 * Mutates in place; only fields derived from the discovered date are touched.
 */
/**
 * Warn the model, in the results themselves, when this result set cannot support a
 * recommendation on its own.
 *
 * Why this is a data-level note rather than one more line of system prompt: a traced run showed
 * a mid-size local model reliably obeying single concrete rules (it passed freshness:'current'
 * on 7 of 7 calls) while multi-step strategy instructions drifted after the first search. So the
 * warning is delivered at the moment of reading, attached to the evidence it describes.
 *
 * It is also just true. Some questions ("best X for Y") are commercially farmed keywords where
 * essentially every indexed page is a roundup — verified independently of any one provider. A
 * roundup is fine for LEARNING WHICH NAMES EXIST and useless for establishing that one is
 * current, so saying exactly that is more honest than silently ranking one of them first.
 *
 * Topic-agnostic: it fires off the structural signals already computed, never off the subject.
 */
export function sourceAdvisory(query: string, results: ResearchResult[]): string | null {
  if (results.length === 0) return null
  const roundups = results.filter((r) => aggregatorPenalty(r.title, r.url) > 0).length
  const primaries = results.filter(
    (r) => officialSourceBoost(query, r.url) > 0 || officialDocsBoost(r.url) > 0,
  ).length
  // Only when roundups dominate AND nothing first-party made the cut — a mixed set means the
  // model has a real source available and needs no nudge.
  if (primaries > 0 || roundups < Math.ceil(results.length / 2)) return null
  return (
    `CAUTION: ${roundups} of these ${results.length} results are roundup/"best of" pages and none is a primary or official source. ` +
    'Pages like these are frequently re-published with a new date and stale contents, so they establish which names EXIST, not which is current or correct. ' +
    'Treat every name below as a CANDIDATE, not an answer: before recommending one, search that name against its own official source (the maker/organisation/authority behind it) and confirm the specifics there. ' +
    'If you cannot confirm a candidate that way, say so rather than repeating the roundup.'
  )
}

export async function backfillPublishedDates(results: ResearchResult[]): Promise<void> {
  const missing = results.filter((r) => !r.publishedDate)
  if (missing.length === 0) return

  await Promise.allSettled(
    missing.map(async (r) => {
      let resp: Response
      try {
        // Same guard as fetch_url, on every redirect hop; never probe internal hosts.
        const fetched = await fetchWithSsrfCheck(r.url, {
          headers: { 'User-Agent': 'TurboLLM/0.7 (tool-fetch)' },
          signal: AbortSignal.timeout(DATE_PROBE_TIMEOUT_MS),
        })
        if (typeof fetched === 'string') return
        resp = fetched
      } catch {
        return
      }
      if (!resp.ok || !resp.body) return

      // Stream only as far as the byte cap: <head> comes first, so this reads the metadata
      // without pulling whole articles across the wire.
      let html = ''
      try {
        const reader = resp.body.getReader()
        const decoder = new TextDecoder()
        let read = 0
        while (read < DATE_PROBE_MAX_BYTES) {
          const { done, value } = await reader.read()
          if (done) break
          read += value.byteLength
          html += decoder.decode(value, { stream: true })
        }
        await reader.cancel().catch(() => {})
      } catch {
        return
      }

      // extractPublishedDate funnels through normalizeIsoDate, so nothing but a bare
      // 'YYYY-MM-DD' can reach the rendered block (F-019).
      const iso = extractPublishedDate(html)
      if (!iso) return
      r.publishedDate = iso
      r.ageDays = ageInDays(iso)
      r.freshnessSignal = freshnessSignal(r.ageDays)
    }),
  )
}

/**
 * Why web_search cannot run. Structural, not per-engine and not per-provider:
 *  - 'not_configured'  — no search provider is set up, so the tool exists but cannot execute.
 *  - 'tools_unreachable' — the tool list never reached the model at all. Today that is the
 *    engine-kind gate in chat-routes.ts (ADR-111: vLLM/SGLang reject a `tools` array unless
 *    launched with --enable-auto-tool-choice and a --tool-call-parser), but it equally covers
 *    an empty registry or an Agent allow-list that filtered web_search out. Anything that
 *    leaves the model unable to search reports the same way, so a future engine with the same
 *    limitation degrades honestly without anyone adding its name here.
 */
export type WebSearchUnavailableReason = 'not_configured' | 'tools_unreachable'

/**
 * PURE: the honest explanation shown to the MODEL when a research turn cannot search.
 *
 * Why this exists: the Research persona's prompt asserts it has searched, and the engine-kind
 * gate suppresses tools SILENTLY — so on an engine that cannot receive tools the model
 * performs zero searches, answers purely from training data, and the user gets a confident,
 * uncited, potentially years-stale answer with nothing indicating anything went wrong. That is
 * the same reported "stale data" symptom as a bad ranking, but invisible. Telling the model
 * plainly that it has no search access converts a silent wrong answer into a stated limitation.
 *
 * Deliberately topic-agnostic: it describes the CAPABILITY that is missing and says nothing
 * about the subject being researched, so it reads the same for a medical, legal or sports
 * question.
 */
export function webSearchUnavailableMessage(reason: WebSearchUnavailableReason): string {
  const cause = reason === 'not_configured'
    ? 'No web-search provider is configured (Settings → Tools).'
    : 'Web search is not available in this conversation — the active engine did not receive the tool list.'
  return (
    `${cause} You CANNOT search the web on this turn, and no results will arrive however many times you ask. ` +
    'Answer from your own knowledge only, and say so plainly at the top of your reply: state that you could not search, ' +
    'that what follows is from training data which may be out of date, and flag anything that is likely to have changed since. ' +
    'Do not claim or imply that you searched, do not invent sources, citations, URLs or dates, and do not emit a confidence line.'
  )
}

export async function execWebSearch(args: Record<string, unknown>, searchCfg: SearchConfig): Promise<string> {
  const query = resolveSearchQuery(args)
  if (!query.trim()) return 'Error: query is required.'

  const intent = typeof args.intent === 'string' ? args.intent : undefined
  const freshness = args.freshness === 'current' || args.freshness === 'any' ? args.freshness : undefined

  let results: ResearchResult[]
  try {
    results = await research({ query, intent, freshness }, searchCfg)
  } catch (e) {
    return `Error: could not reach the ${searchCfg.provider} search provider — ${(e as Error).message}`
  }

  if (results.length === 0) return 'No results found.'

  // Providers rarely supply dates on general search; read them off the pages instead, so the
  // model can actually weigh a source's age instead of seeing "unknown" on every line.
  await backfillPublishedDates(results)

  // Now that ages are actually known, honour an explicit request for CURRENT information.
  // This runs here rather than inside research()'s scorer because at scoring time almost every
  // age is still unknown — applying it there let a 2007 encyclopedia article outrank a page
  // published the same day, since an undated result escapes the constraint entirely.
  if (freshness === 'current') {
    for (const r of results) {
      if (typeof r.ageDays === 'number') {
        r.relevanceScore = Math.round(r.relevanceScore * currentnessMultiplier(r.ageDays) * 1000) / 1000
      }
    }
    results.sort((a, b) => b.relevanceScore - a.relevanceScore)
  }

  const retrieved = todayIso()
  // The query is echoed on one line: strip newlines so it cannot fake a `[N]` result block.
  const lines: string[] = [
    `RESEARCH RESULTS (${results.length} ranked results for "${query.replace(/\s+/g, ' ')}"):`,
    `Retrieved: ${retrieved} — this search ran today, so treat ${retrieved} as the current date. ` +
      'Weigh each result against its Published date; "Published: unknown" means the source reported no date, not that it is current.',
  ]
  // Sits in the header, above the `[N]` blocks: chat-routes.ts's sources parser anchors on
  // `[N]`, so header lines are invisible to it and cannot disturb the sources panel.
  const advisory = sourceAdvisory(query, results)
  if (advisory) lines.push(advisory)
  for (const [i, r] of results.entries()) {
    // Title and passage are attacker-controlled page text and both terminate a line of this
    // block format, so both are collapsed to a single line. Without this a page whose winning
    // text contains newlines can emit its own `[N]/Source:/Domain:/Key passage:` block —
    // verified to forge a fully-attacker-controlled entry that chat-routes.ts then persists as
    // a real citation. The passage is now a multi-sentence excerpt rather than one sentence, so
    // it carries far more attacker-chosen text through here; oneLine() is what makes that safe.
    lines.push(`\n[${i + 1}] ${oneLine(r.title)}`)
    lines.push(`Source: ${r.url}`)
    // Published/Retrieved are appended AFTER Freshness on purpose: chat-routes.ts re-parses this
    // exact line into the UI's sources panel, and this ordering keeps its prefix match intact.
    lines.push(`Domain: ${r.domain} | Relevance: ${r.relevanceScore.toFixed(2)} | Freshness: ${r.freshnessSignal} | Published: ${publishedLabel(r)} | Retrieved: ${retrieved}`)
    // MUST stay the LAST line of the block: chat-routes.ts captures this field forward to the
    // next `[N]` or end-of-string, so any labelled line added after it would be swallowed into
    // the citation text. The excerpt's size is not tuned here — see MAX_PASSAGE_CHARS in
    // research-service.ts, which bounds the per-result payload this line renders.
    lines.push(`Key passage: ${oneLine(r.passage)}`)
  }
  return lines.join('\n').trim()
}

// ── Fetch URL ─────────────────────────────────────────────────────────────

/** Meta name/property keys that carry a publication date, lowercased. */
const DATE_META_KEYS = new Set([
  'article:published_time',
  'og:article:published_time',
  'og:published_time',
  'datepublished',
  'date',
  'dc.date',
  'dc.date.issued',
  'pubdate',
  'publish-date',
])

/**
 * The page cut after its last `>`. A tag pattern (`<meta\s[^>]*>`, `<[^>]+>`) can only match before
 * that point, but run on the whole page it is quadratic: at each `<` with no `>` anywhere after it,
 * it scans to the end of the page before giving up, so a crafted page of `<meta `s or `<`s blocked
 * the event loop (about 80 minutes for one 2 MiB fetch_url page, seconds per search result in the
 * date backfill). On the cut page every start finds its `>`, so the same patterns find the same
 * matches in linear time.
 */
function upToLastTag(html: string): string {
  return html.slice(0, html.lastIndexOf('>') + 1)
}

/**
 * The bodies of the page's JSON-LD `<script>` blocks, in page order: exactly what
 * /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi captures, without
 * that pattern's quadratic backtracking (over every `type=` in a tag, and to the end of the page
 * for a `</script>` that never comes).
 */
function* jsonLdBlocks(html: string): Generator<string> {
  const page = upToLastTag(html)
  const open = /<script[^>]*>/gi
  const close = /<\/script>/gi
  for (let tag = open.exec(page); tag; tag = open.exec(page)) {
    if (!/type=["']application\/ld\+json["']/i.test(tag[0])) continue
    close.lastIndex = open.lastIndex
    const end = close.exec(page)
    // No `</script>` after this tag means none after any later tag either.
    if (!end) return
    yield page.slice(open.lastIndex, end.index)
    open.lastIndex = close.lastIndex
  }
}

/**
 * PURE: best-effort publication date from raw HTML, in priority order:
 * JSON-LD `datePublished` → publication-date `<meta>` → `<time datetime>`.
 * Returns 'YYYY-MM-DD' or undefined.
 *
 * Must run on the RAW html: the strip chain in execFetchUrl removes <script> (killing JSON-LD)
 * and every tag attribute (killing <meta content> and <time datetime>), so by the time the model
 * sees the page, all three date signals are already gone.
 */
export function extractPublishedDate(html: string): string | undefined {
  // Matched by regex rather than JSON.parse — the page is untrusted and we only ever want a
  // date-shaped substring out of it, never a parsed object graph.
  for (const block of jsonLdBlocks(html)) {
    const iso = normalizeIsoDate(/"datePublished"\s*:\s*"([^"]{1,64})"/i.exec(block)?.[1])
    if (iso) return iso
  }

  const tags = upToLastTag(html)
  // Attribute order varies across sites, so match the whole tag and pick the pieces out of it.
  for (const tag of tags.matchAll(/<meta\s[^>]*>/gi)) {
    const key = /\b(?:property|name|itemprop)\s*=\s*["']([^"']{1,64})["']/i.exec(tag[0])?.[1]
    if (!key || !DATE_META_KEYS.has(key.trim().toLowerCase())) continue
    const iso = normalizeIsoDate(/\bcontent\s*=\s*["']([^"']{1,64})["']/i.exec(tag[0])?.[1])
    if (iso) return iso
  }

  for (const tag of tags.matchAll(/<time\s[^>]*>/gi)) {
    const iso = normalizeIsoDate(/\bdatetime\s*=\s*["']([^"']{1,64})["']/i.exec(tag[0])?.[1])
    if (iso) return iso
  }

  return undefined
}

/** Meta keys carrying a LAST-MODIFIED date, lowercased. */
const MODIFIED_META_KEYS = new Set(['article:modified_time', 'og:updated_time', 'datemodified', 'last-modified', 'dc.date.modified'])

/**
 * PURE: best-effort LAST-MODIFIED date from raw HTML ('YYYY-MM-DD' or undefined).
 *
 * Why this exists: on a living document `datePublished` is the CREATION date and is
 * actively misleading about how current the content is. Measured on
 * en.wikipedia.org/wiki/Qwen — datePublished 2024-11-29, dateModified 2026-07-19, with
 * body text current to May 2026. Reporting only "Published: 2024-11-29" tells the model
 * to discount the freshest source it has, which is the exact failure this whole change
 * set exists to fix, just inverted. Both dates are reported so the model can judge.
 */
export function extractModifiedDate(html: string): string | undefined {
  for (const block of jsonLdBlocks(html)) {
    const iso = normalizeIsoDate(/"dateModified"\s*:\s*"([^"]{1,64})"/i.exec(block)?.[1])
    if (iso) return iso
  }
  for (const tag of upToLastTag(html).matchAll(/<meta\s[^>]*>/gi)) {
    const key = /\b(?:property|name|itemprop)\s*=\s*["']([^"']{1,64})["']/i.exec(tag[0])?.[1]
    if (!key || !MODIFIED_META_KEYS.has(key.trim().toLowerCase())) continue
    const iso = normalizeIsoDate(/\bcontent\s*=\s*["']([^"']{1,64})["']/i.exec(tag[0])?.[1])
    if (iso) return iso
  }
  return undefined
}

/**
 * Ceiling on the total characters fetch_url returns for one page, header included.
 *
 * Raised from 4,000 (ADR-230, quality over speed). The tradeoff is real in both directions:
 * a bigger ceiling costs prefill time and context on every fetch, but 4,000 chars is roughly
 * the first screen of a page, and the substance of the documents worth fetching — a spec
 * table, a reference page, a guidance document, a filing — reliably sits BELOW the
 * navigation, boilerplate and intro that the strip chain leaves in place. Measured effect of
 * the old cap: the model fetched an authoritative source, got its masthead, and answered
 * from memory anyway, which is the failure fetch_url exists to prevent. 20,000 chars is
 * ~5k tokens: affordable several times over in the long contexts that are routine on target
 * hardware, and still far below any single page's full text, so a hostile or merely enormous
 * document cannot flood the window. Tune here — nothing else depends on the value.
 */
export const FETCH_URL_MAX_CHARS = 20_000

/** Raw bytes fetch_url reads before it stops. Far above FETCH_URL_MAX_CHARS because the tool
 *  returns TEXT: an HTML page's scripts, styles and markup are stripped first, and on a heavy page
 *  they can fill most of the first megabyte before the content starts. Still a hard bound, so an
 *  enormous or endless body cannot balloon the daemon's memory (a phone's, on Android); a page cut
 *  here gets the truncation marker below like any other over-long page. */
const FETCH_URL_MAX_BYTES = 2 * 1024 * 1024

/** Raw bytes read of a PDF body before fetch_url stops. PDFs need their own, higher bound than
 *  HTML: a document's cross-reference table sits at its END, so a file cut at the HTML cap
 *  would never parse, and a real reference PDF (a spec, a filing) is commonly a few MB. Still
 *  a hard bound, on bytes in memory at once — the same phone-memory argument as
 *  FETCH_URL_MAX_BYTES. A file cut here is reported as too large rather than half-parsed. */
export const FETCH_URL_PDF_MAX_BYTES = 10 * 1024 * 1024

/** Appended when a page is cut, so the model knows it is looking at a PREFIX and can decide
 *  to fetch a more specific URL rather than concluding the page did not contain the answer.
 *  Static text: no page content reaches it, so it cannot be spoofed into a different field. */
const FETCH_URL_TRUNCATION_MARKER =
  '\n[truncated: this page was longer than the fetch limit and is cut off here. ' +
  'If the answer is not above, fetch a more specific URL on this site rather than assuming the page lacks it.]'


/** Byte at absolute position `i` across a list of chunks (the magic-byte sniff reads a
 *  signature that may arrive split across stream chunks). */
function byteAt(chunks: Uint8Array[], i: number): number | undefined {
  for (const c of chunks) {
    if (i < c.length) return c[i]
    i -= c.length
  }
  return undefined
}

/** Total wall-clock for fetching a PDF body once its headers arrived. The 15 s budget below
 *  covers connecting and the headers (and any non-PDF body, unchanged); a 10 MB PDF on an ordinary
 *  connection needs longer than that, so a PDF reply gets this budget for its body instead. */
export const FETCH_URL_PDF_BODY_TIMEOUT_MS = 60_000

export async function execFetchUrl(
  args: Record<string, unknown>,
  opts: { pdfReading?: boolean; headersTimeoutMs?: number; pdfBodyTimeoutMs?: number; dataDir?: string } = {},
): Promise<string> {
  const url = String(args.url ?? '').trim()
  if (!url) return 'Error: url is required.'
  if (!/^https?:\/\//i.test(url)) return 'Error: URL must start with http:// or https://'

  let resp: Response
  // One controller instead of AbortSignal.timeout(15_000): same 15 s default, but a PDF body can be
  // given its own, longer budget once we know the reply is a PDF (see FETCH_URL_PDF_BODY_TIMEOUT_MS).
  const abort = new AbortController()
  let abortTimer = setTimeout(() => abort.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), opts.headersTimeoutMs ?? 15_000)
  const rearmTimeout = (ms: number) => {
    clearTimeout(abortTimer)
    abortTimer = setTimeout(() => abort.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
  }
  try {
    const fetched = await fetchWithSsrfCheck(url, {
      headers: { 'User-Agent': 'TurboLLM/0.7 (tool-fetch)' },
      signal: abort.signal,
    })
    if (typeof fetched === 'string') { clearTimeout(abortTimer); return fetched }
    resp = fetched
  } catch (e) {
    clearTimeout(abortTimer)
    return `Error: could not fetch URL — ${(e as Error).message}`
  }

  const contentType = resp.headers.get('content-type') ?? ''
  // The URL that actually answered (after redirects): a link that redirects to a .pdf file is a
  // PDF, and a .pdf-looking link that redirects to a page is not. resp.url is empty on a
  // hand-built Response, so the requested URL stays the fallback.
  const asPdf = isPdfResponse(contentType, resp.url || url)
  if (asPdf) rearmTimeout(opts.pdfBodyTimeoutMs ?? FETCH_URL_PDF_BODY_TIMEOUT_MS)
  // Streamed up to FETCH_URL_MAX_BYTES instead of resp.text(), which would buffer a huge or
  // endless body whole before any of it is cut. A PDF body is collected as BYTES instead of
  // decoded text: its text layer is extracted below, and a UTF-8 decode of raw PDF bytes was
  // the garbage GitHub #52's PDF report came from.
  let text = ''
  let cut = false
  let pdfBytes: Uint8Array | null = null
  let pdfReadFailed = false
  let sniffedPdf = false
  let pdfDisabled = false
  let pdfNoBody = false
  if (resp.body) {
    const reader = resp.body.getReader()
    let read = 0
    // The first chunk is read up front so a MISLABELED PDF (a static host serving
    // text/plain, or no type at all on a URL without a .pdf path) is caught by its magic
    // bytes - the header check above alone still hands the model raw PDF syntax, the exact
    // #52 complaint. An HTML page keeps its real type: a page *about* PDFs can contain the
    // same bytes as text.
    // Read far enough for the magic sniff: a stream may deliver the 5 signature bytes
    // split across chunks (or after empty ones), so accumulate until 5 bytes or EOF.
    const head: Uint8Array[] = []
    let headFailed = false
    try {
      while (read < 5) {
        const r = await reader.read()
        if (r.done) break
        read += r.value.byteLength
        head.push(r.value)
      }
    } catch {
      headFailed = true
    }
    sniffedPdf =
      !asPdf &&
      !contentType.toLowerCase().includes('html') &&
      read >= 5 &&
      byteAt(head, 0) === 0x25 && // %
      byteAt(head, 1) === 0x50 && // P
      byteAt(head, 2) === 0x44 && // D
      byteAt(head, 3) === 0x46 && // F
      byteAt(head, 4) === 0x2d // -
    if (sniffedPdf) rearmTimeout(opts.pdfBodyTimeoutMs ?? FETCH_URL_PDF_BODY_TIMEOUT_MS)
    if ((asPdf || sniffedPdf) && opts.pdfReading !== true) {
      // PDF reading is off: nothing more is read or decoded, so neither a parser nor the old
      // raw-bytes-as-text path ever sees the document.
      pdfDisabled = true
    } else if (asPdf || sniffedPdf) {
      const chunks: Uint8Array[] = head
      if (headFailed) pdfReadFailed = true
      if (read >= FETCH_URL_PDF_MAX_BYTES) cut = true
      if (!cut && !pdfReadFailed) {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            read += value.byteLength
            if (read >= FETCH_URL_PDF_MAX_BYTES) { cut = true; break }
            chunks.push(value)
          }
        } catch {
          // A mid-stream read failure leaves `read` counting bytes we never actually got:
          // assembling `whole` anyway would hand the parser a zero-padded forgery that can
          // "parse" misleadingly. A truncated download is an unreadable PDF, not a document.
          pdfReadFailed = true
        }
      }
      if (!cut && !pdfReadFailed) {
        const whole = new Uint8Array(read)
        let at = 0
        for (const chunk of chunks) { whole.set(chunk, at); at += chunk.byteLength }
        pdfBytes = whole
      }
    } else {
      const decoder = new TextDecoder()
      try {
        if (headFailed) throw new Error('body read failed')
        for (const chunk of head) {
          text += decoder.decode(chunk, { stream: true })
          if (read >= FETCH_URL_MAX_BYTES) { cut = true; break }
        }
        if (!cut) {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            read += value.byteLength
            text += decoder.decode(value, { stream: true })
            if (read >= FETCH_URL_MAX_BYTES) { cut = true; break }
          }
        }
        text += decoder.decode()
      } catch {
        text = ''
      }
    }
    await reader.cancel().catch(() => {})
  } else if (asPdf) {
    // No body at all: the disabled note still wins over the no-content note, as it does on
    // the with-body path (the pdfDisabled check there comes first too).
    if (opts.pdfReading === true) pdfNoBody = true
    else pdfDisabled = true
  }
  clearTimeout(abortTimer)
  let content: string
  let published: string | undefined
  let modified: string | undefined

  if (asPdf || sniffedPdf) {
    if (pdfDisabled) {
      content = '(PDF reading is disabled, so this document was not read. It can be turned on in Settings, under Tool permissions.)'
    } else if (cut) {
      // Static text, like the truncation marker's: no page bytes reach it. A cut PDF cannot
      // be parsed (its xref table is at the end), so "too large" is the honest answer, not a
      // half-document.
      content = `(this PDF is larger than the ${Math.round(FETCH_URL_PDF_MAX_BYTES / 1024 / 1024)} MB fetch limit and was not read. Fetch a smaller document or a specific page instead.)`
    } else if (pdfNoBody) {
      content = '(the server sent no content for this PDF, so there was nothing to read.)'
    } else if (pdfReadFailed || pdfBytes === null) {
      content = '(this PDF could not be downloaded completely and was not read. Try again, or fetch a specific page instead.)'
    } else {
      const outcome = await extractPdfText(pdfBytes, { dataDir: opts.dataDir })
      // Both failure notes are static text, like the truncation marker's: no document bytes
      // reach them, so a hostile file cannot spoof the message. Scans are the common
      // text-less case; a model told plainly will not invent the document's contents.
      // OCR'd pages are flagged in a static note (page numbers only): recognition can misread
      // digits, and a model told so will say it instead of presenting a total as certain.
      const ocrNote = outcome.kind === 'text' && outcome.ocrPages?.length
        ? `(Pages ${outcome.ocrPages.join(', ')} are scans and were read by text recognition (OCR). Check amounts and names against the original before relying on them.)\n`
        : ''
      const skippedNote = outcome.kind === 'text' && outcome.skippedPages?.length
        ? `\n(Pages ${outcome.skippedPages.join(', ')} have no text and could not be read (scans or blank pages).)`
        : ''
      content = outcome.kind === 'text'
        ? ocrNote + outcome.text + skippedNote
        : outcome.kind === 'scanned_offline'
          ? '(this PDF is a scan with no text layer. Reading it needs a one-time download of the text-recognition language data, which could not be fetched right now (offline or blocked). Try again when online. Its contents are not available.)'
        : outcome.kind === 'busy'
          ? '(the document reader is busy with other PDFs right now and this one was queued too long. Try again shortly.)'
          : outcome.kind === 'unavailable'
            ? '(PDF reading is not available in this install, so this document was not read.)'
          : outcome.kind === 'timeout'
            ? '(this PDF took too long to read and was stopped. It may be unusually complex or damaged; its contents are not available.)'
            : '(this PDF has no readable text layer — it may be a scan, encrypted, or corrupt. Its contents are not available.)'
    }
  } else if (contentType.includes('text/html')) {
    published = extractPublishedDate(text)
    modified = extractModifiedDate(text)
    // Strip HTML tags and collapse whitespace, in linear time and with the output the plain
    // patterns gave. `<script[\s\S]*?<\/script>` rescanned to the end of the page from every
    // unclosed `<script` (quadratic), so the scan now runs to the end once and puts that unclosed
    // tail back unchanged, as the plain pattern never removed it. `<[^>]+>`: see upToLastTag.
    const keepUnclosed = (match: string, close: string) => (close ? '' : match)
    const code = text
      .replace(/<script[\s\S]*?(<\/script>|$)/gi, keepUnclosed)
      .replace(/<style[\s\S]*?(<\/style>|$)/gi, keepUnclosed)
    const tagsEnd = upToLastTag(code).length
    content = (code.slice(0, tagsEnd).replace(/<[^>]+>/g, ' ') + code.slice(tagsEnd))
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\s{2,}/g, ' ')
      .trim()
  } else {
    content = text.trim()
  }

  // Built only from validated ISO dates and today's date — no page text reaches this line, so a
  // hostile document cannot spoof or overrun it. `Updated` is emitted only when the page reports a
  // modified date NEWER than its published date: on a living document (wiki, changelog, docs page)
  // the published date alone would make a source updated yesterday look years stale.
  const header = modified && modified > (published ?? '')
    ? `Published: ${published ?? 'unknown'} | Updated: ${modified} | Retrieved: ${todayIso()}`
    : `Published: ${published ?? 'unknown'} | Retrieved: ${todayIso()}`

  // Reserve room for the marker so a truncated page still fits under the ceiling — the old
  // code sliced to the full budget and THEN appended, overshooting by the marker's length.
  const budget = FETCH_URL_MAX_CHARS - header.length - 1 - FETCH_URL_TRUNCATION_MARKER.length
  if (content.length > budget || cut) content = content.slice(0, budget) + FETCH_URL_TRUNCATION_MARKER
  return `${header}\n${content || '(empty response)'}`
}

// ── Run code ─────────────────────────────────────────────────────────────
//
// The realm-escape prevention itself (the vm sandbox, and why every join/stringify step must run
// inside it) lives in run-code-sandbox.ts, alongside the SECURITY comment explaining it — read
// that first. This module's job is orchestration: run that logic inside a dedicated
// node:worker_threads Worker rather than on the daemon's own main thread, so a script that hangs
// or exhausts memory only takes down its own worker, and the host can always force it away.
//
// `vm`'s `{ timeout }` option only interrupts *synchronous* execution. A microtask loop
// (`Promise.resolve().then(loop)`) returns from its synchronous portion almost instantly, then
// starves whichever event loop it's running on forever — if that were the daemon's own main
// thread, the entire HTTP API and inference streaming would hang until a manual restart. An
// allocation bomb can exhaust memory and crash the process outright before the 5s vm timeout ever
// gets a chance to fire. Running the sandboxed script in its own Worker means both failure modes
// are contained to that worker: `resourceLimits` bounds the V8 JS heap it can take down with it
// (crashing only that worker, reported to us as an 'error'/'exit' event, not the daemon) — but
// ONLY the JS heap; ArrayBuffer/typed-array/WebAssembly.Memory backing stores are external memory
// `resourceLimits` does not cover, which is why run-code-sandbox.ts deletes those constructors
// from the context outright rather than leaving them merely unbounded. A host-side watchdog timer
// can also call `worker.terminate()` — which works from OUTSIDE the worker's thread, so it still
// kills a worker whose own event loop is completely starved by microtasks, unlike an in-process
// timeout that relies on the stuck thread cooperating.
//
// The worker script itself (run-code-worker.ts) ships as its OWN tsup entry point (see
// tsup.config.ts) so it exists as a real file next to the built cli.js — `new Worker` needs an
// actual module to load, not something inlined into this bundle. WORKER_PATH below mirrors this
// module's own extension (`.ts` under tsx in dev/test, `.js` once built) since both land in the
// same directory relative to this file either way.
const WORKER_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const WORKER_PATH = new URL(`./run-code-worker${WORKER_EXT}`, import.meta.url)

// Backstop only: the worker's own vm timeout (RUN_CODE_TIMEOUT_MS, inside run-code-sandbox.ts)
// self-reports a graceful timeout error for synchronous hangs well before this fires. This exists
// for what that can't catch — microtask starvation, a looping getter, anything that leaves the
// worker's event loop unable to even send its own result back.
const RUN_CODE_WATCHDOG_MS = RUN_CODE_TIMEOUT_MS + 1_000

// A real OS thread per call is itself a resource the OLD (synchronous, main-thread) implementation
// never had to bound — one call could never overlap another in CPU time regardless, since a single
// synchronous execRunCode blocked the whole process anyway. A flood of *concurrent* run_code calls
// (across sessions/conversations, since a single turn's own tool calls are already sequential) can
// now genuinely run in parallel threads, each paying real memory overhead beyond `resourceLimits`
// itself. Capping concurrency bounds that without limiting any single script's own resourceLimits.
const RUN_CODE_MAX_CONCURRENT_WORKERS = 4
let activeRunCodeWorkers = 0
const runCodeWaiters: Array<() => void> = []

function acquireRunCodeSlot(): Promise<void> {
  if (activeRunCodeWorkers < RUN_CODE_MAX_CONCURRENT_WORKERS) {
    activeRunCodeWorkers++
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    runCodeWaiters.push(() => {
      activeRunCodeWorkers++
      resolve()
    })
  })
}

function releaseRunCodeSlot(): void {
  activeRunCodeWorkers--
  runCodeWaiters.shift()?.()
}

export async function execRunCode(args: Record<string, unknown>): Promise<string> {
  const code = String(args.code ?? '').trim()
  if (!code) return 'Error: code is required.'

  await acquireRunCodeSlot()

  // Constructed OUTSIDE the Promise executor below, in its own try/catch: `new Worker(...)` can
  // throw SYNCHRONOUSLY (e.g. `ERR_WORKER_INIT_FAILED` under memory/thread pressure), and if that
  // happened inside the executor, the returned promise would simply reject with no `finish()`
  // ever having run — meaning `releaseRunCodeSlot()` never fires, permanently holding one of the
  // 4 concurrency slots. Enough of those and run_code deadlocks itself for the rest of the
  // process's life. Handling the failure here instead keeps the "always resolve with a string,
  // release the slot exactly once" contract intact even when the worker never gets created at all.
  let worker: Worker
  try {
    worker = new Worker(WORKER_PATH, {
      workerData: { code },
      // No environment/argv leak into the worker: the vm sandbox (run-code-sandbox.ts) is what
      // actually keeps sandboxed code from ever seeing `process`, but if that boundary were ever
      // defeated by a V8/Node bug, the worker's OWN real `process.env` — every secret/API key the
      // daemon can see — would otherwise sit right there. Costs nothing legitimate: the sandboxed
      // script never has ambient `process` access to read `env`/`argv` either way.
      env: {},
      argv: [],
      // Bounds the V8 JS heap THIS script's vm context can allocate (vm.createContext shares the
      // worker's own isolate, so these limits cover it) to a crash of just this worker, not the
      // daemon process — confirmed for arrays/strings/objects, the allocation shapes the deleted
      // ArrayBuffer/typed-array constructors (run-code-sandbox.ts) would otherwise let bypass this
      // entirely as unbounded external memory. A BigInt-heavy allocation pattern can still exceed
      // this nominal cap, since V8 doesn't charge all BigInt scratch space against the generational
      // heap limits the same way; not a realm escape (still contained to this one worker), just a
      // softer memory ceiling than the numbers imply.
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    })
  } catch (e) {
    releaseRunCodeSlot()
    return `Error: ${(e as Error).message}`
  }

  return new Promise<string>((resolve) => {
    let settled = false
    const finish = (value: string) => {
      if (settled) return
      settled = true
      clearTimeout(watchdog)
      resolve(value)
      releaseRunCodeSlot()
      void worker.terminate().catch(() => {
        /* already exiting */
      })
    }

    const watchdog = setTimeout(() => finish('Error: execution timed out'), RUN_CODE_WATCHDOG_MS)

    // Deliberately NOT worker.removeAllListeners() after a resolve: an un-listened 'error' event
    // on an EventEmitter becomes an uncaught exception that crashes the whole process, and that is
    // strictly worse than a redundant, no-op finish() call from an .once listener firing after
    // settled is already true. `.once` self-detaches on fire either way, so nothing leaks.
    worker.once('message', (msg: unknown) => {
      finish(typeof msg === 'string' ? msg : 'Error: worker returned a non-string result')
    })
    worker.once('error', (err: Error) => {
      // Covers the resourceLimits-triggered OOM case above: Node reports it as a worker 'error'
      // rather than crashing the process.
      finish(`Error: ${err.message}`)
    })
    worker.once('exit', (exitCode: number) => {
      if (!settled) finish(exitCode === 0 ? 'Error: worker exited unexpectedly' : `Error: worker exited with code ${exitCode}`)
    })
  })
}
