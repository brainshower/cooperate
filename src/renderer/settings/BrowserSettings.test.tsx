// Test Plans: phase-5-multi-agent-research §4.3, remote-connection §4.6.3
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { useSettingsStore } from '../stores/settingsStore'
import { BrowserSettings } from './BrowserSettings'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initialSettingsState = useSettingsStore.getState()
const browserClearData = vi.fn(async () => undefined)
const browserClearResearchData = vi.fn(async () => ({
  partition: 'persist:browser-research',
  cookies: 3,
  cleared: ['cookies', 'localstorage', 'indexdb', 'cache'],
}))
const settingsSet = vi.fn(async () => undefined)
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useSettingsStore.setState({
    browserHomepage: 'https://example.com',
    browserSearchEngine: 'google',
    browserProxyUrl: '',
    browserNewTabBehavior: 'startPage',
    terminalLinkOpenTarget: 'ask',
  })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    browserResearchGrants: vi.fn(async () => []),
    browserClearResearchSite: vi.fn(async () => ({ removed: 1 })),
    browserClearData,
    browserClearResearchData,
    settingsSet,
    browserCredentialProfiles: vi.fn(async () => ({
      directImportSupported: false,
      secureStorageAvailable: true,
      profiles: [],
      importedCount: 0,
    })),
    browserCredentialImport: vi.fn(),
    browserCredentialImportFile: vi.fn(),
    browserCredentialClear: vi.fn(),
  }
  await act(async () => {
    root.render(<BrowserSettings />)
    await Promise.resolve()
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSettingsStore.setState(initialSettingsState, true)
})

describe(BrowserSettings, () => {
  it('contains the settings formerly shown in the browser popover', () => {
    expect(host.textContent).toContain('New tab opens')
    expect(host.textContent).toContain('Proxy')
    expect(host.textContent).not.toContain('Show bookmarks sidebar')
    expect(host.textContent).toContain('Clear browsing data')
    expect(host.textContent).not.toContain('Chrome passwords')
    expect(host.textContent).not.toContain('macOS')
  })

  it('commits a trimmed global proxy when editing finishes', () => {
    const proxyInput = host.querySelector(
      'input[placeholder="No proxy"]',
    ) as HTMLInputElement

    act(() => {
      proxyInput.focus()
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(proxyInput, ' http://proxy.example:8080 ')
      proxyInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => proxyInput.blur())

    expect(useSettingsStore.getState().browserProxyUrl).toBe('http://proxy.example:8080')
    expect(settingsSet).toHaveBeenCalledWith('browserProxyUrl', 'http://proxy.example:8080')
  })

  it('requires confirmation before clearing shared browsing data', async () => {
    const clearButton = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Clear…'))

    act(() => clearButton?.click())
    expect(browserClearData).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Confirm clear')

    const confirmButton = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Confirm clear'))
    await act(async () => {
      confirmButton?.click()
      await Promise.resolve()
    })

    expect(browserClearData).toHaveBeenCalledOnce()
    expect(host.textContent).toContain('Browsing data cleared.')
  })

  // REQ-030 — the research jar's own clear action: confirmation first, then a
  // report of what went, and the authenticated jar's action left untouched.
  it('requires confirmation before clearing the research session, then reports what was cleared', async () => {
    const clearResearch = () => [...host.querySelectorAll('button')]
      .find((button) => button.textContent === "Clear the AI's browser…")

    act(() => clearResearch()?.click())
    expect(browserClearResearchData).not.toHaveBeenCalled()

    const confirm = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Confirm clear'))
    await act(async () => {
      confirm?.click()
      await Promise.resolve()
    })

    expect(browserClearResearchData).toHaveBeenCalledOnce()
    // The report is the report, not a fixed string: counts and classes come
    // from what main actually removed.
    expect(host.textContent).toContain("The AI's browser was cleared.")
    // REQ-030's negative half: the authenticated jar's wipe was never called.
    expect(browserClearData).not.toHaveBeenCalled()
  })

})

test('T-U-5.3.11 lists sites, confirms per-site sign-out, refreshes and shows No sites', async () => {
  const list = vi.mocked(window.electronAPI.browserResearchGrants)
  list.mockResolvedValueOnce([{ host: 'example.com', cookieCount: 2, newest: 0 }])
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<BrowserSettings />) })
  expect(host.textContent).toContain('example.com')
  const section = host.querySelector(`section[aria-label="Sites with data in the AI's browser"]`)!
  const clear = [...host.querySelectorAll('button')].find(button => button.textContent === "Clear the AI's browser…")!
  expect(section.compareDocumentPosition(clear) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  expect(section.querySelectorAll('input, textarea, select')).toHaveLength(0)
  expect([...section.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Remove'])
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Remove')!
  act(() => button.click())
  expect(window.electronAPI.browserClearResearchSite).not.toHaveBeenCalled()
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Confirm remove')!.click())
  expect(window.electronAPI.browserClearResearchSite).toHaveBeenCalledWith({ host: 'example.com' })
  expect(host.textContent).toContain('No sites')
  expect(host.textContent).not.toContain('example.com')
})

test('phase17 T-I-042 describes terminal link choices and the remembered choice', () => {
  expect(host.textContent).toContain('Open links from terminals')
  expect(host.textContent).toContain('After you choose once, links open there until you change it here.')
  expect(host.textContent).toContain('Ask the first time')
  expect(host.textContent).toContain('In a CoOperate browser panel')
  expect(host.textContent).toContain('In the system browser')
})

const typeInto = (input: HTMLInputElement, value: string) => {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => input.blur())
}
const buttonByText = (text: string, scope: ParentNode = host) =>
  [...scope.querySelectorAll('button')].find((button) => button.textContent === text)
