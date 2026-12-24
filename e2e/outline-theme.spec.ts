// Outline colours — embedded heading, navigation flash, rows and selected/pressed control states across themes — Phase 8 (REQ-015, REQ-034–REQ-037).
// Test Plan: outline-panel §6
// The context fixture compares computed styles in the running app after the user opens Outline from the window title.
import { panelTitle } from './fixtures/window-tabs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { editorSelect, focusPanel, launchContextFixture, openFile, type ContextFixture } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'

let fixture: ContextFixture

test.beforeEach(async () => { fixture = await launchContextFixture() })

test.afterEach(async () => { if (fixture) await fixture.close() })

/** Computed colours once running colour transitions (rows use transition-colors) finish,
 * normalised to canonical `rgba(r, g, b, a)` through a 1×1 canvas: Chromium serialises
 * some computed colours (color-mix results, modern colour functions) as `color(srgb …)`
 * / `oklch(…)` rather than `rgb()`, and the canvas parses any CSS colour format.
 * Premultiplied-alpha pitfall: opaque colours round-trip exactly; translucent ones come
 * back with ±1/255 channel rounding (getImageData unpremultiplies) — harmless for the
 * distinctness/equality comparisons and irrelevant to contrastRatio, which samples the
 * opaque row tokens. Alpha is KEPT: dropping it would collapse T-E-033's active
 * (`bg-agent/15`) and focused (`bg-agent`) pairs to one string. */
