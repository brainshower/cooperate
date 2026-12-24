// Always-on server — browsers on the server — Phase: 23, sub-phase 2 (REQ-023, REQ-024, REQ-025)
// Test Plans: always-on-server §4.6.1, §4.8.1, always-on-server-fixes §4.5.1 (REQ-010)
// A rejoin is the join hook's drop (`runtimeE2eFault` `drop`): the connection goes and
// comes back by itself, as after sleep and wake. A panel left stalled by a rejoin is made by
// holding back the reopen the rejoin makes (`__cateE2E.holdBrowserReopen`).
// The server copy and a joining copy (fixtures/server-pair.ts `serverPair`), the joining
// copy joined to the server copy's workspace folder over the loopback join channel
// (fixtures/remote-connection.ts `connectLoopback`). The test page is a temporary file
// served on 127.0.0.1 by this test (no real site). A browser panel is opened on the
// joining copy through the canvas's e2e hook (`createBrowser`, the store action the
// New Browser gesture ends in). The page itself is read in the server copy through its
// e2e hook (`__cateE2E.servedPageEval`, the page's own JavaScript in the server's page);
// the joining copy's panel is read as a person sees it: its picture (`[data-browser-picture]`
// drawn, a pixel of it read back) and its states (`[data-picture-waiting]`,
// `[data-browser-cant-run]`). Clicks, typing and the wheel are Playwright's mouse and
// keyboard on the joining copy's picture; a paste is a paste event with text, as the
// clipboard gives it; a copy is the copy keys on the picture, with the joining copy's
// clipboard replaced by a recorder (the Mac's own clipboard is never touched). Windows stay hidden (launchApp keeps them off screen); the server
// window's sleep offer is answered "Leave it as it is".
// The server copy's own window shows a picture while watching and the native guest in control
// (`[data-browser-picture]` in the server copy's window); "one page" is counted in the
// server copy's main process (its live web contents at the test page's address).
// A sign-in is the test site's own: its /login page sets a session cookie, and its
// /whoami page says "Signed in" when the cookie comes back (no real site, no real
// account). The agent with nobody there (REQ-023 AC4) is a script in an agent's
// terminal of the server copy, started before Quit and Keep Server Running closes its
// windows: it waits for a file the test writes, then runs the real `cooperate` CLI
// (no model), as always-on-server-work.spec.ts's T-E-23.2.08 does. A navigation from the
// joining copy is the call its address field ends in (`electronAPI.servedBrowserCall`,
// `loadURL`). The agent's cursor
// on a joined screen (Build Spec C-17) is read as drawn: `[data-agent-cursor]` inside
// the picture's overlay (`[data-picture-overlay]`).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { cate, readyActorTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { connectLoopback } from './fixtures/remote-connection'
import { test, expect, quitCopy, chooseQuitAndKeepRunning, openWorkspaceFolder, windowCount } from './fixtures/server-pair'

/** A page with a text field, a long body to scroll, and a colour that says where it is. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Served page</title>
<style>body{margin:0;font:16px sans-serif;background:#1d6fd8}#field{position:fixed;left:0;top:0;width:100%;height:120px;font-size:18px;box-sizing:border-box}
#tall{height:5000px}</style></head><body><input id="field"><div id="tall"></div>
<script>window.clicks=0;document.title='Load '+(sessionStorage.loads=String(Number(sessionStorage.loads||0)+1));document.addEventListener('mousedown',()=>{window.clicks+=1})</script></body></html>`

/** The test site's sign-in: /login sets the session cookie, /whoami says whether it came back. */
const SITE = {
  login: `<!doctype html><html><head><title>Signed in</title></head><body style="background:#2a9d3a">Welcome</body></html>`,
  whoami: (signedIn: boolean) => `<!doctype html><html><head><title>${signedIn ? 'Signed in' : 'Signed out'}</title></head><body style="background:${signedIn ? '#2a9d3a' : '#c0392b'}"><p id="who">${signedIn ? 'Signed in' : 'Signed out'}</p></body></html>`,
  agent: `<!doctype html><html><head><title>Agent page</title></head><body style="margin:0;background:#d8501d"><h1>Agent page 42</h1></body></html>`,
}

