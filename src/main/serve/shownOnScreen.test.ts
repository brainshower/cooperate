// Always-On Server REQ-030 (run log "Mirroring step 3", build step 4): what a joined screen's
// extension panel shows, read from its record in the workspace's live layout on the server
// (joinServerWiring.ts gives it the app's layoutModel). Drives the read the server's
// invokeForScreen passes on as `shown`: the record's item and record ids, nothing for another
// extension's record or none, and `cate.panel.attach` waiting briefly for the screen's layout
// change to land.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screenPanelItemReader, screenPanelList, setScreenPanelTitle, shownOnScreen, type ShownLayout } from './shownOnScreen'

type Panels = NonNullable<NonNullable<Awaited<ReturnType<ShownLayout['snapshot']>>['layout']>['panels']>

describe('REQ-030 what a screen\'s extension panel shows, from the live layout', () => {
  let panels: Panels
  let asked: string[]
  let layout: ShownLayout
  beforeEach(() => {
    panels = {}
    asked = []
    layout = { snapshot: async rootPath => { asked.push(rootPath); return { layout: { panels } } } }
  })
  afterEach(() => { vi.useRealTimers() })
  const CALL = { extensionId: 'notes', panelId: 'p1', rootPath: '/server/project', method: 'cate.panel.context' }

  it('the panel\'s record gives its item and record, read in the server\'s folder', async () => {
    panels.p1 = { type: 'extension', extensionId: 'notes', extensionItemId: 'item-1', extensionRecordId: 'rec-1' }
    await expect(shownOnScreen(layout, CALL)).resolves.toStrictEqual({ itemId: 'item-1', recordId: 'rec-1' })
    expect(asked).toStrictEqual(['/server/project'])
    panels.p1 = { type: 'extension', extensionId: 'notes' }
    await expect(shownOnScreen(layout, CALL)).resolves.toStrictEqual({ itemId: null, recordId: null })
  })

  it('another extension\'s record, a panel of another kind, no record, no folder or a failed read: no item', async () => {
    panels.p1 = { type: 'extension', extensionId: 'chart', extensionItemId: 'item-1' }
    panels.p2 = { type: 'editor', extensionId: 'notes', extensionItemId: 'item-2' }
    const none = { itemId: null, recordId: null }
    await expect(shownOnScreen(layout, CALL)).resolves.toStrictEqual(none)
    await expect(shownOnScreen(layout, { ...CALL, panelId: 'p2' })).resolves.toStrictEqual(none)
    await expect(shownOnScreen(layout, { ...CALL, panelId: 'p9' })).resolves.toStrictEqual(none)
    const { rootPath: _rootPath, ...noFolder } = CALL
    await expect(shownOnScreen(layout, noFolder)).resolves.toStrictEqual(none)
    await expect(shownOnScreen({ snapshot: async () => { throw new Error('no layout') } }, CALL)).resolves.toStrictEqual(none)
  })

  it('attach waits for the screen\'s record to land; other calls don\'t wait; attach gives up after 2 s', async () => {
    vi.useFakeTimers()
    const attaching = shownOnScreen(layout, { ...CALL, method: 'cate.panel.attach' })
    await vi.advanceTimersByTimeAsync(350)
    expect(asked.length).toBeGreaterThan(1)
    panels.p1 = { type: 'extension', extensionId: 'notes', extensionItemId: 'item-1' }
    await vi.advanceTimersByTimeAsync(100)
    await expect(attaching).resolves.toStrictEqual({ itemId: 'item-1', recordId: null })
    asked.length = 0
    await expect(shownOnScreen(layout, { ...CALL, panelId: 'p9' })).resolves.toStrictEqual({ itemId: null, recordId: null })
    expect(asked).toHaveLength(1)
    asked.length = 0
    const never = shownOnScreen(layout, { ...CALL, panelId: 'p9', method: 'cate.panel.attach' })
    await vi.advanceTimersByTimeAsync(2_100)
    await expect(never).resolves.toStrictEqual({ itemId: null, recordId: null })
    expect(asked).toHaveLength(21)
  })

  it('mirroring step 5: the data service\'s reader gives the item of a workspace\'s panel by its record, in that workspace\'s folder, without waiting', async () => {
    panels.p1 = { type: 'extension', extensionId: 'notes', extensionItemId: 'item-1' }
    const read = screenPanelItemReader(layout, workspaceId => (workspaceId === 'ws-1' ? '/server/project' : undefined))
    await expect(read('ws-1', { extensionId: 'notes', panelId: 'p1' })).resolves.toBe('item-1')
    await expect(read('ws-1', { extensionId: 'chart', panelId: 'p1' })).resolves.toBeNull()
    await expect(read('ws-1', { extensionId: 'notes', panelId: 'p9' })).resolves.toBeNull()
    await expect(read('ws-unknown', { extensionId: 'notes', panelId: 'p1' })).resolves.toBeNull()
    expect(asked).toStrictEqual(['/server/project', '/server/project', '/server/project'])
  })
})

