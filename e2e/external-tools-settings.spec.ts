// External tools — workspace side files, live Settings health, built-in keys and custom tools — Phase 21a (REQ-002, REQ-004, REQ-010–REQ-015)
// Test Plan: external-tools §4.1, §4.3
// One isolated profile per test. Local MCP and search fixtures handle all requests, and the agent uses faux-pi.

import path from 'node:path'
import { access, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { readyActorTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { keyCheckFake } from './fixtures/keyCheckFakes'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { captureMcpSignIn, expect, openExternalTools, openGallery, seedProjectMcpConfig, startFakeHttpMcp, stdioFixturePath, test } from './fixtures/mcp-servers'

test('T-E-21a.1.01 a new chat has none of the workspace MCP file’s tools', async ({ toolsApp }) => {
  const startedFile = path.join(toolsApp.userData, 'project-mcp-started')
  const readMarker = path.join(toolsApp.userData, 'project-mcp-read')
  await seedProjectMcpConfig(toolsApp.workspace, startedFile, readMarker)
  await installFauxResponder(toolsApp, `context => fauxAssistantMessage(
    getCurrentTools(context.messages).some(tool => tool.name === 'mcp' || tool.name.includes('read_sample'))
      ? 'Project actions available'
      : 'No project actions available'
  )`)

  const chat = await startPiPanel(toolsApp, { x: 200, y: 180 }, 'Check which tools are available')

  await expect(chat.surface.getByText('No project actions available', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(access(readMarker)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('T-E-21a.1.02 the tool page and list show when a connected program stops', async ({ toolsApp }) => {
  const { page, userData } = toolsApp
  const started = path.join(userData, 'program-pid')
  const tool = {
    id: 'sample', name: 'Sample', kind: 'program', enabled: true, signIn: 'none', actions: {},
    command: process.execPath, args: [stdioFixturePath, started, 'sample'],
  } as const
  await page.evaluate(async record => {
    await window.electronAPI.externalTools.save({ ...record, args: [...record.args] })
  }, tool)
  await openExternalTools(page)
  await page.getByRole('button', { name: /^Sample/ }).click()

  await test.step('Connect with Test and confirm the action list', async () => {
    await page.getByRole('button', { name: 'Test', exact: true }).first().click()
    await expect(page.getByText('Connected · 1 action', { exact: true })).toBeVisible()
  })

  await test.step('The program stops while its detail page is open', async () => {
    const pid = Number((await readFile(started, 'utf8')).trim())
    expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
    process.kill(pid, 'SIGTERM')
    await expect(page.getByText('Not working', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'External tools', exact: true }).click()
    await expect(page.getByText('Not working', { exact: true })).toBeVisible()
  })
})

test.describe('without a workspace', () => {
  test.use({ noWorkspace: true })

  test('T-E-21a.3.01 opens External tools and Add a tool without a workspace folder', async ({ toolsApp }) => {
    await openGallery(toolsApp.page)
    await expect(toolsApp.page.getByRole('heading', { name: 'Add a tool' })).toBeVisible()
    await expect(toolsApp.page.getByRole('article', { name: 'Figma' })).toBeVisible()
  })
})

const searchTest = test.extend<{ searchEndpoint: string; keyCheckEndpoint: string }>({
  // eslint-disable-next-line no-empty-pattern
  searchEndpoint: async ({}, runFixture) => {
    const server = createServer((req, res) => {
      if (req.headers['x-subscription-token'] !== 'fixture-search-key') {
        res.writeHead(401).end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        web: { results: [{ title: 'Local test search result', url: 'https://example.invalid/test', description: 'Loopback response' }] },
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing local server')
    try { await runFixture(`http://127.0.0.1:${address.port}`) }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  },
  // eslint-disable-next-line no-empty-pattern
  keyCheckEndpoint: async ({}, runFixture) => {
    const checks = await keyCheckFake()
    try { await runFixture(checks.endpoint) } finally { await checks.close() }
  },
  toolsEnv: async ({ searchEndpoint, keyCheckEndpoint }, runFixture) => {
    await runFixture({ CATE_E2E_SEARCH_ENDPOINT: searchEndpoint, CATE_E2E_KEY_CHECK_ENDPOINT: keyCheckEndpoint })
  },
})

searchTest('T-E-21a.3.02 a key added on External tools serves a search in a terminal', async ({ toolsApp }) => {
  const { app, page } = toolsApp
  await captureMcpSignIn(app)
  await openExternalTools(page)

  await searchTest.step('Save the Brave key on External tools', async () => {
    const brave = page.locator('[data-anchor="brave"]')
    await brave.getByRole('button', { name: 'Add key' }).click()
    await brave.getByLabel('Brave API key').fill('fixture-search-key')
    await brave.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(brave.getByRole('button', { name: 'Replace key' })).toBeVisible()
    await page.keyboard.press('Escape')
  })

  const terminal = await readyActorTerminal(page, { x: 120, y: 110 })
  expect(await runCate(page, terminal, 'search', 'example', '--provider', 'brave', '--json')).toContain('Local test search result')
})

test('T-E-21a.3.03 switching an action Off in an open chat refuses the next call', async ({ toolsApp }) => {
  const { page } = toolsApp
  const mcp = await startFakeHttpMcp()
  try {
    await page.evaluate(async url => {
      const tool = { id: 'sample', name: 'Sample', kind: 'web', enabled: true, signIn: 'none', url, actions: {} } as const
      await window.electronAPI.externalTools.save(tool)
      await window.electronAPI.externalTools.test(tool, undefined, true)
    }, mcp.url)
    await installFauxResponder(toolsApp, `context => {
      const results = context.messages.filter(item => item.role === 'toolResult')
      if (results.length === 0) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Proceed with the sample?' }] })])
      if (results.length === 1) return fauxAssistantMessage([fauxToolCall('sample_read_sample', {})])
      return fauxAssistantMessage(results.at(-1).content[0].text)
    }`)
    const chat = await startPiPanel(toolsApp, { x: 160, y: 160 }, 'Wait before trying the sample')
    const question = page.locator('[data-question-slideout]')
    await expect(question.getByText('Proceed with the sample?')).toBeVisible()
    await openExternalTools(page)
    await page.getByRole('button', { name: /^Sample/ }).click()

    const action = page.getByRole('group', { name: 'read_sample' })
    await action.getByRole('button', { name: 'Off', exact: true }).click()

    await expect(action.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await question.getByRole('textbox').fill('Proceed')
    await question.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(chat.surface.getByText(/REFUSED_OFF: The user switched off read_sample/)).toBeVisible()
    expect(mcp.calls).toHaveLength(0)
  } finally {
    await mcp.close()
  }
})

test('T-E-21a.3.04 pasted setup shows what was found and enables Add after Test', async ({ toolsApp }) => {
  const { page } = toolsApp
  const mcp = await startFakeHttpMcp()
  try {
    await openGallery(page)
    await page.getByRole('tab', { name: 'Paste from docs' }).click()
    await page.getByRole('textbox', { name: /Setup from the service/ }).fill(JSON.stringify({
      mcpServers: { 'Local sample': { url: mcp.url } },
    }))
    const add = page.getByRole('button', { name: 'Add Local sample' })
    await expect(page.getByRole('heading', { name: 'What we found' })).toBeVisible()
    await expect(add).toBeDisabled()

    await page.getByRole('button', { name: 'Test', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Tested:/ })).toContainText('Tested: connected · 1 action')
    await add.click()

    await expect(page.getByRole('heading', { name: 'Local sample', exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'read_sample' })).toBeVisible()
  } finally {
    await mcp.close()
  }
})

test('T-E-21a.3.05 fills in a program, tests it, and adds it', async ({ toolsApp }) => {
  const { page, userData } = toolsApp
  await openGallery(page)
  await page.getByRole('tab', { name: 'Fill it in' }).click()

  await test.step('Enter the program and its arguments', async () => {
    await page.getByRole('textbox', { name: /Name/ }).fill('Local program')
    await page.getByRole('button', { name: 'Program', exact: true }).click()
    await page.getByRole('textbox', { name: /^Command/ }).fill(process.execPath)
    await page.getByRole('textbox', { name: /^Arguments/ }).fill([stdioFixturePath, path.join(userData, 'started'), 'sample'].join('\n'))
  })

  await test.step('Test and add the new program', async () => {
    await page.getByRole('button', { name: 'Test', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Tested:/ })).toContainText('Tested: connected · 1 action')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Local program', exact: true })).toBeVisible()
    await expect(page.getByText('Connected · 1 action', { exact: true })).toBeVisible()
  })
})

test('T-E-21a.3.07 pasted Brave setup leads to its existing built-in row', async ({ toolsApp }) => {
  const { page } = toolsApp
  await openGallery(page)
  await page.getByRole('tab', { name: 'Paste from docs' }).click()
  await page.getByRole('textbox', { name: /Setup from the service/ }).fill(JSON.stringify({
    name: 'Brave', command: 'npx', args: ['-y', '@brave/brave-search-mcp-server'],
  }))
  await expect(page.getByText(/Brave is built into/)).toBeVisible()

  await page.getByRole('button', { name: 'Use built-in' }).click()

  await expect(page.locator('[data-anchor="brave"]')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No tools yet' })).toBeVisible()
})

test('T-E-21a.3.08 a pasted program runs only after the user chooses Test', async ({ toolsApp }) => {
  const { page, userData } = toolsApp
  const startFile = path.join(userData, 'paste-started')
  await openGallery(page)
  await page.getByRole('tab', { name: 'Paste from docs' }).click()
  await page.getByRole('textbox', { name: /Setup from the service/ }).fill(JSON.stringify({
    name: 'Pasted program', command: process.execPath, args: [stdioFixturePath, startFile, 'pasted'],
  }))

  const add = page.getByRole('button', { name: 'Add Pasted program' })
  const testButton = page.getByRole('button', { name: 'Test', exact: true })
  await expect(testButton).toBeEnabled()
  await expect(add).toBeDisabled()
  await expect(access(startFile)).rejects.toMatchObject({ code: 'ENOENT' })

  await testButton.click()

  await expect(add).toBeEnabled()
  await expect(readFile(startFile, 'utf8')).resolves.toMatch(/^\d+\n$/)
})