function settledStyle(locator: Locator): Promise<{ background: string; color: string; border: string }> {
  return locator.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined)))
    const style = getComputedStyle(element)
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d')!
    const normalize = (value: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`
    }
    return { background: normalize(style.backgroundColor), color: normalize(style.color), border: normalize(style.borderLeftColor) }
  })
}

/** WCAG 2.1 contrast ratio between two canonical rgba(r, g, b, a) strings
 * (settledStyle normalises); the alpha channel is ignored — the sampled row
 * tokens are opaque. */
function contrastRatio(foreground: string, background: string): number {
  const luminance = (value: string) => {
    const [r, g, b] = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)!.slice(1).map(Number)
    const channel = (c: number) => {
      const v = c / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  }
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

function editorHost(page: Page, panelId: string) {
  return page.locator(`[data-panel-host="${panelId}"]`)
}

function outlineHost(page: Page, panelId: string) {
  return page.locator(`[data-editor-outline="${panelId}"]`)
}

const themes = ['dark-warm', 'dracula', 'nord', 'one-light', 'intellij-light']

async function setupThemeOutline() {
  const file = fixture.file('theme-outline.md', '# Alpha\n## Match one\n## Match two\n### Plain\n')
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  const nodeId = await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  await bringNodeIntoView(fixture.page, nodeId!, { x: 320, y: 160 })
  await focusPanel(fixture.page, panelId)
  const editor = editorHost(fixture.page, panelId)
  const outlineToggle = panelTitle(editor).getByRole('button', { name: 'Outline', exact: true })
  await outlineToggle.click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), panelId)).not.toBeNull()
  const outlineId = (await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), panelId))!
  const outline = outlineHost(fixture.page, outlineId)
  await expect(outline).toBeVisible()
  return { panelId, outlineId, outline, editor, outlineToggle }
}

test('T-E-031 the embedded Outline heading stays legible across themes', async () => {
  const { outline } = await setupThemeOutline()
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      const heading = outline.getByRole('heading', { name: 'Outline' })
      await expect(heading).toBeVisible()
      const ink = await heading.evaluate(element => getComputedStyle(element).color)
      expect(ink).not.toBe(await outline.evaluate(element => getComputedStyle(element).backgroundColor))
    })
  }
})

test('T-E-032 panel-outline resolves under every sampled theme', async () => {
  await setupThemeOutline()
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      const token = await fixture.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel-outline').trim())
      expect(token, theme).not.toBe('')
    })
  }
})

test('T-E-033 plain, active, matched, and focused-match backgrounds remain distinct across themes', async () => {
  const { panelId, outline } = await setupThemeOutline()
  const rows = outline.getByTestId('outline-heading-row')
  const search = outline.getByRole('textbox', { name: 'Search outline' })
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      await editorSelect(fixture.page, panelId, { line: 1, column: 1 })
      await search.fill('')
      await expect(rows.filter({ hasText: 'Alpha' })).toHaveAttribute('aria-current', 'location')
      const plain = (await settledStyle(rows.filter({ hasText: 'Plain' }))).background
      const active = (await settledStyle(rows.filter({ hasText: 'Alpha' }))).background
      await search.fill('match')
      const matched = (await settledStyle(rows.filter({ hasText: 'Match two' }))).background
      await search.press('Enter')
      const focusedMatch = (await settledStyle(rows.filter({ hasText: 'Match one' }))).background
      expect(new Set([plain, active, matched, focusedMatch]).size, theme).toBe(4)
    })
  }
})

test('T-E-034 focused-match foreground differs from its background', async () => {
  const { outline } = await setupThemeOutline()
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      const search = outline.getByRole('textbox', { name: 'Search outline' })
      const focused = outline.getByTestId('outline-heading-row').filter({ hasText: 'Match one' })
      // React's value tracker suppresses onChange when the input value is
      // unchanged, so from the second theme on a bare fill('match') never
      // resets the cycle index and Enter focuses the wrong row (the measured
      // dracula failure). Clearing first makes the value change every time —
      // the proven T-E-033 pattern. The matched-class wait confirms the query
      // committed before Enter; the focused-class wait confirms the focus
      // committed before the settled sample.
      await search.fill('')
      await search.fill('match')
      await expect(focused).toHaveClass(/bg-warning-tint/)
      await search.press('Enter')
      await expect(focused).toHaveClass(/text-on-accent/)
      const contrast = await settledStyle(focused)
      // REQ-035 AC4 demands legibility, so the assertion is the WCAG contrast
      // ratio (AA floor 4.5:1 for the rows' text-xs/text-sm), not mere difference.
      expect(contrastRatio(contrast.color, contrast.background), theme).toBeGreaterThanOrEqual(4.5)
    })
  }
})

test('T-E-035 combined active and matched styling remains distinguishable across themes', async () => {
  const { panelId, outline } = await setupThemeOutline()
  const search = outline.getByRole('textbox', { name: 'Search outline' })
  const styleOf = async (name: string) => {
    const { background, border } = await settledStyle(outline.getByRole('button', { name, exact: true }))
    return { background, border }
  }
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      await editorSelect(fixture.page, panelId, { line: 1, column: 1 })
      await search.fill('')
      await expect(outline.getByRole('button', { name: 'Alpha', exact: true })).toHaveAttribute('aria-current', 'location')
      const activeOnly = await styleOf('Alpha')
      await search.fill('match')
      const matchOnly = await styleOf('Match one')
      await editorSelect(fixture.page, panelId, { line: 3, column: 1 })
      const combinedRow = outline.getByRole('button', { name: 'Match two', exact: true })
      await expect(combinedRow).toHaveAttribute('aria-current', 'location')
      const combined = await styleOf('Match two')
      expect(combined, theme).not.toEqual(activeOnly)
      expect(combined, theme).not.toEqual(matchOnly)
      expect(combined.background, theme).toBe(matchOnly.background)
      expect(combined.border, theme).toBe(activeOnly.border)
      await expect(combinedRow).not.toHaveClass(/border-transparent/)
    })
  }
})

test('T-E-036 hover resolves to a distinct theme surface', async () => {
  const { outline } = await setupThemeOutline()
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      const plain = outline.getByTestId('outline-heading-row').filter({ hasText: 'Plain' })
      await fixture.page.mouse.move(1, 1)
      const beforeHover = (await settledStyle(plain)).background
      await plain.hover()
      const afterHover = (await settledStyle(plain)).background
      expect(afterHover, theme).not.toBe(beforeHover)
    })
  }
})

test('T-E-037 source and preview flashes resolve to theme-derived colours, not the legacy literals, under each sampled theme', async () => {
  const { panelId, outline, editor } = await setupThemeOutline()
  for (const theme of themes) {
    await test.step(theme, async () => {
      await fixture.page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
      // Positive control: both flash decorations resolve the same idiom —
      // color-mix(in srgb, var(--focus-blue) 18%, transparent) (globals.css:146,
      // :188) — so a probe carrying it pins the theme-derived colour each flash
      // must equal under this theme.
      const expected = await fixture.page.evaluate(() => {
        const probe = document.createElement('div')
        document.body.append(probe)
        probe.style.background = 'color-mix(in srgb, var(--focus-blue) 18%, transparent)'
        const resolved = getComputedStyle(probe).backgroundColor
        probe.remove()
        return resolved
      })
      // Source mode: the row click flashes the target source line (the preview
      // arm does not call highlightSourceLine, so the modes are set explicitly).
      const preview = editor.locator('[data-markdown-preview]')
      const sourceFlash = editor.locator('.cate-outline-target-line')
      const previewFlash = editor.locator('.cate-preview-target-heading')
      const target = outline.getByRole('button', { name: 'Match two' })
      await fixture.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, false), panelId)
      await expect(preview).toHaveCount(0)
      // An old Monaco decoration may still be present when its editor comes
      // back into view. Wait for it to clear before asking for a new flash.
      await expect(sourceFlash).toHaveCount(0)
      await target.click()
      await expect(sourceFlash, theme).toHaveCSS('background-color', expected)
      expect(expected, theme).not.toMatch(/rgba?\(0,\s*122,\s*204/)
      // Preview mode: the row click flashes the rendered heading instead.
      await fixture.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), panelId)
      await expect(preview).toBeVisible()
      await target.click()
      await expect(previewFlash, theme).toHaveCSS('background-color', expected)
      expect(expected, theme).not.toMatch(/rgba?\(59,\s*130,\s*246/)
    })
  }
})

test('T-E-038 active Outline and Preview toggles share computed styling', async () => {
  const { editor, outlineToggle } = await setupThemeOutline()
  await fixture.page.evaluate(() => window.__cateE2E!.setTheme('intellij-light'))
  const previewToggle = panelTitle(editor).getByRole('button', { name: 'Preview', exact: true })
  await previewToggle.click()
  await fixture.page.mouse.move(1, 1)
  // Phase 15 gives the icon and segmented control distinct typography, while
  // retaining the same active foreground and surface tokens.
  await expect(outlineToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(previewToggle).toHaveAttribute('aria-pressed', 'true')
  const outlineStyle = await settledStyle(outlineToggle)
  const previewStyle = await settledStyle(previewToggle)
  expect({ color: outlineStyle.color, background: outlineStyle.background }).toEqual({ color: previewStyle.color, background: previewStyle.background })
})
