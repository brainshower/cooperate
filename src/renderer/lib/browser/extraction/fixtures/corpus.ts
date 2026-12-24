// Extraction fixture corpus — Phase 1 §8.1, Test Plan §3.1.
//
// Each fixture is saved HTML plus a manifest entry declaring what extraction
// MUST surface (`mustContain`) and what it MUST discard (`mustNotContain`).
// The corpus is built before the extractor so the extractor is testable from
// its first commit, and it is designed to grow: any real page that extracts
// badly becomes a new fixture and a new numbered case in Test Plan §3.1.
//
// Manifest entries are content-level assertions only. Structural requirements
// (ATX headings, fenced code, pipe tables, absolute link targets) are asserted
// by the individual §3.1 cases, so the corpus does not pin one Markdown
// serialisation.
//
// Test-only module: the extractor itself never imports this, and nothing here
// is reachable from application code.

import { readFileSync } from 'node:fs'
import path from 'node:path'

// Resolved from the vitest root rather than `import.meta.url`: vite rewrites
// import.meta.url inside source modules under the jsdom environment, where it
// stops being a file: URL. Every consumer of this corpus is a test.
const FIXTURE_DIR = path.join(process.cwd(), 'src/renderer/lib/browser/extraction/fixtures')

export type ExtractionEmptyReason = 'no-content' | 'selector-no-match' | 'not-loaded' | 'bot-challenge'

export interface ExtractionFixture {
  /** Stable id, used in test names. */
  id: string
  /** File name within this directory. */
  file: string
  /** The page's own URL. Relative links in the fixture resolve against it. */
  url: string
  /** What this fixture is for, and anything a case needs to know about it. */
  description: string
  /** Whether extraction should yield content or the REQ-005 empty result. */
  expect: 'content' | 'empty'
  /** Required when `expect` is `empty`. */
  emptyReason?: ExtractionEmptyReason
  /** Substrings that MUST appear in the extracted Markdown. */
  mustContain: string[]
  /** Substrings that MUST NOT appear in the extracted Markdown. */
  mustNotContain: string[]
}