function servePage(): Promise<{ http: Server; url: string }> {
  const http = createServer((request, response) => {
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
    if (request.url?.startsWith('/login')) {
      response.writeHead(200, { ...headers, 'set-cookie': 'session=signed-in; Path=/; Max-Age=3600; HttpOnly' })
      response.end(SITE.login)
      return
    }
    response.writeHead(200, headers)
    if (request.url?.startsWith('/whoami')) response.end(SITE.whoami(/(?:^|;\s*)session=signed-in/.test(request.headers.cookie ?? '')))
    else if (request.url?.startsWith('/agent')) response.end(SITE.agent)
    else response.end(PAGE)
  })
  return new Promise(resolve => http.listen(0, '127.0.0.1', () => resolve({ http, url: `http://127.0.0.1:${(http.address() as { port: number }).port}/page.html` })))
}

/** The server copy's page for the panel: its own JavaScript, run there. */
const onServer = (app: ElectronApplication, panelId: string, code: string) => app.evaluate((_electron, { panelId, code }) =>
  ((globalThis as Record<string, unknown>).__cateE2E as { servedPageEval?(id: string, c: string): Promise<unknown> } | undefined)?.servedPageEval?.(panelId, code), { panelId, code })

/** The colour of the joining copy's picture at its centre, as drawn. */
const pictureColour = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-browser-picture]')
  if (!canvas || canvas.width === 0) return null
  const [r, g, b] = canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
  return { r, g, b }
})

/** The server copy's live pages at `url` (its windows' pages and its hosted ones alike). */
const pagesAt = (app: ElectronApplication, url: string) => app.evaluate(({ webContents }, target) =>
  webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.getURL() === target).length, url)

/** The server copy's own window's picture of the panel, at its centre, as drawn. */
const panelPictureColour = (page: Page, panelId: string) => page.evaluate(id => {
  const node = window.__cateE2E!.nodes().find(candidate => candidate.panelId === id)
  const canvas = node ? document.querySelector<HTMLCanvasElement>(`[data-node-id="${node.id}"] [data-browser-picture]`) : null
  if (!canvas || canvas.width === 0) return null
  const [r, g, b] = canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
  return { r, g, b }
}, panelId)

async function openBrowserOnJoining(joining: { page: Page }, url: string): Promise<string> {
  return joining.page.evaluate(target => window.__cateE2E!.createBrowser({ x: 200, y: 150 }, target), url)
}

test('T-E-23.2.21 a page at the server’s 127.0.0.1 opened on the joining copy runs on the server once and shows as its picture on both screens; scrolled from the joining copy, the server’s page scrolls', async ({ serverPair }) => {
  test.setTimeout(120_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    let panelId = ''

    await test.step('the joining copy joins the server copy’s folder and opens a browser panel on the server’s 127.0.0.1', async () => {
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      panelId = await openBrowserOnJoining(joining, url)
    })

    await test.step('the page runs in the server copy', async () => {
      await expect.poll(() => onServer(server.app, panelId, 'location.href'), { message: 'the server copy has the page', timeout: 20_000 }).toBe(url)
      // The joining copy made no page of its own (INV-05): no page for the panel there.
      await expect(joining.page.locator('[data-browser-native-view]')).toHaveCount(0)
    })

    await test.step('the joining copy shows the server’s page as its picture (the page’s blue)', async () => {
      await expect.poll(async () => {
        const colour = await pictureColour(joining.page)
        return colour !== null && colour.b > 150 && colour.r < 100
      }, { message: 'the picture shows the page', timeout: 20_000 }).toBe(true)
      await expect(joining.page.locator('[data-picture-waiting]')).toHaveCount(0)
    })

    await test.step('the server copy’s own window shows the same page as its picture: one page in the server copy, never a second', async () => {
      await expect.poll(async () => {
        const colour = await panelPictureColour(server.page, panelId)
        return colour !== null && colour.b > 150 && colour.r < 100
      }, { message: 'the server window draws the hosted page', timeout: 20_000 }).toBe(true)
      await expect(server.page.locator('[data-browser-native-view]')).toHaveCount(0)
      expect(await pagesAt(server.app, url)).toBe(1)
    })

    await test.step('scrolled on the joining copy: the server’s page scrolls', async () => {
      const box = await joining.page.locator('[data-browser-picture-box]').boundingBox()
      // A focused panel takes the wheel (as a browser panel's page does); a click focuses it.
      await joining.page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
      await joining.page.mouse.wheel(0, 600)
      await expect.poll(() => onServer(server.app, panelId, 'scrollY'), { message: 'the server page scrolled', timeout: 10_000 }).toBeGreaterThan(100)
    })
  } finally {
    http.close()
  }
})

