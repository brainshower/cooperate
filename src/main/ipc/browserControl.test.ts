// Browser control handler — a window drives only its own browser pages, and reading a page hands back its markup or why not
// Test Plans: journal-improvements §3.1, phase-2-actors-and-ownership §4.2
// NO-TRACE: the ownership refusals, the method and op refusals and the file grant for a path in a
// reply have no plan case; they guard the same handler.
//
// The agent-browser service (`../browser/agentBrowser`) is faked: it drives a separate
// agent-browser process over the page's debugger, so this file stands in for its replies. Electron
// is faked: the calling window is 7 and each page knows the window that hosts it. Everything else
// is real.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentBrowserResult } from '../browser/agentBrowser'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, request: unknown) => Promise<unknown>
interface Page { id: number, windowId: number | null, destroyed: boolean, executeJavaScript: () => Promise<unknown> }

const CALLER_WINDOW = 7
const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), pages: new Map<number, Page>() }))
const agentBrowser = vi.hoisted(() => ({
  execute: vi.fn<(webContentsId: number, method: string, args: Record<string, unknown>) => Promise<AgentBrowserResult>>(),
}))

vi.mock(import('electron'), () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
  webContents: {
    fromId: (id: number) => {
      const page = electron.pages.get(id)
      return page && {
        id: page.id,
        isDestroyed: () => page.destroyed,
        executeJavaScript: () => page.executeJavaScript(),
        getTitle: () => 'Test article',
        getURL: () => 'https://example.test/article',
        page,
      }
    },
  },
  BrowserWindow: {
    fromWebContents: (contents: { page?: Page }) => {
      if (!contents.page) return { id: CALLER_WINDOW } // the calling window's own contents
      return contents.page.windowId === null ? null : { id: contents.page.windowId }
    },
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../browser/agentBrowser'), () => ({
  agentBrowserService: { execute: agentBrowser.execute, register: async () => {} },
}) as unknown as typeof import('../browser/agentBrowser'))

const { isAgentBrowserAutomationActive, registerBrowserControlHandlers } = await import('./browserControl')
const { BROWSER_CONTROL } = await import('../../shared/ipc-channels')
const { clearBrowserChallengeResponse, recordBrowserChallengeResponse } = await import('../browser/challengeSignals')
const { registerBrowserViewOwner, unregisterBrowserViewOwner } = await import('../browser/browserViewOwnership')
const { validatePath } = await import('./pathValidation')

const PAGE = 42
const control = (request: Record<string, unknown>) => electron.handlers.get(BROWSER_CONTROL)!({ sender: { id: 70 } }, { webContentsId: PAGE, ...request })
const showPage = (executeJavaScript: () => Promise<unknown> = async () => ({ html: '<html><body>Article</body></html>' })) => {
  electron.pages.set(PAGE, { id: PAGE, windowId: CALLER_WINDOW, destroyed: false, executeJavaScript })
}

/** An agent-browser reply that stays pending until the test releases it. */
function pendingReply(): { started: Promise<void>, release: () => void } {
  let release!: () => void
  let started!: () => void
  const startedPromise = new Promise<void>((resolve) => { started = resolve })
  agentBrowser.execute.mockImplementation(() => {
    started()
    return new Promise((resolve) => { release = () => resolve({ result: {} }) })
  })
  return { started: startedPromise, release: () => release() }
}

beforeAll(() => {
  registerBrowserControlHandlers()
})

beforeEach(() => {
  showPage()
  agentBrowser.execute.mockResolvedValue({ result: {} })
})

afterEach(() => {
  electron.pages.clear()
  clearBrowserChallengeResponse(PAGE)
  unregisterBrowserViewOwner(PAGE)
})

