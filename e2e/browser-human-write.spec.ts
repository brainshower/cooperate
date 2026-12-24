// Browser human writes — inspection and trusted ownership transfer — Phase 2.2 (REQ-026)
// Test Plan: phase-2-actors-and-ownership §4.2
// Native guest input in an isolated claimed browser; inspection is the negative control.
import { expect, test } from '@playwright/test'
import { launchContextFixture, focusPanel } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'

let fixture: Awaited<ReturnType<typeof launchContextFixture>> | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

const cases = [
  { title: 'T-E-2.2.05 browser inspection preserves the agent claim before a human text edit', action: 'edit', result: "document.querySelector('#edit').value", expected: 'Human edit' },
  { title: 'T-E-2.2.06 browser inspection preserves the agent claim before human same-page navigation', action: 'go', result: 'location.hash', expected: '#next' },
  { title: 'T-E-2.2.07 browser inspection preserves the agent claim before human page navigation', action: 'page', result: 'location.search', expected: '?next' },
  { title: 'T-E-2.2.08 browser inspection preserves the agent claim before a human checkbox change', action: 'check', result: "document.querySelector('#check').checked", expected: true },
  { title: 'T-E-2.2.09 browser inspection preserves the agent claim before a human form submission', action: 'submit', result: "document.querySelector('#read').textContent", expected: 'Submitted' },
]
for (const variant of cases) test(variant.title, async () => {
  const f = fixture = await launchContextFixture()
  const { action } = variant
  const url = `file://${f.file('human-write.html', `<html><body>
  <p id="read">Read this without taking control</p><input id="edit">
  <button id="custom" onclick="document.querySelector('#read').textContent='Inspected'">Inspect</button>
  <a id="cancel" href="#cancel" onclick="event.preventDefault()">Canceled link</a>
  <a id="go" href="#next">Next</a><a id="page" href="?next">Another page</a><input id="check" type="checkbox">
  <form onsubmit="event.preventDefault();document.querySelector('#read').textContent='Submitted'"><button id="submit">Submit</button></form>
  <script>window.inspectionClicks=[];document.addEventListener('click',e=>{if(e.isTrusted)window.inspectionClicks.push(e.target.id)},true)</script>
  </body></html>`)}`
  // Arrange a fresh claimed browser for each trusted write gesture.
  const targetUrl = `${url}?case=${action}`
  const { id, holder } = await openClaimedBrowser(f, targetUrl)
  const click = (selector: string) => f.app.evaluate(async ({ webContents }, { id, selector }) => {
    const guest = webContents.fromId(id)!
    guest.focus()
    const center = await guest.executeJavaScript(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
    // DOM bounds are CSS pixels. Native input uses the guest's zoomed coordinates.
    const zoom = guest.getZoomFactor()
    const point = { x: Math.round(center.x * zoom), y: Math.round(center.y * zoom) }
    guest.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    guest.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
  }, { id, selector })

  await test.step('Inspect without taking control', async () => {
    await click('#read'); await click('#custom'); await click('#cancel'); await click('#edit')
    // Observe the actual trusted clicks completing, rather than assuming a
    // main-process JavaScript round-trip drains native input and semantic IPC.
    await expect.poll(() => f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.executeJavaScript('window.inspectionClicks'), id))
      .toEqual(['read', 'custom', 'cancel', 'edit'])
    await expect.poll(() => f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.executeJavaScript('document.querySelector("#read").textContent'), id)).toBe('Inspected')
    expect(await holder(), `inspection before ${action}`).toBe(f.actor.id)
  })

  await test.step('Write as the human and take control', async () => {
    await performWrite(f, id, action, click)
    await expect.poll(() => f.app.evaluate(({ webContents }, { id, result }) => webContents.fromId(id)!.executeJavaScript(result), { id, result: variant.result })).toBe(variant.expected)
    await expect.poll(holder, { message: `human ${action} transfers ownership` }).toMatch(/^human:/)
  })

})

