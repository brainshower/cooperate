// =============================================================================
// extract — deterministic, local page-content extraction to Markdown.
//
// No language model and no network request: the input is HTML already loaded in
// the guest, serialised and handed over as a string. Parsing happens here, in a
// detached document built by DOMParser, so the live guest DOM is never touched
// and the page's own scripts never run against our code (REQ-002, REQ-007).
//
// Readability isolates the main content; Turndown serialises it. Both are
// swappable behind `extractReadable` without changing the `read` verb's
// contract (REQ-002).
// =============================================================================

import { Readability } from '@mozilla/readability'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

/** Why extraction produced nothing. Distinguishable so a later phase can act on
 *  it; Phase 1 only reports it (REQ-005). */
export type ExtractionEmptyReason = 'no-content' | 'selector-no-match' | 'not-loaded' | 'bot-challenge'

export interface ExtractionContent {
  empty: false
  markdown: string
  chars: number
  estimatedTokens: number
}

export interface ExtractionEmpty {
  empty: true
  reason: ExtractionEmptyReason
}

export type ExtractionResult = ExtractionContent | ExtractionEmpty

export interface ExtractionInput {
  /** Serialised DOM of the guest's active tab. */
  html: string
  /** The page's URL. Relative links resolve against it (REQ-004). */
  url: string
  /** Optional CSS selector scoping extraction to a subtree (REQ-003). */
  selector?: string
  /** High-confidence signal captured from the main-frame response. */
  challengeHint?: 'cloudflare'
}

const CHALLENGE_TITLE = [
  /^just a moment$/,
  /^attention required(?: cloudflare)?$/,
  /^(?:please )?verify (?:you are|youre) human$/,
  /^checking your browser(?: before accessing .+)?$/,
]
const CHALLENGE_MARKERS = [
  'form#challenge-form',
  '[id^="cf-chl-"]',
  'script[src*="/cdn-cgi/challenge-platform/"]',
  '.cf-turnstile',
  '[name="cf-turnstile-response"]',
  'iframe[src*="challenges.cloudflare.com"]',
  '.g-recaptcha',
  '[name="g-recaptcha-response"]',
  'iframe[src*="google.com/recaptcha"]',
  'iframe[src*="recaptcha.google.com"]',
  '.h-captcha',
  '[name="h-captcha-response"]',
  'iframe[src*="hcaptcha.com"]',
]
const CHALLENGE_COPY = /\b(?:verify (?:you are|youre) human|confirm (?:you are|youre) human|checking your browser|complete (?:the )?security check|perform (?:the )?security verification|prove (?:you are|youre) human|captcha)\b/

function normaliseChallengeText(value: string): string {
  return value.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function hasBotChallengeEvidence(doc: Document): boolean {
  const title = normaliseChallengeText(doc.title)
  if (CHALLENGE_TITLE.some(pattern => pattern.test(title))) return true
  const hasMarker = CHALLENGE_MARKERS.some(selector => doc.querySelector(selector))
  return hasMarker && CHALLENGE_COPY.test(normaliseChallengeText(doc.body?.textContent ?? ''))
}

// Readability's own default. Named here because the paywall/JS-shell fixtures
// sit deliberately below it: a page whose entire body is shorter than this has
// no article on it, which is exactly the REQ-005 empty case.
const CHAR_THRESHOLD = 500

// Average characters per token for English prose. `read` reports an estimate so
// a caller can decide whether to consume the output before doing so (REQ-006);
// it is explicitly not a tokeniser and does not need to match one.
const CHARS_PER_TOKEN = 4

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '_',
  })
  // Tables, strikethrough and task lists. Pipe tables are required by REQ-004.
  service.use(gfm)

  // GFM's own cell rule wraps whatever Turndown produced for the cell, newlines
  // and all, so a cell holding block content emits a row spanning several lines
  // — and a multi-line row is not a pipe table, it is a table that ends at the
  // first newline. A literal pipe in cell text splits the row for the same
  // reason. Collapse to one line and escape pipes so the row stays one row
  // (REQ-004). Mirrors the plugin's own prefix logic; only the content differs.
  service.addRule('singleLineTableCell', {
    filter: ['th', 'td'],
    replacement: (content, node) => {
      const siblings = node.parentNode?.childNodes ?? []
      const index = Array.prototype.indexOf.call(siblings, node)
      const prefix = index === 0 ? '| ' : ' '
      const flattened = content.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
      return `${prefix}${flattened} |`
    },
  })

  // Images carry their alt text only. Binary payloads (data: URIs) must never
  // reach the output (REQ-004).
  service.addRule('imageAltOnly', {
    filter: 'img',
    replacement: (_content, node) => {
      const alt = (node as HTMLElement).getAttribute('alt')?.trim()
      return alt ? `![${alt}]` : ''
    },
  })

  return service
}

