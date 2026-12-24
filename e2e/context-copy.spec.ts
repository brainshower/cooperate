// Context Service — the copy action: no floating readout, the held capture, a pinned readout, both clipboard flavors, and the confirmation notice in the pressing window — Phase 7.2 (REQ-032, REQ-033, REQ-034)
// Test Plan: context-service §4.2.1, §4.2.2, §4.2.3
// One app per test (the context fixture, closed in afterEach). The copy chord is
// pressed with page.keyboard; the clipboard is read in main. The notice's size,
// centring and icon colours are Build Spec C-9 values, measured by
// design-spec-verify (Design Gaps C9-01, C9-02), not here.
import { test, expect } from '@playwright/test'
import type { Page } from 'playwright'
import { runCate } from './fixtures/workspace-cli-terminal'
import { clipboardFlavors, copyChord, decodeClipboardHtml, lastCapture, pressChord, primeClipboard, readoutChord } from './fixtures/context'
import {
  detachToWindow, editorSelect, focusPanel, focusPinnedReadout, focusWindowOf, launchContextFixture, leaf, openFile, panelIdOfNode, pressAndCapture, selectCardForCapture,
  type ContextFixture,
} from './fixtures/context-app'

let f: ContextFixture

test.beforeEach(async () => { f = await launchContextFixture() })

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('copy-failure.png') })
      .then(() => info.attach('copy-failure', { path: info.outputPath('copy-failure.png'), contentType: 'image/png' }))
      .catch(() => undefined)
  }
  if (f) await f.close()
})

const readout = () => f.page.getByTestId('context-readout')
const pinned = () => f.page.getByTestId('context-readout-panel')
const notice = (page: Page = f.page) => page.getByTestId('transient-notice')

async function selectedCard(title: string, description?: string): Promise<{ panelId: string; cardId: string; boardId: string }> {
  const created = await f.create('Plan')
  const card = await f.add(created.id, title, description ? ['--description', description] : [])
  const { panelId } = await f.showPanel()
  await focusPanel(f.page, panelId)
  await selectCardForCapture(f.boardPanel().getByRole('button', { name: title, exact: true }))
  return { panelId, cardId: card.id, boardId: created.id }
}

/** Press the copy chord and wait for this window's capture to advance. */
async function copyAndCapture(page: Page) {
  return pressAndCapture(page, copyChord())
}