test('T-E-23.2.25 a click, typing and a paste on the joining copy’s browser panel reach the page on the server, and a copy there brings the page’s selection back', async ({ serverPair }) => {
  test.setTimeout(120_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    let panelId = ''

    await test.step('the joining copy joins and opens the test page; its picture shows', async () => {
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      panelId = await openBrowserOnJoining(joining, url)
      await expect.poll(async () => (await pictureColour(joining.page)) !== null, { message: 'a picture is drawn', timeout: 20_000 }).toBe(true)
    })

    await test.step('a click on the text field in the picture reaches the page and focuses the field', async () => {
      const box = await joining.page.locator('[data-browser-picture-box]').boundingBox()
      const fit = await joining.page.locator('[data-browser-picture]').boundingBox()
      // The field is the page's top 120 px, full width; the picture is the page scaled to fit.
      const scale = fit!.width / (await onServer(server.app, panelId, 'innerWidth') as number)
      // An unfocused panel takes its first click as focus, as every canvas panel does.
      await joining.page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
      await expect.poll(() => joining.page.evaluate(() => document.activeElement?.hasAttribute('data-browser-picture-box') ?? false), { message: 'the panel is focused' }).toBe(true)
      const target = { x: fit!.x + fit!.width / 2, y: fit!.y + 60 * scale }
      // Focused, nothing covers the picture there any more (the click-to-focus layer has gone).
      await expect.poll(() => joining.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.hasAttribute('data-browser-picture') ?? false, target), { message: 'the picture is under the pointer' }).toBe(true)
      // A panel focused already gives the page the focusing click too: count from here.
      const before = await onServer(server.app, panelId, 'window.clicks') as number
      await joining.page.mouse.click(target.x, target.y)
      await expect.poll(() => onServer(server.app, panelId, 'window.clicks'), { message: 'the page got the click', timeout: 10_000 }).toBe(before + 1)
      await expect.poll(() => onServer(server.app, panelId, 'document.activeElement && document.activeElement.id'), { message: 'the field has focus', timeout: 10_000 }).toBe('field')
    })

    await test.step('typed on the joining copy: the text is in the server’s field', async () => {
      await joining.page.keyboard.type('hello')
      await expect.poll(() => onServer(server.app, panelId, 'field.value'), { message: 'typed text reached the page', timeout: 10_000 }).toBe('hello')
    })

    await test.step('pasted on the joining copy: the text is in the server’s field', async () => {
      await joining.page.locator('[data-browser-picture-box]').evaluate(element => {
        const data = new DataTransfer()
        data.setData('text/plain', ' world')
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      })
      await expect.poll(() => onServer(server.app, panelId, 'field.value'), { message: 'pasted text reached the page', timeout: 10_000 }).toBe('hello world')
    })

    await test.step('copied on the joining copy: the server page’s selection is what this computer’s clipboard gets', async () => {
      // The joining copy's clipboard is a recorder here, so the test never touches the Mac's own.
      await joining.page.evaluate(() => {
        const copied: string[] = []
        ;(window as unknown as { copied: string[] }).copied = copied
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) }, readText: async () => '' } })
      })
      // The page's own selection: a line of the page's text, selected on the server.
      await onServer(server.app, panelId, `document.body.insertAdjacentHTML('beforeend', '<p id="line" style="position:fixed;top:200px">copy me</p>'); getSelection().selectAllChildren(line); true`)
      await joining.page.keyboard.press('ControlOrMeta+c')
      await expect.poll(() => joining.page.evaluate(() => (window as unknown as { copied: string[] }).copied), { message: 'the selection reached the clipboard', timeout: 10_000 }).toEqual(['copy me'])
    })
  } finally {
    http.close()
  }
})