const rowByLabel = (label: string) =>
  [...host.querySelectorAll<HTMLElement>('[data-srow]')].find((row) =>
    row.textContent?.startsWith(label),
  )!
const confirmStep = async (trigger: string, confirm: string, scope: ParentNode = host) => {
  act(() => buttonByText(trigger, scope)!.click())
  expect(buttonByText('Cancel', scope)).toBeDefined()
  await act(async () => {
    buttonByText(confirm, scope)!.click()
    await Promise.resolve()
  })
}
const renderAgain = async () => {
  await act(async () => {
    root.unmount()
    root = createRoot(host)
    root.render(<BrowserSettings />)
    await Promise.resolve()
  })
}

test('phase17 T-I-043 saves the proxy on blur and rejects an unusable proxy or Homepage', () => {
  expect(host.textContent).toContain('Each browser panel can also set its own proxy.')
  const proxy = host.querySelector<HTMLInputElement>('input[placeholder="No proxy"]')!
  typeInto(proxy, 'socks5://proxy.example:1080')
  expect(settingsSet).toHaveBeenCalledWith('browserProxyUrl', 'socks5://proxy.example:1080')
  expect(useSettingsStore.getState().browserProxyUrl).toBe('socks5://proxy.example:1080')

  settingsSet.mockClear()
  typeInto(proxy, 'not a proxy')
  expect(rowByLabel('Proxy').querySelector('[role="alert"], .text-status-failed')).not.toBeNull()
  expect(rowByLabel('Proxy').textContent).toContain(
    "CoOperate couldn't use this proxy address. Check it and try again.",
  )
  expect(settingsSet).not.toHaveBeenCalled()
  expect(useSettingsStore.getState().browserProxyUrl).toBe('socks5://proxy.example:1080')

  const homepage = host.querySelector<HTMLInputElement>('input[placeholder="about:blank"]')!
  typeInto(homepage, 'example.org')
  expect(rowByLabel('Homepage').textContent).toContain(
    'Enter a full address starting with http:// or https://.',
  )
  expect(settingsSet).not.toHaveBeenCalledWith('browserHomepage', expect.anything())
  expect(useSettingsStore.getState().browserHomepage).toBe('https://example.com')
})

