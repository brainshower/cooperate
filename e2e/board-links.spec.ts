// Board citations — Phase 5B.1 (REQ-032)
// Test Plan: map-panel §4.1.13
// Follows citation links in a real board card against a local page server: the first
// opens a browser panel beside the board in the human's jar, the second reuses it, and
// closing the board leaves it open. Modifier-click and URL filtering are unit-tested
// (T-U-5B.1.63, T-U-5B.1.65).

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from './fixtures/board-test'

test('T-E-5B.1.04 citations open a reusable independent human browser beside the board', async ({ boardFixture: f }) => {
  const server = createServer((request, response) => { response.setHeader('Content-Type', 'text/html'); response.end(`<h1>Citation ${request.url}</h1>`) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const board = await f.create(); await f.add(board.id, 'Citations', ['--description', `[First source](${origin}/first)\n[Second source](${origin}/second)`])
    const { nodeId } = await f.showPanel(); await f.boardPanel().getByRole('button', { name: 'Citations', exact: true }).click()
    const before = await f.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId))

    const browser = await test.step('the first citation opens a browser beside the board in the human jar', async () => {
      await f.boardPanel().getByRole('link', { name: 'First source', exact: true }).click()
      await expect.poll(() => f.page.evaluate(previous => window.__cateE2E!.nodes().filter(node => !previous.includes(node.panelId)).length, before)).toBe(1)
      const opened = await f.page.evaluate(previous => window.__cateE2E!.nodes().find(node => !previous.includes(node.panelId))!, before)
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), opened.panelId)).toBe(true)
      await expect(f.page.locator(`[data-node-id="${opened.id}"] [data-browser-jar]`)).toHaveAttribute('data-browser-jar', 'authenticated')
      expect(await f.page.evaluate(id => window.__cateE2E!.panelIdentity(id)?.owner, opened.panelId)).toBeNull()
      const boardNode = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!, nodeId)
      expect(opened.origin.x).toBeGreaterThanOrEqual(boardNode.origin.x + boardNode.size.width)
      return opened
    })

    await test.step('a second citation navigates the same browser', async () => {
      await f.showPanel()
      await f.boardPanel().getByRole('link', { name: 'Second source', exact: true }).click()
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserText(id, 'h1'), browser.panelId)).toBe('Citation /second')
      expect(await f.page.evaluate(previous => window.__cateE2E!.nodes().filter(node => !previous.includes(node.panelId)).length, before)).toBe(1)
    })

    await test.step('closing the board leaves the browser open', async () => {
      await f.page.getByTestId(`canvas-node-${nodeId}`).getByTestId('window-close').press('Enter')
      await expect(f.boardPanel()).toHaveCount(0)
      expect(await f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), browser.panelId)).toBe(true)
    })
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})
