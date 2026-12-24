import { afterEach, describe, expect, it, vi } from 'vitest'
import log from './logger'
import { traceWorkspaceWindow } from './workspaceWindowTrace'

vi.mock('./logger', () => ({ default: { info: vi.fn() } }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('workspace window tracing', () => {
  it('is disabled by default', () => {
    vi.stubEnv('CATE_TRACE_WORKSPACE_WINDOWS', undefined)
    traceWorkspaceWindow('window-opened', { windowId: 3 })
    expect(log.info).not.toHaveBeenCalled()
  })

  it('records workspace and window IDs with the activation outcome', () => {
    vi.stubEnv('CATE_TRACE_WORKSPACE_WINDOWS', '1')
    traceWorkspaceWindow('activate', {
      windowId: 3, workspaceId: 'workspace-a', ownerWindowId: 1, outcome: 'forwarded',
    })
    expect(log.info).toHaveBeenCalledWith('[workspace-windows] %s %s', 'activate', JSON.stringify({
      pid: process.pid, windowId: 3, ownerWindowId: 1, outcome: 'forwarded', workspaceId: 'workspace-a',
    }))
  })

  it('omits values that are not workspace IDs', () => {
    vi.stubEnv('CATE_TRACE_WORKSPACE_WINDOWS', '1')
    traceWorkspaceWindow('label', { windowId: 3, workspaceId: '/private/project', hasName: true, hasFolder: true })
    expect(log.info).toHaveBeenCalledWith('[workspace-windows] %s %s', 'label', JSON.stringify({
      pid: process.pid, windowId: 3, hasName: true, hasFolder: true,
    }))
  })
})
