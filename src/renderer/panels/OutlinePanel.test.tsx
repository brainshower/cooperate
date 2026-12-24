import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '../../shared/types'
import {
  clearActiveEditorRegistryForTests,
  registerActiveEditor,
  unregisterActiveEditor,
  updateActiveEditorModel,
  updateActiveEditorPreview,
  type ActiveEditorLike,
  type ActiveEditorModelLike,
  type DisposableLike,
} from '../lib/editor/activeEditorRegistry'
import { useAppStore } from '../stores/appStore'
import OutlinePanel from './OutlinePanel'

const mounted: Array<{ root: Root; host: HTMLDivElement }> = [];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
function cleanup() {
  for (const entry of mounted.splice(0)) { act(() => entry.root.unmount()); entry.host.remove() }
}
function render(node: ReactNode) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host); act(() => root.render(node)); mounted.push({ root, host })
  return { unmount: () => { const index = mounted.findIndex((entry) => entry.root === root); if (index >= 0) mounted.splice(index, 1); act(() => root.unmount()); host.remove() } }
}
function allElements(): HTMLElement[] { return Array.from(document.body.querySelectorAll<HTMLElement>('*')) }
function byText(text: string | RegExp): HTMLElement[] {
  return allElements().filter((element) => element.children.length === 0 && (typeof text === 'string' ? element.textContent === text : text.test(element.textContent ?? '')))
}
function accessibleName(element: HTMLElement): string { return element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '' }
const screen = {
  getByText: (text: string | RegExp) => { const found = byText(text)[0]; if (!found) throw new Error(`Missing text ${text}`); return found },
  getAllByText: (text: string | RegExp) => { const found = byText(text); if (!found.length) throw new Error(`Missing text ${text}`); return found },
  queryByText: (text: string | RegExp) => byText(text)[0] ?? null,
  getAllByTestId: (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)),
  getByLabelText: (label: string) => {
    const aria = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    if (aria) return aria
    const labelElement = Array.from(document.querySelectorAll<HTMLLabelElement>('label')).find((candidate) => candidate.textContent === label)
    const found = labelElement?.htmlFor ? document.getElementById(labelElement.htmlFor) : null
    if (!found) throw new Error(`Missing label ${label}`)
    return found
  },
  queryByLabelText: (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`),
  getByRole: (role: string, options?: { name?: string }) => { const found = allElements().find((element) => ((role === 'button' && element.tagName === 'BUTTON') || (role === 'heading' && /^H[1-6]$/.test(element.tagName))) && (!options?.name || accessibleName(element) === options.name)); if (!found) throw new Error(`Missing role ${role}`); return found },
  getAllByRole: (role: string, options?: { name?: string }) => { const found = allElements().filter((element) => ((role === 'button' && element.tagName === 'BUTTON') || (role === 'heading' && /^H[1-6]$/.test(element.tagName))) && (!options?.name || accessibleName(element) === options.name)); if (!found.length) throw new Error(`Missing role ${role}`); return found },
}
const fireEvent = {
  click: (element: Element) => act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true }))),
  change: (element: Element, init: { target: { value: string } }) => act(() => {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, init.target.value)
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }),
  keyDown: (element: Element, init: { key: string }) => act(() => element.dispatchEvent(new KeyboardEvent('keydown', { key: init.key, bubbles: true }))),
}

type Listener<T = void> = (event: T) => void

class MockModel implements ActiveEditorModelLike {
  lines: string[]
  disposed = false
  languageListeners = new Set<Listener>()
  constructor(text: string) { this.lines = text.split('\n') }
  getLineCount = () => this.lines.length
  getLineContent = (line: number) => this.lines[line - 1] ?? ''
  isDisposed = () => this.disposed
  onDidChangeLanguage = (listener: Listener): DisposableLike => {
    this.languageListeners.add(listener)
    return { dispose: () => { this.languageListeners.delete(listener) } }
  }
  setText(text: string) { this.lines = text.split('\n') }
  emitLanguage() { this.languageListeners.forEach((listener) => listener()) }
}

class MockEditor implements ActiveEditorLike {
  model: MockModel | null
  cursor = 1
  disposed = false
  cursorListeners = new Set<Listener<{ position: { lineNumber: number } }>>()
  contentListeners = new Set<Listener>()
  revealLineInCenter = vi.fn()
  setPosition = vi.fn()
  setSelection = vi.fn()
  setSelections = vi.fn()
  focus = vi.fn()
  constructor(model: MockModel | null) { this.model = model }
  getModel = () => this.model
  getPosition = () => ({ lineNumber: this.cursor })
  isDisposed = () => this.disposed
  onDidChangeCursorPosition = (listener: Listener<{ position: { lineNumber: number } }>): DisposableLike => {
    this.cursorListeners.add(listener); return { dispose: () => { this.cursorListeners.delete(listener) } }
  }
  onDidChangeModelContent = (listener: Listener): DisposableLike => {
    this.contentListeners.add(listener); return { dispose: () => { this.contentListeners.delete(listener) } }
  }
  emitCursor(lineNumber: number) {
    this.cursor = lineNumber
    this.cursorListeners.forEach((listener) => listener({ position: { lineNumber } }))
  }
  emitContent() { this.contentListeners.forEach((listener) => listener()) }
}

function panel(id: string, type: 'editor' | 'outline', extra: Partial<PanelState> = {}): PanelState {
  return { id, type, title: type === 'editor' ? 'Doc' : 'Outline', isDirty: false, owner: null, creatorActorId: 'human:test', ...extra }
}

function seedPanels(sourceId = 'editor-1', outlineId = 'outline-1') {
  useAppStore.setState({
    selectedWorkspaceId: 'ws-1',
    workspaces: [{
      id: 'ws-1', name: 'Workspace', rootPath: '/tmp/ws', color: '', worktrees: [],
      panels: {
        [sourceId]: panel(sourceId, 'editor', { filePath: '/tmp/ws/doc.md' }),
        [outlineId]: panel(outlineId, 'outline', { sourceEditorPanelId: sourceId }),
      },
    }],
  } as never)
}

function bind(id: string, text: string) {
  const model = new MockModel(text)
  const editor = new MockEditor(model)
  act(() => registerActiveEditor('ws-1', id, editor))
  return { model, editor }
}

function view(sourceId = 'editor-1', outlineId = 'outline-1') {
  return render(<OutlinePanel panelId={outlineId} workspaceId="ws-1" sourceEditorPanelId={sourceId} />)
}

describe('OutlinePanel', () => {
  beforeEach(() => { clearActiveEditorRegistryForTests(); seedPanels(); vi.useRealTimers() })
  afterEach(() => { cleanup(); clearActiveEditorRegistryForTests(); vi.useRealTimers() })

  const fullHeadingDocument = '# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six'

  it('T-I-001 renders one row per heading in document order', () => {
    bind('editor-1', fullHeadingDocument); view()
    fireEvent.change(screen.getByLabelText('Outline depth'), { target: { value: '6' } })
    expect(screen.getAllByTestId('outline-heading-row').map((row) => row.textContent)).toStrictEqual(['One', 'Two', 'Three', 'Four', 'Five', 'Six'])
  })

  it('T-I-002 indents rows by heading level', () => {
    bind('editor-1', fullHeadingDocument); view()
    fireEvent.change(screen.getByLabelText('Outline depth'), { target: { value: '6' } })
    expect(screen.getAllByTestId('outline-heading-row').map((row) => row.style.paddingLeft)).toStrictEqual(['14px', '28px', '42px', '56px', '70px', '84px'])
  })

  it('T-I-003 renders level-one rows bold', () => {
    bind('editor-1', fullHeadingDocument); view()
    expect(screen.getByText('One').closest('button')?.className).toContain('font-semibold')
  })

  it('T-I-004 renders level-four and deeper rows smaller', () => {
    bind('editor-1', fullHeadingDocument); view()
    fireEvent.change(screen.getByLabelText('Outline depth'), { target: { value: '6' } })
    expect(screen.getByText('Four').closest('button')?.className).toContain('text-xs')
  })

  it('T-I-005 labels the panel heading Outline', () => {
    bind('editor-1', '# One'); view()
    expect(screen.getByRole('heading', { name: 'Outline' })).toBeTruthy()
  })

  it('T-I-006 offers H1-H2 through H1-H6 and defaults to H1-H3', () => {
    bind('editor-1', fullHeadingDocument); view()
    const depth = screen.getByLabelText('Outline depth') as HTMLSelectElement
    expect([...depth.options].map((option) => option.textContent)).toStrictEqual(['H1-H2', 'H1-H3', 'H1-H4', 'H1-H5', 'H1-H6'])
    expect(depth.value).toBe('3')
  })

  it('T-I-007 changing depth immediately refilters the list', () => {
    bind('editor-1', fullHeadingDocument); view()
    expect(screen.getAllByTestId('outline-heading-row')).toHaveLength(3)
    fireEvent.change(screen.getByLabelText('Outline depth'), { target: { value: '6' } })
    expect(screen.getAllByTestId('outline-heading-row')).toHaveLength(6)
  })

  function searchView() {
    const bound = bind('editor-1', '# Alpha\n## Beta Alpha\n## Gamma')
    view()
    const search = screen.getByLabelText('Search outline') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'alpha' } })
    return { ...bound, search }
  }

  it('T-I-008 marks matching rows without filtering non-matches', () => {
    searchView()
    expect(screen.getAllByTestId('outline-heading-row')).toHaveLength(3)
  })

  it('T-I-009 wraps the matching substring in mark', () => {
    searchView()
    expect(screen.getAllByText(/Alpha/i).some((node) => node.tagName === 'MARK')).toBe(true)
  })

  it('T-I-010 Enter advances through matches and navigates the editor', () => {
    const { editor, search } = searchView()
    fireEvent.keyDown(search, { key: 'Enter' }); fireEvent.keyDown(search, { key: 'Enter' })
    expect(editor.revealLineInCenter).toHaveBeenLastCalledWith(2)
  })

  it('T-I-011 Enter past the last match wraps to the first', () => {
    const { editor, search } = searchView()
    fireEvent.keyDown(search, { key: 'Enter' }); fireEvent.keyDown(search, { key: 'Enter' }); fireEvent.keyDown(search, { key: 'Enter' })
    expect(editor.revealLineInCenter).toHaveBeenLastCalledWith(1)
  })

  it('T-I-012 Enter-driven navigation does not focus the editor', () => {
    const { editor, search } = searchView()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(editor.focus).not.toHaveBeenCalled()
  })

  it('T-I-013 shows clear only while the query is non-empty', () => {
    bind('editor-1', '# Alpha'); view()
    const search = screen.getByLabelText('Search outline') as HTMLInputElement
    expect(screen.queryByLabelText('Clear outline search')).toBeNull()
    fireEvent.change(search, { target: { value: 'alpha' } })
    expect(screen.getByLabelText('Clear outline search')).toBeTruthy()
  })

  it('T-I-014 clear empties the query and returns focus to the input', () => {
    const { search } = searchView()
    fireEvent.click(screen.getByLabelText('Clear outline search'))
    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.queryByLabelText('Clear outline search')).toBeNull()
  })

  it('T-I-015 changing the query resets cycling to the new first match', () => {
    const { editor } = bind('editor-1', '# Alpha one\n## Alpha two\n## Alpha three\n## Alpha four\n## Beta one\n## Beta two\n## Beta three')
    view()
    const search = screen.getByLabelText('Search outline') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'alpha' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(editor.revealLineInCenter).toHaveBeenLastCalledWith(2)

    fireEvent.change(search, { target: { value: 'beta' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(editor.revealLineInCenter).toHaveBeenLastCalledWith(5)
  })

  it('T-I-016 shows the empty-state message with no headings', () => {
    view()
    expect(screen.getByText('No active editor headings.')).toBeTruthy()
  })

  it('T-I-017 marks the last heading at or before the cursor active', () => {
    const { editor } = bind('editor-1', 'preamble\n# One\nbody\nbody\n## Two\nbody\n### Three')
    editor.cursor = 1; view()
    expect(screen.getAllByTestId('outline-heading-row').every((row) => row.getAttribute('aria-current') === null)).toBe(true)

    act(() => editor.emitCursor(4))
    expect(screen.getByRole('button', { name: 'One' }).getAttribute('aria-current')).toBe('location')
    expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-current')).toBeNull()

    act(() => editor.emitCursor(5))
    expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-current')).toBe('location')
  })

  it('T-I-018 combines active and search-match row treatments', () => {
    const { editor } = bind('editor-1', '# One\nbody\n## Two')
    editor.cursor = 3; view()
    fireEvent.change(screen.getByLabelText('Search outline'), { target: { value: 'two' } })
    const row = screen.getByRole('button', { name: 'Two' })
    expect(row.className).toContain('bg-warning-tint')
    expect(row.className).toContain('border-focus')
    expect(row.className).not.toContain('border-transparent')
  })

  it('T-I-019 gives each row its heading text as accessible name', () => {
    bind('editor-1', '# One\n## Two'); view()
    expect(screen.getByRole('button', { name: 'Two' })).toBeTruthy()
  })

  it('T-I-020 reads the bound editor instead of another registered editor', () => {
    bind('editor-1', '# Bound'); bind('editor-2', '# Other'); view()
    expect(screen.getByText('Bound')).toBeTruthy()
    expect(screen.queryByText('Other')).toBeNull()
  })

  it('T-I-021 registering another editor does not repoint the Outline', () => {
    bind('editor-1', '# Bound'); view()
    act(() => registerActiveEditor('ws-1', 'editor-2', new MockEditor(new MockModel('# Replacement'))))
    expect(screen.getByText('Bound')).toBeTruthy()
    expect(screen.queryByText('Replacement')).toBeNull()
  })

  it('T-I-024 closes itself when its restored source editor is missing', () => {
    seedPanels('missing-editor')
    const closePanel = vi.spyOn(useAppStore.getState(), 'closePanel')
    useAppStore.setState((state) => ({
      workspaces: state.workspaces.map((workspace) => ({ ...workspace, panels: { 'outline-1': workspace.panels['outline-1'] } })),
    }))
    view('missing-editor')
    expect(closePanel).toHaveBeenCalledWith('ws-1', 'outline-1')
  })

  function sourceNavigationView() {
    const { editor } = bind('editor-1', '# One\n## Two')
    const highlight = vi.fn()
    act(() => updateActiveEditorPreview('ws-1', 'editor-1', { markdownPreview: false, highlightSourceLine: highlight }))
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Two' }))
    return { editor, highlight }
  }

  it('T-I-026 updates the active row before editor cursor feedback', () => {
    sourceNavigationView()
    expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-current')).toBe('location')
  })

  it('T-I-027 reveals the clicked source line in the editor', () => {
    const { editor } = sourceNavigationView()
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(2)
  })

  it('T-I-028 places the cursor at column one of the clicked line', () => {
    const { editor } = sourceNavigationView()
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 1 })
  })

  it('T-I-029 asks the editor-owned highlighter to flash the source line', () => {
    const { highlight } = sourceNavigationView()
    expect(highlight).toHaveBeenCalledWith(2)
  })

  it('T-I-030 focuses the editor after a source navigation click', () => {
    const { editor } = sourceNavigationView()
    expect(editor.focus).toHaveBeenCalledOnce()
  })

  it('T-I-031 places a cursor without selecting heading text', () => {
    const { editor } = sourceNavigationView()
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 1 })
    expect(editor.setSelection).not.toHaveBeenCalled()
    expect(editor.setSelections).not.toHaveBeenCalled()
  })

  it('T-I-033 follows cursor movement', () => {
    const { editor } = bind('editor-1', '# One\nbody\n## Two')
    view()
    act(() => editor.emitCursor(3))
    expect(screen.getByRole('button', { name: 'Two' }).getAttribute('aria-current')).toBe('location')
  })

  it('T-I-034 reparses a content change at 300ms and not before', () => {
    vi.useFakeTimers()
    const { editor, model } = bind('editor-1', '# One')
    view()
    model.setText('# One\n## Two')
    act(() => { editor.emitContent(); vi.advanceTimersByTime(299) })
    expect(screen.queryByText('Two')).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText('Two')).toBeTruthy()
  })

  it('T-I-035 coalesces rapid content changes into the last reparse', () => {
    vi.useFakeTimers()
    const { editor, model } = bind('editor-1', '# One'); view()
    model.setText('# One\n## Intermediate'); act(() => editor.emitContent())
    model.setText('# One\n## Final'); act(() => { editor.emitContent(); editor.emitContent(); vi.advanceTimersByTime(300) })
    expect(screen.queryByText('Intermediate')).toBeNull()
    expect(screen.getByText('Final')).toBeTruthy()
  })

  it('T-I-036 reparses immediately on language change', () => {
    const { model } = bind('editor-1', '# One')
    view()
    model.setText('# One\n## Two')
    act(() => model.emitLanguage())
    expect(screen.getByText('Two')).toBeTruthy()
  })

  it('T-I-037 unmount disposes subscriptions and clears the reparse timer', () => {
    vi.useFakeTimers()
    const { editor, model } = bind('editor-1', '# One')
    const rendered = view()
    expect(editor.cursorListeners.size).toBe(1)
    editor.emitContent()
    rendered.unmount()
    expect(editor.cursorListeners.size).toBe(0)
    expect(editor.contentListeners.size).toBe(0)
    expect(model.languageListeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('T-I-038 owns exactly one coalesced reparse timer while mounted', () => {
    vi.useFakeTimers()
    const { editor } = bind('editor-1', '# One')
    view()
    act(() => editor.emitContent())
    expect(vi.getTimerCount()).toBe(1)
    act(() => { editor.emitContent(); editor.emitContent(); editor.emitContent() })
    expect(vi.getTimerCount()).toBe(1)
    act(() => vi.advanceTimersByTime(300))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('T-I-039 renders the empty state when its bound editor is disposed', () => {
    const { editor } = bind('editor-1', '# One')
    view()
    expect(screen.getByText('One')).toBeTruthy()

    editor.disposed = true
    act(() => updateActiveEditorModel('ws-1', 'editor-1'))

    expect(screen.getByText('No active editor headings.')).toBeTruthy()
    expect(screen.getAllByTestId('outline-heading-row')).toHaveLength(0)
    expect(editor.getModel()).not.toBeNull()
    expect(editor.revealLineInCenter).not.toHaveBeenCalled()
  })

  function previewNavigationView() {
    const { editor } = bind('editor-1', '# Notes\n## Notes')
    editor.cursor = 2
    const scroll = vi.fn()
    act(() => updateActiveEditorPreview('ws-1', 'editor-1', { markdownPreview: true, scrollPreviewToHeading: scroll }))
    view()
    fireEvent.click(screen.getAllByRole('button', { name: 'Notes' })[1])
    return { editor, scroll }
  }

  it('T-I-044 preview clicks call scrollPreviewToHeading', () => {
    const { scroll } = previewNavigationView()
    expect(scroll).toHaveBeenCalledWith('Notes', 1)
  })

  it('uses exact rendered text when counting a preview heading occurrence', () => {
    bind('editor-1', '## Set-up\n## Set up')
    const scroll = vi.fn()
    act(() => updateActiveEditorPreview('ws-1', 'editor-1', { markdownPreview: true, scrollPreviewToHeading: scroll }))
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
    expect(scroll).toHaveBeenCalledWith('Set up', 0)
  })

  it('T-I-046 preview navigation does not focus the editor', () => {
    const { editor } = previewNavigationView()
    expect(editor.focus).not.toHaveBeenCalled()
  })

  it('T-I-051 preview active state remains derived from the source cursor', () => {
    previewNavigationView()
    expect(screen.getAllByRole('button', { name: 'Notes' })[1].getAttribute('aria-current')).toBe('location')
  })
})