describe('step 6: a screen panel\'s title, set through the shared layout', () => {
  const layoutWith = (panels: Record<string, Record<string, unknown>>) => {
    const applied: Array<{ folder: string; intents: unknown[]; origin: string }> = []
    return {
      applied,
      snapshot: async () => ({ layout: { panels } }),
      apply: async (folder: string, intents: readonly unknown[], origin: string) => { applied.push({ folder, intents: [...intents], origin }); return 3 },
    }
  }

  it('puts the panel\'s record again with the new title, sent to every screen and window', async () => {
    const layout = layoutWith({ p1: { type: 'extension', title: 'Old', extensionId: 'notes', extensionItemId: 'itm_1' } })
    await expect(setScreenPanelTitle(layout as never, '/server/project', 'p1', 'Q3 board')).resolves.toBe(true)
    expect(layout.applied).toStrictEqual([{ folder: '/server/project', origin: 'server', intents: [{ op: 'panel.put', panelId: 'p1',
      ref: { type: 'extension', title: 'Q3 board', titleIsDefault: false, extensionId: 'notes', extensionItemId: 'itm_1' } }] }])
  })

  it('changes nothing for a panel not in the layout, the same title, or no folder', async () => {
    const layout = layoutWith({ p1: { type: 'extension', title: 'Same' } })
    await expect(setScreenPanelTitle(layout as never, '/server/project', 'p9', 'X')).resolves.toBe(false)
    await expect(setScreenPanelTitle(layout as never, '/server/project', 'p1', 'Same')).resolves.toBe(true)
    await expect(setScreenPanelTitle(layout as never, undefined, 'p1', 'X')).resolves.toBe(false)
    expect(layout.applied).toStrictEqual([])
  })
})

describe('GAP-065 cate.panel.list from a screen\'s panel: the workspace\'s panels from its shared layout', () => {
  it('each record is a row: its id, type, title and owner, a browser\'s current page; none focused', async () => {
    const panels = {
      p1: { type: 'extension', title: 'Notes', extensionId: 'notes', extensionItemId: 'item-1' },
      t1: { type: 'terminal', title: 'zsh', name: 'build', owner: 'agent:a1', creatorActorId: 'agent:a1' },
      b1: { type: 'browser', title: 'Docs', tabs: [{ id: 'x', url: 'https://a.test/' }, { id: 'y', url: 'https://b.test/' }], activeTabId: 'y', browserJar: 'person' },
      e1: { type: 'editor', title: 'a.ts', filePath: 'src/a.ts' },
      junk: { title: 'no type' },
    }
    const asked: string[] = []
    const layout = { snapshot: async (rootPath: string) => { asked.push(rootPath); return { layout: { panels } } } }
    await expect(screenPanelList(layout, '/server/project')).resolves.toStrictEqual([
      { panelId: 'p1', type: 'extension', title: 'Notes', owner: null, focused: false, extensionId: 'notes', extensionItemId: 'item-1' },
      { panelId: 't1', type: 'terminal', title: 'zsh', name: 'build', owner: 'agent:a1', creatorActorId: 'agent:a1', focused: false },
      { panelId: 'b1', type: 'browser', title: 'Docs', owner: null, browserJar: 'person', focused: false, url: 'https://b.test/' },
      { panelId: 'e1', type: 'editor', title: 'a.ts', owner: null, focused: false, filePath: 'src/a.ts' },
    ])
    expect(asked).toStrictEqual(['/server/project'])
  })

  it('no folder, or no layout yet: no panels', async () => {
    const layout = { snapshot: async () => ({ layout: null }) }
    await expect(screenPanelList(layout, undefined)).resolves.toStrictEqual([])
    await expect(screenPanelList(layout, '/server/project')).resolves.toStrictEqual([])
  })
})
