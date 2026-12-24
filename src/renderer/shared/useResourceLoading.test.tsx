// @vitest-environment jsdom
import { afterEach, expect, vi, test } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const english = 'Boards require a local workspace folder'
const prefix = "Error invoking remote method 'board:state': BoardError: "
let unmount = () => {}
afterEach(() => { unmount(); vi.unstubAllEnvs(); vi.resetModules() })

/** Renders a board panel's loading state against a board:state invoke that
 *  main rejected. The module graph is fresh each time so the pseudo switch,
 *  read at import, can differ between cases. */
async function shown() {
  vi.resetModules()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { BoardError, shownInWindow } = await import('../../main/nodes/errors')
  const { subscribeToBoardState } = await import('../kanban/boardStore')
  const { useResourceLoading } = await import('./useResourceLoading')
  const { ResourceLoading } = await import('./ResourceLoading')
  const handler = shownInWindow(async (_request: { forDisplay?: boolean }) => { throw new BoardError('bad-args', { key: 'boards:errors.board.localOnly' }) }, value => value.forDisplay === true)
  // What Electron hands the renderer for a rejected invoke.
  const boardState = vi.fn((value: object) => handler(value).catch((error: Error) => { throw new Error(`Error invoking remote method 'board:state': ${error}`) }))
  window.electronAPI = { boardState, onBoardState: () => () => {} } as never
  function Panel() { return <ResourceLoading kind="board" load={useResourceLoading(subscribeToBoardState, 'ws', 'brd_000000')} /> }
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  await act(async () => { root.render(<Panel />); for (let i = 0; i < 20; i++) await Promise.resolve() })
  expect(boardState).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', forDisplay: true })
  await expect(boardState.mock.results[0].value).rejects.toThrow('⟪msg:')
  return host.querySelector('[role="alert"]')?.textContent
}

test('a tagged board state rejection reads exactly as before in the loading state', async () => {
  await expect(shown()).resolves.toBe(prefix + english)
})

test('under the pseudo switch the sentence is bracketed and the technical prefix is not', async () => {
  vi.stubEnv('CATE_I18N_PSEUDO', '1')
  await expect(shown()).resolves.toBe(`${prefix}⟦${english}⟧`)
})
