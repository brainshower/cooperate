// External tools — agent-led setup — Phase 21b (REQ-042)
// Test Plan: external-tools §4.8.1
// A faux-model chat proposes a loopback OAuth service. The browser launch is captured and completed locally.

import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { captureMcpSignIn, expect, test } from './fixtures/mcp-servers'
import { completeFakeSignIn, startFakeOAuthMcp } from '../src/main/externalTools/testServers/oauth'

test('T-E-21b.4.01 a proposed tool connects after the user completes browser sign-in', async ({ toolsApp }) => {
  await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const service = await startFakeOAuthMcp()
  try {
    const urls = await captureMcpSignIn(toolsApp.app)
    await installFauxResponder(toolsApp, `context => context.messages.some(message => message.role === 'toolResult')
      ? fauxAssistantMessage('Setup finished.')
      : fauxAssistantMessage([fauxToolCall('external_tools_propose', { proposal: {
          kind: 'tool', name: 'Sample Issues', url: ${JSON.stringify(service.url)}, signIn: 'browser', source: 'the service docs'
        } })])`)
    const chat = await startPiPanel(toolsApp, { x: 110, y: 100 }, 'Connect Sample Issues')

    await test.step('Review the proposal before it saves or opens the browser', async () => {
      await expect(chat.surface.getByRole('heading', { name: 'Add Sample Issues to External tools?' })).toBeVisible()
      await expect(chat.surface.getByText("Listed once you've signed in. Sends and deletes start on Ask first.", { exact: true })).toBeVisible()
      await expect(chat.surface.getByText('You sign in to Sample Issues in your browser after Add. The agent never sees your password or token.')).toBeVisible()
      await expect.poll(urls).toHaveLength(0)
      expect(await toolsApp.page.evaluate(() => window.electronAPI.externalTools.list())).toHaveLength(0)
    })

    await test.step('Complete the browser sign-in and open the saved tool', async () => {
      await chat.surface.getByRole('button', { name: 'Add and sign in', exact: true }).click()
      await expect(chat.surface.getByText('Waiting for you to sign in…')).toBeVisible()
      await expect.poll(urls).toHaveLength(1)
      await completeFakeSignIn((await urls())[0])
      await expect(chat.surface.getByText('Sample Issues added · 2 actions · 1 ask first')).toBeVisible()
      await expect(chat.surface.getByText('Setup finished.')).toBeVisible()
      await chat.surface.getByRole('button', { name: 'Open in External tools' }).click()
      await expect(toolsApp.page.getByRole('heading', { name: 'Sample Issues', exact: true })).toBeVisible()
    })
  } finally { await service.close() }
})