export const EXTRACTION_FIXTURES: ExtractionFixture[] = [
  {
    id: 'clean-article',
    file: 'clean-article.html',
    url: 'https://ledgernotes.example.com/blog/observability-that-earns-its-keep',
    description:
      'Blog article with the full complement of chrome: nav, two ad slots, a related-posts ' +
      'rail, a newsletter form, comments, and a footer. Body carries headings at three levels, ' +
      'emphasis, a blockquote, ordered and unordered lists, inline code, a captioned image, a ' +
      'base64 tracking pixel, and relative, root-relative and absolute links. Also the fixture ' +
      'for the selector cases: `#article-body` is the body, and `.chapter` matches three ' +
      'sections whose first is "The cost is not the invoice".',
    expect: 'content',
    mustContain: [
      'Observability That Earns Its Keep',
      'The cost is not the invoice',
      'Start from the promise, not the metric',
      'What this looks like in practice',
      'Instrument narrowly, retain aggressively',
      'What earning its keep means',
      'attention tax',
      'Of 214 pages, 189 required no action.',
      'delusions of grandeur',
      'What does a user notice when this breaks?',
      'Queue depth and consumer lag for anything asynchronous',
      'OTEL_TRACES_SAMPLER=parentbased_traceidratio',
      'A dashboard showing p99 latency broken down by service',
      'https://ledgernotes.example.com/blog/tracing-basics',
      'https://ledgernotes.example.com/glossary#slo',
      'https://sre.example.org/workbook/alerting',
    ],
    mustNotContain: [
      'Skip to main content',
      'Sponsor us',
      'Ship faster with Quantumdeploy',
      'Related posts',
      'Get Ledger Notes weekly',
      'Hire vetted contractors',
      '42 Comments',
      'devops_dan',
      'All rights reserved',
      'Privacy policy',
      'data:image',
      'R0lGODlhAQABAIAAAAAAAP',
      'dataLayer',
      'min-height: 250px',
    ],
  },
  {
    id: 'documentation-page',
    file: 'documentation-page.html',
    url: 'https://coppice.example.dev/docs/retry-policies',
    description:
      'Docs-site page in the common three-column shape: left nav tree, article, right ' +
      '"on this page" rail, plus breadcrumbs, an edit-on-GitHub link and prev/next pagination. ' +
      'Carries three fenced code blocks with `language-typescript` / `language-bash` hints and ' +
      'two admonition callouts.',
    expect: 'content',
    mustContain: [
      'Retry policies',
      'Built-in policies',
      'Choosing a jitter strategy',
      'Writing a custom policy',
      'Interaction with visibility timeouts',
      "import { defineQueue, exponential } from '@coppice/queue'",
      'coppice queue inspect emails --show-retry',
      "if (error.name === 'ValidationError') return false",
      'Do not perform I/O inside a policy.',
    ],
    mustNotContain: [
      'Search docs',
      'Enqueueing jobs',
      'On this page',
      'Edit this page on GitHub',
      'Previous: Workers',
      'Next: Dead letter queues',
      'Documentation licensed CC BY 4.0',
    ],
  },
  {
    id: 'cookie-banner',
    file: 'cookie-banner.html',
    url: 'https://harbourchronicle.example.com/news/waterside-rebuild-approved',
    description:
      'News article behind a consent-management overlay that is longer than several of the ' +
      'article paragraphs, plus a newsletter interstitial. Both are siblings of <main> and must ' +
      'be discarded.',
    expect: 'content',
    mustContain: [
      'Council approves the Waterside rebuild after four years of hearings',
      'The 11-4 vote clears the way for 1,200 homes',
      'ending a planning dispute',
      'Councillor Ade Boateng',
      'chain-link fencing',
      'Marchford Estates',
      'considering all options',
    ],
    mustNotContain: [
      'We value your privacy',
      'Accept all cookies',
      'Reject all',
      'Manage preferences',
      'trusted partners',
      'precise geolocation data',
      'Actively scan device characteristics',
      'Before you go',
      'No thanks, I dislike being informed',
      'morning briefing',
      'Obituaries',
      'Cookie policy',
      'Registered in England',
    ],
  },
  {
    id: 'headerless-table',
    file: 'headerless-table.html',
    url: 'https://preprints.example.org/abs/2601.00042',
    description:
      'Preprint record whose metadata and revision history are held in two tables that have ' +
      'NO header row and no `th` cells — the first wrapped in a `tbody`, the second not. This ' +
      'is the shape turndown-plugin-gfm refuses to convert, emitting raw HTML instead. ' +
      'Every table in the rest of the corpus carries a header row, which is why ' +
      'the defect was invisible to T-U-005 and reached a live site.',
    expect: 'content',
    mustContain: [
      'Sparse Retrieval Baselines for Long-Context Summarisation',
      'Accepted at a 2026 workshop; 14 pages, 6 figures',
      'arXiv:2601.00042',
      'Creative Commons Attribution 4.0 International',
      'Added the fixed-budget ablation requested in review',
      'Grant 44-119, national research council',
      'retrieve',
      'Corrected the tokeniser description in the appendix',
    ],
    mustNotContain: [
      'Browse all submissions',
      'Submission help',
      'Operated by the preprint consortium',
    ],
  },
  {
    id: 'orphaned-rows-table',
    file: 'orphaned-rows-table.html',
    url: 'https://cordage.example.org/grades',
    description:
      'Registry page whose substance is one long data table. Readability keeps the `tr` ' +
      'children but drops the `table` around them, and an HTML parser DISCARDS rows that have ' +
      'no table ancestor — so re-parsing the extracted string concatenated every cell into one ' +
      'run-on paragraph and lost every row and column boundary. Structure derived ' +
      'from the live registry page that exhibited it; all text and links are synthetic.',
    expect: 'content',
    mustContain: [
      'Three-strand manila, general purpose',
      'Shroud-laid sisal, agricultural',
      'High-modulus polyethylene core',
      'STD-4401, Section 1.2',
    ],
    mustNotContain: [],
  },
  {
    id: 'deleted-data-table',
    file: 'deleted-data-table.html',
    url: 'https://cordage.example.org/output',
    description:
      'Long article whose point IS its data table. Readability scores for prose and deletes the ' +
      'table outright — not orphaned, absent — taking every figure with it. Measured ' +
      'on the live page this is derived from, 161 of the table\'s numbers became 9. The rescue ' +
      'pass must put it back without dragging in navigation furniture. Structure derived from ' +
      'the live page; all text and links are synthetic.',
    expect: 'content',
    mustContain: [
      'Bellhaven 1',
      'Annual output (tonnes)',
      'Harbours by annual cordage output',
    ],
    // The rescue pass's failure mode is re-introducing exactly what REQ-004
    // requires be dropped, so this fixture carries three tables it must refuse:
    // a navbox, a sidebar, and one inside a footer.
    mustNotContain: [
      'NAVBOX ROPE CONSTRUCTIONS',
      'SIDEBAR PART OF A SERIES',
      'FOOTER TERMS OF USE',
    ],
  },
  {
    id: 'spacer-row-table',
    file: 'spacer-row-table.html',
    url: 'https://signal.example.com/',
    description:
      'Link-aggregator front page laid out as one table, two rows per submission, with a ' +
      'presentational `tr.spacer` between each pair that has NO cells at all. Turndown emits ' +
      'a blank line for a cell-less row, and a blank line TERMINATES a Markdown table — so ' +
      'every row after the first spacer becomes an orphaned pipe paragraph with no delimiter ' +
      'row, which is not a table. Found on a live site by the T-M-002 pass, not by ' +
      'the suite: no other fixture contains a cell-less row. The second table is the control — ' +
      'it has a real header row and a genuinely EMPTY data row, whose cells exist but hold ' +
      'nothing. That row is content and must survive, so a fix cannot simply drop blank rows.',
    expect: 'content',
    mustContain: [
      'How rope is laid',
      'The bowline does not slip under load',
      'Synthetic cordage and UV degradation',
      'Whipping a rope end so it never frays',
      '218 points by',
      '99 comments',
      'Under a week',
      'Over a year',
      'Harbour Chandlery',
      'frequently asked questions',
    ],
    mustNotContain: [
      'Operated by the Signal community trust',
      'Guidelines',
    ],
  },
  {
    id: 'ambiguous-anchor-table',
    file: 'ambiguous-anchor-table.html',
    url: 'https://harbours.example.org/register',
    description:
      'The `deleted-data-table` page with one paragraph duplicated so that TWO surviving ' +
      'paragraphs share the first 60 normalised characters the rescue captures as its anchor. ' +
      'Placement must recognise that as ambiguity and append, because the safety argument for ' +
      'anchoring at all is that an uncertain match falls back rather than guesses — an earlier ' +
      'version took the first of several matches and placed the table confidently in the wrong ' +
      'section.',
    expect: 'content',
    mustContain: [
      'Bellhaven 1',
      'Harbours by annual cordage output',
      'The register is reconciled against the shipping ledger each quarter.',
    ],
    mustNotContain: [],
  },
  {
    id: 'highlighted-code-block',
    file: 'highlighted-code-block.html',
    url: 'https://docs.example.org/sequence-generators.html',
    description:
      'Documentation page whose code samples are syntax-highlighted the way Sphinx and ' +
      'Pygments emit them: a `<pre class="highlight">` full of `<span>` tokens with NO ' +
      '`<code>` element inside it. Turndown\'s fenced-code rule tests ' +
      '`firstChild.nodeName === \'CODE\'`, so it never matches, the block is handled as ' +
      'prose, and Markdown escaping corrupts the identifiers — `tablename_colname_seq` ' +
      'becomes ``_`tablename`_\\__`colname`_\\_seq``. Found on live ' +
      '`docs.python.org`, where 17 source `<pre>` blocks produced zero fenced blocks; the ' +
      'same shape covers most Python-ecosystem documentation. The third block is the ' +
      'control: written as `<pre><code>`, it already converted correctly and must be left ' +
      'alone.',
    expect: 'content',
    mustContain: [
      'CREATE SEQUENCE tablename_colname_seq AS integer;',
      "nextval('tablename_colname_seq')",
      'generate_series(-3.5, 3.5, 1)',
      'def make_default(table_name, column_name):',
    ],
    mustNotContain: [
      'Documentation home',
      'General index',
      'Privacy policy',
      'PostgreSQL Licence',
      'Table of contents',
      'Geometric types',
      'Next: Monetary types',
      'Versioning policy',
    ],
  },
  {
    id: 'collapsed-table-shell',
    file: 'collapsed-table-shell.html',
    url: 'https://example.test/collapsed-table-shell',
    description:
      'A collapsed wiki table whose rows are inserted by script. Extraction sees a caption and ' +
      'an EMPTY `<tbody>` — a `<table>` with zero rows. `turndown-plugin-gfm`\'s keep-filter ' +
      'evaluates `isHeadingRow(node.rows[0])` without guarding the empty case, so `rows[0]` is ' +
      '`undefined`, the dereference throws, and the entire read fails with exit 1 and no ' +
      'content. Taken from the live DOM of the English Wikipedia article on the ' +
      'Cyrillic script; the FETCHED HTML of that page does not contain the shell, which is why ' +
      'the 46-page corpus sweep never saw it and only a live read did. The caption must survive ' +
      'as text — it names a table a reader would want — and the second table is the control: a ' +
      'real data table in the same document must still convert normally.',
    expect: 'content',
    mustContain: [
      'Cyrillic alphabets comparison table',
      'Letters retained from Early Cyrillic',
      'Numeric value',
      'azъ',
      'vѣdѣ',
      'glagoli',
    ],
    mustNotContain: [
      'Random article',
      'Recent changes',
      'In other languages',
      'Permanent link',
      'Cite this page',
      'Scripts with ISO 15924 four-letter codes',
      'Creative Commons Attribution-ShareAlike',
      'Privacy policy',
    ],
  },
  {
    id: 'data-table',
    file: 'data-table.html',
    url: 'https://gridregister.example.org/datasets/offshore-wind',
    description:
      'Dataset page whose substance is two tables — an eight-row capacity table with a caption ' +
      'and scoped header cells, and a small revisions table. Both must survive as Markdown pipe ' +
      'tables with their header rows intact.',
    expect: 'content',
    mustContain: [
      'UK offshore wind capacity by farm',
      'Operational offshore wind farms, GB transmission network, Q4 2025',
      'Dogger Bank A',
      'Hornsea Two',
      'Firth of Forth',
      'Burbo Bank Extension',
      'Notes on the capacity column',
      'Seagreen uprated after commissioning of final string',
    ],
    mustNotContain: [
      'Browse every dataset',
      'How we compile this',
      'Developer API access',
      'offshore-wind.csv',
      'offshore-wind.json',
      'Grid Register is an independent project',
      'Open Government Licence',
    ],
  },
  {
    id: 'unusual-container',
    file: 'unusual-container.html',
    url: 'https://fenwickmutual.example.com/investors/notices/series-c-2026-03',
    description:
      'Legacy CMS output with no <article>, <main> or <section>: the body copy sits in ' +
      '`div#content-body` inside a three-column layout table, flanked by nav and promo boxes. ' +
      'This is the case a density heuristic most often gets wrong.',
    expect: 'content',
    mustContain: [
      'Notice to holders of Series C floating rate notes due 2031',
      'ISIN XS2214487709',
      '5.3175 per cent per annum',
      'Determination of the reference rate',
      'in the absence of manifest error',
      'company number 01184992',
    ],
    mustNotContain: [
      'Annual reports',
      'Financial calendar',
      'Quick links',
      'Account login',
      'Rated A+ by Stanwell',
      'Read the rating report',
      'Dividend history',
      'Prudential Regulation Authority',
      'Site map',
    ],
  },
  {
    id: 'js-shell',
    file: 'js-shell.html',
    url: 'https://app.northwind.example.com/dashboards',
    description:
      'Client-rendered application shell: an empty mount point, a boot-config script and two ' +
      'deferred bundles. Nothing is server-rendered, so there is no content to extract.',
    expect: 'empty',
    emptyReason: 'no-content',
    mustContain: [],
    mustNotContain: [
      'You need to enable JavaScript',
      '__NORTHWIND_BOOT__',
      'apiBase',
      'savedViews',
    ],
  },
  {
    id: 'paywall',
    file: 'paywall.html',
    url: 'https://cardinalreview.example.com/markets/seed-market-consolidation',
    description:
      'Hard paywall: the server ships the headline and a two-sentence teaser only, then a ' +
      'subscription gate. The article body never reaches the client, so this is genuinely a ' +
      'page with no meaningful content — the teaser must not be returned as though it were the ' +
      'article. A soft paywall, which does ship the body, is a different case and is not this ' +
      'fixture.',
    expect: 'empty',
    emptyReason: 'no-content',
    mustContain: [],
    mustNotContain: [
      'The quiet consolidation of the seed market',
      'Four companies now control',
      'Continue reading',
      'Start a subscription',
      'Already a subscriber',
      '£12/month',
    ],
  },
  {
    id: 'large-page',
    file: 'large-page.html',
    url: 'https://basinsurvey.example.org/records/lower-catchment',
    description:
      'Sixty-section record, ~250 KB of body text, for the no-truncation contract (REQ-006). ' +
      'Head and tail markers bracket the body so a case can prove both ends survived.',
    expect: 'content',
    mustContain: [
      'FIXTURE-HEAD-MARKER',
      'Section 1: reach 1 of the lower catchment',
      'Section 60: reach 60 of the lower catchment',
      'FIXTURE-TAIL-MARKER',
    ],
    mustNotContain: [
      'Basin Survey is published under the Open Government Licence',
    ],
  },
]

export function extractionFixture(id: string): ExtractionFixture {
  const fixture = EXTRACTION_FIXTURES.find((candidate) => candidate.id === id)
  if (!fixture) throw new Error(`unknown-extraction-fixture:${id}`)
  return fixture
}

export function loadFixtureHtml(fixture: ExtractionFixture): string {
  return readFileSync(path.join(FIXTURE_DIR, fixture.file), 'utf-8')
}