test('T-E-23.2.22 a sign-in made from the joining copy is the server’s: the server’s own window opens the site signed in, and the agent’s page signed in on the joining copy reads signed in to the agent', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  const origin = new URL(url).origin
  try {
    let signInPanel = ''
    let terminal = ''
    let joinedWorkspaceId = ''

    await test.step('the joining copy joins and opens the test site’s sign-in page: the server sets its session cookie', async () => {
      await openWorkspaceFolder(server, workspace)
      // An agent's terminal of the server copy, for the agent's commands later.
      terminal = await readyActorTerminal(server.page, { x: 900, y: 600 })
      ;({ workspaceId: joinedWorkspaceId } = await connectLoopback(joining.page, workspace))
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      signInPanel = await openBrowserOnJoining(joining, `${origin}/login`)
      await expect.poll(() => onServer(server.app, signInPanel, 'document.title'), { message: 'the sign-in page ran on the server', timeout: 20_000 }).toBe('Signed in')
    })

    await test.step('the server’s own window opens the site: it is signed in there (the server’s store)', async () => {
      // The server window takes control (its strip's Take control), so a panel opened there goes through.
      await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
      const whoPanel = await server.page.evaluate(target => window.__cateE2E!.createBrowser({ x: 260, y: 520 }, target), `${origin}/whoami`)
      await expect.poll(() => onServer(server.app, whoPanel, 'document.getElementById("who") && document.getElementById("who").textContent'), { message: 'the server window’s page is signed in', timeout: 20_000 }).toBe('Signed in')
      await server.page.evaluate(id => {
        const api = window.__cateE2E!
        const node = api.nodes().find(n => n.panelId === id)!
        api.resizeNode(node.id, { width: 480, height: 400 })
        api.setViewport({ x: 100 - node.origin.x, y: 100 - node.origin.y })
      }, whoPanel)
      await expect.poll(() => nativePage(server, whoPanel)).toMatchObject({ visible: true, title: 'Signed in' })
    })

    await test.step('the agent opens its own page on the site: signed out (its own jar)', async () => {
      const made = await runInCateTerminal(server.page, terminal, cate('browser', 'new-panel', `${origin}/whoami`, '--json'), 60_000)
      expect(made.code, made.output).toBe(0)
      const agentPanel = /"panelId":\s*"([^"]+)"/.exec(made.output)?.[1] ?? ''
      expect(agentPanel, made.output).not.toBe('')
      const before = await runInCateTerminal(server.page, terminal, cate('browser', 'get', 'text', '#who', '--panel', agentPanel), 60_000)
      expect(before.code, before.output).toBe(0)
      expect(before.output).toContain('Signed out')

      // The joining copy takes control back, shows the agent's page and signs in there: it sends
      // the agent's page to /login as its address field does (`servedBrowserCall` loadURL, the
      // call the field ends in).
      await joining.page.locator('[data-control-strip]').getByRole('button', { name: /Take control/ }).click()
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), agentPanel), { message: 'the agent’s page is on the joining copy’s canvas', timeout: 20_000 }).toBe(true)
      await joining.page.evaluate(id => {
        const node = window.__cateE2E!.nodes().find(candidate => candidate.panelId === id)!
        window.__cateE2E!.setViewport({ x: 100 - node.origin.x, y: 100 - node.origin.y })
      }, agentPanel)
      await expect.poll(async () => {
        const colour = await panelPictureColour(joining.page, agentPanel)
        return colour !== null && colour.r > 150 && colour.g < 100
      }, { message: 'the joining copy shows the agent’s page (signed out, red)', timeout: 20_000 }).toBe(true)
      const answer = await joining.page.evaluate(([workspaceId, panelId, target]) => window.electronAPI.servedBrowserCall(workspaceId, panelId, 'command', [{ op: 'loadURL', url: target }]),
        [joinedWorkspaceId, agentPanel, `${origin}/login`] as const)
      expect(answer.ok, JSON.stringify(answer)).toBe(true)
      await expect.poll(() => onServer(server.app, agentPanel, 'document.title'), { message: 'signed in on the agent’s page', timeout: 20_000 }).toBe('Signed in')

      // The agent goes back to the site on its page: the server is signed in there for it too.
      const reopened = await runInCateTerminal(server.page, terminal, cate('browser', 'navigate', `${origin}/whoami`, '--panel', agentPanel), 60_000)
      expect(reopened.code, reopened.output).toBe(0)
      const after = await runInCateTerminal(server.page, terminal, cate('browser', 'get', 'text', '#who', '--panel', agentPanel), 60_000)
      expect(after.code, after.output).toBe(0)
      expect(after.output).toContain('Signed in')
    })
  } finally {
    http.close()
  }
})

