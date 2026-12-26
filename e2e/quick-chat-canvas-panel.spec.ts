// Quick chat — Floating geometry across zoom, pan and restart — Phase 26 (REQ-034, REQ-043)
// Test Plan: agent-ui-redesign §4.7
// A scratch document and a scripted provider run in a fresh profile shared across both launches.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchApp, closeApp, removeTempFolders } from './fixtures/electron-app'
import { quitCleanly } from './fixtures/workspace-chooser'
import { installFauxResponder } from './fixtures/faux-pi'
import { E2E_TIMEOUT_20000_MS } from './fixtures/timeouts'
import { dockPanelTestId } from './fixtures/window-tabs'
import { LoginWallFixture, LOGIN_WALL_MARKER } from './fixtures/login-wall'

const loginWall = new LoginWallFixture()
let app: ElectronApplication, page: Page, base: string, workspace: string, userData: string
async function launch() {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, start: workspace }))
}

test.beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'orbit-quick-')))
  workspace = path.join(base, 'notes')
  userData = path.join(base, 'profile')
  await mkdir(workspace)
  await mkdir(path.join(workspace,'.cooperate'))
  await writeFile(path.join(workspace,'.cooperate/chats.json'),JSON.stringify({ version:1, chats:[{ id:'visible',title:'Visible chat',createdAt:1,updatedAt:1 }] }))
  const note = path.join(workspace,'orbit.md')
  await writeFile(note, '# Violet orbit')
  await launch()
  await installFauxResponder({ workspace,userData,app,page }, "ctx => fauxAssistantMessage('Answer ' + JSON.stringify(ctx.messages.at(-1)).match(/orbit-[123]/)[0])")
  await page.evaluate(file => window.__cateE2E!.openFile(file, {x:150,y:120}), note)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await loginWall.close()
  removeTempFolders(base)
})