/** Resolve `href`/`src` against the page URL so link targets survive extraction
 *  as absolute URLs (REQ-004). Anything unparseable is left as authored. */
function absolutiseLinks(root: Element | Document, baseUrl: string): void {
  const resolve = (value: string): string | null => {
    try {
      return new URL(value, baseUrl).toString()
    } catch {
      return null
    }
  }
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    const href = anchor.getAttribute('href')
    if (!href) continue
    const absolute = resolve(href)
    if (absolute) anchor.setAttribute('href', absolute)
  }
}

/** Does Turndown's GFM plugin treat this row as a heading row? Mirrors
 *  `isHeadingRow` in turndown-plugin-gfm: a row whose parent is a THEAD, or the
 *  table's first row when every cell is a TH. Kept in step with the plugin
 *  deliberately — if the two disagree, tables silently stop converting. */
function isHeadingRow(row: HTMLTableRowElement): boolean {
  const parent = row.parentNode as Element | null
  if (!parent) return false
  if (parent.nodeName === 'THEAD') return true
  if (parent.firstChild !== row) return false
  const previous = parent.previousSibling
  const firstTbody = parent.nodeName === 'TBODY'
    && (!previous || (previous.nodeName === 'THEAD' && !previous.textContent?.trim()))
  if (parent.nodeName !== 'TABLE' && !firstTbody) return false
  return Array.from(row.childNodes).every((node) => node.nodeName === 'TH')
}

/**
 * Give header-less tables an empty header row so they convert to pipe tables.
 *
 * REQ-004 requires tables to be preserved as Markdown pipe tables, with no
 * carve-out. turndown-plugin-gfm converts only tables whose first row is a
 * heading row and emits every other table as raw HTML via `turndownService.keep`,
 * so metadata and layout tables — which routinely use only `<td>` — survived as
 * markup. That breaks the criterion outright and injects exactly the tag noise
 * extraction exists to strip, inflating the token count `read` is meant to cut.
 *
 * An empty synthesised header is the honest representation: GFM has no
 * header-less pipe table, inventing column names would fabricate content, and
 * promoting the first data row would lose a row of real data.
 */
