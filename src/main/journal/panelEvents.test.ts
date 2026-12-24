// Test Plan: optimization-capture §4.2.7, optimization-capture §4.3.1, optimization-capture §4.3.2, optimization-capture §4.3.3
import { expect, vi, test } from 'vitest'
import type { PanelType, WindowPanelInfo } from '../../shared/types'
import type { JournalInput } from './envelope'
import { PanelJournal } from './panelEvents'

test('T-U-24.1.54 uses one panel span across a rename, move and close', () => {
  const tracker = new PanelJournal()
  const events: JournalInput[] = []
  const record = (event: JournalInput) => events.push(event)
  const panel = { panelId: 'editor-1', workspaceId: 'synthetic-ws', type: 'editor', title: 'First', ownerWindowId: 1, ownerWindowType: 'main' } as WindowPanelInfo
  tracker.update([panel], record)
  tracker.update([{ ...panel, title: 'Latest', ownerWindowId: 2, ownerWindowType: 'dock' }], record)
  tracker.update([], record)
  const span = events[0].span
  expect(span).toMatch(/^spn_/)
  expect(events.map(({ kind, panel, ws, parent }) => ({ kind, panel, ws, parent }))).toStrictEqual([
    { kind: 'panel.open', panel: panel.panelId, ws: panel.workspaceId, parent: undefined },
    ...['panel.rename', 'panel.move', 'panel.close'].map(kind => ({ kind, panel: panel.panelId, ws: panel.workspaceId, parent: span }))
  ])
  expect(events[1].data).toStrictEqual({ type: 'editor', from: 'First', title: 'Latest' })
})

test('T-U-24.1.54 records browser hosts and schemes without page titles or URL details', () => {
  const tracker = new PanelJournal()
  const events: JournalInput[] = []
  const record = (event: JournalInput) => events.push(event)
  const panel = {
    panelId: 'browser-1', workspaceId: 'synthetic-ws', type: 'browser',
    title: 'A private page', url: 'https://user:synthetic@example.test:9443/private?secret=synthetic',
    ownerWindowId: 1, ownerWindowType: 'main'
  } satisfies WindowPanelInfo

  tracker.update([panel], record)
  tracker.update([{ ...panel, title: 'A different private page', url: 'https://example.test/other' }], record)
  tracker.update([{ ...panel, url: 'file:///synthetic/file.txt' }], record)
  tracker.update([{ ...panel, url: 'about:blank' }], record)

  expect(events.map(({ kind, data }) => ({ kind, data }))).toStrictEqual([
    { kind: 'panel.open', data: { type: 'browser', title: 'example.test' } },
    { kind: 'panel.rename', data: { type: 'browser', from: 'example.test', title: 'file:' } },
    { kind: 'panel.rename', data: { type: 'browser', from: 'file:', title: 'about:' } }
  ])
})

test('T-U-24.1.54 coalesces the editor’s dirty title while preserving its final displayed title', () => {
  vi.useFakeTimers()
  try {
    const tracker = new PanelJournal()
    const events: JournalInput[] = []
    const record = (event: JournalInput) => events.push(event)
    const editor = {
      panelId: 'editor', workspaceId: 'synthetic-ws', type: 'editor', title: 'Fixture.ts',
      ownerWindowId: 1, ownerWindowType: 'main',
    } satisfies WindowPanelInfo
    tracker.update([editor], record)
    const dirty = { ...editor, title: 'Fixture.ts •', reportedAt: '2026-12-11T14:00:00.000Z' }
    tracker.update([dirty], record)
    vi.advanceTimersByTime(499)
    expect(events.map(event => event.kind)).toStrictEqual(['panel.open'])
    tracker.update([editor], record)
    vi.advanceTimersByTime(500)
    expect(events.map(event => event.kind)).toStrictEqual(['panel.open'])

    tracker.update([dirty], record)
    vi.advanceTimersByTime(200)
    tracker.update([{ ...dirty, reportedAt: '2026-12-11T14:00:00.200Z' }], record)
    vi.advanceTimersByTime(300)
    expect(events.at(-1)).toMatchObject({
      kind: 'panel.rename', srcTs: dirty.reportedAt, data: { type: 'editor', title: dirty.title, from: editor.title },
    })
    tracker.update([editor], record)
    tracker.update([], record)
    vi.advanceTimersByTime(500)
    expect(events.map(event => event.kind)).toStrictEqual(['panel.open', 'panel.rename', 'panel.close'])
  } finally {
    vi.useRealTimers()
  }
})

