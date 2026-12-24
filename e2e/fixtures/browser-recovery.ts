import { test as base, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { closeApp, launchApp } from './electron-app'
import { launchSavedWindow, windowTab } from './window-tabs'
import { quitCleanly } from './workspace-chooser'

async function restartWithReset(origin: string, reset: () => void) {
  const id = 'restored-browser'
  const tab = { id: 'saved', title: 'Saved', url: origin + '/saved' }
  const first = await launchSavedWindow(id, { type: 'browser', title: 'Saved', activeTabId: tab.id, tabs: [tab] })
  try {
    await expect(windowTab(first.page, id)).toContainText('Original document')
    await quitCleanly(first.app)
    reset()
    const { electronApp, mainWindow: page } = await launchApp({ userDataDir: first.userData, firstPaint: '[data-browser-toolbar]', env: { PI_OFFLINE: '1' } })
    const panel = page.locator(`[data-panel-host="${id}"]`)
    return {
      title: windowTab(page, id),
      retry: panel.getByRole('button', { name: 'Try Again' }),
      retrying: panel.getByText('Retrying… (1 of 2)'),
      lastRetry: panel.getByText('Retrying… (2 of 2)'),
      reset: panel.getByText('ERR_CONNECTION_RESET'),
      heading: () => page.evaluate(key => window.__cateE2E!.browserText(key, 'h1'), id),
      error: panel.getByText('Failed to load page'),
      address: panel.locator('[data-browser-toolbar]').getByRole('textbox'),
      other: origin + '/other',
      close: async () => { await closeApp(electronApp); await first.close() },
    }
  } catch (error) {
    await first.close()
    throw error
  }
}

type Browser = Awaited<ReturnType<typeof restartWithReset>> & { recover(): void }
export const test = base.extend<{ browserRestore: Browser }>({
  browserRestore: async ({}, provide) => {
    let mode = 'initial'
    let otherRequests = 0
    const server = createServer((req, res) => {
      if (req.url === '/saved' && mode === 'reset') return req.socket.resetAndDestroy()
      // Keep the new response in flight past the two-second retry deadline.
      // A stray reload will request it twice and receive a different title.
      if (req.url === '/other') {
        const title = ++otherRequests === 1 ? 'Different document' : 'Unexpected reload'
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
        res.write('<html><head>')
        setTimeout(() => res.end(`<title>${title}</title></head></html>`), 2500)
        return
      }
      const title = mode === 'initial' ? 'Original document' : 'Recovered document'
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', Connection: 'close' })
      res.end(`<title>${title}</title><h1>${title}</h1>`)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port

      const browser = await test.step('Quit with a working page and reopen while connections reset', () =>
        restartWithReset(origin, () => { mode = 'reset' }), { box: true })

      try { await provide({ ...browser, recover: () => { mode = 'healthy' } }) }
      finally { await browser.close() }
    } finally { server.close(); server.closeAllConnections() }
  },
})
