// External tools — gallery, browser sign-in, Google Workspace and Figma desktop — Phase 21a (REQ-006–REQ-009)
// Test Plan: external-tools §4.2
// One isolated app and loopback MCP/OAuth fixture per test. The browser launch
// is intercepted so the callback can complete without putting a window on screen.

import {
  captureMcpSignIn, expect, openGallery, startFakeHttpMcp, test as toolsTest,
} from './fixtures/mcp-servers'
import { completeFakeSignIn, fakeOAuthClient, startFakeOAuthMcp } from '../src/main/externalTools/testServers/oauth'
import type { Page } from 'playwright'

const test = toolsTest.extend<{
  oauth: Awaited<ReturnType<typeof startFakeOAuthMcp>>
  figmaPort: number
}>({
  // eslint-disable-next-line no-empty-pattern
  oauth: async ({}, runFixture) => {
    const oauth = await startFakeOAuthMcp()
    try { await runFixture(oauth) } finally { await oauth.close() }
  },
  // Use a separate loopback port so a running Figma desktop instance is never reached.
  // eslint-disable-next-line no-empty-pattern
  figmaPort: async ({}, runFixture) => {
    const reserved = await startFakeHttpMcp()
    const port = Number(new URL(reserved.url).port)
    await reserved.close()
    await runFixture(port)
  },
  mcpEndpoints: async ({ oauth, figmaPort }, runFixture) => {
    await runFixture({
      linear: oauth.url, notion: oauth.url, github: oauth.url, atlassian: oauth.url,
      figma: `http://127.0.0.1:${figmaPort}/mcp`,
      gmail: oauth.url, 'google-calendar': oauth.url, 'google-drive': oauth.url, 'google-oauth': oauth.url,
    })
  },
})

const card = (page: Page, service: string) => page.getByRole('article', { name: service, exact: true })

async function browserRequest(urls: () => Promise<string[]>, index: number) {
  await expect.poll(urls).toHaveLength(index + 1)
  return (await urls())[index]
}

async function connectService(page: Page, urls: () => Promise<string[]>, service: string) {
  await test.step(`Connect ${service} and finish browser sign-in`, async () => {
    await card(page, service).getByRole('button', { name: 'Connect', exact: true }).click()
    await completeFakeSignIn(await browserRequest(urls, 0))
    await expect(card(page, service).getByRole('button', { name: 'Added ✓' })).toBeEnabled()
  }, { box: true })
}

test('T-E-21a.2.01 signing out changes a saved connection to Needs sign-in', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  await connectService(page, urls, 'Linear')
  await card(page, 'Linear').getByRole('button', { name: 'Added ✓' }).click()

  await expect(page.getByText('Connected as fixture@example.invalid · 2 actions')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()

  await expect(page.getByText('Needs sign-in', { exact: true })).toBeVisible()
})

