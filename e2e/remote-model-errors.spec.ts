// Remote Connection — the agent's chat names a model server the server can't reach — Phase 23, sub-phase 1 (REQ-014)
// Test Plan: remote-connection §4.5.4
// One app per test (fixtures/remote-connection.ts: a fresh profile and home), with one
// workspace connected to the E2E loopback server (`e2e@cate-e2e-loopback`). The agent
// runs on the server, so its model requests leave from there. A custom model server is
// saved the way Settings → Connections saves one, at a `127.0.0.1` port nothing listens
// on; the agent's request fails with the OpenAI SDK's "Connection error." after Pi's own
// retries (about 15 s). The card is Build Spec §C-8; the failed header line says the
// card's sentence (Design Gaps DGAP-012).
import { test, expect } from '@playwright/test'
import { createServer } from 'node:net'
import { connectLoopback, fill, launchRemoteFixture, SERVER_LABEL, type RemoteFixture } from './fixtures/remote-connection'
import { startPiPanel } from './fixtures/faux-pi'
import agent from '../src/shared/i18n/locales/en/agent.json'
import settings from '../src/shared/i18n/locales/en/settings.json'

let f: RemoteFixture

test.afterEach(async () => {
  await f?.close()
})

/** A loopback port nothing listens on: bound once, then closed. */
function closedPort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })
}

test('T-E-23.1.10 a custom model server at a closed 127.0.0.1 port: the chat names the server and the address, not an unknown reason', async () => {
  test.setTimeout(150_000)
  // Arrange: the model server saved on this computer, and a workspace on the server.
  f = await launchRemoteFixture()
  const port = await closedPort()
  await f.page.evaluate(async port => {
    await window.electronAPI.agentCustomModelsSave({ id: 'custom-openai-lab', name: 'Lab server', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', models: ['lab-model'] })
    await window.electronAPI.settingsSet('agentDefaultModel', { provider: 'custom-openai-lab', model: 'lab-model' })
  }, port)
  const root = f.serverFolder()
  await connectLoopback(f.page, root)

  // Act: ask the agent something; its request to the model server fails on the server.
  const { surface } = await startPiPanel({ app: f.app, page: f.page, userData: f.userData, workspace: root }, { x: 1000, y: 80 }, 'Summarize the build log')

  // Assert: the card says which machine couldn't reach which address, with the loopback note.
  const card = surface.getByRole('alert')
  const address = `http://127.0.0.1:${port}`
  await expect(card).toContainText(
    `${fill(agent.modelFailure.unreachableFromServer, { server: SERVER_LABEL, address })} ${agent.modelFailure.loopbackOnServer}`,
    { timeout: 90_000 },
  )
  await expect(card.getByRole('button')).toHaveText([settings.connections.retry, agent.modelFailure.switch])
  await expect(surface).not.toContainText('/v1')
  await expect(surface).not.toContainText(/unknown reason|Retries exhausted/i)
  // The failed header says it in the card's words too, on one line (no loopback note).
  await expect(surface.locator('[data-agent-header="failed"] [data-header-activity]').first())
    .toHaveText(fill(agent.modelFailure.unreachableFromServer, { server: SERVER_LABEL, address }))
  // The technical details keep the original text.
  await surface.getByText(agent.failureNotice.technicalDetails).click()
  await expect(surface.locator('details pre')).toHaveText('Connection error.')
})
