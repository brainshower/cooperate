// @vitest-environment jsdom
// Build an extension as a composer mode (Extensions REQ-004.2, .4, .5; Build
// Spec C-27): the fourth row of the + menu, its chip, and `/extension` typed
// in the composer. Asserted through the English locale.
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
import { PuzzlePiece } from '@phosphor-icons/react'
import type { CodingSlashCommand } from '../../shared/types'
import agent from '../../shared/i18n/locales/en/agent.json'
import { BRAND } from '../../shared/brand'
import { useInterruptStore } from '../interrupts/interruptStore'
import { useChatsStore } from '../stores/chatsStore'
import { useCodingChat } from '../../agent/renderer/useCodingChat'
import { handleCodingEvent, useCodingStore } from '../../agent/renderer/codingStore'
import { ChatComposer, typedBuildExtensionRequest, type ComposerPromptMode } from './ChatComposer'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const text = agent.composer.promptMode

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const textarea = () => host.querySelector('textarea')!
const menu = () => document.body.querySelector<HTMLElement>('[role=listbox]')
const menuRows = () => [...menu()!.querySelectorAll<HTMLButtonElement>('button')]
const menuRow = (label: string) => menuRows().find(row => row.querySelector('span > span')?.textContent === label)!
const openMenu = () => act(() => button(text.add)!.click())
const slashRows = () => [...host.querySelectorAll<HTMLButtonElement>('[data-placement] > button')].map(row => [...row.querySelectorAll('.font-mono, .text-muted.truncate')].map(el => el.textContent))
function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => { setter.call(textarea(), value); textarea().dispatchEvent(new Event('input', { bubbles: true })) })
}
const enter = async (options: KeyboardEventInit = {}) => {
  await act(async () => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }))
  })
}
function glyph(size: number) {
  const reference = document.createElement('div'); const referenceRoot = createRoot(reference)
  act(() => referenceRoot.render(<PuzzlePiece size={size} />))
  const drawn = reference.querySelector('svg')!.innerHTML
  act(() => referenceRoot.unmount())
  return drawn
}

/** A composer holding its own draft and mode, the way the new-chat composer does. */
const sent = vi.fn()
const modeChanges = vi.fn()
function Held({ commands = [], modes = true, failMode = false }: { commands?: CodingSlashCommand[]; modes?: boolean; failMode?: boolean }) {
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<ComposerPromptMode | null>(null)
  return <ChatComposer draft={draft} onChange={setDraft} onStop={vi.fn()} disabled={false} running={false} commands={commands}
    onSubmit={() => { sent({ draft, mode }); setDraft('') }}
    promptMode={mode} onPromptModeChange={modes ? next => { modeChanges(next); if (!failMode) setMode(next) } : undefined} />
}
beforeEach(() => { sent.mockClear(); modeChanges.mockClear() })
const render = (props: React.ComponentProps<typeof Held> = {}) => act(() => root.render(<Held {...props} />))

describe.each(['Enter', 'NumpadEnter'])('composer keyboard input with %s', (code) => {
  it('replaces the selection with a newline when Shift is held', async () => {
    render()
    type('first second')
    textarea().setSelectionRange(5, 6)

    await enter({ code, shiftKey: true })

    expect(textarea().value).toBe('first\nsecond')
    expect(textarea().selectionStart).toBe(6)
    expect(textarea().selectionEnd).toBe(6)
    expect(sent).not.toHaveBeenCalled()
  })

  it('inserts a newline with Shift while the slash suggestions are open', async () => {
    render()
    type('/ext')
    expect(slashRows()).toHaveLength(1)

    await enter({ code, shiftKey: true })

    expect(textarea().value).toBe('/ext\n')
    expect(slashRows()).toStrictEqual([])
    expect(sent).not.toHaveBeenCalled()
  })

  it('sends a draft without Shift', async () => {
    render()
    type('hello')

    await enter({ code })

    expect(sent).toHaveBeenCalledExactlyOnceWith({ draft: 'hello', mode: null })
  })
})

