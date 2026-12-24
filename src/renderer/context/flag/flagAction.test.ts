// @vitest-environment jsdom
// Test Plan: optimization-capture §4.5.2, optimization-capture §4.5.5
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ContextEnvelope } from '../../../shared/contextCapture'
import { DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview } from '../../../shared/optimizationCapture'
import { useTransientNoticeStore } from '../../ui/transientNoticeStore'
import { flagThisMoment } from './flagAction'
import { useFlagStore } from './flagStore'

const fake = vi.hoisted(() => ({
  local: { enabled: true }, capture: vi.fn(), openSettings: vi.fn(), reads: vi.fn((source: unknown) => source),
}))
vi.mock('../../stores/settingsStore', () => ({ useSettingsStore: { getState: () => ({ optimizationCapture: fake.local }) } }))
vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({ selectedWorkspaceId: 'fixture' }) } }))
vi.mock('../../stores/uiStore', () => ({ useUIStore: { getState: () => ({ openSettings: fake.openSettings }) } }))
vi.mock('../liveReads', () => ({ liveReads: fake.reads }))
vi.mock('../capture', () => ({ capture: fake.capture }))

const envelope: ContextEnvelope = {
  capturedAt: '2026-12-11T12:00:00.000Z',
  path: [{ kind: 'workspace', label: 'Fixture workspace', id: 'fixture' }],
  rendering: { windowId: 1, panel: { type: 'editor', id: 'fixture-panel' }, location: { type: 'detached', windowId: 1 } },
}
const overview = (status: CaptureOverview['status']): CaptureOverview => ({
  status, settings: { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' },
  notes: [], collected: null, lastCleanup: null,
})

beforeEach(() => {
  fake.local.enabled = true
  fake.capture.mockReset().mockResolvedValue({ envelope })
  fake.openSettings.mockReset()
  fake.reads.mockClear()
  useFlagStore.setState({ draft: null, focusRequest: 0, localStatus: 'recording', server: null })
  useTransientNoticeStore.setState({ notice: null })
})

afterEach(() => {
  useFlagStore.setState({ draft: null, server: null, localStatus: 'off' })
  useTransientNoticeStore.setState({ notice: null })
})

test('T-U-24.1.41 reads the focused detached panel synchronously before opening the flag note', async () => {
  const panel = document.createElement('div')
  panel.dataset.panelHost = 'fixture-panel'
  panel.dataset.workspaceId = 'fixture'
  const field = document.createElement('textarea')
  field.value = 'Synthetic selected text'
  panel.append(field)
  document.body.append(panel)
  field.focus()
  field.select()
  const pending = Promise.withResolvers<{ envelope: ContextEnvelope }>()
  fake.capture.mockReturnValueOnce(pending.promise)
  try {
    const action = flagThisMoment()
    expect(fake.capture).toHaveBeenCalledExactlyOnceWith('flag', { workspaceId: 'fixture', panelId: 'fixture-panel' })
    expect(document.activeElement).toBe(field)
    expect(useFlagStore.getState().draft).toBeNull()
    field.blur()
    pending.resolve({ envelope })
    await action
    expect(useFlagStore.getState().draft).toMatchObject({ envelope, focus: field, server: false })
    await flagThisMoment()
    expect(fake.capture).toHaveBeenCalledTimes(1)
    expect(useFlagStore.getState().focusRequest).toBe(1)
  } finally {
    panel.remove()
  }
})

test('T-U-24.1.53 refuses paused flags on the chosen computer without taking a capture or switching journals', async () => {
  useFlagStore.setState({ localStatus: 'paused', server: overview('recording') })
  await flagThisMoment()
  expect(fake.capture).not.toHaveBeenCalled()
  expect(useFlagStore.getState().draft).toBeNull()
  const first = useTransientNoticeStore.getState().notice
  expect(first?.text).toBe("Couldn't flag this moment. The journal folder isn't available.")
  expect(first?.link).toStrictEqual({ label: 'Open settings', target: { screen: 'global', section: 'advanced', anchor: 'optimization-capture-folder' } })

  fake.local.enabled = false
  useFlagStore.setState({ server: overview('paused') })
  await flagThisMoment()
  expect(fake.capture).not.toHaveBeenCalled()
  expect(useFlagStore.getState().draft).toBeNull()
  expect(useTransientNoticeStore.getState().notice?.link?.target).toStrictEqual({ screen: 'global', section: 'advanced', anchor: 'optimization-capture-server-folder' })

  useFlagStore.setState({ server: null })
  useTransientNoticeStore.setState({ notice: null })
  await flagThisMoment()
  expect(useTransientNoticeStore.getState().notice).toBeNull()
  expect(fake.capture).not.toHaveBeenCalled()
})

test('T-I-24.1.27 a second press while paused replaces the notice with a fresh one and still captures nothing', async () => {
  useFlagStore.setState({ localStatus: 'paused', server: null })
  await flagThisMoment()
  const first = useTransientNoticeStore.getState().notice!
  expect(first).toMatchObject({
    state: 'warning', lead: "Couldn't flag this moment", what: "The journal folder isn't available.",
    text: "Couldn't flag this moment. The journal folder isn't available.",
    link: { label: 'Open settings', target: { screen: 'global', section: 'advanced', anchor: 'optimization-capture-folder' } },
  })
  await flagThisMoment()
  const second = useTransientNoticeStore.getState().notice!
  expect(second.id).toBeGreaterThan(first.id)
  expect({ ...second, id: first.id }).toStrictEqual(first)
  expect(fake.capture).not.toHaveBeenCalled()
  expect(useFlagStore.getState().draft).toBeNull()
})
