// Extraction unit cases — Test Plan §3.1 (T-U-001 … T-U-018).
//
// `.test.tsx` deliberately: vitest.config.ts maps .test.tsx to jsdom and .test.ts
// to node, and extraction needs a DOM. The file renders no React.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { extractReadable } from './extract'
import {
  EXTRACTION_FIXTURES,
  extractionFixture,
  loadFixtureHtml,
  type ExtractionFixture,
} from './fixtures/corpus'

function extractFixture(fixture: ExtractionFixture, selector?: string) {
  return extractReadable({ html: loadFixtureHtml(fixture), url: fixture.url, selector })
}

function markdownOf(id: string, selector?: string): string {
  const result = extractFixture(extractionFixture(id), selector)
  if (result.empty) throw new Error(`expected content from ${id}, got empty:${result.reason}`)
  return result.markdown
}

/** Every fixture's own manifest, applied to that fixture's extraction. */
function assertManifest(fixture: ExtractionFixture): void {
  const result = extractFixture(fixture)
  if (fixture.expect === 'empty') {
    expect(result.empty).toBe(true)
    if (result.empty) expect(result.reason).toBe(fixture.emptyReason)
    return
  }
  expect(result.empty).toBe(false)
  if (result.empty) return
  for (const needle of fixture.mustContain) expect(result.markdown).toContain(needle)
  for (const needle of fixture.mustNotContain) expect(result.markdown).not.toContain(needle)
}