describe('the mode menu', () => {
  it('T-U-008 lists Create plan, Manage canvas, Parallel agents, Build an extension in that order under its heading, the new one with its description and the puzzle-piece glyph', () => {
    render()
    openMenu()
    expect(menu()!.firstElementChild!.textContent).toBe(`How should ${BRAND.name} handle this prompt?`)
    expect(menuRows().map(row => row.querySelector('span > span')!.textContent)).toStrictEqual(['Create plan', 'Manage canvas', 'Parallel agents', 'Build an extension'])
    const row = menuRow('Build an extension')
    expect(row.querySelectorAll('span > span')[1].textContent).toBe('Sketch it first, then build and install it')
    expect(text.extension.description).toBe('Sketch it first, then build and install it')
    const icon = row.querySelector('svg')!
    expect(icon.innerHTML).toBe(glyph(13))
    expect(icon.getAttribute('width')).toBe('13')
    // Muted like the other three, not the extension colour.
    expect(icon.getAttribute('class')).toContain('text-muted')
    expect(icon.getAttribute('class')).toBe(menuRow('Parallel agents').querySelector('svg')!.getAttribute('class'))
    expect(row.outerHTML).not.toContain('panel-extension')
  })

  it('T-U-008 picked, it shows as a chip with its remove label, and the menu marks it selected; the chip removes it', () => {
    render()
    expect(button('Remove Build an extension mode')).toBeNull()
    openMenu()
    act(() => menuRow('Build an extension').click())
    expect(modeChanges).toHaveBeenLastCalledWith('extension')
    expect(menu()).toBeNull()
    const chip = button('Remove Build an extension mode')!
    expect(text.extension.remove).toBe('Remove Build an extension mode')
    expect(chip.textContent).toBe('Build an extension')
    expect(chip.querySelector('svg')!.innerHTML).toBe(glyph(12))
    // The shipped plain chip: 24px tall, beside the textarea.
    expect(chip.getAttribute('class')).toContain('h-6')
    expect(chip.closest('[data-dictation-ring-host]')!.querySelector('textarea')).toBe(textarea())
    expect(sent).not.toHaveBeenCalled()
    openMenu()
    expect(menuRow('Build an extension').querySelectorAll('svg')).toHaveLength(2)
    expect(menuRow('Create plan').querySelectorAll('svg')).toHaveLength(1)
    act(() => menuRow('Build an extension').click())
    expect(modeChanges).toHaveBeenLastCalledWith(null)
    expect(button('Remove Build an extension mode')).toBeNull()
    openMenu(); act(() => menuRow('Build an extension').click())
    act(() => button('Remove Build an extension mode')!.click())
    expect(modeChanges).toHaveBeenLastCalledWith(null)
    expect(button('Remove Build an extension mode')).toBeNull()
  })

  it.each([['Create plan', 'plan'], ['Manage canvas', 'canvas'], ['Parallel agents', 'orchestrate']] as const)('T-U-008 turning on %s turns Build an extension off, and the other way round', (label, mode) => {
    render()
    openMenu(); act(() => menuRow('Build an extension').click())
    openMenu(); act(() => menuRow(label).click())
    expect(modeChanges).toHaveBeenLastCalledWith(mode)
    expect(button('Remove Build an extension mode')).toBeNull()
    expect(button(`Remove ${label} mode`)).not.toBeNull()
    openMenu(); act(() => menuRow('Build an extension').click())
    expect(button(`Remove ${label} mode`)).toBeNull()
    expect(button('Remove Build an extension mode')).not.toBeNull()
  })

  it('T-U-008 a composer with no modes has no menu, no chip and no /extension', async () => {
    render({ modes: false })
    expect(button(text.add)).toBeNull()
    type('/ext')
    expect(slashRows()).toStrictEqual([])
    type('/extension a tracker')
    await enter()
    expect(sent).toHaveBeenCalledExactlyOnceWith({ draft: '/extension a tracker', mode: null })
  })
})