function normaliseTables(root: Element | Document): void {
  for (const table of Array.from(root.querySelectorAll('table'))) {
    // A `<tr>` with no cells is a presentational spacer — it carries no content
    // by definition. Turndown renders it as a blank line, and a blank line ENDS
    // a Markdown table: every row after it becomes a paragraph that merely
    // contains pipes, which is not a pipe table (REQ-004, GAP-006). Dropping
    // them first also keeps them out of the column count below.
    //
    // Deliberately `cells.length === 0`, not "the row looks empty": a row whose
    // cells exist but are empty IS a data row and must survive (T-U-069's
    // control table).
    for (const row of Array.from(table.rows)) {
      if (row.cells.length === 0) row.remove()
    }
    const rows = Array.from(table.rows)
    // A table with no rows left is not a table. It reaches Turndown as one, and
    // `turndown-plugin-gfm`'s keep-filter does `isHeadingRow(node.rows[0])`
    // without guarding the empty case, so `rows[0]` is `undefined` and
    // extraction throws `Cannot read properties of undefined (reading
    // 'parentNode')` — the whole read fails, exit 1, no content (GAP-012).
    //
    // Live English Wikipedia produces exactly this: a collapsed `wikitable`
    // whose rows are JS-managed survives Readability as a caption plus an empty
    // `<tbody>`. Removing the shell is safe because `liftTableCaptions` has
    // already moved the caption text out to a paragraph above it, so nothing a
    // reader would want is discarded — and the real table, if Readability gutted
    // one, is restored separately by `rescueRemovedTables`.
    if (rows.length === 0) {
      table.remove()
      continue
    }
    if (isHeadingRow(rows[0])) continue
    const columns = rows.reduce((max, row) => Math.max(max, row.cells.length), 0)
    if (columns === 0) continue
    const owner = table.ownerDocument
    const head = owner.createElement('thead')
    const headRow = owner.createElement('tr')
    for (let column = 0; column < columns; column += 1) {
      headRow.appendChild(owner.createElement('th'))
    }
    head.appendChild(headRow)
    table.insertBefore(head, table.firstChild)
  }
}

/** Re-parse an HTML fragment so table normalisation reaches the markup Turndown
 *  actually sees. Readability hands its result back as a string. Parsing is
 *  local and script-free, exactly as in `extractReadable`. */
/** Remove anchors that would serialise to `[](url)` — no link text, no image.
 *
 *  Their content is presentational: an icon drawn by CSS, an empty span. The
 *  reader gets a target it cannot describe and cannot act on, and it is not
 *  free — on the live link-aggregator page that raised this (GAP-007), thirty
 *  of them were 12.4% of the extracted output.
 *
 *  An anchor wrapping an image is kept: the image carries alt text, which is
 *  content REQ-004 requires be preserved. */
function stripContentlessLinks(root: Element | Document): void {
  for (const anchor of Array.from(root.querySelectorAll('a'))) {
    if ((anchor.textContent ?? '').trim()) continue
    // An image only rescues the link if it will actually render as something.
    // `imageAltOnly` emits `![alt]` and nothing at all when the alt is missing
    // or blank, so an alt-less thumbnail contributes no content and the anchor
    // still collapses to the `[](url)` A-10 forbids. Testing for the presence
    // of an `<img>` was the GAP-007 fix's blind spot: Wikipedia's thumbnails
    // carry a `src` but no `alt`, and 153 such links survived across the
    // extraction corpus (GAP-011).
    const rescuingImage = Array.from(anchor.querySelectorAll('img')).some(
      (image) => (image.getAttribute('alt') ?? '').trim() !== '',
    )
    if (rescuingImage) continue
    anchor.remove()
  }
}

/**
 * Put a `<table>` back around rows that lost theirs (GAP-008).
 *
 * Readability sometimes returns table rows with no table around them — it keeps
 * the `<tr>` children and drops the wrapper. That string then reaches the parser
 * below, and **an HTML parser discards `<tr>`/`<td>` outside a table context**,
 * concatenating the cell text: `<div><tr><td>100</td><td>Continue</td></tr></div>`
 * parses to `<div>100Continue</div>`. The rows are not merely unstyled, they are
 * gone, and with them every row and column boundary on the page.
 *
 * So the repair has to happen on the STRING, before parsing — by the time there
 * is a DOM to walk, there is nothing left to repair. `<tr>` cannot nest, so a
 * contiguous run of them is unambiguous to bracket.
 */
function repairOrphanedRows(html: string): string {
  if (!/<tr[\s>]/i.test(html)) return html
  // Only act when parsing would actually lose them: if the rows already sit in
  // a table the parser keeps them, and rewriting would be meddling.
  if (new DOMParser().parseFromString(html, 'text/html').querySelector('tr')) return html
  return html.replace(/(?:<tr[\s>][\s\S]*?<\/tr>\s*)+/gi, (run) => `<table>${run}</table>`)
}

/** Classes that mark a table as navigation or page furniture rather than
 *  content. REQ-004 forbids navigation chrome in the output, so these must stay
 *  out — they are the tables a rescue pass would wrongly drag back in. */