test('phase17 T-I-044 two-step clears and removes, sites show name and Remove, done and failure texts', async () => {
  const list = vi.mocked(window.electronAPI.browserResearchGrants)
  list.mockResolvedValue([{ host: 'example.com', cookieCount: 7, newest: 0 }])
  await renderAgain()

  const sites = host.querySelector(`section[aria-label="Sites with data in the AI's browser"]`)!
  const siteRow = [...sites.querySelectorAll('div')].find((div) =>
    div.textContent?.startsWith('example.com'),
  )!
  expect(siteRow.textContent).toBe('example.comRemove')
  expect(sites.textContent).not.toContain('7')

  // Each action asks once more in place; the first click runs nothing.
  act(() => buttonByText('Clear…')!.click())
  expect(browserClearData).not.toHaveBeenCalled()
  expect(buttonByText('Confirm clear')).toBeDefined()
  act(() => buttonByText('Cancel')!.click())
  act(() => buttonByText("Clear the AI's browser…")!.click())
  expect(browserClearResearchData).not.toHaveBeenCalled()
  expect(host.textContent).not.toContain('Removes everything')
  expect(
    host.querySelector('[data-settings-confirm]')?.getAttribute('aria-label'),
  ).toBe("Removes everything the AI's browser has stored: cookies, sign-ins and cached files.")
  act(() => buttonByText('Cancel')!.click())
  act(() => buttonByText('Remove', sites)!.click())
  expect(window.electronAPI.browserClearResearchSite).not.toHaveBeenCalled()
  expect(buttonByText('Confirm remove', sites)).toBeDefined()
  act(() => buttonByText('Cancel', sites)!.click())

  await confirmStep("Clear the AI's browser…", 'Confirm clear')
  expect(browserClearResearchData).toHaveBeenCalledOnce()
  expect(rowByLabel("Clear the AI's browser").textContent).toContain("The AI's browser was cleared.")

  browserClearData.mockRejectedValueOnce(new Error('disk'))
  await confirmStep('Clear…', 'Confirm clear')
  expect(rowByLabel('Clear browsing data').textContent).toContain(
    "Couldn't clear browsing data. Try again.",
  )

  browserClearResearchData.mockRejectedValueOnce(new Error('disk'))
  await confirmStep("Clear the AI's browser…", 'Confirm clear')
  expect(rowByLabel("Clear the AI's browser").textContent).toContain(
    "Couldn't clear the AI's browser. Try again.",
  )

  vi.mocked(window.electronAPI.browserClearResearchSite).mockRejectedValueOnce(new Error('disk'))
  await confirmStep('Remove', 'Confirm remove', sites)
  expect(sites.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't remove this site's data. Try again.",
  )
  expect(sites.textContent).toContain('example.com')
})

test('names the AI browser when its site list cannot be loaded', async () => {
  vi.mocked(window.electronAPI.browserResearchGrants).mockRejectedValue(new Error('ipc'))
  await renderAgain()
  const sites = host.querySelector(`section[aria-label="Sites with data in the AI's browser"]`)!
  expect(sites.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't load the sites with data in the AI's browser. Try again.",
  )
  expect(host.textContent).not.toContain('Agent jar')
})

describe('BrowserSettings proxy note (phase 23 REQ-017 AC5)', () => {
  it('T-I-23.1.18 the Proxy row says, below its description, that it applies only to local workspaces', () => {
    const proxyInput = host.querySelector('input[placeholder="No proxy"]')!
    const row = proxyInput.closest('[data-srow]')!
    const note = row.querySelector<HTMLElement>('[data-proxy-remote-note]')!
    expect(note.textContent).toBe('Applies only to local workspaces. Remote workspaces browse through their server.')
    // Build Spec C-9: muted 13 px text in the label column, under the description,
    // with no fill or outline of its own. A block, so its own 19.5 px line height
    // sets the pitch (an inline span takes its wrapper's 21 px; DGAP-013).
    expect(note.className.split(' ')).toStrictEqual(expect.arrayContaining(['block', 'text-[13px]', 'leading-[19.5px]', 'text-muted']))
    expect(note.className).not.toMatch(/\bbg-|\bborder|\boutline/)
    expect(note.parentElement!.className).toBe('mt-2')
    const column = note.parentElement!.parentElement!
    expect(column.contains(proxyInput)).toBe(false)
    expect(column.textContent!.indexOf('Each browser panel can also set its own proxy')).toBeLessThan(column.textContent!.indexOf('Applies only to local workspaces'))
  })
})