test('T-E-23.2.23 with nobody joined and no window, the agent opens a page and reads it; a screen joining later finds that page there, the same one, and draws the agent’s cursor over it', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  const agentUrl = `${new URL(url).origin}/agent`
  try {
    let panelId = ''

    await test.step('an agent’s terminal in the server copy runs its script, which waits for its go-ahead', async () => {
      await openWorkspaceFolder(server, workspace)
      // Pointing at the page (the cursor step) is a Control verb: a person turns it on in the server copy.
      await server.page.evaluate(() => window.electronAPI.settingsSet('cliBrowserControlEnabled', true))
      writeFileSync(path.join(workspace, 'agent.sh'), [
        'touch waiting',
        'while [ ! -f go ]; do sleep 0.2; done',
        `${cate('browser', 'new-panel', agentUrl, '--json')} > made-page.txt 2>&1; echo "exit=$?" >> made-page.txt`,
        'ID=$(grep -o \'"panelId": *"[^"]*"\' made-page.txt | head -1 | sed \'s/.*"\\([^"]*\\)"$/\\1/\')',
        `${cate('browser', 'get', 'text', 'h1', '--panel')} "$ID" > read-page.txt 2>&1; echo "exit=$?" >> read-page.txt`,
        'touch done',
        'while [ ! -f go-hover ]; do sleep 0.2; done',
        `${cate('browser', 'hover', 'h1', '--panel')} "$ID" > hovered.txt 2>&1; echo "exit=$?" >> hovered.txt`,
        'touch hovered',
      ].join('\n') + '\n')
      const nodeId = await readyActorTerminal(server.page, { x: 220, y: 220 })
      await server.page.evaluate(([id, folder]) => window.__cateE2E!.writeTerminal(id, `cd '${folder}' && sh agent.sh\r`), [nodeId, workspace] as const)
      await expect.poll(() => existsSync(path.join(workspace, 'waiting')), { message: 'the script is waiting' }).toBe(true)
    })

    await test.step('Quit and Keep Server Running closes the server copy’s windows; nobody is joined', async () => {
      await chooseQuitAndKeepRunning(server)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      // Its windows close; the hidden page host isn't one of them (it holds no page yet anyway).
      await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
    })

    await test.step('with nobody there the agent opens its page and reads it', async () => {
      writeFileSync(path.join(workspace, 'go'), '')
      await expect.poll(() => existsSync(path.join(workspace, 'done')), { message: 'the script ran its commands', timeout: 60_000 }).toBe(true)
      const made = readFileSync(path.join(workspace, 'made-page.txt'), 'utf8')
      expect(made, made).toContain('exit=0')
      panelId = /"panelId":\s*"([^"]+)"/.exec(made)?.[1] ?? ''
      expect(panelId, made).not.toBe('')
      const read = readFileSync(path.join(workspace, 'read-page.txt'), 'utf8')
      expect(read, read).toContain('exit=0')
      expect(read).toContain('Agent page 42')
      // The page runs in the server copy: one page at its address.
      expect(await onServer(server.app, panelId, 'location.href')).toBe(agentUrl)
      expect(await pagesAt(server.app, agentUrl)).toBe(1)
    })

    await test.step('the joining copy joins: the agent’s page is there as its picture, the same page (still one)', async () => {
      await connectLoopback(joining.page, workspace)
      await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'the agent’s panel is on the canvas', timeout: 20_000 })
        .toContain(panelId)
      await joining.page.evaluate(id => {
        const node = window.__cateE2E!.nodes().find(candidate => candidate.panelId === id)!
        window.__cateE2E!.setViewport({ x: 100 - node.origin.x, y: 100 - node.origin.y })
      }, panelId)
      await expect.poll(async () => {
        const colour = await pictureColour(joining.page)
        return colour !== null && colour.r > 150 && colour.b < 100
      }, { message: 'the picture shows the agent’s page (its orange)', timeout: 20_000 }).toBe(true)
      expect(await pagesAt(server.app, agentUrl)).toBe(1)
    })

    await test.step('the agent points at the page’s heading: the joining copy draws its cursor over the picture (Build Spec C-17)', async () => {
      const cursor = joining.page.locator('[data-picture-overlay] [data-agent-cursor]')
      await expect(cursor).toHaveCount(0)
      writeFileSync(path.join(workspace, 'go-hover'), '')
      await expect.poll(() => existsSync(path.join(workspace, 'hovered')), { message: 'the agent hovered', timeout: 60_000 }).toBe(true)
      const hovered = readFileSync(path.join(workspace, 'hovered.txt'), 'utf8')
      expect(hovered, hovered).toContain('exit=0')
      await expect(cursor).toHaveCount(1)
      // At the heading: inside the picture's top part, where the page draws its h1.
      const picture = (await joining.page.locator('[data-picture-overlay]').boundingBox())!
      const at = (await cursor.boundingBox())!
      expect(at.x).toBeGreaterThanOrEqual(picture.x)
      expect(at.y - picture.y).toBeLessThan(picture.height / 2)
    })

    // The agent's terminal still runs, so the fixture's quit would stop at the confirm: answer it with Quit.
    await server.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    })
  } finally {
    http.close()
  }
})