describe('extraction — corpus manifests', () => {
  it('T-U-001 clean article: headings, paragraphs and emphasis kept; nav/footer dropped', () => {
    const fixture = extractionFixture('clean-article')
    assertManifest(fixture)
    const markdown = markdownOf('clean-article')
    // Headings are ATX and keep their relative level (REQ-004).
    expect(markdown).toContain('## The cost is not the invoice')
    expect(markdown).toContain('### What this looks like in practice')
    // Emphasis, blockquote and both list kinds survive.
    expect(markdown).toContain('_attention tax_')
    expect(markdown).toMatch(/^> /m)
    expect(markdown).toContain('-   Queue depth') // unordered
    expect(markdown).toMatch(/^\d+\.\s+What does a user notice/m) // ordered
  })

  it('T-U-002 documentation page: code blocks keep their language hint', () => {
    assertManifest(extractionFixture('documentation-page'))
    const markdown = markdownOf('documentation-page')
    expect(markdown).toContain('```typescript')
    expect(markdown).toContain('```bash')
    expect(markdown).toContain("import { defineQueue, exponential } from '@coppice/queue'")
  })

  it('T-U-003 cookie-banner page: consent text absent from output', () => {
    assertManifest(extractionFixture('cookie-banner'))
  })

  it('T-U-004 data table: emitted as a pipe table with its header row intact', () => {
    assertManifest(extractionFixture('data-table'))
    const markdown = markdownOf('data-table')
    // Must be the table's header ROW, not the prose above it that also happens
    // to mention farms and capacity — hence the leading-pipe requirement.
    const header = markdown
      .split('\n')
      .find((line) => line.startsWith('|') && line.includes('Farm') && line.includes('Capacity'))
    expect(header, 'header row present as a pipe row').toBeDefined()
    expect(header).toMatch(/^\|.*\|$/)
    // The delimiter row is what makes it a table rather than text with pipes.
    expect(markdown).toMatch(/^\|[\s\-|]+\|$/m)
    expect(markdown).toMatch(/^\|.*Dogger Bank A.*\|$/m)
  })

  it('T-U-064 header-less tables become pipe tables, not raw HTML', () => {
    const fixture = extractionFixture('headerless-table')
    assertManifest(fixture)
    const markdown = markdownOf('headerless-table')

    // The defect: turndown-plugin-gfm converts only tables whose first row is a
    // heading row and `keep`s the rest as raw markup. Both tables here are
    // header-less — one wrapped in a tbody, one not.
    expect(markdown).not.toContain('<table')
    expect(markdown).not.toContain('<td')
    expect(markdown).not.toContain('tablecell')

    // Every data row survives as a pipe row, in both tables.
    expect(markdown).toMatch(/^\|.*Accepted at a 2026 workshop.*\|$/m)
    expect(markdown).toMatch(/^\|.*arXiv:2601\.00042.*\|$/m)
    expect(markdown).toMatch(/^\|.*Corrected the tokeniser description.*\|$/m)

    // A delimiter row is what makes it a table rather than text containing pipes.
    expect(markdown).toMatch(/^\|[\s\-|]+\|$/m)

    // Every pipe row must be exactly one line. A cell carrying block content
    // used to emit newlines, which ends the table at the first one — the table
    // renders as two broken fragments rather than as a table.
    const bothCells = markdown
      .split('\n')
      .find((line) => line.includes('Grant 44-119') && line.includes('Supplementary compute'))
    expect(bothCells, 'block content in a cell must collapse onto one row').toBeDefined()

    // A literal pipe in cell text is escaped, so it cannot split the row.
    expect(markdown).toContain('retrieve \\| rerank \\| generate')
  })

  // A GFM delimiter row must contain hyphens. `|  |  |` — a row whose cells are
  // empty — matches "pipes and spaces" too, so a looser pattern would accept an
  // empty DATA row as proof the block is a table. That would make both cases
  // below pass on exactly the output they exist to reject.
  const isDelimiterRow = (line: string): boolean =>
    /^\|[\s:|-]+\|$/.test(line.trim()) && line.includes('-')
  const pipeBlocksOf = (markdown: string): string[] => markdown
    .split(/\n\s*\n/)
    .filter((block) => block.split('\n').some((line) => line.trim().startsWith('|')))
  const orphanedBlocks = (markdown: string): string[] =>
    pipeBlocksOf(markdown).filter((block) => !block.split('\n').some(isDelimiterRow))

  it('T-U-069 a cell-less row must not split a table into orphaned pipe rows', () => {
    const fixture = extractionFixture('spacer-row-table')
    assertManifest(fixture)
    const markdown = markdownOf('spacer-row-table')

    // The defect: turndown renders a `<tr>` with no cells as a blank line, and a
    // blank line ENDS a Markdown table. Every row after it is a paragraph that
    // happens to contain pipes — REQ-004 requires a pipe table.
    const blocks = pipeBlocksOf(markdown)
    const orphaned = orphanedBlocks(markdown)
    expect(orphaned, `${orphaned.length}/${blocks.length} pipe blocks have no delimiter row`)
      .toStrictEqual([])

    // All four submissions live in ONE table, so the last is on the same run of
    // rows as the first rather than stranded in its own fragment.
    const listing = blocks.find((block) => block.includes('How rope is laid'))
    expect(listing, 'the listing table must exist').toBeDefined()
    expect(listing).toContain('The bowline does not slip under load')
    expect(listing).toContain('Synthetic cordage and UV degradation')
    expect(listing).toContain('Whipping a rope end so it never frays')

    // The control, and the reason the fix cannot just drop blank-looking rows:
    // the limits table's middle row has cells that exist but are empty, which is
    // content. Header plus three data rows must survive.
    const limits = blocks.find((block) => block.includes('Under a week'))
    expect(limits, 'the limits table must exist').toBeDefined()
    const rows = limits!.split('\n').filter((line) => line.trim().startsWith('|') && !isDelimiterRow(line))
    expect(rows, `a row whose cells are empty is still a row:\n${limits}`).toHaveLength(4)
    expect(limits, 'the empty data row must survive').toMatch(/^\|\s*\|\s*\|$/m)
  })

  it('T-U-069 no fixture emits a pipe row outside a table, corpus-wide', () => {
    // Shape-agnostic, in the spirit of T-U-065: this fails for ANY future cause
    // of table fragmentation, not just the cell-less row we know about. A
    // fixture-specific assertion would not have caught this one.
    for (const fixture of EXTRACTION_FIXTURES) {
      const result = extractFixture(fixture)
      if (result.empty) continue
      const orphaned = orphanedBlocks(result.markdown)
      expect(orphaned, `${fixture.id} emitted ${orphaned.length} pipe block(s) with no delimiter row`)
        .toStrictEqual([])
    }
  })

  it('T-U-070 a link with no text and no image is not emitted', () => {
    const markdown = markdownOf('spacer-row-table')

    // The defect: an anchor whose content is a CSS-drawn icon serialises to
    // `[](url)` — a target the reader can neither describe nor use. On the live
    // page this came from, thirty of them were 12.4% of the output.
    const empties = markdown.match(/\[\]\([^)]*\)/g) ?? []
    expect(empties, `content-less links survived: ${empties.slice(0, 2).join(', ')}`).toStrictEqual([])
    expect(markdown).not.toContain('vote?id=')

    // Controls. The rule must not reach past links that carry content, and the
    // fixture places these OUTSIDE a table so it is not a table-specific rule.
    expect(markdown, 'a link wrapping an image keeps its alt text')
      .toContain('Harbour Chandlery')
    // ...but only because that image HAS alt text. `imageAltOnly` emits nothing
    // for an image without one, so such a link is just as content-less as the
    // icon link above — the blind spot that let 153 of these through the
    // extraction corpus.
    expect(markdown, 'an image with no alt renders as nothing, so its link must go')
      .not.toContain('thumb-noalt')
    expect(markdown, 'an alt of pure whitespace is no alt at all')
      .not.toContain('thumb-blank')
    expect(markdown, 'an ordinary text link survives')
      .toContain('frequently asked questions')
    // The surviving links keep their targets, so nothing was flattened to text.
    expect(markdown).toMatch(/\[frequently asked questions\]\(https?:\/\/[^)]+\/faq\)/)

    // Removing the anchor must not take the row with it: the listing still has
    // every entry, and the rank cell that shared its row is intact.
    expect(markdown).toContain('How rope is laid')
    expect(markdown).toContain('Whipping a rope end so it never frays')
  })

  it('T-U-075 a syntax-highlighted <pre> is still a code block', () => {
    // Turndown's fenced-code rule requires `firstChild.nodeName === 'CODE'`.
    // Sphinx and Pygments emit `<pre class="highlight">` full of `<span>`s and
    // no `<code>`, so the rule misses and the block is treated as prose — where
    // Markdown escaping then corrupts the code itself. Live `docs.python.org`
    // turned 17 source `<pre>` blocks into zero fenced blocks.
    const markdown = markdownOf('highlighted-code-block')

    const fences = markdown.match(/```/g) ?? []
    expect(fences.length / 2, 'every code sample must be fenced').toBeGreaterThanOrEqual(3)

    // The point is not the fence, it is that the code inside is LITERAL. These
    // identifiers arrived as ``_`tablename`_\__`colname`_\_seq`` before the fix.
    expect(markdown).toContain('CREATE SEQUENCE tablename_colname_seq AS integer;')
    expect(markdown).toContain("nextval('tablename_colname_seq')")
    expect(markdown).toContain('generate_series(-3.5, 3.5, 1)')
    // The corrupted forms specifically: emphasis markers wrapped around the
    // identifier parts, and backslash-escaped underscores joining them.
    expect(markdown).not.toContain('_`tablename`_')
    expect(markdown).not.toContain('`colname`')
    expect(markdown).not.toContain('\\_seq')
    expect(markdown).not.toContain('\\_colname')

    // Control: a block already written as `<pre><code>` must be untouched, so
    // the fix cannot be "wrap everything and hope".
    expect(markdown).toContain('def make_default(table_name, column_name):')
    expect(markdown).toContain('return f"nextval(\'{sequence}\')"')

    // And the surrounding prose is still prose, not swallowed into a fence.
    expect(markdown).toContain('Those underscores are load-bearing')
  })

  it('T-U-075 text before a nested <code> is not deleted', () => {
    // The first version of this fix removed EVERY node before an existing
    // `<code>` child to satisfy Turndown's first-child rule. That handled the
    // whitespace it was written for and silently deleted real preformatted
    // text alongside it. Reproduction taken from the Round 6 verifier.
    const html = `<!doctype html><html><head><title>Shell</title></head><body><main><article>
      <h1>Running the suite</h1>
      <p>${'Preformatted blocks sometimes carry a prompt or a banner before the command itself. '.repeat(9)}</p>
      <pre>shell prefix <code class="language-bash">npm test</code></pre>
      <p>${'The prefix is content: a reader copying the line needs to see what preceded it. '.repeat(9)}</p>
    </article></main></body></html>`

    const result = extractReadable({ html, url: 'https://shell.example.org/' })
    expect(result.empty).toBe(false)
    if (result.empty) return

    expect(result.markdown, 'the command must survive').toContain('npm test')
    expect(result.markdown, 'and so must the text standing before it').toContain('shell prefix')
  })

  it('T-U-073 a table left with no rows does not throw', () => {
    // The failure is not a wrong conversion — it is the whole read dying. A
    // collapsed wiki table reaches Turndown as a caption plus an empty
    // `<tbody>`, and `turndown-plugin-gfm` dereferences `node.rows[0]` without
    // guarding the empty case. Exit 1, no content, on live English Wikipedia.
    //
    // Pre-existing, not introduced by cell-less row removal: verified by reproducing it at
    // `a8effbf`, before cell-less row removal existed.
    const markdown = markdownOf('collapsed-table-shell')

    // The caption names a table a reader would want, so removing the empty
    // shell must not take its text with it.
    expect(markdown, 'the shell table\'s caption survives as text')
      .toContain('Cyrillic alphabets comparison table')
    // ...but the shell itself must be gone. The document contains exactly one
    // real table, so exactly one delimiter row may appear: a second would mean
    // the row-less shell had been emitted as a table too.
    const delimiters = markdown.match(/^\|(?:\s*:?-{3,}:?\s*\|)+$/gm) ?? []
    expect(delimiters, `expected one delimiter row, got ${delimiters.length}`).toHaveLength(1)

    // Control: a real data table in the same document still converts.
    expect(markdown).toMatch(/\|\s*Letter\s*\|/)
    expect(markdown).toContain('azъ')
    expect(markdown).toContain('vѣdѣ')
  })

  it('T-U-070 selector-scoped extraction drops content-less links too', () => {
    // The A-10 rule reached the unscoped Readability path only, so a caller
    // narrowing the page themselves still received the exact `[](url)` shape the
    // criterion forbids. A selector-scoped read is still a `read` and is still
    // bound by REQ-004; both paths now share `normalisedHtml` so they cannot
    // drift apart again.
    const markdown = markdownOf('spacer-row-table', 'article')

    const empties = markdown.match(/\[\]\([^)]*\)/g) ?? []
    expect(empties, `selector path emitted: ${empties.slice(0, 2).join(', ')}`).toStrictEqual([])
    expect(markdown).not.toContain('vote?id=')
    expect(markdown).not.toContain('thumb-noalt')

    // The same controls as the unscoped case: narrowing must not license the
    // rule to over-reach any more than it licenses it to under-reach.
    expect(markdown, 'a link wrapping an image with alt text survives')
      .toContain('Harbour Chandlery')
    expect(markdown).toMatch(/\[frequently asked questions\]\(https?:\/\/[^)]+\/faq\)/)

    // And the normalisation the selector path already had must still happen: the
    // spacer rows must not have split the listing apart.
    expect(markdown).toContain('How rope is laid')
    expect(markdown).toContain('Whipping a rope end so it never frays')
  })

  it('T-U-070 no fixture emits a content-less link, corpus-wide', () => {
    // Shape-agnostic, like T-U-065 and T-U-069's second case: this fails for any
    // future page shape that produces one, not just the icon-link we know about.
    for (const fixture of EXTRACTION_FIXTURES) {
      const result = extractFixture(fixture)
      if (result.empty) continue
      const empties = result.markdown.match(/\[\]\([^)]*\)/g) ?? []
      expect(empties, `${fixture.id} emitted ${empties.length} content-less link(s)`).toStrictEqual([])
    }
  })

  it('T-U-071 rows that lost their table are put back into one', () => {
    const fixture = extractionFixture('orphaned-rows-table')
    assertManifest(fixture)
    const markdown = markdownOf('orphaned-rows-table')

    // The defect: Readability keeps the rows and drops the table around them,
    // and an HTML parser DISCARDS `<tr>` with no table ancestor — so re-parsing
    // the extracted string concatenated every cell into one paragraph. The
    // repair has to happen on the string, before parsing, because afterwards
    // there is nothing left to repair.
    expect(orphanedBlocks(markdown), 'every row must sit in a table').toStrictEqual([])
    const listing = pipeBlocksOf(markdown).find((block) => block.includes('Three-strand manila'))
    expect(listing, 'the registry table must exist').toBeDefined()

    // Every row in one table, not one table per row.
    expect(listing).toContain('Shroud-laid sisal, agricultural')
    expect(listing).toContain('High-modulus polyethylene core')

    // Cells stay separated. Concatenation was the visible symptom — `100` and
    // its description ran together into prose — so assert the boundary survives.
    expect(markdown).toMatch(/\|\s*100\s*\|\s*Three-strand manila/)
    // Link targets inside cells survive the repair (REQ-004).
    expect(markdown).toContain('https://cordage.example.org/standard/4401')
  })

  it('T-U-072 a data table Readability deletes is put back', () => {
    const fixture = extractionFixture('deleted-data-table')
    assertManifest(fixture)
    const markdown = markdownOf('deleted-data-table')

    // The defect: on a page whose substance IS a table, Readability scores for
    // prose and drops the table outright — not orphaned, absent. Measured on the
    // live page this fixture is derived from, 161 of its numbers became 9.
    const listing = pipeBlocksOf(markdown).find((block) => block.includes('Bellhaven 1'))
    expect(listing, 'the deleted data table must be restored').toBeDefined()
    expect(listing).toContain('Annual output (tonnes)')

    // Restored with its rows intact, not as a stub: the figures are the point.
    const figures = markdown.match(/\d{1,3}(,\d{3}){2,}/g) ?? []
    expect(figures.length, `only ${figures.length} figures survived`).toBeGreaterThan(20)

    // The caption is kept as text rather than emitted onto the delimiter row,
    // where it would end the table it belongs to.
    expect(markdown).toContain('Harbours by annual cordage output')
    expect(orphanedBlocks(markdown), 'the restored table must be a real table').toStrictEqual([])
  })

  it('T-U-074 a rescued table is put back where it stood, not at the end', () => {
    // The first rescue restored the table's content and accepted losing its position,
    // on the reasoning that position was unrecoverable once Readability had
    // rebuilt the tree. It is recoverable: the text above the table is captured
    // alongside it, before Readability runs. On the live page that raised this —
    // `List of countries by GDP (nominal)` — the appended table landed below
    // twenty-nine footnotes, and the table IS the page.
    const markdown = markdownOf('deleted-data-table')
    const lines = markdown.split('\n')

    const tableAt = lines.findIndex((line) => line.includes('Bellhaven 1'))
    expect(tableAt, 'the rescued table must still be present').toBeGreaterThan(-1)

    const sectionAt = lines.findIndex((line) => line.startsWith('## Output is recorded by the harbour'))
    expect(sectionAt, 'the section it belongs under must exist').toBeGreaterThan(-1)

    const headings = lines.reduce<number[]>((all, line, index) => {
      if (line.startsWith('## ')) all.push(index)
      return all
    }, [])
    const lastHeading = headings[headings.length - 1]

    // Under its own heading...
    expect(tableAt, 'the table must sit under the section it belongs to')
      .toBeGreaterThan(sectionAt)
    // ...and above the trailing See-also/notes/references block, which is where
    // appending used to put it.
    expect(tableAt, 'the table must not be dumped below the trailing sections')
      .toBeLessThan(lastHeading)
  })

  it('T-U-074 an ambiguous anchor falls back to appending', () => {
    // The safety argument for anchoring is that an uncertain match appends
    // rather than guesses. An anchor matching TWO surviving paragraphs is
    // uncertain; an earlier version took the first of them and placed the table
    // confidently in the wrong section — the failure anchoring exists to avoid.
    //
    // The fixture is `deleted-data-table` with the anchoring paragraph
    // duplicated, so the rescue still fires but its anchor no longer identifies
    // one place.
    const markdown = markdownOf('ambiguous-anchor-table')
    const lines = markdown.split('\n')

    const tableAt = lines.findIndex((line) => line.includes('Bellhaven 1'))
    expect(tableAt, 'the rescued table must still be present').toBeGreaterThan(-1)
    // Counted against the SOURCE, not against 1, for the reason T-U-072 records:
    // this fixture legitimately carries the string twice. What must not happen
    // is the rescue adding a copy on top of that.
    const inSource = (loadFixtureHtml(extractionFixture('ambiguous-anchor-table'))
      .match(/Bellhaven 1/g) ?? []).length
    expect(markdown.match(/Bellhaven 1/g) ?? [], 'no copy added by the rescue')
      .toHaveLength(inSource)

    // Appended: after every heading, which is where an un-anchored rescue goes.
    const headings = lines.reduce<number[]>((all, line, index) => {
      if (line.startsWith('## ')) all.push(index)
      return all
    }, [])
    expect(tableAt, 'an ambiguous anchor must append, not guess a section')
      .toBeGreaterThan(headings[headings.length - 1])

    // Both duplicate paragraphs survive; nothing was consumed to disambiguate.
    expect(markdown).toContain('The register is reconciled against the shipping ledger each quarter.')
  })

  it('T-U-072 the rescue never duplicates a table Readability already kept', () => {
    // The pass appends. If it fired on tables that survived, every such table
    // would appear twice and the reader would have no way to tell which is
    // authoritative. Counted against the SOURCE rather than against 1, because a
    // fixture may legitimately repeat a string — `99 comments` is a substring of
    // `299 comments`, and asserting "at most once" fails on that alone.
    for (const id of ['data-table', 'headerless-table', 'spacer-row-table']) {
      const fixture = extractionFixture(id)
      const source = loadFixtureHtml(fixture)
      const markdown = markdownOf(id)
      for (const needle of fixture.mustContain) {
        const inSource = source.split(needle).length - 1
        const inOutput = markdown.split(needle).length - 1
        expect(inOutput, `${id}: "${needle}" appears ${inOutput} times, source has ${inSource}`)
          .toBeLessThanOrEqual(inSource)
      }
    }
  })

  it('T-U-072 the rescue does not drag navigation furniture back in', () => {
    // The failure mode of a rescue pass is re-introducing exactly what REQ-004
    // requires be dropped. Every fixture must still satisfy its own
    // mustNotContain, and the chrome-heavy ones are the ones that matter.
    for (const fixture of EXTRACTION_FIXTURES) {
      const result = extractFixture(fixture)
      if (result.empty) continue
      for (const banned of fixture.mustNotContain) {
        expect(result.markdown, `${fixture.id} leaked chrome: ${banned}`).not.toContain(banned)
      }
    }
  })

  it('T-U-065 no raw HTML tag survives extraction of any fixture', () => {
    // Deliberately corpus-wide and shape-agnostic. T-U-004 and T-U-064 pin the
    // two table shapes we know about; this one fails for ANY future element
    // Turndown declines to convert, which is the class of defect the header-less table was.
    // A shape-specific assertion would not have caught the header-less table,
    // and will not catch whatever the next one turns out to be.
    for (const fixture of EXTRACTION_FIXTURES) {
      const result = extractFixture(fixture)
      if (result.empty) continue
      const offenders = result.markdown.match(/<\/?(table|thead|tbody|tr|td|th|div|span|p)\b[^>]*>/gi)
      expect(offenders, `${fixture.id} leaked raw HTML: ${offenders?.slice(0, 3).join(', ')}`)
        .toBeNull()
    }
  })

  it('T-U-005 content in an unusual container is still extracted', () => {
    assertManifest(extractionFixture('unusual-container'))
  })

  it('T-U-006 JavaScript-rendered shell returns empty with reason no-content', () => {
    const result = extractFixture(extractionFixture('js-shell'))
    expect(result).toStrictEqual({ empty: true, reason: 'no-content' })
  })

  it('T-U-007 paywall interstitial returns empty with no-content, not the teaser', () => {
    const fixture = extractionFixture('paywall')
    const result = extractFixture(fixture)
    expect(result).toStrictEqual({ empty: true, reason: 'no-content' })
    assertManifest(fixture)
  })

  it('T-U-008 relative links resolve to absolute URLs', () => {
    const markdown = markdownOf('clean-article')
    expect(markdown).toContain('https://ledgernotes.example.com/blog/tracing-basics')
    expect(markdown).toContain('https://ledgernotes.example.com/glossary#slo')
    // An already-absolute target is preserved as authored.
    expect(markdown).toContain('https://sre.example.org/workbook/alerting')
    // No unresolved relative target survives in a link.
    expect(markdown).not.toMatch(/]\((?!https?:)[^)]*\)/)
  })

  it('T-U-009 images become alt text; no binary data in output', () => {
    const markdown = markdownOf('clean-article')
    expect(markdown).toContain('A dashboard showing p99 latency broken down by service')
    expect(markdown).not.toContain('data:image')
    expect(markdown).not.toContain('base64')
    expect(markdown).not.toContain('R0lGODlhAQABAIAAAAAAAP')
  })

  it('T-U-010 same input twice produces byte-identical output', () => {
    const fixture = extractionFixture('clean-article')
    const first = extractFixture(fixture)
    const second = extractFixture(fixture)
    expect(first).toStrictEqual(second)
    if (first.empty || second.empty) throw new Error('expected content')
    expect(first.markdown === second.markdown).toBe(true)
  })

  it('T-U-011 extraction performs no network request', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const xhrOpen = vi.fn()
    vi.stubGlobal('XMLHttpRequest', class {
      open = xhrOpen
      send = vi.fn()
      setRequestHeader = vi.fn()
    })

    for (const fixture of EXTRACTION_FIXTURES) extractFixture(fixture)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhrOpen).not.toHaveBeenCalled()
  })

  it('T-U-012 extraction does not mutate the live DOM', () => {
    const fixture = extractionFixture('clean-article')
    document.body.innerHTML = '<main id="live"><h1>Live page</h1><p>Untouched.</p></main>'
    const before = document.documentElement.outerHTML

    extractReadable({ html: loadFixtureHtml(fixture), url: fixture.url })
    expect(document.documentElement.outerHTML).toBe(before)

    // Also unchanged when the caller passes the live document's own markup.
    const liveHtml = document.documentElement.outerHTML
    extractReadable({ html: liveHtml, url: 'https://example.com/live' })
    expect(document.documentElement.outerHTML).toBe(before)
  })

  it('T-U-013 --selector scopes to the matched subtree', () => {
    const scoped = markdownOf('clean-article', '#article-body')
    expect(scoped).toContain('The cost is not the invoice')
    expect(scoped).not.toContain('Related posts')
    expect(scoped).not.toContain('42 Comments')

    const narrow = markdownOf('clean-article', '#chapter-close')
    expect(narrow).toContain('What earning its keep means')
    // Content outside the scoped subtree is absent.
    expect(narrow).not.toContain('The cost is not the invoice')
    expect(narrow).not.toContain('Queue depth')
  })

  it('T-U-014 --selector matching nothing returns selector-no-match, distinct from no-content', () => {
    const fixture = extractionFixture('clean-article')
    expect(extractFixture(fixture, '#does-not-exist')).toStrictEqual({
      empty: true,
      reason: 'selector-no-match',
    })
    // Distinct from the no-content reason a contentless page produces.
    expect(extractFixture(extractionFixture('js-shell'))).toStrictEqual({
      empty: true,
      reason: 'no-content',
    })
  })

  it('T-U-015 --selector matching several elements uses the first', () => {
    const markdown = markdownOf('clean-article', '.chapter')
    expect(markdown).toContain('The cost is not the invoice')
    expect(markdown).not.toContain('Start from the promise')
    expect(markdown).not.toContain('What earning its keep means')
  })

  it('T-U-016 result reports character count and estimated token count', () => {
    const result = extractFixture(extractionFixture('clean-article'))
    if (result.empty) throw new Error('expected content')
    expect(result.chars).toBe(result.markdown.length)
    expect(result.chars).toBeGreaterThan(0)
    expect(result.estimatedTokens).toBeGreaterThan(0)
    expect(result.estimatedTokens).toBeLessThan(result.chars)
  })

  it('T-U-017 a very large page is returned whole — no truncation, no elision', () => {
    const fixture = extractionFixture('large-page')
    const sourceChars = loadFixtureHtml(fixture).length
    expect(sourceChars).toBeGreaterThan(200 * 1024)

    const result = extractFixture(fixture)
    if (result.empty) throw new Error('expected content')
    // Both ends survive, so nothing was cut from either.
    expect(result.markdown).toContain('FIXTURE-HEAD-MARKER')
    expect(result.markdown).toContain('FIXTURE-TAIL-MARKER')
    expect(result.markdown).toContain('Section 60: reach 60 of the lower catchment')
    // Every one of the sixty sections is present.
    for (let section = 1; section <= 60; section += 1) {
      expect(result.markdown).toContain(`Section ${section}: reach ${section} of the lower catchment`)
    }
    // No elision marker of any common shape.
    expect(result.markdown).not.toMatch(/\[(truncated|elided|snip)/i)
    expect(result.markdown).not.toContain('…')
    expect(result.chars).toBeGreaterThan(200 * 1024)
  })

  it('T-U-018 size report is parseable separately from the Markdown body', () => {
    const result = extractFixture(extractionFixture('clean-article'))
    if (result.empty) throw new Error('expected content')
    // The counts are discrete fields, not interleaved into the prose.
    expect(result.chars).toBeTypeOf('number')
    expect(result.estimatedTokens).toBeTypeOf('number')
    expect(result.markdown).not.toContain(String(result.estimatedTokens))
    expect(result.markdown).not.toMatch(/estimatedTokens|chars:/)
  })

  it('every fixture in the corpus satisfies its own manifest', () => {
    for (const fixture of EXTRACTION_FIXTURES) assertManifest(fixture)
  })
})

describe('extraction — bot challenges', () => {
  const read = (html: string, extra: Partial<Parameters<typeof extractReadable>[0]> = {}) => extractReadable({
    html,
    url: 'https://protected.example/article',
    ...extra,
  })

  it('uses the authoritative Cloudflare response hint', () => {
    expect(read('<html><body>ordinary response</body></html>', { challengeHint: 'cloudflare' }))
      .toStrictEqual({ empty: true, reason: 'bot-challenge' })
  })

  it.each([
    ['Cloudflare title', '<title>Just a moment...</title><body><p>Enable JavaScript and cookies to continue</p></body>'],
    ['Turnstile', '<body><div class="cf-turnstile"></div><p>Verify you are human</p></body>'],
    ['reCAPTCHA', '<body><div class="g-recaptcha"></div><p>Complete the security check</p></body>'],
    ['hCaptcha', '<body><iframe src="https://newassets.hcaptcha.com/captcha/v1/test"></iframe><p>Confirm you are human</p></body>'],
  ])('classifies an empty %s interstitial', (_name, html) => {
    expect(read(`<html>${html}</html>`)).toStrictEqual({ empty: true, reason: 'bot-challenge' })
  })

  it('lets full-page challenge evidence explain a missing requested selector', () => {
    expect(read('<html><title>Verify you are human</title><body><form id="challenge-form"></form></body></html>', { selector: '#article' }))
      .toStrictEqual({ empty: true, reason: 'bot-challenge' })
  })

  it('does not treat a widget alone as an access-blocking challenge on a readable page', () => {
    const prose = 'This is useful article content with enough detail for the reader to understand the subject completely. '.repeat(12)
    const result = read(`<html><title>Useful article</title><body><main><article><h1>Useful article</h1><p>${prose}</p><div class="cf-turnstile"></div></article></main></body></html>`)
    expect(result.empty).toBe(false)
  })

  it.each([
    ['ordinary login', '<html><title>Sign in</title><body><form><input name="email"><input type="password"></form></body></html>'],
    ['generic forbidden page', '<html><title>Forbidden</title><body><h1>403</h1><p>Access denied.</p></body></html>'],
    ['unrelated empty page', '<html><title>Example</title><body><div id="app"></div></body></html>'],
  ])('preserves no-content for an %s', (_name, html) => {
    expect(read(html)).toStrictEqual({ empty: true, reason: 'no-content' })
  })

  it('does not classify an article merely because it discusses CAPTCHA checks', () => {
    const prose = 'This article explains how a CAPTCHA can verify you are human without claiming that the current reader is blocked. '.repeat(12)
    const result = read(`<html><title>Bot protection guide</title><body><article><h1>Bot protection guide</h1><p>${prose}</p></article></body></html>`)
    expect(result.empty).toBe(false)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})
