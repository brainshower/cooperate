// =============================================================================
// terminalDriver — renderer executor for the `cate.terminal.*` reverse API.
//
// Drives handleTerminalMethod against a mocked app store + terminal registry +
// terminalWrite IPC, covering: target resolution (explicit
// panelId for everything, focused-terminal default for read ONLY), reading the
// alt vs normal xterm buffer, type writing verbatim text (no newline), press
// key sequences incl. computed ctrl-<letter> chords and the stable error vocabulary.
// =============================================================================
// Test Plan: phase-2-actors-and-ownership §4.2, phase-2-actors-and-ownership §4.5

import { beforeEach, describe, expect, it, vi, test } from 'vitest'

const WS = 'ws-1'

interface FakeEntry {
  terminal: { buffer: { active: { type: string; length: number; getLine: (i: number) => { translateToString: (trim: boolean) => string } | undefined } } }
  ptyId: string
  alive: boolean
}

function makeEntry(lines: string[], opts: { alt?: boolean; ptyId?: string; alive?: boolean } = {}): FakeEntry {
  return {
    terminal: {
      buffer: {
        active: {
          type: opts.alt ? 'alternate' : 'normal',
          length: lines.length,
          getLine: (i: number) => ({ translateToString: (_trim: boolean) => lines[i] }),
        },
      },
    },
    ptyId: opts.ptyId ?? 'pty-1',
    alive: opts.alive ?? true,
  }
}

const h = vi.hoisted(() => ({
  workspaces: [] as Array<{ id: string; panels: Record<string, { id: string; type: string; title: string }> }>,
  activePanelId: null as string | null,
  entries: new Map<string, unknown>(),
  terminalWrite: vi.fn(async (_ptyId: string, _data: string) => {}),
  createTerminal: vi.fn(() => 'spawned-terminal'),
  initializePanelCreatorActorId: vi.fn(),
  updatePanelName: vi.fn(),
}))

vi.mock('../../stores/appStore', () => ({
  useAppStore: { getState: () => ({
    workspaces: h.workspaces,
    createTerminal: h.createTerminal,
    initializePanelCreatorActorId: h.initializePanelCreatorActorId,
    updatePanelName: h.updatePanelName,
  }) },
}))

vi.mock(import('../activePanel'), async (importOriginal) => ({
  ...await importOriginal<typeof import('../activePanel')>(),
  getActivePanelId: () => h.activePanelId,
}))

vi.mock('./registryState', () => ({
  getEntry: (panelId: string) => h.entries.get(panelId),
}))

import { handleTerminalMethod, sequenceForKey, submitTerminalText } from './terminalDriver'
import { useStatusStore } from '../../stores/statusStore'

const M = (name: string) => `cate.terminal.${name}`

beforeEach(() => {
  vi.clearAllMocks()
  useStatusStore.setState({ workspaces: {} })
  h.activePanelId = null
  h.entries = new Map()
  h.workspaces = [
    {
      id: WS,
      panels: {
        t1: { id: 't1', type: 'terminal', title: 'Term 1' },
        t2: { id: 't2', type: 'terminal', title: 'Term 2' },
        ed: { id: 'ed', type: 'editor', title: 'a.ts' },
      },
    },
  ]
  ;(globalThis as unknown as { window: { electronAPI: unknown } }).window = {
    electronAPI: { terminalWrite: h.terminalWrite },
  }
})

test('exposes the live foreground app separately from the editable panel name', async () => {
  h.entries.set('t1', makeEntry(['> prompt']))
  useStatusStore.getState().setAgentName(WS, 'pty-1', 'Codex')
  useStatusStore.getState().setAgentPresent(WS, 'pty-1', true)
  await expect(handleTerminalMethod(WS, M('read'), { panelId: 't1' })).resolves.toMatchObject({ ok: true, result: { panelId: 't1', foregroundApp: 'Codex' } })
})

