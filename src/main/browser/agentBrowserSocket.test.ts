// agentBrowserSocketDir — where the browser tool keeps its socket: a short folder in the app temp folder, deleted when the app quits
// NO-TRACE: Public Repository Plan decision 6 sets this folder; the renames project has no Test Plan cases.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const quitHandlers: Array<() => void> = []
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-socket-'))

vi.mock(import('electron'), () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  webContents: { getFocusedWebContents: () => null },
  app: {
    commandLine: { hasSwitch: () => false, appendSwitch: () => {} },
    getPath: () => temp,
    once: (event: string, handler: () => void) => { if (event === 'will-quit') quitHandlers.push(handler) },
  },
}) as never)

const { AGENT_BROWSER_SESSION, agentBrowserSocketDir } = await import('./agentBrowser')
const { appTempFolder } = await import('../../shared/appTempFolder')

afterEach(() => { for (const quit of quitHandlers.splice(0)) quit() })

describe(agentBrowserSocketDir, () => {
  it('is an ab- folder in the app temp folder, made once per run', () => {
    const dir = agentBrowserSocketDir()
    expect(path.dirname(dir)).toBe(appTempFolder(temp))
    expect(path.basename(dir)).toMatch(/^ab-/)
    expect(fs.statSync(dir).isDirectory()).toBe(true)
    expect(agentBrowserSocketDir()).toBe(dir)
  })

  it('is deleted when the app quits, and a later run makes a new one', () => {
    const dir = agentBrowserSocketDir()
    fs.writeFileSync(path.join(dir, 'leftover'), '')
    for (const quit of quitHandlers.splice(0)) quit()
    expect(fs.existsSync(dir)).toBe(false)
    const next = agentBrowserSocketDir()
    expect(next).not.toBe(dir)
    expect(fs.existsSync(next)).toBe(true)
  })

  it('names its session and namespace "app", keeping the socket path under the 104-character limit in the system temp folder', () => {
    expect(AGENT_BROWSER_SESSION).toBe('app')
    const socket = path.join(appTempFolder(), 'ab-XXXXXX', 'namespaces', AGENT_BROWSER_SESSION, 'run', `${AGENT_BROWSER_SESSION}.sock`)
    expect(socket.length).toBeLessThan(104)
  })
})