describe('/extension typed in the composer', () => {
  it('T-U-162 is listed in the slash-command list as Build an extension, once, whether or not the agent reports it', () => {
    render({ commands: [{ name: 'plan', description: 'Toggle plan mode', source: 'extension' }] })
    type('/')
    expect(slashRows()).toStrictEqual([['/plan', 'Toggle plan mode'], ['/extension', 'Build an extension']])
    type('/ext')
    expect(slashRows()).toStrictEqual([['/extension', 'Build an extension']])
    render({ commands: [{ name: 'extension', description: 'whatever the agent says', source: 'extension' }, { name: 'plan', source: 'extension' }] })
    type('/e')
    expect(slashRows()).toStrictEqual([['/extension', 'Build an extension']])
    type('/extensions')
    expect(slashRows()).toStrictEqual([])
  })

  it('T-U-162 alone it turns the mode on as the menu does and sends nothing; picking it from the list works the same', async () => {
    render()
    type('/extension')
    await enter()           // picks the row from the list: "/extension "
    expect(textarea().value).toBe('/extension ')
    expect(modeChanges).not.toHaveBeenCalled()
    await enter()
    expect(modeChanges).toHaveBeenCalledExactlyOnceWith('extension')
    expect(button('Remove Build an extension mode')).not.toBeNull()
    expect(textarea().value).toBe('')
    expect(sent).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(textarea())
    // Typed again while on, it stays on: it never toggles off.
    type('/extension ')
    await enter()
    expect(modeChanges).toHaveBeenCalledTimes(1)
    expect(button('Remove Build an extension mode')).not.toBeNull()
    expect(sent).not.toHaveBeenCalled()
  })

  it('T-U-162 before a request it turns the mode on, then sends the request without the command', async () => {
    render()
    type('/extension a tracker for client calls')
    await enter()
    expect(modeChanges).toHaveBeenCalledExactlyOnceWith('extension')
    expect(sent).toHaveBeenCalledExactlyOnceWith({ draft: 'a tracker for client calls', mode: 'extension' })
    expect(button('Remove Build an extension mode')).not.toBeNull()
    expect(textarea().value).toBe('')
  })

  it('T-U-162 the Send button takes the same path as Enter', async () => {
    render()
    type('/extension\nsticky notes')
    await act(async () => { button('Send')!.click() })
    expect(sent).toHaveBeenCalledExactlyOnceWith({ draft: 'sticky notes', mode: 'extension' })
  })

  it('T-U-162 if the mode does not come on, the request stays in the composer unsent', async () => {
    render({ failMode: true })
    type('/extension a tracker')
    await enter()
    expect(modeChanges).toHaveBeenCalledExactlyOnceWith('extension')
    expect(sent).not.toHaveBeenCalled()
    expect(textarea().value).toBe('a tracker')
  })

  it('T-U-162 an unknown /extensions, and /extension inside a message, are ordinary text', async () => {
    render()
    type('/extensions list')
    await enter()
    expect(modeChanges).not.toHaveBeenCalled()
    expect(sent).toHaveBeenLastCalledWith({ draft: '/extensions list', mode: null })
    type('what does /extension do?')
    await enter()
    expect(sent).toHaveBeenLastCalledWith({ draft: 'what does /extension do?', mode: null })
    expect(button('Remove Build an extension mode')).toBeNull()
    for (const draft of ['/extensions', '/extension-x', '/Extension', 'x /extension', '/ext', '', '/plan']) expect(typedBuildExtensionRequest(draft), draft).toBeNull()
    expect(typedBuildExtensionRequest('/extension')).toBe('')
    expect(typedBuildExtensionRequest('  /extension  ')).toBe('')
    expect(typedBuildExtensionRequest('/extension  notes\nwith tags ')).toBe('notes\nwith tags')
  })
})