const CHROME_TABLE_PATTERN = /\b(nav|navbox|vertical-navbox|navigation|sidebar|infobox|metadata|ambox|catlinks|toc|mbox|shortcuts?)\b/i

/**
 * A table that carries data a reader would want, as opposed to layout or
 * navigation. Deliberately strict: this gates what the rescue pass may add
 * back, and a false positive puts chrome into the output.
 */
function isRescuableDataTable(table: Element): boolean {
  if (table.getAttribute('role') === 'presentation') return false
  if (table.getAttribute('datatable') === '0') return false
  if (CHROME_TABLE_PATTERN.test(table.className)) return false
  if (table.closest('nav, footer, aside')) return false
  // A real data table declares its columns and has rows to put under them.
  if (!table.querySelector('th, thead')) return false
  if (table.querySelectorAll('tr').length < 3) return false
  const cells = table.querySelectorAll('td').length
  return cells >= 6
}

/** Cell texts long enough to be worth looking for, used to decide whether a
 *  table's content actually reached the output. */
function sampleCellTexts(table: Element): string[] {
  return Array.from(table.querySelectorAll('td'))
    .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 4)
    .slice(0, 24)
}

/**
 * Re-attach data tables Readability deleted (GAP-009).
 *
 * Readability scores for prose. On a page whose substance IS a table it will
 * sometimes drop the table wholesale — measured on a live "list of countries by
 * population" page, 161 of the table's numbers became 9. That is not a
 * conversion problem this module can fix downstream, because by then the data is
 * already gone; the only place to catch it is here, against the source.
 *
 * Conservative by construction. It adds a table back only when the table looks
 * like data (`isRescuableDataTable`) AND most of its cell text is genuinely
 * absent from what Readability returned — so a table that merely lost its
 * wrapper, or one Readability kept, is left alone.
 *
 * Rescued tables are appended after the article body rather than restored to
 * their original position: the position is not recoverable once Readability has
 * rebuilt the tree, and losing where a table sat is a far smaller harm than
 * losing what was in it.
 */
/** A data table captured before Readability runs, with the text of whatever
 *  stood immediately above it so it can be put back there rather than at the
 *  end of the document. */
interface RescuableTable {
  table: Element
  /** Normalised first `ANCHOR_LENGTH` characters of the nearest preceding
   *  heading or paragraph. Empty when the table had nothing usable above it. */
  anchor: string
}

/** Long enough to identify one paragraph on a page, short enough to survive the
 *  small textual differences Readability introduces. */
const ANCHOR_LENGTH = 60
/** Below this a candidate is too short to identify anything — "See also" would
 *  match half the headings on a Wikipedia article. */
const ANCHOR_MIN_SOURCE = 40

function anchorText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, ANCHOR_LENGTH)
}

/** How far down a preceding sibling's last-child chain to look for text. Deep
 *  enough for `<div><div><p>…`, shallow enough to stay O(1)-ish. */
const ANCHOR_MAX_DEPTH = 6

/** The element itself, or the nearest qualifying node down its last-child
 *  chain, as anchor text. Empty when nothing there is usable. */
function candidateAnchor(element: Element): string {
  let node: Element | null = element
  for (let depth = 0; node && depth < ANCHOR_MAX_DEPTH; depth += 1) {
    if (/^(?:H[1-6]|P)$/.test(node.tagName)) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (text.length >= ANCHOR_MIN_SOURCE) return anchorText(text)
    }
    node = node.lastElementChild
  }
  return ''
}

/**
 * The nearest heading or paragraph preceding `table` in its own document.
 *
 * Captured BEFORE Readability runs, for the same reason the tables themselves
 * are: afterwards the tree has been rebuilt and the neighbour is gone.
 *
 * Deliberately a LOCAL walk — previous siblings, then up to the parent and its
 * previous siblings — rather than a document-order scan. The scan version cost
 * 8 seconds on a 7 MB specification page, because it compared every one of
 * thousands of paragraphs against the table's position. This visits a handful
 * of nodes and stops. Finding nothing is safe: the table is appended, which is
 * what it did before anchoring existed.
 */