/** The joining copy's picture of one panel follows the server's page: its colour changes there, and the picture shows it. */
async function pictureFollows(joining: { page: Page }, server: { app: ElectronApplication }, panelId: string, colour: string, test: (c: { r: number; g: number; b: number }) => boolean) {
  await onServer(server.app, panelId, `document.body.style.background='${colour}'`)
  await expect.poll(async () => {
    const drawn = await panelPictureColour(joining.page, panelId)
    return drawn !== null && test(drawn)
  }, { message: `the picture of ${panelId} shows ${colour}`, timeout: 15_000 }).toBe(true)
}
const isRed = (c: { r: number; g: number; b: number }) => c.r > 150 && c.g < 80 && c.b < 80
const isGreen = (c: { r: number; g: number; b: number }) => c.g > 150 && c.r < 80 && c.b < 80

test('T-E-23.3.13 after the join drops and comes back, both browser panels on the joining copy show the live page again with no click, and the server\'s page keeps its address and typed text', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    const panels: string[] = []
    let runtimeId = ''
    let workspaceId = ''

    await test.step('two browser panels on the joining copy, text typed into one; both pictures live', async () => {
      await openWorkspaceFolder(server, workspace)
      ;({ workspaceId, runtimeId } = await connectLoopback(joining.page, workspace))
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      panels.push(await joining.page.evaluate(target => window.__cateE2E!.createBrowser({ x: 120, y: 120 }, target), url))
      panels.push(await joining.page.evaluate(target => window.__cateE2E!.createBrowser({ x: 760, y: 120 }, target), `${url}?second`))
      for (const panelId of panels) await pictureFollows(joining, server, panelId, '#1d6fd8', c => c.b > 150 && c.r < 100)
      // Live pictures can arrive before the shared layout reaches the server window.
      await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)),
        { message: 'the server window shows both browser panels before the join drops' }).toEqual(expect.arrayContaining(panels))
      await onServer(server.app, panels[0], "document.getElementById('field').value='kept text'")
    })

    await test.step('the join drops and comes back by itself', async () => {
      const before = await joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), workspaceId)
      expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
      // A status after the drop's, then connected again.
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), workspaceId), { timeout: 15_000 }).toBeGreaterThan(before + 1)
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
    })

    await test.step('with no click, both pictures follow the server\'s pages again', async () => {
      await pictureFollows(joining, server, panels[0], '#d81d1d', isRed)
      await pictureFollows(joining, server, panels[1], '#1dd83a', isGreen)
      await expect(joining.page.locator('[data-picture-stalled]')).toHaveCount(0)
    })

    await test.step('the server\'s pages were not reloaded or navigated: same address, the typed text still there', async () => {
      expect(await onServer(server.app, panels[0], 'location.href')).toBe(url)
      expect(await onServer(server.app, panels[1], 'location.href')).toBe(`${url}?second`)
      expect(await onServer(server.app, panels[0], "document.getElementById('field').value")).toBe('kept text')
      expect(await pagesAt(server.app, url)).toBe(1)
    })
  } finally {
    http.close()
  }
})