describe('reading a page', () => {
  it('hands back the page\'s markup, address and title, with the normalized challenge hint', async () => {
    recordBrowserChallengeResponse({
      id: 1, url: 'https://example.test/article', method: 'GET', resourceType: 'mainFrame', referrer: '', timestamp: 1,
      statusLine: 'HTTP/1.1 403 Forbidden', statusCode: 403, webContentsId: PAGE, responseHeaders: { 'cf-mitigated': ['challenge'] },
    })

    await expect(control({ op: 'extract' })).resolves.toStrictEqual({
      html: '<html><body>Article</body></html>', url: 'https://example.test/article', title: 'Test article', challengeHint: 'cloudflare',
    })
  })

  // Covers: T-U-24.3.13
  // Requirement: REQ-071: When a page script fails while a tool reads the page, the reply shall carry the page's own error text after page-script-failed.
  it.each([
    ['a page that throws while serialising answers with its own error', async () => ({ failed: 'SecurityError: Blocked a frame from accessing a cross-origin frame.' }), 'page-script-failed: SecurityError: Blocked a frame from accessing a cross-origin frame.'],
    ['a script Electron could not run answers with what Electron said', async () => { throw new Error('Script failed to execute, this normally means an error was thrown.') }, 'page-script-failed: Script failed to execute, this normally means an error was thrown.'],
    ['a page with no markup answers guest-dom-unavailable', async () => undefined, 'guest-dom-unavailable'],
  ])('%s', async (_name, executeJavaScript, error) => {
    showPage(executeJavaScript)

    await expect(control({ op: 'extract' })).resolves.toStrictEqual({ error })
  })
})

describe('whose page', () => {
  it('refuses a page another window hosts, and drives nothing', async () => {
    electron.pages.get(PAGE)!.windowId = 9

    await expect(control({ op: 'agentBrowser', method: 'command', args: { command: ['click', '@e1'] } })).resolves.toStrictEqual({ error: 'no-guest' })
    expect(agentBrowser.execute).not.toHaveBeenCalled()
  })

  it('refuses a closed page', async () => {
    electron.pages.get(PAGE)!.destroyed = true

    await expect(control({ op: 'extract' })).resolves.toStrictEqual({ error: 'no-guest' })
  })

  it('accepts a page view the calling window owns', async () => {
    electron.pages.get(PAGE)!.windowId = null
    registerBrowserViewOwner(PAGE, { id: CALLER_WINDOW, isDestroyed: () => false } as Electron.BrowserWindow)

    await expect(control({ op: 'extract' })).resolves.toMatchObject({ html: '<html><body>Article</body></html>' })
  })
})

describe('agent browser commands', () => {
  // Requirement: REQ-026: While an agent browser wait is in flight, the page shall keep reporting the person's own writes to the panel's history.
  it('AUX-2.2.23 keeps reporting the person\'s writes during an agent browser wait', async () => {
    const reply = pendingReply()
    const done = control({ op: 'agentBrowser', method: 'readCommand', args: { command: ['wait', '8000'] } })
    await reply.started

    const activeDuringWait = isAgentBrowserAutomationActive(PAGE)
    reply.release()
    await done

    expect(activeDuringWait).toBe(false)
  })

  // Requirement: REQ-026: While an agent click is in flight, the page shall not report the click's input as the person's write, and shall report the person's writes again once it ends.
  it('AUX-2.2.24 stops reporting the person\'s writes only while an agent click is in flight', async () => {
    const reply = pendingReply()
    const done = control({ op: 'agentBrowser', method: 'command', args: { command: ['click', '@s1e1'] } })
    await reply.started

    const activeDuringClick = isAgentBrowserAutomationActive(PAGE)
    reply.release()
    await done

    expect(activeDuringClick).toBe(true)
    expect(isAgentBrowserAutomationActive(PAGE)).toBe(false)
  })

  it('reports the person\'s writes again after an agent click fails', async () => {
    agentBrowser.execute.mockRejectedValue(new Error('click failed'))

    await expect(control({ op: 'agentBrowser', method: 'command', args: { command: ['click', '@s1e1'] } })).rejects.toThrow('click failed')
    expect(isAgentBrowserAutomationActive(PAGE)).toBe(false)
  })

  it('lets the calling window read a file the reply names', async () => {
    const root = fs.realpathSync(makeTestTemp('browser-control-'))
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
    const shot = path.join(root, 'shot.png')
    fs.writeFileSync(shot, 'png')
    agentBrowser.execute.mockResolvedValue({ result: { path: shot } })

    await control({ op: 'agentBrowser', method: 'screenshot', args: {} })

    expect(validatePath(shot, CALLER_WINDOW)).toBe(shot)
  })

  it.each([
    ['a command with no method', { op: 'agentBrowser' }, { error: 'browser-method-required' }],
    ['an op it does not know', { op: 'evaluate' }, { error: 'unsupported-op' }],
  ])('refuses %s', async (_name, request, expected) => {
    await expect(control(request)).resolves.toStrictEqual(expected)
  })
})