function anchorFor(table: Element): string {
  let node: Element | null = table
  while (node) {
    let previous = node.previousElementSibling
    while (previous) {
      const anchor = candidateAnchor(previous)
      if (anchor) return anchor
      previous = previous.previousElementSibling
    }
    node = node.parentElement
  }
  return ''
}

/** Which captured tables Readability threw away. Returns them rather than
 *  splicing HTML, so the caller can place them in a parsed tree — string
 *  concatenation is what forced the old append-at-the-end behaviour. */
function tablesToRescue(sourceTables: RescuableTable[], articleHtml: string): RescuableTable[] {
  if (sourceTables.length === 0) return []
  const present = articleHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  return sourceTables.filter(({ table }) => {
    const samples = sampleCellTexts(table)
    if (samples.length < 3) return false
    const found = samples.filter((text) => present.includes(text)).length
    // Half is the line between "Readability kept this" and "this is missing".
    return found / samples.length < 0.5
  })
}

/**
 * Put each rescued table back under the text it followed on the source page.
 *
 * REQ-004 asks that output preserve structure that carries meaning, and on a
 * page whose substance IS a table, position is part of that meaning: appended
 * after the references, the GDP table of `List of countries by GDP (nominal)`
 * lands below twenty-nine footnotes and reads as an afterthought.
 *
 * Anchoring is deliberately conservative. It matches only a heading or
 * paragraph whose normalised opening matches the one recorded from the source,
 * and **falls back to appending** whenever no anchor was captured or the anchor
 * did not survive extraction. A wrong position is worse than a late one, so an
 * uncertain match is not attempted at all.
 */
function placeRescuedTables(body: Element, rescued: RescuableTable[]): void {
  const owner = body.ownerDocument
  for (const { table, anchor } of rescued) {
    // Rebuild from serialised HTML rather than importing the node: the source
    // element belongs to the document Readability mutated, and this is the same
    // round-trip the append-based version performed.
    const holder = owner.createElement('div')
    holder.innerHTML = table.outerHTML
    const copy = holder.firstElementChild
    if (!copy) continue

    // Exactly one match, or none. `find` would take the first of several and
    // present a guess as a certainty — and this pass's whole safety argument is
    // that an uncertain match falls back to appending, because a confidently
    // misplaced table is worse than a late one (GAP-015). Two paragraphs can
    // share a 60-character opening, and several rescued tables can share an
    // anchor; both are ambiguity, not a match.
    const matches = anchor
      ? Array.from(body.querySelectorAll('h1, h2, h3, h4, h5, h6, p'))
        .filter((element) => anchorText(element.textContent ?? '') === anchor)
      : []
    const target = matches.length === 1 ? matches[0] : undefined

    if (target?.parentNode) target.parentNode.insertBefore(copy, target.nextSibling)
    else body.appendChild(copy)
  }
}

/** Move a table's `<caption>` out to a paragraph above it.
 *
 *  Turndown emits the caption inline, which lands it on the end of the
 *  delimiter row — `| --- | --- |Populations by output` — and a delimiter row
 *  with trailing text is not a delimiter row, so the whole table stops being a
 *  table. Lifting the text keeps both: the caption is still read, and the rows
 *  below it are still a pipe table. */
/**
 * Give every `<pre>` a `<code>` first child, because Turndown insists on one.
 *
 * Its fenced-code rule is `nodeName === 'PRE' && firstChild.nodeName === 'CODE'`.
 * Sphinx and Pygments — which generate most Python-ecosystem documentation —
 * emit `<pre class="highlight">` full of `<span>` tokens and no `<code>` at all,
 * so the rule never matches and the block is handled as ordinary prose.
 *
 * The consequence is worse than losing the fence. Outside a fence, Markdown
 * escaping applies to the code text, so PostgreSQL's
 * `CREATE SEQUENCE tablename_colname_seq` arrived as
 * ``CREATE SEQUENCE _`tablename`_\__`colname`_\_seq`` — underscores escaped and
 * identifiers italicised. That is REQ-004's "code blocks MUST be preserved"
 * failing in a way that corrupts the code rather than merely unformatting it
 * (GAP-014).
 *
 * A leading whitespace text node defeats the same rule, so an existing `<code>`
 * is moved to the front rather than wrapped again.
 */
