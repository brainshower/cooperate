// T-U-23.4.34 — the file access given to the agent is the server's (Remote Works Like Local
// REQ-040 AC1–AC3): the server's grants are sent to a joined screen, named as the screen names
// its agents; a grant or removal from the screen in control is kept on the server (a watching
// screen is refused); this computer's grants are never read or changed for a joined workspace.
// Test Plan: remote-works-like-local §4.6.1
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageError } from '../../shared/i18n/messageError'
import { createGrantsService, type ServedGrants } from './grantsServed'
import { inWorkspace } from './servedPaths'

const SERVER_WS = 'server-ws'
const SCREEN_WS = 'ws-joined'
const h = vi.hoisted(() => ({ route: 'joined' as 'joined' | 'older' | 'local', ask: null as null | ((method: string, args: unknown[]) => Promise<unknown>) }))

// This computer's own grants: never touched for a joined workspace.
const localGrants = vi.hoisted(() => ({ attachmentGrants: vi.fn(() => ({})), saveAttachmentGrants: vi.fn(), allAttachmentGrants: vi.fn(() => ({})), removeAttachmentGrant: vi.fn() }))
vi.mock(import('../externalAttachmentGrants'), () => localGrants)
vi.mock(import('./workspaceDataRoute'), () => ({
  servedAsk: (workspaceId: string) => {
    if (workspaceId !== SCREEN_WS || h.route === 'local') return null
    if (h.route === 'older') return async () => { throw new MessageError({ key: 'main:serve.workspaceData.grantsNeedUpdate', params: { server: 'home-mac.local' } }, 'server-older') }
    // As the real route does: the answer in this app's workspace terms.
    return async (method: string, args: unknown[]) => inWorkspace(await h.ask!(method, args), SCREEN_WS)
  },
}))

const { joinedGrants, grantOnServer, removeOnServer } = await import('./joinedGrants')

let inControl = true
function server() {
  const kept: Record<string, string[]> = {
    [`cate-agent:${SERVER_WS}:cate-direct:chat-1`]: ['/Users/sam/Documents/brief.pdf'],
    'cate-agent:other-ws:cate-direct:chat-9': ['/Users/sam/private.txt'],
  }
  const grants: ServedGrants = {
    async list() { return kept },
    async grant(actorId, files) {
      if (files.some(file => !file.startsWith('/Users/sam/'))) throw new Error('That file is no longer on the server')
      kept[actorId] = [...kept[actorId] ?? [], ...files]
    },
    async remove(actorId, file) { kept[actorId] = (kept[actorId] ?? []).filter(entry => entry !== file) },
  }
  const service = createGrantsService({ grants, here: async () => ({ id: SERVER_WS }), mayChange: () => inControl })
  return { kept, ask: (method: string, args: unknown[]) => service.call(method, args) }
}

let srv: ReturnType<typeof server>
beforeEach(() => {
  srv = server()
  h.ask = srv.ask
  h.route = 'joined'
  inControl = true
  for (const fn of Object.values(localGrants)) fn.mockClear()
})

describe('T-U-23.4.34 the agent\'s file access on a joined screen', () => {
  it('the server\'s grants for the workspace\'s agents are sent, named as the screen names them (AC1)', async () => {
    await expect(joinedGrants(SCREEN_WS)).resolves.toStrictEqual({ attachments: [{ actorId: `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, files: ['/Users/sam/Documents/brief.pdf'] }] })
    expect(localGrants.allAttachmentGrants).not.toHaveBeenCalled()
  })

  it('a grant and a removal from the screen in control are kept on the server (AC2)', async () => {
    await expect(grantOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, ['/Users/sam/Documents/plan.md'])).resolves.toBe(true)
    expect(srv.kept[`cate-agent:${SERVER_WS}:cate-direct:chat-1`]).toStrictEqual(['/Users/sam/Documents/brief.pdf', '/Users/sam/Documents/plan.md'])
    await expect(removeOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, '/Users/sam/Documents/brief.pdf')).resolves.toBe(true)
    expect(srv.kept[`cate-agent:${SERVER_WS}:cate-direct:chat-1`]).toStrictEqual(['/Users/sam/Documents/plan.md'])
    expect(localGrants.saveAttachmentGrants).not.toHaveBeenCalled()
    expect(localGrants.removeAttachmentGrant).not.toHaveBeenCalled()
  })

  it('a watching screen is refused; another workspace\'s agent and a file the server refuses change nothing', async () => {
    inControl = false
    await expect(grantOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, ['/Users/sam/a.md'])).rejects.toMatchObject({ code: 'not-in-control' })
    await expect(removeOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, '/Users/sam/Documents/brief.pdf')).rejects.toMatchObject({ code: 'not-in-control' })
    inControl = true
    await expect(grantOnServer(SCREEN_WS, 'cate-agent:other-ws:cate-direct:chat-9', ['/Users/sam/a.md'])).rejects.toMatchObject({ code: 'bad-args' })
    await expect(grantOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, ['/etc/hosts'])).rejects.toMatchObject({ code: 'bad-args' })
    expect(srv.kept[`cate-agent:${SERVER_WS}:cate-direct:chat-1`]).toStrictEqual(['/Users/sam/Documents/brief.pdf'])
    expect(srv.kept['cate-agent:other-ws:cate-direct:chat-9']).toStrictEqual(['/Users/sam/private.txt'])
  })

  it('an older server says so; this computer\'s grants are never used in its place (AC3)', async () => {
    h.route = 'older'
    await expect(joinedGrants(SCREEN_WS)).rejects.toThrow(/Update CoOperate on home-mac.local/)
    await expect(grantOnServer(SCREEN_WS, `cate-agent:${SCREEN_WS}:cate-direct:chat-1`, ['/Users/sam/a.md'])).rejects.toThrow(/Update CoOperate/)
    for (const fn of Object.values(localGrants)) expect(fn).not.toHaveBeenCalled()
  })

  it('a workspace of this computer has no server grants to ask', async () => {
    await expect(joinedGrants('ws-local')).resolves.toBeNull()
    await expect(grantOnServer('ws-local', 'cate-agent:ws-local:cate-direct:c', ['/a'])).resolves.toBe(false)
  })
})