describe('target resolution', () => {
  it('T-U-2.5.10 / T-U-2.5.11 terminal spawn creates a named panel with creator metadata', async () => {
    await expect(handleTerminalMethod(WS, M('spawn'), {
      creatorActorId: 'agent:caller', name: 'shell', agentName: 'Researcher',
    })).resolves.toEqual({ ok: true, result: { panelId: 'spawned-terminal' } })
    expect(h.createTerminal).toHaveBeenCalledWith(
      // REQ-027 / D-117, D-118: placed agent shell; retain name and creator assertions.
      WS, undefined, undefined, { target: 'auto', focus: false }, undefined, undefined, 'Researcher', true,
    )
    expect(h.initializePanelCreatorActorId).toHaveBeenCalledWith(WS, 'spawned-terminal', 'agent:caller')
    expect(h.updatePanelName).toHaveBeenCalledWith(WS, 'spawned-terminal', 'shell')
  })

  it('T-U-2.2.11 missing terminal target never falls back to an arbitrary or focused terminal', async () => {
    h.activePanelId = 't1'
    h.entries.set('t1', makeEntry(['hello']))
    await expect(handleTerminalMethod(WS, M('read'), {})).resolves
      .toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
  })
  it('read routes to an explicit args.panelId', async () => {
    h.entries.set('t2', makeEntry(['from t2']))
    const out = await handleTerminalMethod(WS, M('read'), { panelId: 't2' })
    expect(out).toEqual({ ok: true, result: { panelId: 't2', foregroundApp: null, alt: false, text: 'from t2' } })
  })

  it('read does not default to the focused panel when it is a terminal', async () => {
    h.activePanelId = 't1'
    h.entries.set('t1', makeEntry(['hello']))
    const out = await handleTerminalMethod(WS, M('read'), {})
    expect(out).toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
  })

  it('read with a focused NON-terminal errors no-terminal-focused (no first-terminal fallback)', async () => {
    h.activePanelId = 'ed'
    h.entries.set('t1', makeEntry(['hello']))
    await expect(handleTerminalMethod(WS, M('read'), {})).resolves.toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
  })

  it('read with nothing focused errors no-terminal-focused', async () => {
    await expect(handleTerminalMethod(WS, M('read'), {})).resolves.toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
  })

  it('rejects an explicit panelId that is not a terminal in this window', async () => {
    await expect(handleTerminalMethod(WS, M('read'), { panelId: 'ed' })).resolves.toEqual({ ok: false, error: 'terminal-not-found' })
    await expect(handleTerminalMethod(WS, M('read'), { panelId: 'ghost' })).resolves.toEqual({ ok: false, error: 'terminal-not-found' })
  })

  it('type/press never resolve implicitly, even with a focused terminal', async () => {
    h.activePanelId = 't1'
    h.entries.set('t1', makeEntry(['hello']))
    await expect(handleTerminalMethod(WS, M('type'), { text: 'ls' })).resolves.toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
    await expect(handleTerminalMethod(WS, M('press'), { key: 'enter' })).resolves.toEqual({ ok: false, error: 'panel-required; current claims: (none)' })
    expect(h.terminalWrite).not.toHaveBeenCalled()
  })

  it('reports terminal-not-ready when the panel exists but has no registry entry', async () => {
    await expect(handleTerminalMethod(WS, M('read'), { panelId: 't1' })).resolves.toEqual({ ok: false, error: 'terminal-not-ready' })
  })

  it('reports unsupported for an unknown method', async () => {
    await expect(handleTerminalMethod(WS, M('frobnicate'), {})).resolves.toEqual({ ok: false, error: 'unsupported' })
  })
})

describe('read', () => {
  it('reads the normal buffer including scrollback and trims trailing blank lines', async () => {
    h.entries.set('t1', makeEntry(['old scrollback', '$ ls', 'a.ts', '', '']))
    const out = await handleTerminalMethod(WS, M('read'), { panelId: 't1' })
    expect(out).toEqual({ ok: true, result: { panelId: 't1', foregroundApp: null, alt: false, text: 'old scrollback\n$ ls\na.ts' } })
  })

  it('reports the alternate buffer (TUI screen) with alt: true', async () => {
    h.entries.set('t1', makeEntry(['┌ TUI ┐', '└─────┘'], { alt: true }))
    const out = await handleTerminalMethod(WS, M('read'), { panelId: 't1' })
    expect(out).toEqual({ ok: true, result: { panelId: 't1', foregroundApp: null, alt: true, text: '┌ TUI ┐\n└─────┘' } })
  })

  it('still reads a dead (exited) terminal buffer', async () => {
    // Registry membership != liveness: the buffer of an exited terminal is
    // exactly what a caller wants to read post-mortem.
    h.entries.set('t1', makeEntry(['[Process exited]'], { alive: false }))
    const out = await handleTerminalMethod(WS, M('read'), { panelId: 't1' })
    expect(out).toEqual({ ok: true, result: { panelId: 't1', foregroundApp: null, alt: false, text: '[Process exited]' } })
  })
})