test('T-I-24.1.12 records a held focus once and drops a short focus', () => {
  vi.useFakeTimers()
  try {
    const tracker = new PanelJournal()
    const events: JournalInput[] = []
    const record = (event: JournalInput) => events.push(event)
    const first = {
      panelId: 'editor-1', workspaceId: 'synthetic-ws', type: 'editor', title: 'First',
      ownerWindowId: 1, ownerWindowType: 'main'
    } satisfies WindowPanelInfo
    const second = { ...first, panelId: 'editor-2', title: 'Second' }
    tracker.seed([first, second])
    tracker.update([{ ...first, focused: true }, second], record)
    vi.advanceTimersByTime(499)
    expect(events).toStrictEqual([])
    tracker.update([first, { ...second, focused: true }], record)
    vi.advanceTimersByTime(500)
    expect(events).toStrictEqual([
      expect.objectContaining({ kind: 'panel.focus', panel: second.panelId, ws: second.workspaceId })
    ])
    tracker.update([first, { ...second, focused: true }], record)
    vi.advanceTimersByTime(1000)
    expect(events).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
})

test.each([
  'terminal', 'browser', 'editor', 'outline', 'canvas', 'cateAgent', 'document', 'extension',
  'kanban', 'map', 'search', 'contextReadout', 'artifact',
] satisfies PanelType[])('T-I-24.1.12 records the %s lifecycle and excludes panel contents', type => {
  vi.useFakeTimers()
  try {
    const tracker = new PanelJournal()
    const events: JournalInput[] = []
    const record = (event: JournalInput) => events.push(event)
    const initial = {
      panelId: 'synthetic-panel', workspaceId: 'synthetic-workspace', type, title: 'Synthetic panel',
      ownerWindowId: 1, ownerWindowType: 'main', url: 'https://example.test/fixture-path?private=fixture',
      body: 'Synthetic panel content', reportedAt: '2026-12-11T12:00:00.000Z',
    } satisfies WindowPanelInfo & { body: string }
    tracker.update([initial], record)
    tracker.update([{ ...initial, ownerWindowId: 2, focused: true }], record)
    vi.advanceTimersByTime(500)
    tracker.update([], record)
    const context = { ws: initial.workspaceId, panel: initial.panelId }
    const span = events[0]?.span
    expect(span).toMatch(/^spn_/)
    expect(events).toStrictEqual([
      { ...context, span, kind: 'panel.open', srcTs: initial.reportedAt, data: { type, title: type === 'browser' ? 'example.test' : initial.title } },
      { ...context, parent: span, kind: 'panel.move', srcTs: initial.reportedAt, data: { type, to: '2' } },
      { ...context, parent: span, kind: 'panel.focus', srcTs: initial.reportedAt, data: { type } },
      { ...context, parent: span, kind: 'panel.close', data: { type, closedBy: 'unknown' } },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('T-U-24.1.32 maps an extension console error, with no guessed layer, and server exit without copying server output', async () => {
  const { createExtensionLogs } = await import('../extensions/extensionLogs')
  const { captureExtensionLogs } = await import('./extensionEvents')
  const logs = createExtensionLogs(() => new Date('2026-12-11T10:00:00Z'))
  const events: JournalInput[] = []
  const panel = {
    panelId: 'extension-panel', workspaceId: 'synthetic-ws', type: 'extension',
    extensionId: 'synthetic-extension', title: 'Synthetic extension', ownerWindowId: 1, ownerWindowType: 'main'
  } satisfies WindowPanelInfo
  const stop = captureExtensionLogs(logs, () => [panel], event => events.push(event))
  logs.recordServerOutput('synthetic-extension', 'arbitrary server stdout')
  logs.record('synthetic-extension', { source: { kind: 'panel', panelId: panel.panelId }, level: 'warning', message: 'warning' })
  logs.record('synthetic-extension', { source: { kind: 'panel', panelId: panel.panelId }, level: 'error', message: 'Synthetic console failure' })
  logs.recordServerExit('synthetic-extension', 7, null)
  stop()
  logs.recordServerExit('synthetic-extension', 8, null)
  expect(events).toStrictEqual([
    expect.objectContaining({ kind: 'panel.console.error', panel: panel.panelId, ws: panel.workspaceId,
      data: { type: 'extension', consoleLevel: 'error', message: 'Synthetic console failure', extension: 'synthetic-extension' } }),
    expect.objectContaining({ kind: 'ext.error', panel: panel.panelId, ws: panel.workspaceId,
      data: { id: 'synthetic-extension', error: { code: 'console-error' }, message: 'Synthetic console failure' } }),
    expect.objectContaining({ kind: 'ext.server.exit', data: { id: 'synthetic-extension', exitCode: 7 } }),
  ])
})

test('T-U-24.1.32 distinguishes initial panel failure, reload, slow load and render error', async () => {
  const { panelLoadEvents } = await import('./panelLoadEvents')
  const panel = {
    panelId: 'artifact-panel', workspaceId: 'synthetic-ws', type: 'artifact',
    title: 'Synthetic artifact', ownerWindowId: 1, ownerWindowType: 'main', creatorActorId: 'synthetic-actor',
  } satisfies WindowPanelInfo
  const srcTs = '2026-12-11T10:00:00.000Z'
  expect(panelLoadEvents(panel, { kind: 'load-fail', firstLoad: true, code: 'chromium-6' }, srcTs, 'spn_panel')).toStrictEqual([
    { kind: 'panel.load.fail', ws: panel.workspaceId, panel: panel.panelId, srcTs, parent: 'spn_panel',
      tags: ['first-load'], data: { type: 'artifact', firstLoad: true, code: 'chromium-6', openedBy: 'synthetic-actor' } }
  ])
  expect(panelLoadEvents(panel, { kind: 'load-fail', firstLoad: false, code: 'http-404' }, srcTs)[0]?.tags).toBeUndefined()
  expect(panelLoadEvents(panel, { kind: 'load-ok', ms: 50, reload: false }, srcTs).map(event => event.kind)).toStrictEqual(['panel.load.ok'])
  expect(panelLoadEvents(panel, { kind: 'load-ok', ms: 2500, reload: true }, srcTs).map(event => event.kind)).toStrictEqual(['panel.load.ok', 'panel.load.slow'])
  expect(panelLoadEvents(panel, { kind: 'render-error', message: 'Synthetic render failure' }, srcTs)[0]?.kind).toBe('panel.render.error')
  expect(panelLoadEvents(panel, { kind: 'load-fail', firstLoad: true, code: 'https://private.test?key=secret' }, srcTs)).toStrictEqual([])
  expect(panelLoadEvents(panel, { kind: 'load-ok', ms: Infinity, reload: false }, srcTs)).toStrictEqual([])
})


test('T-U-24.1.33 records only a host or scheme for browser navigation, failures, challenges and timeouts', async () => {
  const { browserJournalEvents } = await import('./browserEvents')
  const context = { ws: 'workspace', panel: 'browser' }
  const url = 'https://user:secret@fixture.test:9443/private-path?private-query#private-fragment'
  const events = [
    ...browserJournalEvents(context, { kind: 'commit', url, challenge: true }),
    ...browserJournalEvents(context, { kind: 'failure', url, code: -7, ms: 2180, mainFrame: true }),
    ...browserJournalEvents(context, { kind: 'failure', url, code: -3, ms: 5, mainFrame: true }),
    ...browserJournalEvents(context, { kind: 'failure', url, code: -7, ms: 100, mainFrame: false }),
    ...browserJournalEvents(context, { kind: 'commit', url: 'file:///synthetic-private/file.md' }),
    ...browserJournalEvents(context, { kind: 'commit', url: 'about:blank' })
  ]
  expect(events).toStrictEqual([
    { ...context, kind: 'browser.navigate', data: { host: 'fixture.test' } },
    { ...context, kind: 'browser.bot_check', data: { host: 'fixture.test' } },
    { ...context, kind: 'browser.load.fail', data: { host: 'fixture.test', code: 'chromium-7' } },
    { ...context, kind: 'browser.timeout', data: { host: 'fixture.test', ms: 2180 } },
    { ...context, kind: 'browser.navigate', data: { host: 'file:' } },
    { ...context, kind: 'browser.navigate', data: { host: 'about:' } },
  ])
  expect(JSON.stringify(events)).not.toMatch(/private|secret/)
})

test('T-U-24.1.32 records committed extension install and removal, excluding approval and readiness notifications', async () => {
  const { extensionChangeEvent } = await import('./extensionEvents')
  const item = {
    id: 'fixture', version: 2, origin: 'agent' as const, buildWorkspace: 'synthetic',
    installedAt: '2026-12-10T15:00:00.000Z', replacedAt: '2026-12-10T16:00:00.000Z',
    removedAt: '2026-12-11T15:00:00.000Z'
  }
  const events = ['installed', 'replaced', 'ready', 'approval', 'removed'].map(kind => extensionChangeEvent(kind, item))
  expect(events).toStrictEqual([
    { kind: 'ext.install', srcTs: item.installedAt, ws: 'synthetic', data: { id: 'fixture', version: '2', source: 'agent', action: 'install' } },
    { kind: 'ext.install', srcTs: item.replacedAt, ws: 'synthetic', data: { id: 'fixture', version: '2', source: 'agent', action: 'install' } },
    undefined,
    undefined,
    { kind: 'ext.install', srcTs: item.removedAt, ws: 'synthetic', data: { id: 'fixture', version: '2', source: 'agent', action: 'remove' } },
  ])
})

test('T-U-24.1.54 records moves between dock zones and changes to a chat panel goal', () => {
  const tracker = new PanelJournal()
  const events: JournalInput[] = []
  const record = (event: JournalInput) => events.push(event)
  const panel = {
    panelId: 'fixture-chat', workspaceId: 'synthetic-ws', type: 'cateAgent', title: 'Fixture chat',
    ownerWindowId: 1, ownerWindowType: 'main', dockZone: 'left', goal: 'Initial synthetic goal',
    reportedAt: '2026-12-11T12:00:00.000Z',
  } as WindowPanelInfo
  tracker.update([panel], record)
  const moved = {
    ...panel, dockZone: 'right', goal: 'Revised synthetic goal', reportedAt: '2026-12-11T12:00:01.000Z',
  } as WindowPanelInfo
  tracker.update([moved], record)
  tracker.update([moved], record)
  expect(events.map(({ kind, srcTs, data }) => ({ kind, srcTs, data }))).toStrictEqual([
    { kind: 'panel.open', srcTs: panel.reportedAt, data: { type: 'cateAgent', title: 'Fixture chat' } },
    { kind: 'panel.rename', srcTs: moved.reportedAt, data: {
      type: 'cateAgent', from: 'Fixture chat', title: 'Fixture chat', goalFrom: 'Initial synthetic goal', goal: 'Revised synthetic goal',
    } },
    { kind: 'panel.move', srcTs: moved.reportedAt, data: { type: 'cateAgent', to: 'right' } },
  ])
})
