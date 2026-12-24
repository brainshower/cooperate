// Pi Agent Panel — open documents refresh after agent file changes — Phase 9.1 (REQ-048)
// Test Plan: pi-agent-panel §4.1.27
// One Markdown document on the context fixture. The test sends main's files-changed
// message (the one a write, edit or bash tool end sends) to every window and checks the
// open document reloads in source, in preview and detached, keeping its view. The file
// sits in a hidden folder and keeps its disk stamp, so background file checks
// cannot refresh it. Sending it from main, and keeping unsaved edits, are unit-tested
// (T-U-133, T-U-134).

import { expect, test } from '@playwright/test'
import { rename, stat, utimes } from 'node:fs/promises'
import { launchContextFixture, openFile, focusPanel, type ContextFixture } from './fixtures/context-app'
import { panelTitle } from './fixtures/window-tabs'
import { bringNodeIntoView } from './fixtures/electron-app'

let f: ContextFixture

test.afterEach(async () => { await f?.close() })

// Main-process Pi publication is covered by codingManager.test.ts. Exercise the
// real preload, Monaco, preview, and surrounding UI with that same IPC event.
test('T-E-031 an agent file change refreshes source, preview and detached documents while keeping their view', { annotation: { type: 'requirement', description: 'REQ-048: When an agent files-changed message covers a clean open document, the system shall reload the document in place while preserving its source or preview mode, outline and sidebar, including for a detached document.' } }, async () => {
  f = await launchContextFixture()
  // Hidden directories are absent from the ordinary explorer watcher, so this
  // checks the explicit Pi signal rather than relying on a native watch event.
  const relative = '.refresh-check/notes.md'
  const contents = (heading: string) => `# ${heading.padEnd(15)}\n`
  const stampTime = new Date(2025, 0, 1)
  const before = contents('Before')
  const file = f.file(relative, before)
  await utimes(file, stampTime, stampTime)
  const { size, mtimeMs } = await stat(file)
  const { panelId, nodeId } = await openFile(f.page, file, { x: 300, y: 180 })
  await bringNodeIntoView(f.page, nodeId, { x: 320, y: 160 })
  await focusPanel(f.page, panelId)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), panelId)).toBe(before)
  const host = f.page.getByTestId('panel-host-' + String(panelId))
  await panelTitle(host).getByRole('button', { name: 'Outline', exact: true }).click()
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)).not.toBeNull()
  const outlineId = await f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)
  const sidebar = await f.page.evaluate(() => window.__cateE2E!.sidebarState())
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  async function update(content: string, targeted: boolean) {
    // Replace atomically so the two-second stat check never sees a changed stamp.
    const next = f.file('.refresh-check/next.md', content)
    await utimes(next, stampTime, stampTime)
    await rename(next, file)
    const current = await stat(file)
    expect({ size: current.size, mtimeMs: current.mtimeMs }).toStrictEqual({ size, mtimeMs })
    await f.app.evaluate(({ BrowserWindow }, event) => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('coding:files-changed', event)
    }, { workspaceId, runtimeId: 'local', ...(targeted ? { paths: [file] } : {}) })
  }

  await test.step('a workspace-wide change refreshes the source view and keeps it in source mode', async () => {
    await f.page.evaluate(id => window.__cateE2E!.setMarkdownPreview(id, false), panelId)
    await update(contents('Updated source'), false)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), panelId)).toBe(contents('Updated source'))
    const source = host.getByTestId('editor-source')
    await expect(source).toBeVisible()
    await expect(source.getByText('Updated source', { exact: false })).toBeVisible()
    await expect(panelTitle(host).getByRole('button', { name: 'Edit', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await f.page.evaluate(() => window.__cateE2E!.sidebarState())).toStrictEqual(sidebar)
    expect(await f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)).toBe(outlineId)
  })

  await test.step('a change naming the file refreshes the preview and keeps it in preview mode', async () => {
    await f.page.evaluate(id => window.__cateE2E!.setMarkdownPreview(id, true), panelId)
    await update(contents('Updated preview'), true)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), panelId)).toBe(contents('Updated preview'))
    await expect(host.getByTestId('markdown-preview')).toContainText('Updated preview')
    await expect(panelTitle(host).getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await f.page.evaluate(() => window.__cateE2E!.sidebarState())).toStrictEqual(sidebar)
    expect(await f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)).toBe(outlineId)
  })

  await test.step('the same document detached to its own window refreshes there too', async () => {
    const opened = f.app.waitForEvent('window')
    expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
    const detached = await opened
    await detached.waitForFunction(() => window.__cateE2E?.ready === true)
    const detachedHost = detached.getByTestId('panel-host-' + String(panelId))
    await expect(detachedHost.getByTestId('markdown-preview')).toContainText('Updated preview')
    await update(contents('Detached update'), true)
    await expect(detachedHost.getByTestId('markdown-preview')).toContainText('Detached update')
    await expect(panelTitle(detachedHost).getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})