test('T-E-2.2.10 the agent reloads the same browser tab after human scrolling', async () => {
  // Arrange a scrollable local preview owned by the CLI actor.
  const f = fixture = await launchContextFixture()
  const preview = (heading: string) => `<!doctype html><title>Preview</title>
    <body style="min-height: 3000px"><h1>${heading}</h1><input aria-label="Notes"></body>`
  const file = 'scroll-reload.html'
  const url = `file://${f.file(file, preview('Original preview'))}`
  const { id, panelId, holder } = await openClaimedBrowser(f, url)
  const readGuest = (script: string) => f.app.evaluate(({ webContents }, { id, script }) =>
    webContents.fromId(id)!.executeJavaScript(script), { id, script })
  const heading = () => readGuest("document.querySelector('h1')?.textContent")
  const reload = () => runInCateTerminal(f.page, f.terminal, cate('browser', 'reload', '--panel', panelId))
  await expect.poll(heading).toBe('Original preview')

  await test.step('Scroll the focused page as the human', async () => {
    await f.app.evaluate(({ webContents }, id) => {
      const guest = webContents.fromId(id)!
      guest.focus()
      guest.sendInputEvent({ type: 'mouseWheel', x: 100, y: 120, deltaY: -320, canScroll: true })
    }, id)
    await expect.poll(() => readGuest('window.scrollY')).toBeGreaterThan(0)
    expect(await holder()).toBe(f.actor.id)
  })

  await test.step('Reload the updated preview as the agent', async () => {
    f.file(file, preview('Updated preview'))
    expect(await heading()).toBe('Original preview')
    const result = await reload()
    expect(result.code, result.output).toBe(0)
    await expect.poll(heading).toBe('Updated preview')
    const { tabs } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'tabs', '--panel', panelId, '--json'))
    expect(tabs).toEqual([expect.objectContaining({ id: panelId, url, active: true })])
    expect(await holder()).toBe(f.actor.id)
  })

  await test.step('Edit the page as the human and check the agent needs the claim back', async () => {
    await f.app.evaluate(async ({ webContents }, id) => {
      const guest = webContents.fromId(id)!
      await guest.executeJavaScript("document.querySelector('input').focus()")
      await guest.insertText('Human edit')
    }, id)
    await expect.poll(() => readGuest("document.querySelector('input').value")).toBe('Human edit')
    await expect.poll(holder).toMatch(/^human:/)
    const result = await reload()
    expect(result.code).not.toBe(0)
    expect(result.output).toContain('claim-held-by-human')
    expect(await readGuest("document.querySelector('input').value")).toBe('Human edit')
  })
})

async function openClaimedBrowser(f: Awaited<ReturnType<typeof launchContextFixture>>, url: string) {
  const { panelId } = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', url, '--json')) as { panelId: string }
  const holder = () => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, panelId)
  await expect.poll(holder).toBe(f.actor.id)
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await bringNodeIntoView(f.page, nodeId, { x: 300, y: 100 })
  await focusPanel(f.page, panelId)
  // Use the unique URL, since Electron does not guarantee webContents order.
  const guestId = () => f.app.evaluate(({ webContents }, target) => webContents.getAllWebContents().find(w => w.getURL() === target)?.id, url)
  await expect.poll(guestId).toBeDefined()
  const id = (await guestId())!
  // Camera settling does not imply the native guest is visible: world settling
  // hides the WebContentsView and defers its final bounds independently.
  await expect.poll(() => f.app.evaluate(({ BrowserWindow }, id) =>
    BrowserWindow.getAllWindows().flatMap(win => win.contentView.children)
      .map(child => child as import('electron').WebContentsView)
      .find(child => child.webContents?.id === id)?.getVisible(), id)).toBe(true)
  return { id, panelId, holder }
}

async function performWrite(f: Awaited<ReturnType<typeof launchContextFixture>>, id: number, action: string, click: (selector: string) => Promise<void>) {
  if (action === 'edit') await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.insertText('Human edit'), id)
  else await click(`#${action}`)
}