describe('type', () => {
  it('writes the text verbatim to the PTY with NO trailing newline', async () => {
    h.entries.set('t1', makeEntry([]))
    const out = await handleTerminalMethod(WS, M('type'), { panelId: 't1', text: 'ls -la' })
    expect(out).toEqual({ ok: true })
    expect(h.terminalWrite).toHaveBeenCalledWith('pty-1', 'ls -la')
  })

  it('requires text', async () => {
    h.entries.set('t1', makeEntry([]))
    await expect(handleTerminalMethod(WS, M('type'), { panelId: 't1' })).resolves.toEqual({ ok: false, error: 'text-required' })
    await expect(handleTerminalMethod(WS, M('type'), { panelId: 't1', text: '' })).resolves.toEqual({ ok: false, error: 'text-required' })
  })

  it('rejects input into a dead terminal as terminal-not-ready', async () => {
    h.entries.set('t1', makeEntry([], { alive: false }))
    await expect(handleTerminalMethod(WS, M('type'), { panelId: 't1', text: 'ls' })).resolves.toEqual({ ok: false, error: 'terminal-not-ready' })
    expect(h.terminalWrite).not.toHaveBeenCalled()
  })

  it('maps a throwing terminalWrite to terminal-not-ready', async () => {
    h.entries.set('t1', makeEntry([]))
    h.terminalWrite.mockRejectedValueOnce(new Error('pty gone'))
    await expect(handleTerminalMethod(WS, M('type'), { panelId: 't1', text: 'ls' })).resolves.toEqual({ ok: false, error: 'terminal-not-ready' })
  })
})

describe('press', () => {
  it.each([
    ['enter', '\r'],
    ['Return', '\r'],
    ['tab', '\t'],
    ['ESC', '\x1b'],
    ['escape', '\x1b'],
    ['backspace', '\x7f'],
    ['space', ' '],
    ['up', '\x1b[A'],
    ['down', '\x1b[B'],
    ['right', '\x1b[C'],
    ['left', '\x1b[D'],
    ['pageup', '\x1b[5~'],
    ['pagedown', '\x1b[6~'],
    ['home', '\x1b[H'],
    ['end', '\x1b[F'],
  ])('sends the sequence for %s', async (key, seq) => {
    h.entries.set('t1', makeEntry([]))
    const out = await handleTerminalMethod(WS, M('press'), { panelId: 't1', key })
    expect(out).toEqual({ ok: true })
    expect(h.terminalWrite).toHaveBeenCalledWith('pty-1', seq)
  })

  it('computes ctrl-<letter> chords instead of enumerating them', async () => {
    h.entries.set('t1', makeEntry([]))
    await handleTerminalMethod(WS, M('press'), { panelId: 't1', key: 'ctrl-c' })
    expect(h.terminalWrite).toHaveBeenCalledWith('pty-1', '\x03')
    await handleTerminalMethod(WS, M('press'), { panelId: 't1', key: 'Ctrl+D' })
    expect(h.terminalWrite).toHaveBeenCalledWith('pty-1', '\x04')
    expect(sequenceForKey('ctrl-a')).toBe('\x01')
    expect(sequenceForKey('ctrl-z')).toBe('\x1a')
  })

  it('rejects an unknown key without touching the PTY', async () => {
    h.entries.set('t1', makeEntry([]))
    await expect(handleTerminalMethod(WS, M('press'), { panelId: 't1', key: 'F13' })).resolves.toEqual({ ok: false, error: 'unsupported-key' })
    await expect(handleTerminalMethod(WS, M('press'), { panelId: 't1', key: 'ctrl-1' })).resolves.toEqual({ ok: false, error: 'unsupported-key' })
    await expect(handleTerminalMethod(WS, M('press'), { panelId: 't1' })).resolves.toEqual({ ok: false, error: 'unsupported-key' })
    expect(h.terminalWrite).not.toHaveBeenCalled()
  })
})

describe(submitTerminalText, () => {
  const entry = (bracketedPasteMode: boolean, alive = true) => {
    const paste = vi.fn()
    return { paste, value: { ...makeEntry([], { alive }), terminal: { paste, modes: { bracketedPasteMode } } } }
  }
  it('writes the prompt and then Enter straight to the PTY, in order, never through the human paste path', async () => {
    const e = entry(false)
    h.entries.set('t1', e.value)
    let release!: () => void
    h.terminalWrite.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
    const done = submitTerminalText('t1', 'finish\nnow')
    await Promise.resolve()
    // Enter is not written until the prompt write has settled.
    expect(h.terminalWrite.mock.calls).toEqual([['pty-1', 'finish\rnow']])
    release()
    await expect(done).resolves.toBe(true)
    expect(h.terminalWrite.mock.calls).toEqual([['pty-1', 'finish\rnow'], ['pty-1', '\r']])
    expect(e.paste).not.toHaveBeenCalled()
  })
  it('brackets the prompt when the program asked for bracketed paste, and refuses a dead terminal', async () => {
    h.entries.set('t1', entry(true).value)
    await expect(submitTerminalText('t1', 'a\x1b[201~b')).resolves.toBe(true)
    expect(h.terminalWrite.mock.calls).toEqual([['pty-1', '\x1b[200~ab\x1b[201~'], ['pty-1', '\r']])
    h.terminalWrite.mockClear()
    h.entries.set('t2', entry(false, false).value)
    await expect(submitTerminalText('t2', 'x')).resolves.toBe(false)
    expect(h.terminalWrite).not.toHaveBeenCalled()
  })
})
