// Panel commands — workspace control and intentional keyboard handoff
// @vitest-environment jsdom
// NO-TRACE: The explicit new-panel shortcut is a user-directed keyboard handoff.
// T-U-23.2.19 (screen side, step 17b) — Always-On Server REQ-020 AC2. Test Plan §4.5.2:
// always-on-server
// What starts outside the workspace area but changes it: a new terminal from the menu
// or a shortcut, New chat in the sidebar (runAction 'newAgent'), and a file opened
// from the tree. While another screen is in control nothing is made and the strip
// nudges; view-only actions (zoom) still run; in control, they go.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { runAction } from './runAction'
import { useAppStore } from '../stores/appStore'
import { openExplorerFiles } from '../sidebar/openExplorerFiles'
import { resetWorkspaceControlForTests, useControlStore } from './workspace/workspaceControl'

const ROOT = '/tmp/control-actions'
const createTerminal = vi.fn<ReturnType<typeof useAppStore.getState>['createTerminal']>(() => 'term-1')
const createCateAgent = vi.fn<ReturnType<typeof useAppStore.getState>['createCateAgent']>(() => 'chat-1')
const createBrowser = vi.fn<ReturnType<typeof useAppStore.getState>['createBrowser']>(() => 'browser-1')
const createEditor = vi.fn<ReturnType<typeof useAppStore.getState>['createEditor']>(() => 'ed-1')

beforeEach(() => {
  resetWorkspaceControlForTests()
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{ id: 'ws', rootPath: ROOT, name: 'Project', panels: {} } as never],
    createTerminal, createCateAgent, createEditor, createBrowser,
  } as never)
  for (const fn of [createTerminal, createCateAgent, createEditor, createBrowser]) fn.mockClear()
})
afterEach(() => resetWorkspaceControlForTests())

test('watching: a new terminal (menu or shortcut), New chat and a file from the tree make nothing and nudge', async () => {
  useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Work Laptop', lost: false })
  await runAction('newTerminal')
  await runAction('newAgent')
  await openExplorerFiles('ws', [`${ROOT}/notes.md`])
  expect(createTerminal).not.toHaveBeenCalled()
  expect(createCateAgent).not.toHaveBeenCalled()
  expect(createEditor).not.toHaveBeenCalled()
  expect(useControlStore.getState().nudge?.rootPath).toBe(ROOT)
})

test('in control: a new terminal and New chat are made', async () => {
  useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false })
  await runAction('newTerminal')
  await runAction('newAgent')
  expect(createTerminal).toHaveBeenCalledExactlyOnceWith('ws', undefined, undefined, undefined, undefined)
  expect(createCateAgent).toHaveBeenCalledExactlyOnceWith('ws', undefined, undefined)
  expect(useControlStore.getState().nudge).toBeNull()
})

test.each(['newTerminal', 'newEditor', 'newBrowser'] as const)('%s releases the current draft for the requested panel', async action => {
  const draft = document.createElement('textarea')
  document.body.append(draft)
  try {
    draft.focus()
    expect(document.activeElement).toBe(draft)
    await runAction(action)
    expect(document.activeElement).not.toBe(draft)
  } finally {
    draft.remove()
  }
})