test('T-E-21a.2.02 a gallery connection adds the tested actions with their starting settings', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  const service = card(page, 'Linear')

  await test.step('Start the connection and see the waiting state', async () => {
    await service.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(service.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
    await expect(service.getByText('Finish signing in in your browser…')).toBeVisible()
  })

  await test.step('Finish browser sign-in and open the added tool', async () => {
    await completeFakeSignIn(await browserRequest(urls, 0))
    await service.getByRole('button', { name: 'Added ✓' }).click()
    await expect(page.getByRole('group', { name: 'read_sample' }).getByRole('button', { name: 'On', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('group', { name: 'send_email' }).getByRole('button', { name: 'Ask first', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})

test('T-E-21a.2.03 an unfinished sign-in explains what happened and can be retried', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  const service = card(page, 'Notion')

  await test.step('Return a declined sign-in from the browser', async () => {
    await service.getByRole('button', { name: 'Connect', exact: true }).click()
    const url = new URL(await browserRequest(urls, 0))
    const callback = new URL(url.searchParams.get('redirect_uri')!)
    callback.searchParams.set('state', url.searchParams.get('state')!)
    callback.searchParams.set('error', 'access_denied')
    const reply = await fetch(callback)
    await reply.text()
    await expect(service.getByRole('alert')).toHaveText("Notion didn't finish signing in.")
  })

  await test.step('Retry and finish the sign-in', async () => {
    await service.getByRole('button', { name: 'Retry' }).click()
    await completeFakeSignIn(await browserRequest(urls, 1))
    await expect(service.getByRole('button', { name: 'Added ✓' })).toBeEnabled()
  })
})

test('T-E-21a.2.04 double-clicking Connect opens one browser sign-in', async ({ toolsApp, oauth }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  const service = card(page, 'Linear')

  await service.getByRole('button', { name: 'Connect', exact: true }).dblclick()
  await completeFakeSignIn(await browserRequest(urls, 0))

  await expect(service.getByRole('button', { name: 'Added ✓' })).toBeEnabled()
  expect(await urls()).toHaveLength(1)
  expect(oauth.registrations).toBe(1)
})

test('T-E-21a.2.05 opening the gallery shows Added for an existing tool and opens its page', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  await connectService(page, urls, 'Notion')
  await page.getByRole('button', { name: 'External tools', exact: true }).click()
  await page.getByRole('button', { name: 'Add tool', exact: true }).click()

  await card(page, 'Notion').getByRole('button', { name: 'Added ✓' }).click()

  await expect(page.getByRole('heading', { name: 'Notion', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'read_sample' })).toBeVisible()
})

test('T-E-21a.2.06 Google setup shows its guidance, keeps a service selected and indicates sign-in progress', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  const urls = await captureMcpSignIn(app)
  await openGallery(page)
  await card(page, 'Google Workspace').getByRole('button', { name: 'Set up…' }).click()
  const setup = page.getByRole('form', { name: 'Set up Google Workspace' })

  await test.step('Read the guide and choose the services', async () => {
    await expect(setup.getByRole('link', { name: 'Configure the Google Workspace MCP servers' })).toHaveAttribute('href', /developers\.google\.com/)
    await expect(setup.getByText(/choose Internal/)).toBeVisible()
    await expect(setup.getByRole('checkbox', { checked: true })).toHaveCount(3)
    await setup.getByRole('checkbox', { name: 'Google Drive' }).uncheck()
    await setup.getByRole('checkbox', { name: 'Google Calendar' }).uncheck()
    await expect(setup.getByRole('checkbox', { name: 'Gmail' })).toBeDisabled()
  })

  await test.step('Enter the client details and wait for browser authorization', async () => {
    await setup.getByLabel('Client ID').fill(fakeOAuthClient.client_id)
    await setup.getByLabel('Client secret', { exact: true }).fill(fakeOAuthClient.client_secret)
    await setup.getByRole('button', { name: 'Sign in with Google' }).click()
    await expect(setup.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
    await completeFakeSignIn(await browserRequest(urls, 0))
    await expect(page.getByRole('heading', { name: 'Add a tool' })).toBeVisible()
  })
})

test('T-E-21a.2.07 Figma explains when the desktop server is missing and adds after Retry', async ({ toolsApp, figmaPort }) => {
  const { page } = toolsApp
  await openGallery(page)
  const service = card(page, 'Figma')

  await test.step('Try to connect with the desktop server stopped', async () => {
    await service.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(service.getByRole('alert')).toHaveText("Figma isn't open. Open the Figma desktop app and switch on its MCP server.")
  })

  const figma = await startFakeHttpMcp({ port: figmaPort })
  try {
    await test.step('Start the local fake desktop server and retry', async () => {
      await service.getByRole('button', { name: 'Retry' }).click()
      await expect(service.getByRole('button', { name: 'Added ✓' })).toBeEnabled()
    })
  } finally {
    await figma.close()
  }
})
