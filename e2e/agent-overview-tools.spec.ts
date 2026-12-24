// External tools — jumping from the Tools section to the latest call — Phase 21b (REQ-038)
// Test Plan: external-tools §4.7.1
// The faux model calls the same loopback tool twice, leaving two native tool results in the real chat.

import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, saveLocalTool, startFakeHttpMcp, test as toolsTest } from './fixtures/mcp-servers'

const test = toolsTest.extend<{ sampleServer: Awaited<ReturnType<typeof startFakeHttpMcp>> }>({
  sampleServer: async ({}, provide) => {
    const server = await startFakeHttpMcp()
    try {
      await provide(server)
    } finally {
      await server.close()
    }
  },
})

test('T-E-21b.3.01 the Tools row jumps to and highlights the latest call',
  { annotation: { type: 'requirement', description: 'REQ-038: When the user clicks a tool’s row in the Overview, the system shall jump to that tool’s latest call in the chat.' } },
  async ({ toolsApp, sampleServer }) => {
    await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
    const toolId = 'sample'
    await saveLocalTool(toolsApp.page, sampleServer.url)
    await installFauxResponder(toolsApp, `context => {
      const lastPrompt = context.messages.findLastIndex(message => message.role === 'user')
      const repeat = JSON.stringify(context.messages[lastPrompt]).includes('another')
      if (!context.messages.slice(lastPrompt + 1).some(message => message.role === 'toolResult')) {
        return fauxAssistantMessage([fauxToolCall('sample_read_sample', { query: 'topic' }, { id: repeat ? 'sample-newer' : 'sample-older' })])
      }
      return fauxAssistantMessage(repeat ? 'The second sample finished.' : 'Sample background.\\n\\n'.repeat(36) + 'The first sample finished.')
    }`, 1000)

    const chat = await test.step('make two Sample calls with the same action', async () => {
      const chat = await startPiPanel(toolsApp, { x: 100, y: 90 }, 'Read a sample')
      await expect(chat.surface.getByText('The first sample finished.', { exact: true })).toBeVisible()
      const composer = chat.surface.getByTestId('chat-composer-input')
      await composer.fill('Read another sample')
      await composer.press('Enter')
      await expect(chat.surface.getByText('The second sample finished.', { exact: true })).toBeVisible()
      return chat
    })

    const transcript = chat.surface.getByTestId('pi-transcript')
    const sample = toolsApp.page.getByTestId(`external-tool-row-${toolId}`)
    const older = transcript.getByTestId(/^tool-call-id-sample-older$/).filter({ has: sample })
    const newer = transcript.getByTestId(/^tool-call-id-sample-newer$/).filter({ has: sample })
    await expect(older).toHaveCount(1)
    await expect(newer).toHaveCount(1)

    await test.step('the overview jumps from the earlier call to the latest one', async () => {
      await chat.surface.getByTestId('slideout-button').click()
      const row = chat.surface.getByRole('button', { name: 'Show latest Sample call' })
      await expect(row).toContainText('read sample')
      await expect(row).toContainText('2 calls')

      // Use the transcript's wheel navigation so it records the reading position.
      await transcript.hover()
      const distance = await transcript.evaluate(element => element.scrollHeight)
      await toolsApp.page.mouse.wheel(0, -distance)
      await expect(older).toBeInViewport()
      await expect(newer).not.toBeInViewport()
      await row.click()

      await expect(newer).toHaveAttribute('data-jump-highlight', 'true')
      await expect(older).not.toHaveAttribute('data-jump-highlight', 'true')
      await expect(newer).toBeInViewport()
    })
  })