test('T-E-26.2.02 title bar drags and resize survive zoom, pan and restart', {
  annotation: [
    { type: 'requirement', description: 'REQ-034: The floating quick chat shall keep its on-screen size and offset as the canvas zooms and pans.' },
    { type: 'requirement', description: 'REQ-034: When dragged from the title text or blank title bar space, the floating quick chat shall move.' },
    { type: 'requirement', description: 'REQ-034: When dragged by an edge, the floating quick chat shall resize on that axis and keep the opposite edge fixed.' },
    { type: 'requirement', description: 'REQ-034: The floating quick chat shall keep its dragged offset and resized dimensions after relaunch.' },
    { type: 'requirement', description: 'REQ-034: The title bar close button shall dismiss the floating quick chat.' },
  ],
}, async () => {
  const floatingPanel = () => page.getByTestId('quick-chat-floating')
  const openButton = () => page.getByTestId('quick-chat-open')
  const panel = floatingPanel()
  const title = panel.getByTestId('quick-chat-floating-title')
  const geometry = async () => {
    const box = (await floatingPanel().boundingBox())!
    const anchor = (await openButton().boundingBox())!
    return [box.width, box.height, box.x - anchor.x - anchor.width / 2, box.y - anchor.y - anchor.height / 2].map(Math.round)
  }
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
    await page.mouse.up()
  }

  const initial = await test.step('Open a quick chat from the window title', async () => {
    await openButton().click()
    await expect(panel).toBeVisible()
    return geometry()
  })

  await test.step('Zoom the canvas to 0.5, 1.5 and back to 1: the panel keeps its on-screen size and offset', async () => {
    for (const z of [0.5,1.5,1]) {
      await page.evaluate(level=>window.__cateE2E!.setZoom(level,true),z)
      await expect.poll(()=>page.evaluate(()=>window.__cateE2E!.zoom())).toBe(z)
      await expect.poll(geometry).toStrictEqual(initial)
    }
  })

  await test.step('Pan the canvas: the panel moves with its window', async () => {
    const before = await panel.boundingBox()
    await page.evaluate(()=>window.__cateE2E!.setViewport({x:15,y:20}))
    await expect.poll(async()=> (await panel.boundingBox())!.x).not.toBe(before!.x)
    await expect.poll(geometry).toStrictEqual(initial)
  })

  const [width, height, x, y] = initial
  const edited = [width - 40, height - 40, x - 80, y - 40]

  await test.step('Drag the panel from directly over the title text', async () => {
    const box = (await title.boundingBox())!
    await drag(box.x + 10, box.y + box.height / 2, -40, -40)
    await expect.poll(geometry).toStrictEqual([width, height, x - 40, y - 40])
  })

  await test.step('Drag the panel from blank title bar space near Close', async () => {
    const box = (await title.boundingBox())!
    await drag(box.x + box.width - 8, box.y + box.height / 2, -40, 0)
    await expect.poll(geometry).toStrictEqual([width, height, x - 80, y - 40])
  })

  await test.step('Resize the panel from its corner handle', async () => {
    const box = (await panel.getByTestId('quick-chat-floating-resize').boundingBox())!
    await drag(box.x + 4, box.y + 4, -40, -40)
    await expect.poll(geometry).toStrictEqual(edited)
  })

  await test.step('Grow each edge independently, keeping the opposite edge fixed', async () => {
    const box = (await panel.boundingBox())!
    const midX = box.x + box.width / 2
    const midY = box.y + box.height / 2
    await drag(box.x + 3, midY, -12, 8)
    await expect.poll(geometry).toStrictEqual([width - 28, height - 40, x - 92, y - 40])
    await drag(box.x + box.width - 3, midY, 16, 8)
    await expect.poll(geometry).toStrictEqual([width - 12, height - 40, x - 92, y - 40])
    await drag(midX, box.y + 3, 8, -10)
    await expect.poll(geometry).toStrictEqual([width - 12, height - 30, x - 92, y - 50])
    await drag(midX, box.y + box.height - 3, 8, 14)
    await expect.poll(geometry).toStrictEqual([width - 12, height - 16, x - 92, y - 50])
  })

  await test.step('Quit and relaunch: the dragged offset and the new size are kept', async () => {
    await quitCleanly(app)
    await launch()
    await expect(floatingPanel()).toBeVisible()
    await expect.poll(geometry).toStrictEqual([width - 12, height - 16, x - 92, y - 50])
  })

  await test.step('Close the panel from the title bar', async () => {
    await floatingPanel().getByTestId('quick-chat-floating-close').click()
    await expect(floatingPanel()).toHaveCount(0)
  })
})

