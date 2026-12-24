// Markdown preview — a long document fills in from the top — Phase: none, a smaller feature
// NO-TRACE: requested directly (Matt, 2026-12-01); no requirement covers it. That the pieces show what the whole document
// does is proven in src/renderer/lib/editor/markdownPieces.test.tsx, and the filling in MarkdownPreview.filling.test.tsx.
// One app (context fixture) per test, with a made-up document of about a megabyte.
import { expect, test } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { launchContextFixture, openFile, type ContextFixture } from './fixtures/context-app'
import { panelTitle } from './fixtures/window-tabs'

let f: ContextFixture

test.beforeEach(async () => { f = await launchContextFixture() })

test.afterEach(async () => { await f?.close() })

const SECTIONS = 6_000
const section = (i: number) => `## Section ${i}\n\nMade up **words** with a [link](a.md), sentence after sentence, as text does, and more of them after that.\n\n- item\n\n`
const longDocument = () => `# Top\n\n[To the end](#section-${SECTIONS - 1})\n\n${Array.from({ length: SECTIONS }, (_, i) => section(i)).join('')}`

/** Open the document in preview. Records how long the window stops answering from here on. */
async function openLong() {
  const file = f.file('long.md', longDocument())
  await f.page.evaluate(() => {
    const record = window as unknown as { longestStall: number }
    let last = performance.now()
    record.longestStall = 0
    setInterval(() => { const now = performance.now(); record.longestStall = Math.max(record.longestStall, now - last); last = now }, 20)
  })
  const { panelId } = await openFile(f.page, file, { x: 300, y: 180 })
  const host = f.page.locator(`[data-panel-host="${panelId}"]`)
  const preview = host.locator('[data-markdown-preview]')
  await f.page.evaluate(({ id }) => window.__cateE2E!.setMarkdownPreview(id, true), { id: panelId })
  return { file, reload: () => panelTitle(host).getByRole('button', { name: 'Reload from disk', exact: true }).click(), preview }
}
const filled = (preview: ReturnType<typeof f.page.locator>) => expect(preview).not.toHaveAttribute('data-markdown-filling', 'true', { timeout: 60_000 })

test('AUX-large-markdown the start of a long document shows before the rest, the window keeps answering, and a link to its end works meanwhile', async () => {
  test.setTimeout(120_000)
  const { preview } = await openLong()
  await expect(preview.getByRole('heading', { name: 'Top' })).toBeVisible()
  await expect(preview).toHaveAttribute('data-markdown-filling', 'true')
  await preview.getByRole('link', { name: 'To the end' }).click()
  const end = preview.getByRole('heading', { name: `Section ${SECTIONS - 1}`, exact: true })
  await expect(end).toBeInViewport({ timeout: 60_000 })
  await filled(preview)
  await expect(preview.locator('h2')).toHaveCount(SECTIONS)
  // All of it in one go took several seconds.
  expect(await f.page.evaluate(() => (window as unknown as { longestStall: number }).longestStall)).toBeLessThan(2_000)
})

test('AUX-large-markdown-edit reloading a document changed on disk keeps the reading place, whether one part changed or all of it', async () => {
  test.setTimeout(120_000)
  const { file, reload, preview } = await openLong()
  await expect(preview.getByRole('heading', { name: 'Top' })).toBeVisible()
  await filled(preview)
  const middle = preview.getByRole('heading', { name: 'Section 3000', exact: true })
  await middle.evaluate(heading => { heading.scrollIntoView({ block: 'start' }) })
  const place = () => preview.evaluate(element => element.scrollTop)
  const before = await place()
  appendFileSync(file, '## Added at the end\n\nWords\n')
  await reload()
  await expect(preview.getByRole('heading', { name: 'Added at the end' })).toHaveCount(1, { timeout: 30_000 })
  expect(await place()).toBe(before)
  await expect(middle).toBeInViewport()
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('Made up', 'Other'))
  await reload()
  await expect(preview.locator('p').first()).toContainText('To the end')
  await expect(preview.getByText('Other words').first()).toBeAttached({ timeout: 30_000 })
  await filled(preview)
  expect(Math.abs(await place() - before)).toBeLessThan(2)
})