test('T-E-23.3.14 a browser panel left stalled by a rejoin is recovered by Try Again', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    let panelId = ''
    let runtimeId = ''
    let workspaceId = ''

    await test.step('a browser panel on the joining copy, its picture live', async () => {
      await openWorkspaceFolder(server, workspace)
      ;({ workspaceId, runtimeId } = await connectLoopback(joining.page, workspace))
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      panelId = await openBrowserOnJoining(joining, url)
      await pictureFollows(joining, server, panelId, '#1d6fd8', c => c.b > 150 && c.r < 100)
    })

    await test.step('a rejoin with its reopen held back: the server no longer knows this screen\'s panel, and input there stalls it', async () => {
      await joining.page.evaluate(() => window.__cateE2E!.holdBrowserReopen(true))
      expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).not.toBe('connected')
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
      const box = await joining.page.locator('[data-browser-picture-box]').boundingBox()
      await joining.page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
      await expect(joining.page.locator('[data-picture-stalled]')).toBeVisible({ timeout: 15_000 })
    })

    await test.step('Try Again: the panel opens again and its picture follows the page', async () => {
      await joining.page.locator('[data-picture-stalled]').getByRole('button', { name: 'Try Again' }).click()
      await pictureFollows(joining, server, panelId, '#d81d1d', isRed)
      await expect(joining.page.locator('[data-picture-stalled]')).toHaveCount(0)
      expect(await onServer(server.app, panelId, 'location.href')).toBe(url)
    })
  } finally {
    await joining.page.evaluate(() => window.__cateE2E!.holdBrowserReopen(false)).catch(() => {})
    http.close()
  }
})


// Inspect only the workspace window. A live guest in the hidden host cannot satisfy this check.
async function nativePage(server: { app: ElectronApplication; page: Page }, panelId: string) {
  const owner = await server.app.browserWindow(server.page)
  return owner.evaluate((win, id) => {
    const pages = (globalThis as { __cateE2E?: { servedPages?: Map<string, Electron.WebContents> } }).__cateE2E?.servedPages
    const guest = pages?.get(id)
    if (!guest || guest.isDestroyed()) return null
    const view = win.contentView.children.find((child: Electron.View) => (child as Electron.WebContentsView).webContents === guest)
    return { id: guest.id, visible: view?.getVisible() === true, zoom: guest.getZoomFactor(), title: guest.getTitle() }
  }, panelId).finally(() => owner.dispose())
}

test('T-E-23.2.56 taking control restores the same interactive native page and Reload visibly refreshes it', async ({ serverPair }) => {
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    const panel = await test.step('open a shared page and leave the server watching', async () => {
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      const id = await openBrowserOnJoining(joining, url)
      await joining.page.evaluate(panelId => {
        const api = window.__cateE2E!
        api.resizeNode(api.nodeForPanel(panelId)!, { width: 540, height: 420 })
      }, id)
      await expect.poll(async () => (await panelPictureColour(server.page, id))?.b ?? 0).toBeGreaterThan(150)
      await server.page.evaluate(() => window.__cateE2E!.setViewport({ x: -100, y: -50 }))
      return id
    })

    const before = await nativePage(server, panel)

    await test.step('take control without disconnecting the laptop', async () => {
      await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
      await expect(server.page.locator('[data-browser-native-view]')).toBeVisible()
      await expect.poll(() => nativePage(server, panel)).toMatchObject({ id: before!.id, visible: true, title: 'Load 1' })
      await expect(server.page.locator('[data-browser-picture-box]')).toHaveCount(0)
      await expect(server.page.locator('[data-browser-native-view] img')).toHaveCount(0)
      expect(await pagesAt(server.app, url)).toBe(1)
    })

    await test.step('click and type in the native input, then scroll the page', async () => {
      await server.app.evaluate(({ webContents }, id) => {
        const guest = webContents.fromId(id)!
        guest.sendInputEvent({ type: 'mouseDown', x: 30, y: 15, button: 'left', clickCount: 1 })
        guest.sendInputEvent({ type: 'mouseUp', x: 30, y: 15, button: 'left', clickCount: 1 })
      }, before!.id)
      await expect.poll(() => onServer(server.app, panel, 'document.activeElement.id')).toBe('field')
      await server.app.evaluate(({ webContents }, id) => {
        const guest = webContents.fromId(id)!
        guest.sendInputEvent({ type: 'char', keyCode: 'x' })
        guest.sendInputEvent({ type: 'mouseWheel', x: 100, y: 150, deltaY: -320, canScroll: true })
      }, before!.id)
      await expect.poll(() => onServer(server.app, panel, 'field.value')).toBe('x')
      await expect.poll(() => onServer(server.app, panel, 'scrollY')).toBeGreaterThan(0)
    })

    await test.step('give control back and take it again without losing the form', async () => {
      await joining.page.locator('[data-control-strip]').getByRole('button', { name: /Take control/ }).click()
      await expect.poll(() => panelPictureColour(server.page, panel)).not.toBeNull()
      await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
      await expect.poll(() => nativePage(server, panel)).toMatchObject({ id: before!.id, visible: true })
      expect(await onServer(server.app, panel, 'field.value')).toBe('x')
      expect(await onServer(server.app, panel, 'scrollY')).toBeGreaterThan(0)
      await pictureFollows(joining, server, panel, '#1dd83a', isGreen)
      // Double-click the word in the native field after the handoff to select it.
      await server.app.evaluate(({ webContents }, id) => {
        const guest = webContents.fromId(id)!
        guest.sendInputEvent({ type: 'mouseDown', x: 4, y: 45, button: 'left', clickCount: 2 })
        guest.sendInputEvent({ type: 'mouseUp', x: 4, y: 45, button: 'left', clickCount: 2 })
      }, before!.id)
      await expect.poll(() => onServer(server.app, panel, 'field.value.slice(field.selectionStart,field.selectionEnd)')).toBe('x')
      await server.page.getByRole('button', { name: 'Reload', exact: true }).click()
      await expect.poll(() => nativePage(server, panel)).toMatchObject({ title: 'Load 2', visible: true })
      await expect(server.page.getByText('Load 2', { exact: true }).first()).toBeVisible()
    })
  } finally { http.close() }
})

