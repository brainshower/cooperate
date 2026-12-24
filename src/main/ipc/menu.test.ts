import { expect, vi, test } from 'vitest'
import { MENU_SHOW_CONTEXT } from '../../shared/ipc-channels'
import { registerHandlers } from './menu'

const { handle, buildFromTemplate } = vi.hoisted(() => ({
  handle: vi.fn(),
  buildFromTemplate: vi.fn(),
}))

vi.mock('electron', () => ({ ipcMain: { handle }, Menu: { buildFromTemplate } }))
vi.mock('../menu', () => ({}))
vi.mock('../windowRegistry', () => ({ windowFromEvent: () => ({}), windowForPopup: () => ({}) }))

test('escapes literal ampersands in native context menu labels at every level', async () => {
  registerHandlers()
  const show = handle.mock.calls.find(([channel]) => channel === MENU_SHOW_CONTEXT)![1]
  buildFromTemplate.mockImplementation((items) => ({
    popup({ callback }: { callback: () => void }) {
      items[0].submenu[0].click()
      callback()
    },
  }))
  const chosen = await show({}, [{
    label: 'Apps & Extensions',
    submenu: [{ id: 'board', label: 'Board' }, { label: 'A&B & C' }],
  }])

  const [apps] = buildFromTemplate.mock.calls[0][0]
  expect(apps.label).toBe('Apps && Extensions')
  expect(apps.submenu[0].label).toBe('Board')
  expect(apps.submenu[1].label).toBe('A&&B && C')
  expect(chosen).toBe('board')
})