describe('in an existing chat', () => {
  let controls: ReturnType<typeof useCodingChat>
  function Chat() {
    controls = useCodingChat({ agentKey: 'chat', workspaceId: 'ws', rootPath: '/repo', sessionReady: false, readyTick: 0,
      onSessionFile: vi.fn(), commands: [], onSlashOpen: vi.fn(), modelPickerOpen: false, onModelPickerOpenChange: vi.fn(),
      composerExtras: { availableModels: [], refreshModels: vi.fn(), openProviderSettings: vi.fn(), worktrees: [], selectedWorktreeId: null, onPickWorktree: vi.fn(), onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() } })
    return <ChatComposer {...controls.composerProps} placeholder={controls.composerPlaceholder} />
  }
  const prompt = vi.fn(async (_key: string, _text: string, _images?: unknown) => {})
  beforeEach(() => {
    prompt.mockClear()
    useInterruptStore.setState({ pending: [], resolvedIds: [] })
    useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
    window.electronAPI = { agentPrompt: prompt, agentStop: vi.fn() } as unknown as Window['electronAPI']
    useCodingStore.setState({ panels: {} })
    handleCodingEvent('chat', { type: 'cate_agent_state', state: 'settled', openDialogs: 0 })
    useCodingStore.getState().setSessionReady('chat', true)
    useCodingStore.getState().setModel('chat', { provider: 'test', model: 'model' })
  })
  const commandsSent = () => prompt.mock.calls.map(call => call[1])
  /** What the agent reports once its `extension` or `plan` command has run. */
  const status = (key: string, on: boolean) => act(() => useCodingStore.getState().setExtensionStatus('chat', key, on ? 'on' : undefined))

  it('T-U-008 picking the mode sends the extension command, and the chip follows the mode the agent reports', async () => {
    act(() => root.render(<Chat />))
    openMenu()
    await act(async () => { menuRow('Build an extension').click() })
    expect(commandsSent()).toStrictEqual(['/extension'])
    expect(button('Remove Build an extension mode')).not.toBeNull()
    status('extension-mode', true)
    expect(button('Remove Build an extension mode')).not.toBeNull()
    // Turning on another mode turns this one off first, like the existing three.
    openMenu()
    await act(async () => { menuRow('Create plan').click() })
    expect(commandsSent().slice(1, 3)).toStrictEqual(['/extension', expect.stringMatching(/^\/plan\b/)])
    status('extension-mode', false); status('plan-mode', true)
    expect(button('Remove Build an extension mode')).toBeNull()
    expect(button('Remove Create plan mode') ?? button('Open Create plan settings')).not.toBeNull()
    // And the other way round.
    openMenu()
    await act(async () => { menuRow('Build an extension').click() })
    expect(commandsSent().slice(3)).toStrictEqual(['/plan', '/extension'])
  })

  it('T-U-162 /extension before a request turns the mode on first, then sends only the request', async () => {
    act(() => root.render(<Chat />))
    type('/extension a tracker for client calls')
    await enter()
    await act(async () => {})
    expect(commandsSent()).toStrictEqual(['/extension', 'a tracker for client calls'])
    expect(useCodingStore.getState().panels.chat.messages.filter(m => m.type === 'user').map(m => m.type === 'user' && m.text)).toStrictEqual(['a tracker for client calls'])
    expect(textarea().value).toBe('')
  })

  it('T-U-162 /extension alone sends the command and no message; typed while the mode is on it sends nothing at all', async () => {
    act(() => root.render(<Chat />))
    type('/extension')
    await enter(); await enter()
    expect(commandsSent()).toStrictEqual(['/extension'])
    expect(useCodingStore.getState().panels.chat.messages.filter(m => m.type === 'user')).toStrictEqual([])
    status('extension-mode', true)
    type('/extension ')
    await enter()
    expect(commandsSent()).toStrictEqual(['/extension'])
    expect(button('Remove Build an extension mode')).not.toBeNull()
  })
})
