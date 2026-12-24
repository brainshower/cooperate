// @vitest-environment jsdom
// Extensions REQ-020 (Build Spec C-3, B.1.3): an extension panel gets the
// artifact frame's variables for every theme, and hears a theme switch.
import { describe, expect, it, vi } from 'vitest'
import { artifactFrameTheme, FRAME_THEME_VARIABLES } from '../../shared/artifactTheme'
import { extensionPanelTheme } from '../../shared/extensionPanelTheme'
import { CATE_HOST_EVENT } from '../../shared/ipc-channels'
import type { Theme } from '../../shared/theme'
import { BUILT_IN_BY_ID, BUILT_IN_THEMES } from '../../shared/themes'
import { guestScrollbarCss, refreshScrollbarCss, sendPanelTheme } from './extensionTheme'

const custom: Theme = { ...BUILT_IN_BY_ID['cooperate-dark'], id: 'my-custom', name: 'Mine', builtIn: false, app: { 'surface-0': '#202020', link: '#ffcc00' } }
const page = () => ({ send: vi.fn(), insertCSS: vi.fn(async (_css: string) => 'key-2'), removeInsertedCSS: vi.fn(async (_key: string) => undefined) })

describe('the theme an extension panel gets', () => {
  it('T-U-061 carries the artifact frame’s variables for every built-in theme and a custom one', () => {
    for (const theme of [...BUILT_IN_THEMES, custom]) {
      const payload = extensionPanelTheme(theme)
      expect(payload.vars, theme.id).toStrictEqual(artifactFrameTheme(theme).vars)
      for (const name of FRAME_THEME_VARIABLES) expect(payload.vars[name], `${theme.id} ${name}`).toMatch(/\S/)
      expect(payload.id).toBe(theme.id)
      expect(payload.type).toBe(theme.type)
    }
  })

  it('T-U-061 inside the panel --primary is the theme’s link colour and --background its surface-0', () => {
    expect(extensionPanelTheme(custom).vars).toMatchObject({ '--primary': '#ffcc00', '--background': '#202020' })
    expect(extensionPanelTheme(BUILT_IN_BY_ID['cooperate-light']).vars).toMatchObject({ '--primary': '#0f766e', '--background': '#ffffff' })
  })

  it('T-U-061 a switch is sent to the panel’s page as a `theme.change` event for that panel', () => {
    const webview = page()
    expect(sendPanelTheme(webview, 'panel-1', custom)).toBe(true)
    expect(webview.send).toHaveBeenCalledWith(CATE_HOST_EVENT, { panelId: 'panel-1', topic: 'theme.change', payload: extensionPanelTheme(custom) })
  })

  it('T-U-061 a page that is gone is not an error', () => {
    const webview = page()
    webview.send.mockImplementation(() => { throw new Error('guest gone') })
    expect(sendPanelTheme(webview, 'panel-1', custom)).toBe(false)
  })
})

describe('the scrollbars inside the panel', () => {
  it('take the current theme’s thumb colours, replacing the rules injected before', async () => {
    document.documentElement.style.setProperty('--scrollbar-thumb', 'rgba(1,2,3,0.5)')
    document.documentElement.style.setProperty('--scrollbar-thumb-hover', 'rgba(4,5,6,0.7)')
    const webview = page()
    await expect(refreshScrollbarCss(webview, 'key-1')).resolves.toBe('key-2')
    expect(webview.removeInsertedCSS).toHaveBeenCalledWith('key-1')
    expect(webview.insertCSS).toHaveBeenCalledWith(guestScrollbarCss())
    expect(guestScrollbarCss()).toContain('::-webkit-scrollbar-thumb{background:rgba(1,2,3,0.5);border-radius:3px}')
    document.documentElement.style.removeProperty('--scrollbar-thumb')
    document.documentElement.style.removeProperty('--scrollbar-thumb-hover')
  })

  it('the first rules of a page have nothing to replace, and a page that is gone resolves no key', async () => {
    const webview = page()
    await refreshScrollbarCss(webview, null)
    expect(webview.removeInsertedCSS).not.toHaveBeenCalled()
    webview.insertCSS.mockRejectedValue(new Error('guest gone'))
    await expect(refreshScrollbarCss(webview, null)).resolves.toBeNull()
  })
})
