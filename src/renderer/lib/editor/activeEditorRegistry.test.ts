import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clearEditorActive, markEditorActive } from './editorSaveRegistry'
import * as registry from './activeEditorRegistry'
import type { ActiveEditorLike, ActiveEditorModelLike } from './activeEditorRegistry'

function model(lines = 1): ActiveEditorModelLike { return { getLineCount: () => lines, getLineContent: (line) => `line ${line}` } }
function editor(initial: ActiveEditorModelLike | null) {
  let current = initial; let disposed = false
  return {
    getModel: () => current, setModel: (next: ActiveEditorModelLike | null) => { current = next }, isDisposed: () => disposed,
    dispose: () => { disposed = true }, onDidChangeCursorPosition: () => ({ dispose: vi.fn() }),
    onDidChangeModelContent: () => ({ dispose: vi.fn() }), revealLineInCenter: vi.fn(), setPosition: vi.fn(), focus: vi.fn(),
  } satisfies ActiveEditorLike & { setModel: (next: ActiveEditorModelLike | null) => void; dispose: () => void }
}

describe('activeEditorRegistry (Outline REQ-027/028)', () => {
  beforeEach(() => { registry.clearActiveEditorRegistryForTests(); clearEditorActive('p1'); clearEditorActive('p2') })
  it('T-U-038 exports the required surface', () => {
    for (const name of ['registerActiveEditor', 'updateActiveEditorModel', 'updateActiveEditorPreview', 'unregisterActiveEditor', 'getActiveEditorSnapshot', 'getEditorSnapshotForPanel', 'getEditorSnapshotForPath', 'subscribeActiveEditor', 'clearActiveEditorRegistryForTests']) expect(registry[name as keyof typeof registry]).toBeTypeOf('function')
  })
  it('T-U-039 exposes no legacy chunk resolver API', () => {
    expect('updateActiveEditorPreviewChunkResolver' in registry).toBe(false)
    const source = readFileSync(fileURLToPath(new URL('./activeEditorRegistry.ts', import.meta.url)), 'utf8')
    expect(source).not.toContain('resolvePreviewChunkIdForHeading')
  })
  it('T-U-040 round-trips preview and highlight callbacks', () => {
    const active = editor(model()); const scrollPreviewToHeading = vi.fn(); const highlightSourceLine = vi.fn()
    registry.registerActiveEditor('w1', 'p1', active)
    registry.updateActiveEditorPreview('w1', 'p1', { markdownPreview: true, filePath: '/x.md', scrollPreviewToHeading, highlightSourceLine })
    expect(registry.getEditorSnapshotForPanel('w1', 'p1')).toMatchObject({ panelId: 'p1', markdownPreview: true, scrollPreviewToHeading, highlightSourceLine })
    expect(registry.getEditorSnapshotForPath('w1', '/x.md').panelId).toBe('p1')
  })
  it('T-U-041 re-reads the model on every snapshot', () => {
    const active = editor(model(1)); registry.registerActiveEditor('w1', 'p1', active); active.setModel(model(2))
    expect(registry.getEditorSnapshotForPanel('w1', 'p1').model?.getLineCount()).toBe(2)
  })
  it('T-U-042 returns a null snapshot for a disposed editor', () => {
    const active = editor(model()); registry.registerActiveEditor('w1', 'p1', active); active.dispose()
    expect(registry.getEditorSnapshotForPanel('w1', 'p1')).toStrictEqual({ panelId: null, editor: null, model: null, markdownPreview: false })
  })
  it('T-U-043 notifies for register/model/preview/unregister and stops after unsubscribe', () => {
    const listener = vi.fn(); const stop = registry.subscribeActiveEditor('w1', listener); const active = editor(model())
    registry.registerActiveEditor('w1', 'p1', active); registry.updateActiveEditorModel('w1', 'p1')
    registry.updateActiveEditorPreview('w1', 'p1', { markdownPreview: true }); registry.unregisterActiveEditor('w1', 'p1')
    expect(listener).toHaveBeenCalledTimes(4); stop(); registry.registerActiveEditor('w1', 'p1', active); expect(listener).toHaveBeenCalledTimes(4)
  })
  it('T-U-044 isolates workspaces and listener sets', () => {
    const a = vi.fn(); const b = vi.fn(); registry.subscribeActiveEditor('w1', a); registry.subscribeActiveEditor('w2', b)
    registry.registerActiveEditor('w1', 'p1', editor(model())); expect(a).toHaveBeenCalledExactlyOnceWith(); expect(b).not.toHaveBeenCalled()
    expect(registry.getEditorSnapshotForPanel('w2', 'p1').editor).toBeNull()
  })
  it('T-U-045 resolves active snapshots through editorSaveRegistry', () => {
    registry.registerActiveEditor('w1', 'p1', editor(model())); registry.registerActiveEditor('w1', 'p2', editor(model()))
    markEditorActive('p1'); expect(registry.getActiveEditorSnapshot('w1').panelId).toBe('p1')
    markEditorActive('p2'); expect(registry.getActiveEditorSnapshot('w1').panelId).toBe('p2')
  })
  it('T-U-046 declares no active pointer of its own', () => {
    const source = readFileSync(fileURLToPath(new URL('./activeEditorRegistry.ts', import.meta.url)), 'utf8')
    expect(source).not.toMatch(/activePanelIds|activeEditorPanelId\s*=/)
  })
  it('T-U-047 clears entries and listeners', () => {
    const listener = vi.fn(); registry.subscribeActiveEditor('w1', listener); registry.registerActiveEditor('w1', 'p1', editor(model()))
    registry.clearActiveEditorRegistryForTests(); expect(registry.getEditorSnapshotForPanel('w1', 'p1').editor).toBeNull()
    registry.registerActiveEditor('w1', 'p1', editor(model())); expect(listener).toHaveBeenCalledExactlyOnceWith()
  })
  it('T-I-040 wires EditorPanel registration and teardown', () => {
    const source = readFileSync(fileURLToPath(new URL('../../panels/EditorPanel.tsx', import.meta.url)), 'utf8')
    expect(source).toContain('registerActiveEditor(workspaceId, panelId, editor)')
    expect(source).toContain('unregisterActiveEditor(workspaceId, panelId)')
  })
  it('T-I-041 updates the registry after every regular-editor model swap', () => {
    const source = readFileSync(fileURLToPath(new URL('../../panels/EditorPanel.tsx', import.meta.url)), 'utf8')
    expect(source.match(/editor\.setModel\([^)]*\)[\s\S]{0,100}updateActiveEditorModel\(workspaceId, panelId\)/g)).toHaveLength(3)
  })
  it('T-I-043 keeps the Phase 7 selection-reader registration additive', () => {
    const source = readFileSync(fileURLToPath(new URL('../../panels/EditorPanel.tsx', import.meta.url)), 'utf8')
    expect(source).toContain('editorSelectionReaders.register(panelId')
  })
})