function ensurePreHasCode(root: Element | Document): void {
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    const owner = pre.ownerDocument
    if (!owner || !pre.firstChild) continue
    // Discard only what provably carries nothing — a comment, or whitespace
    // between the tags. An earlier version removed EVERY node before the
    // `<code>`, which silently deleted real preformatted text: given
    // `<pre>shell prefix <code>npm test</code></pre>` it emitted `npm test` and
    // dropped `shell prefix` (GAP-016).
    while (pre.firstChild && pre.firstChild !== pre.firstElementChild) {
      const node = pre.firstChild
      const isBlank = node.nodeType === 3 && !(node.textContent ?? '').trim()
      const isComment = node.nodeType === 8
      if (!isBlank && !isComment) break
      pre.removeChild(node)
    }
    if (pre.firstChild === pre.firstElementChild && pre.firstElementChild?.tagName === 'CODE') {
      // Already the shape Turndown wants, and its language hint is intact.
      continue
    }
    // Anything still standing before a `<code>` is content. Wrapping the whole
    // run — nested `<code>` included — keeps every character, because Turndown
    // fences `firstChild.textContent`. The inner language hint is lost in this
    // case; losing a hint is a smaller harm than losing the text beside it.
    const code = owner.createElement('code')
    while (pre.firstChild) code.appendChild(pre.firstChild)
    pre.appendChild(code)
  }
}

function liftTableCaptions(root: Element | Document): void {
  const owner = (root as Element).ownerDocument ?? (root as Document)
  for (const caption of Array.from(root.querySelectorAll('table > caption'))) {
    const text = (caption.textContent ?? '').trim()
    const table = caption.parentElement
    caption.remove()
    if (!text || !table) continue
    const paragraph = owner.createElement('p')
    paragraph.textContent = text
    table.parentNode?.insertBefore(paragraph, table)
  }
}

function normalisedHtml(html: string, rescued: RescuableTable[] = []): string {
  // `repairOrphanedRows` still runs on the untouched string, before any parse:
  // parsing is what destroys orphaned rows (GAP-008), so the rescued tables are
  // placed after this point rather than concatenated onto the string first.
  const parsed = new DOMParser().parseFromString(repairOrphanedRows(html), 'text/html')
  if (!parsed.body) return html
  placeRescuedTables(parsed.body, rescued)
  ensurePreHasCode(parsed.body)
  liftTableCaptions(parsed.body)
  normaliseTables(parsed.body)
  stripContentlessLinks(parsed.body)
  return parsed.body.innerHTML
}

/** Strip nodes that carry no reader-facing content. Readability drops most of
 *  this itself; doing it up front keeps the selector-scoped path (which bypasses
 *  Readability) consistent with the unscoped one. */
function stripInertNodes(root: Element | Document): void {
  for (const node of Array.from(root.querySelectorAll('script, style, noscript, template'))) {
    node.remove()
  }
}

/**
 * Narrow the document to its own declared main content before scoring.
 *
 * When a page says where its content is, believe it. Consent overlays, newsletter
 * interstitials and site chrome are siblings of `<main>`, and a density heuristic
 * will sometimes pick a container wide enough to swallow them — which is how a
 * "we value your privacy" wall ends up in the middle of an article (REQ-004).
 *
 * Pages without `<main>` are left alone; that is the unusual-container case, and
 * Readability's scoring is what handles it.
 */
function narrowToMain(doc: Document): void {
  const main = doc.querySelector('main')
  if (!main || !main.textContent?.trim()) return
  const body = doc.body
  while (body.firstChild) body.removeChild(body.firstChild)
  body.appendChild(main)
}