test('T-E-26.2.15 a drop over a document keeps its position when pointer capture ends first', {
  annotation: {
    type: 'requirement',
    description: 'REQ-034: When pointer capture ends just before release, the floating quick chat shall keep the displayed drop position through reload.',
  },
}, async () => {
  const under = path.join(workspace, 'mission.md')
  await writeFile(under, '# Mission log\n\n' + 'Selectable mission notes.\n\n'.repeat(20))
  await page.setViewportSize({ width: 1500, height: 980 })
  const { sourceId, underId } = await page.evaluate(({ source, under }) => {
    const canvas = window.__cateE2E!
    const sourceId = canvas.panelForFile(source)!
    const underId = canvas.openFile(under, { x: 630, y: 35 })
    canvas.setMarkdownPreview(underId, true)
    return { sourceId, underId }
  }, { source: path.join(workspace, 'orbit.md'), under })
  const source = page.getByTestId('canvas-node-' + await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), sourceId))
  const document = page.getByTestId('panel-host-' + underId).getByTestId('markdown-preview')
  const open = source.getByTestId('quick-chat-open')
  const panel = page.getByTestId('quick-chat-floating')
  const position = async () => {
    const box = (await panel.boundingBox())!
    const anchor = (await open.boundingBox())!
    return [Math.round(box.x - anchor.x), Math.round(box.y - anchor.y)]
  }
  await page.evaluate(({ sourceId, underId }) => {
    const canvas = window.__cateE2E!
    const sourceNode = canvas.nodeForPanel(sourceId)!
    const underNode = canvas.nodeForPanel(underId)!
    canvas.focusPanel(sourceId)
    canvas.setZoom(1, true)
    canvas.resetViewport()
    canvas.moveNode(sourceNode, { x: 100, y: 165 })
    canvas.resizeNode(sourceNode, { width: 525, height: 440 })
    canvas.moveNode(underNode, { x: 630, y: 35 })
    canvas.resizeNode(underNode, { width: 630, height: 720 })
  }, { sourceId, underId })
  await open.click()
  await expect(document).toBeVisible()
  await expect(panel).toBeVisible()
  await page.evaluate(id => window.__cateE2E!.focusPanel(id), underId)

  const initial = await position()
  const drop = [initial[0] - 50, initial[1] + 20]

  await test.step('Move the panel from its icon over the document', async () => {
    const box = (await panel.boundingBox())!
    const start = { x: box.x + 23, y: box.y + 22 }
    const overlaps = await document.evaluate((preview, { x, y }) =>
      preview.ownerDocument.elementsFromPoint(x, y).some(element => preview.contains(element)), start)
    expect(overlaps).toBe(true)
    await panel.evaluate(el => {
      el.addEventListener('gotpointercapture', event => {
        el.dataset.dragPointer = String((event as PointerEvent).pointerId)
      }, { once: true })
    })
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x - 50, start.y + 20, { steps: 6 })
    await expect.poll(position).toStrictEqual(drop)
  })

  await test.step('End pointer capture just before release and keep the displayed drop', async () => {
    // Chromium delivers the real capture-loss event before the next pointer-up.
    await panel.evaluate(el => {
      el.addEventListener('lostpointercapture', event => {
        el.dataset.releasedButtons = String((event as PointerEvent).buttons)
      }, { once: true })
      el.releasePointerCapture(Number(el.dataset.dragPointer))
    })
    await page.mouse.up()
    await expect(panel).toHaveAttribute('data-released-buttons', '0')
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect.poll(position).toStrictEqual(drop)
  })

  await test.step('Reload the workspace and keep the dropped offset', async () => {
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await expect(panel).toBeVisible()
    await expect.poll(position).toStrictEqual(drop)
  })
})

test('T-E-26.2.20 pinch over the floating quick chat zooms the canvas', {
  annotation: [{ type: 'requirement', description: 'REQ-034: When the pointer is over the floating quick chat, the app shall zoom the canvas on pinch.' }],
}, async () => {
  await page.getByTestId('quick-chat-open').click()
  const panel = page.getByTestId('quick-chat-floating')
  const title = panel.getByTestId('quick-chat-floating-title')
  await expect(title).toBeVisible()
  const original = (await panel.boundingBox())!
  const zoom = () => page.evaluate(() => window.__cateE2E!.zoom())
  const before = await zoom()
  await title.hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await expect.poll(zoom).toBeGreaterThan(before)
  const zoomed = await zoom()
  await title.hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 120)
  await page.keyboard.up('Control')
  await expect.poll(zoom).toBeLessThan(zoomed)
  expect((await panel.boundingBox())!.width).toBe(original.width)
})