test('T-E-034 the copy key captures without opening the floating readout, leaves an open one unchanged, updates a pinned readout, becomes the held capture, and writes nothing with the pinned readout focused', async () => {
  const copied = await test.step('copy a selected card: no floating readout opens', async () => {
    const { cardId } = await selectedCard('Copy card')
    const copied = await copyAndCapture(f.page)
    expect(copied.source).toBe('copy')
    expect(leaf(copied)).toMatchObject({ kind: 'card', id: cardId })
    // The notice comes at the end of the action, so no readout opened by then means none opens.
    await expect(notice()).toHaveAttribute('data-state', 'success')
    await expect(readout()).toHaveCount(0)
    return copied
  })

  await test.step('cooperate context returns the copy capture', async () => {
    // REQ-032 AC2, REQ-009.
    const held = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
    expect(held.capture).toEqual(copied.envelope)
  })

  await test.step('a copy leaves an open floating readout unchanged', async () => {
    // AC3.
    const shown = await pressAndCapture(f.page, readoutChord())
    await expect(readout()).toHaveAttribute('data-seq', String(shown.seq))
    const second = await copyAndCapture(f.page)
    expect(second.seq).toBe(shown.seq + 1)
    await expect(readout()).toHaveCount(1)
    await expect(readout()).toHaveAttribute('data-seq', String(shown.seq))
  })

  const third = await test.step('a pinned readout shows the copy capture', async () => {
    // REQ-028 AC6.
    await readout().getByRole('button', { name: 'Pin to canvas' }).click()
    await expect(pinned()).toBeVisible()
    const third = await copyAndCapture(f.page)
    await expect.poll(async () => JSON.parse((await pinned().getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(third.envelope)
    await expect(readout()).toHaveCount(0)
    return third
  })

  await test.step('with the pinned readout focused, a copy writes nothing and shows the amber notice', async () => {
    // AC4.
    await focusPinnedReadout(f.page)
    await primeClipboard(f.app, 'sentinel')
    const focused = await copyAndCapture(f.page)
    expect(focused.readoutFocused).toBe(true)
    await expect(notice()).toHaveAttribute('data-state', 'warning')
    await expect(notice()).toHaveAttribute('aria-label', 'Nothing copied. The debug readout is focused.')
    // The warning notice is the action's last step; it returns without writing
    // (renderer/context/actions.ts copyContextReference), so the clipboard is final.
    expect((await clipboardFlavors(f.app)).text).toBe('sentinel')
    const stillHeld = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
    expect(stillHeld.capture).toEqual(third.envelope)
  })
})

test('T-E-035 after a copy the clipboard text is the token and the HTML flavor decodes to the capture; copy A then copy B each carry their own payload', async () => {
  const titleA = 'Alpha café 🚀'
  const { cardId: idA, panelId, boardId } = await selectedCard(titleA, 'Alpha description')
  const a = await copyAndCapture(f.page)
  // The capture lands before main's clipboard write: wait for the write.
  await expect.poll(async () => (await clipboardFlavors(f.app)).text).toBe(`@context[card:${idA} "${titleA}"]`)
  const flavorsA = await clipboardFlavors(f.app)
  expect(flavorsA.html.match(/<span[^>]*data-cate-context=/g)).toHaveLength(1)
  expect(decodeClipboardHtml(flavorsA.html)).toEqual(a.envelope)
  expect(flavorsA.html).toContain(`@context[card:${idA} &quot;${titleA}&quot;]`)

  const cardB = await f.add(boardId, 'Beta')
  await focusPanel(f.page, panelId)
  await f.boardPanel().getByRole('button', { name: 'Beta', exact: true }).click()
  const b = await copyAndCapture(f.page)
  expect(leaf(b)).toMatchObject({ kind: 'card', id: cardB.id })
  await expect.poll(async () => (await clipboardFlavors(f.app)).text).toBe(`@context[card:${cardB.id} "Beta"]`)
  const flavorsB = await clipboardFlavors(f.app)
  expect(decodeClipboardHtml(flavorsB.html)).toEqual(b.envelope)
  expect(decodeClipboardHtml(flavorsB.html)).not.toEqual(a.envelope)
  expect(flavorsB.html).not.toContain(idA)
})

test('T-E-036 the confirmation names what was copied in the pressing window: card title, editor display label, success with nothing selected, and the amber state with the pinned readout focused', async () => {
  const longTitle = 'A very long card title that runs past the forty character limit'

  const { panelId } = await test.step('copy a card: the notice names its kind and title, takes no focus and fades', async () => {
    const { panelId } = await selectedCard(longTitle)
    await copyAndCapture(f.page)
    const pill = notice()
    await expect(pill).toHaveAttribute('data-state', 'success')
    await expect(pill).toHaveAttribute('aria-label', `Context copied · card ${longTitle.slice(0, 40)}…`)
    const shown = await pill.evaluate((element) => {
      const kind = element.querySelector('[data-testid="transient-notice-kind"]') as HTMLElement
      return {
        kindText: kind.textContent,
        kindTransform: getComputedStyle(kind).textTransform,
        what: element.querySelector('[data-testid="transient-notice-what"]')?.textContent,
        pointer: getComputedStyle(element).pointerEvents,
        focused: document.activeElement === element || element.contains(document.activeElement),
      }
    })
    expect(shown.kindText).toBe('card')
    expect(shown.kindTransform).toBe('uppercase')
    expect(shown.what).toBe(`${longTitle.slice(0, 40)}…`)
    expect(shown.what).not.toContain('/')
    expect(shown.pointer).toBe('none')
    expect(shown.focused).toBe(false)
    // It fades out on its own (120 + 1600 + 200 ms) rather than stacking.
    await expect(notice()).toHaveCount(0, { timeout: 4_000 })
    return { panelId }
  })

  await test.step('copy an editor selection: the notice shows its display label', async () => {
    // The display label `<file> L<a>–<b>`.
    const md = f.file('notice.md', ['# Title', 'line two', 'line three', 'line four'].join('\n') + '\n')
    const editor = await openFile(f.page, md, { x: 700, y: 120 })
    await focusPanel(f.page, editor.panelId)
    await editorSelect(f.page, editor.panelId, { startLine: 2, startColumn: 1, endLine: 3, endColumn: 5 })
    await copyAndCapture(f.page)
    await expect(notice()).toHaveAttribute('aria-label', 'Context copied · selection notice.md L2–3')
    await expect(notice().getByTestId('transient-notice-what')).toHaveText('notice.md L2–3')
  })

  await test.step('copy with nothing selected: success', async () => {
    // A terminal with no selection.
    await focusPanel(f.page, await panelIdOfNode(f.page, f.terminal))
    const nothing = await copyAndCapture(f.page)
    expect(leaf(nothing).kind).toBe('terminal')
    // The kind tells this notice from the editor copy's, which may still be showing.
    await expect(notice().getByTestId('transient-notice-kind')).toHaveText('terminal')
    await expect(notice()).toHaveAttribute('data-state', 'success')
  })

  const dockPage = await test.step('copy in a dock window: the notice shows there, not in main', async () => {
    // The notice appears in the window where the key was pressed (AC1).
    const dockPage = await detachToWindow(f.app, f.page, panelId)
    await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
    await selectCardForCapture(dockPage.getByRole('region', { name: 'Board', exact: true }).getByRole('button', { name: longTitle, exact: true }))
    // The terminal copy's notice in the main window has faded first, so one
    // showing there now could only be this copy's.
    await expect(notice(f.page)).toHaveCount(0)
    await copyAndCapture(dockPage)
    await expect(notice(dockPage)).toHaveAttribute('data-state', 'success')
    // eslint-disable-next-line playwright/prefer-to-have-count -- read once, not retried: toHaveCount(0) would pass as soon as a wrong notice faded (1.9 s)
    expect(await notice(f.page).count()).toBe(0)
    return dockPage
  })

  await test.step('copy with the pinned readout focused: the amber state', async () => {
    await pressAndCapture(dockPage, readoutChord())
    await dockPage.getByTestId('context-readout').getByRole('button', { name: 'Pin to canvas' }).click()
    await expect(pinned()).toBeVisible({ timeout: 10_000 })
    await focusWindowOf(f.app, f.page)
    await focusPinnedReadout(f.page)
    await copyAndCapture(f.page)
    await expect(notice()).toHaveAttribute('data-state', 'warning')
    await expect(notice().getByTestId('transient-notice-what')).toHaveText('The debug readout is focused.')
    await expect(notice().getByTestId('transient-notice-kind')).toHaveCount(0)
  })
})