function measure(markdown: string): ExtractionContent {
  return {
    empty: false,
    markdown,
    chars: markdown.length,
    estimatedTokens: Math.ceil(markdown.length / CHARS_PER_TOKEN),
  }
}

/**
 * Extract the main content of `html` as Markdown.
 *
 * Deterministic: the same input always produces byte-identical output.
 * Pure: no network, no mutation of anything the caller owns.
 */
export function extractReadable(input: ExtractionInput): ExtractionResult {
  const { html, url, selector, challengeHint } = input

  if (challengeHint === 'cloudflare') return { empty: true, reason: 'bot-challenge' }

  if (!html.trim()) return { empty: true, reason: 'not-loaded' }

  // A detached document. Parsing does not run scripts and does not fetch
  // subresources, so this is both the clone REQ-007 requires and the guarantee
  // REQ-002 makes about network access.
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (!doc.body) return { empty: true, reason: 'not-loaded' }
  const botChallenge = hasBotChallengeEvidence(doc)
  const empty = (reason: 'no-content' | 'selector-no-match'): ExtractionEmpty => (
    botChallenge ? { empty: true, reason: 'bot-challenge' } : { empty: true, reason }
  )

  absolutiseLinks(doc, url)

  const turndown = createTurndown()

  if (selector !== undefined) {
    let scope: Element | null
    try {
      scope = doc.querySelector(selector)
    } catch {
      // An invalid selector matches nothing; it is not a crash.
      return empty('selector-no-match')
    }
    if (!scope) return empty('selector-no-match')
    stripInertNodes(scope)
    // Share the whole normalisation pipeline with the unscoped path rather than
    // repeating part of it. A selector-scoped read is still a `read`, so it is
    // still bound by REQ-004 — and when the two paths only overlapped in part,
    // the A-10 contentless-link rule reached one of them and not the other
    // (GAP-010). Routing both through `normalisedHtml` is what stops a future
    // normaliser from diverging the same way.
    const markdown = turndown.turndown(normalisedHtml(scope.innerHTML)).trim()
    return markdown ? measure(markdown) : empty('no-content')
  }

  stripInertNodes(doc)
  narrowToMain(doc)

  // `isProbablyReaderable` is deliberately not used as a gate. It is a cheap
  // pre-filter tuned for "should we offer reader mode?", and it rejects pages
  // Readability itself extracts correctly — the legacy table-layout fixture is
  // exactly that case. Readability's own scoring, plus the length check below,
  // is the contract.
  //
  // Captured BEFORE Readability runs, because it mutates the document it is
  // given and the deleted tables are unrecoverable afterwards (GAP-009).
  const sourceTables: RescuableTable[] = Array.from(doc.querySelectorAll('table'))
    .filter(isRescuableDataTable)
    .map((table) => ({ table, anchor: anchorFor(table) }))

  // Readability mutates the document it is given, which is why it gets the
  // detached clone rather than anything the caller can observe.
  const article = new Readability(doc, {
    charThreshold: CHAR_THRESHOLD,
    // Class attributes must survive: Turndown reads the code language hint from
    // `class="language-…"`, and REQ-004 requires it be preserved.
    keepClasses: true,
  }).parse()
  if (!article?.content) return empty('no-content')

  // A page whose entire extracted body is shorter than the threshold has no
  // article on it — a hard paywall's teaser, or an app shell. Reporting that as
  // content would be the silent-empty-string failure REQ-005 exists to prevent.
  if ((article.textContent?.trim().length ?? 0) < CHAR_THRESHOLD) {
    return empty('no-content')
  }

  const title = article.title?.trim()
  const body = turndown.turndown(
    normalisedHtml(article.content, tablesToRescue(sourceTables, article.content)),
  ).trim()
  if (!body) return empty('no-content')

  const markdown = title && !body.startsWith(`# ${title}`) ? `# ${title}\n\n${body}` : body
  return measure(markdown)
}