test('T-E-26.2.21 an ownership request names the terminal inside the quick chat', {
  annotation: [{ type: 'requirement', description: 'REQ-043: When a quick chat asks for terminal ownership, the app shall display the grant controls inside the quick chat.' }],
}, async () => {
  const terminalId = await page.evaluate(() => {
    const canvas = window.__cateE2E!
    const node = canvas.createTerminal({ x: 2100, y: 100 })
    return canvas.nodes().find(candidate => candidate.id === node)!.panelId
  })
  await installFauxResponder({ workspace, userData, app, page }, `ctx => {
    const last = ctx.messages.at(-1)
    if (last?.role === 'user') return fauxAssistantMessage(fauxToolCall('terminal_select', {panelId: ${JSON.stringify(terminalId)}}, {id: 'select'}))
    if (last?.toolName === 'terminal_select') return fauxAssistantMessage([fauxText('The build terminal is ready.\\n\\n' + 'This is a transcript paragraph.\\n\\n'.repeat(30)), fauxToolCall('terminal_acquire', {narrative:'Run the test build in this terminal.'}, {id:'acquire'})])
    return fauxAssistantMessage('Waiting for access.')
  }`, 10000)
  const sourceId = await page.evaluate(file => window.__cateE2E!.panelForFile(file)!, path.join(workspace, 'orbit.md'))
  await page.evaluate(id => {
    window.__cateE2E!.focusPanel(id)
    window.__cateE2E!.setZoom(1, true)
    window.__cateE2E!.resetViewport()
  }, sourceId)
  const sourceNode = await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), sourceId)
  await page.getByTestId('canvas-node-' + sourceNode).getByTestId('quick-chat-open').click()
  const panel = page.getByTestId('quick-chat-floating')
  const composer = panel.getByTestId('chat-composer-input')
  await composer.fill('Use the build terminal.')
  await composer.press('Enter')
  const approve = panel.getByTestId('question-primary-action')
  await expect(approve).toBeInViewport({ timeout: E2E_TIMEOUT_20000_MS })
  await expect(approve).toHaveText('Grant ownership')
  await expect(panel.getByTestId('question-resource')).toContainText('Terminal')
  await expect(panel).toContainText('Run the test build in this terminal.')
  await expect(page.getByTestId('question-slideout')).toHaveCount(0)
  await panel.getByTestId('question-decline').click()
  await expect(approve).toHaveCount(0)
})