test('T-E-23.2.57 disconnecting the laptop returns both pages to native display at the current canvas zoom', async ({ serverPair }) => {
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { http, url } = await servePage()
  try {
    const panels = await test.step('arrange two local browsers at 30% canvas zoom', async () => {
      await openWorkspaceFolder(server, workspace)
      const ids = await server.page.evaluate(target => {
        const api = window.__cateE2E!
        const first = api.createBrowser({ x: 20, y: 100 }, target)
        const second = api.createBrowser({ x: 420, y: 100 }, target + '?second')
        for (const id of [first, second]) api.resizeNode(api.nodeForPanel(id)!, { width: 380, height: 420 })
        api.moveNode(api.nodeForPanel(first)!, { x: 20, y: 100 })
        api.moveNode(api.nodeForPanel(second)!, { x: 420, y: 100 })
        api.setZoom(0.3, true)
        api.setViewport({ x: 100, y: 100 })
        return [first, second]
      }, url)
      await expect.poll(() => server.app.evaluate(({ webContents }, target) => webContents.getAllWebContents()
        .filter(w => w.getURL().startsWith(target) && Math.abs(w.getZoomFactor() - 0.225) < 0.001).length, url)).toBe(2)
      return ids
    })

    const originals = await server.app.evaluate(({ webContents }, target) => webContents.getAllWebContents()
      .filter(w => w.getURL().startsWith(target)).map(w => w.id).sort(), url)

    await test.step('join from the laptop and zoom the watching canvas back to 100%', async () => {
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      await expect(server.page.locator('[data-browser-picture]')).toHaveCount(2)
      await expect.poll(() => panelPictureColour(server.page, panels[0])).not.toBeNull()
      await server.page.evaluate(() => {
        window.__cateE2E!.setZoom(1, true)
        window.__cateE2E!.setViewport({ x: 0, y: 0 })
      })
      await expect.poll(() => nativePage(server, panels[0])).toMatchObject({ visible: false, zoom: 1 })
    })

    await test.step('quit the laptop and see both original pages return without clicking either panel', async () => {
      await quitCopy(joining)
      await expect(server.page.locator('[data-browser-native-view]')).toHaveCount(2)
      await expect.poll(async () => (await Promise.all(panels.map(id => nativePage(server, id))))
        .filter(view => view?.visible && Math.abs(view.zoom - 0.75) < 0.001).map(view => view!.id).sort()).toEqual(originals)
      await expect(server.page.locator('[data-browser-picture]')).toHaveCount(0)
    })
  } finally { http.close() }
})
