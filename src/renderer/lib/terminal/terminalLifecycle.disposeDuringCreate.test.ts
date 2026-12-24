// Terminal lifecycle — a terminal panel closed while its shell is still starting
// NO-TRACE: a regression guard for a leaked shell (no plan case); moved here from
// src/main/ipc/terminal.test.ts, which tests main's terminal handlers, not this renderer module.
//
// Real: the terminal lifecycle and its registry. Faked: xterm and its add-ons (jsdom can't
// render them), the preload bridge (`window.electronAPI`, the IPC edge) and the renderer modules
// the lifecycle reads settings, theme, links, stores and the saved session from, which need a
// running window.
import { describe, it, expect, vi } from 'vitest'

const makeFakeTerminal = () => ({
  parser: {
    registerOscHandler: () => ({ dispose: () => {} }),
  },
  loadAddon: () => {},
  registerLinkProvider: () => ({ dispose: () => {} }),
  write: () => {},
  dispose: () => {},
})
vi.mock(import('@xterm/xterm'), () => ({ Terminal: vi.fn<() => ReturnType<typeof makeFakeTerminal>>(() => makeFakeTerminal()) }) as unknown as typeof import('@xterm/xterm'))
vi.mock(import('@xterm/addon-fit'), () => ({ FitAddon: vi.fn<() => { dispose: () => void }>(() => ({ dispose: () => {} })) }) as unknown as typeof import('@xterm/addon-fit'))
vi.mock(import('@xterm/addon-search'), () => ({ SearchAddon: vi.fn<() => object>(() => ({})) }) as unknown as typeof import('@xterm/addon-search'))
vi.mock(import('@xterm/addon-serialize'), () => ({ SerializeAddon: vi.fn<() => { dispose: () => void }>(() => ({ dispose: () => {} })) }) as unknown as typeof import('@xterm/addon-serialize'))
vi.mock(import('@xterm/addon-web-links'), () => ({ WebLinksAddon: vi.fn<() => object>(() => ({})) }) as unknown as typeof import('@xterm/addon-web-links'))
vi.mock(import('@xterm/addon-webgl'), () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }) as unknown as typeof import('@xterm/addon-webgl'))
vi.mock(import('../logger'), () => ({ default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } }) as unknown as typeof import('../logger'))
vi.mock(import('./terminalSettings'), () => ({
  getTerminalFontFamily: () => 'mono',
  getTerminalBaseFontSize: () => 12,
  getScrollback: () => 1000,
  getScrollSensitivity: () => 1,
  getContrastRatio: () => 1,
  getOptionIsMeta: () => false,
  effectiveCursorBlink: () => false,
}) as unknown as typeof import('./terminalSettings'))
vi.mock(import('./terminalInput'), () => ({
  createTerminalLinkHandler: () => () => {},
  makeTerminalKeyEventHandler: () => () => true,
}) as unknown as typeof import('./terminalInput'))
vi.mock(import('./terminalFileLinkProvider'), () => ({
  createFileLinkProvider: () => ({}),
  resolveLinkRoot: () => undefined,
}) as unknown as typeof import('./terminalFileLinkProvider'))
vi.mock(import('../themeManager'), () => ({ getActiveTheme: () => ({ terminal: {} }) }) as unknown as typeof import('../themeManager'))
vi.mock(import('../../stores/statusStore'), () => ({
  useStatusStore: { getState: () => ({ unregisterTerminal: () => {}, workspaces: {} }) },
  setTerminalWorkspaceResolver: () => {},
}) as unknown as typeof import('../../stores/statusStore'))
vi.mock(import('../../stores/appStore'), () => ({
  awaitWorkspaceSync: () => Promise.resolve(),
  useAppStore: { getState: () => ({ updatePanelTitleFromAgent: () => {} }) },
}) as unknown as typeof import('../../stores/appStore'))
vi.mock(import('../workspace/session'), () => ({ replayTerminalLog: () => Promise.resolve() }) as unknown as typeof import('../workspace/session'))

describe('a terminal panel closed while its shell is starting', () => {
  // Regression: dispose() couldn't kill a shell whose create was still in flight (no pty id
  // yet), and the post-create bail-out only tore down the xterm, so the shell lingered.
  it('kills the freshly started shell once its create returns', async () => {
    let resolveCreate!: (ptyId: string) => void
    const createPromise = new Promise<string>((resolve) => { resolveCreate = resolve })
    const killed: string[] = []
    vi.stubGlobal('window', {
      electronAPI: {
        settingsGet: () => Promise.resolve('/bin/zsh'),
        terminalCreate: () => createPromise,
        terminalKill: (ptyId: string) => { killed.push(ptyId); return Promise.resolve() },
      },
    })
    const lifecycle = await import('./terminalLifecycle')
    const panelId = 'panel-disposed-mid-create'
    const pending = lifecycle.getOrCreate(panelId, { workspaceId: 'ws-1' })
    // Let the synchronous part run and the settings and create awaits queue.
    await Promise.resolve()
    await Promise.resolve()
    lifecycle.dispose(panelId)
    expect(killed, 'nothing to kill before the shell has an id').toStrictEqual([])

    resolveCreate('pty-freshly-created')
    await pending

    expect(killed).toStrictEqual(['pty-freshly-created'])
  })
})