test('T-E-26.2.22 a quick chat opens its own terminal by its source on a background canvas', {
  annotation: [{ type: 'requirement', description: 'REQ-034: When a quick chat creates a terminal, the canvas shall place it near the source window.' }],
}, async () => {
  await installFauxResponder({ workspace, userData, app, page }, `ctx => {
    const last = ctx.messages.at(-1)
    if (last?.role === 'user') return fauxAssistantMessage(fauxToolCall('ask_user', {questions:[{question:'Open a scratch terminal?',options:[{label:'Open'}]}]}, {id:'confirm'}))
    if (last?.toolName === 'ask_user') return fauxAssistantMessage(fauxToolCall('bash', {command:'panel=$(cooperate panel create terminal --name quick-build) && cooperate panel claim "$panel" && printf QUICK_CLAIM_OK'}, {id:'create'}))
    return fauxAssistantMessage(last?.content?.some(part => part.type === 'text' && part.text.includes('QUICK_CLAIM_OK'))
      ? 'Terminal claimed.' : 'Terminal claim failed.')
  }`)
  const sourceId = await page.evaluate(file => window.__cateE2E!.panelForFile(file)!, path.join(workspace, 'orbit.md'))
  await page.getByTestId('quick-chat-open').click()
  const panel = page.getByTestId('quick-chat-floating')
  const composer = panel.getByTestId('chat-composer-input')
  await composer.fill('Open a terminal.')
  await composer.press('Enter')
  await expect(panel).toContainText('Open a scratch terminal?')
  const background = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  const front = await page.evaluate(() => window.__cateE2E!.createDockCanvas())
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(front)
  const destination = await page.evaluate(async timeout => {
    const state = await window.electronAPI.interruptState()
    const created = new Promise<{ panelId: string; canvasId: string }>((resolve, reject) => {
      const deadline = window.setTimeout(() => {
        stop()
        reject(new Error('The new terminal did not appear in the panel report'))
      }, timeout)
      const stop = window.electronAPI.onWindowPanelsChanged(panels => {
        const panel = panels.find(panel => panel.name === 'quick-build' && panel.parentCanvasId)
        if (!panel) return
        stop()
        window.clearTimeout(deadline)
        resolve({ panelId: panel.panelId, canvasId: panel.parentCanvasId! })
      })
    })
    await window.electronAPI.interruptRespond({ id: state.pending[0].id, resolution: 'accept', answer: { choices: [['Open']] } })
    return created
  }, E2E_TIMEOUT_20000_MS)
  expect(destination.canvasId).toBe(background)
  expect(await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(front)
  await page.getByTestId(dockPanelTestId(background!)).click()
  await expect(panel).toContainText('Terminal claimed.', { timeout: E2E_TIMEOUT_20000_MS })
  const placement = await page.evaluate(({ sourceId, terminalId }) => {
    const nodes = window.__cateE2E!.nodes()
    const source = nodes.find(node => node.panelId === sourceId)!
    const terminal = nodes.find(node => node.panelId === terminalId)!
    return Math.hypot(source.origin.x - terminal.origin.x, source.origin.y - terminal.origin.y)
  }, { sourceId, terminalId: destination.panelId })
  expect(placement).toBeLessThan(1600)
})

test('T-E-26.2.23 a browser access request is answerable in its quick chat', {
  annotation: [{ type: 'requirement', description: 'REQ-043: When a quick chat needs browser access, the app shall display a completion control beside the resource name.' }],
}, async () => {
  await loginWall.start()
  const site = new URL(loginWall.gatedUrl).host
  await installFauxResponder({ workspace, userData, app, page }, `ctx => {
    const last = ctx.messages.at(-1)
    if (last?.role === 'user') {
      return fauxAssistantMessage(fauxToolCall('bash', {command:${JSON.stringify('cooperate browser new-panel ' + loginWall.gatedUrl + ' --json')}}, {id:'open-browser'}))
    }
    if (last?.toolName === 'bash') {
      const output = last.content.find(part => part.type === 'text')?.text ?? ''
      const panelId = output.match(/"panelId"\\s*:\\s*"([^"]+)"/)?.[1]
      if (!panelId) return fauxAssistantMessage('Browser creation failed: ' + output)
      return fauxAssistantMessage(fauxToolCall('ask_user', {
        reason: 'acquire', panelId, questions: [{question: 'Please open the test site.'}]
      }, {id: 'access'}))
    }
    return fauxAssistantMessage(last?.isError ? JSON.stringify(last.content) : 'Access confirmed.')
  }`)
  const source = await page.evaluate(file => window.__cateE2E!.nodeForPanel(window.__cateE2E!.panelForFile(file)!), path.join(workspace, 'orbit.md'))
  const panel = page.getByTestId('quick-chat-floating')
  const done = panel.getByTestId('question-primary-action')

  await test.step('Ask the agent to request access in QuickChat', async () => {
    await page.getByTestId('canvas-node-' + source).getByTestId('quick-chat-open').click()
    const composer = panel.getByTestId('chat-composer-input')
    await composer.fill('Ask for access to the test site.')
    await composer.press('Enter')
    await expect(done).toHaveText('Done', { timeout: E2E_TIMEOUT_20000_MS })
  })

  const browserId = await page.evaluate(async () => (await window.electronAPI.interruptState()).pending.find(record => record.reason === 'acquire')!.surfaceId)
  const resource = panel.getByTestId('question-resource')
  await expect(panel).toContainText(site)
  await expect(resource).toContainText('Login required')
  await expect(page.getByTestId('question-slideout')).toHaveCount(0)

  await test.step('Open the requested browser and return to its pending QuickChat', async () => {
    await resource.click()
    await expect(page.getByTestId('panel-host-' + browserId)).toBeInViewport()
    await loginWall.loginThroughGuest(app)
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.browserText(id!, 'h1'), browserId)).toBe(LOGIN_WALL_MARKER)
    await page.getByTestId('needs-input-request').filter({ hasText: site }).getByRole('button', { name: /^Reveal/ }).click()
    await expect(done).toBeInViewport()
  })

  await done.click()
  await expect(panel).toContainText('Access confirmed.')
})
