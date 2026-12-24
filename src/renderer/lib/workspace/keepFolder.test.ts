// Keep / Move on a joined screen (REQ-036 AC2, AC3): the joined workspace's folders,
// read through the server, starting where the local dialog does, answered relative
// to the workspace.
// Test Plan: remote-works-like-local §4.5.16
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { formatLocator } from '../../../shared/runtimeLocator'
import { folderToOpen, pickJoinedFolder, registerJoinedWorkspaces, relativeFolder, useKeepFolderRequest, workspaceFolderSource } from './keepFolder'

const ROOT = formatLocator({ runtimeId: 'srv-1', path: '/home/sam/website-redesign' })
const node = (name: string, isDirectory = true) => ({ name, path: `x/${name}`, isDirectory, isExpanded: false, children: [], fileExtension: '' })

let readDir: ReturnType<typeof vi.fn>
let mkdir: ReturnType<typeof vi.fn>

beforeEach(() => {
  readDir = vi.fn(async (path: string) => {
    if (path === ROOT) return [node('plans'), node('.cooperate'), node('artifacts'), node('notes.md', false)]
    if (path.endsWith('/plans')) return [node('q3')]
    throw new Error('not found')
  })
  mkdir = vi.fn(async () => undefined)
  vi.stubGlobal('window', { electronAPI: { fsReadDir: readDir, fsMkdir: mkdir } })
})

describe('T-I-23.4.30 the joined workspace\'s folders for Keep / Move', () => {
  it('an artifact starts in artifacts/, an item at the workspace\'s top; the workspace is read through its own id', async () => {
    await expect(workspaceFolderSource('ws', ROOT, 'artifacts').start()).resolves.toStrictEqual({ ok: true, folder: '/artifacts' })
    await expect(workspaceFolderSource('ws', ROOT, 'root').start()).resolves.toStrictEqual({ ok: true, folder: '/' })
    expect(readDir).toHaveBeenCalledWith(ROOT, 'ws')
  })

  it('an artifact starts at the top when the workspace has no artifacts/ yet', async () => {
    readDir.mockResolvedValueOnce([node('plans')])
    await expect(workspaceFolderSource('ws', ROOT, 'artifacts').start()).resolves.toStrictEqual({ ok: true, folder: '/' })
  })

  it('lists folders only, hidden ones left out, sorted; a folder inside is read at its own path', async () => {
    const source = workspaceFolderSource('ws', ROOT, 'root')
    await expect(source.list('/')).resolves.toStrictEqual({ ok: true, folders: [
      { name: 'artifacts', path: '/artifacts', hasWorkspace: false },
      { name: 'plans', path: '/plans', hasWorkspace: false },
    ] })
    await expect(source.list('/plans')).resolves.toStrictEqual({ ok: true, folders: [{ name: 'q3', path: '/plans/q3', hasWorkspace: false }] })
    expect(readDir).toHaveBeenLastCalledWith(`${ROOT}/plans`, 'ws')
  })

  it('a folder that can\'t be read is said, not thrown', async () => {
    await expect(workspaceFolderSource('ws', ROOT, 'root').list('/gone')).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
  })

  it('New Folder makes it through the server; a taken or bad name, or a refused write, is said', async () => {
    const source = workspaceFolderSource('ws', ROOT, 'root')
    await expect(source.makeFolder!('/plans', 'q4')).resolves.toStrictEqual({ ok: true, path: '/plans/q4' })
    expect(mkdir).toHaveBeenCalledWith(`${ROOT}/plans/q4`, 'ws')
    await expect(source.makeFolder!('/plans', 'q3')).resolves.toStrictEqual({ ok: false, reason: 'exists' })
    await expect(source.makeFolder!('/', '../escape')).resolves.toStrictEqual({ ok: false, reason: 'bad-name' })
    mkdir.mockRejectedValueOnce(new Error('EACCES'))
    await expect(source.makeFolder!('/', 'locked')).resolves.toStrictEqual({ ok: false, reason: 'cant-write' })
  })

  it('the folder chosen is answered relative to the workspace', () => {
    expect(relativeFolder('/plans/q3')).toBe('plans/q3')
    expect(relativeFolder('/artifacts')).toBe('artifacts')
  })
})

describe('T-I-23.4.30 Keep / Move asks the window\'s host for a joined workspace\'s folder', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: { fsReadDir: readDir, fsMkdir: mkdir, serveJoinedServer: vi.fn(async () => ({ server: 'studio.local' })) } })
    registerJoinedWorkspaces(id => id === 'joined' ? { rootPath: ROOT, name: 'website-redesign' } : null)
    useKeepFolderRequest.setState({ request: null })
  })

  it('a workspace not joined asks nothing', async () => {
    await expect(pickJoinedFolder('local', 'root')).resolves.toBeNull()
    expect(useKeepFolderRequest.getState().request).toBeNull()
  })

  it('a joined one shows the browser named for the workspace and its server, and answers the folder chosen', async () => {
    const picked = pickJoinedFolder('joined', 'artifacts')
    await vi.waitFor(() => expect(useKeepFolderRequest.getState().request).not.toBeNull())
    const request = useKeepFolderRequest.getState().request!
    expect({ workspace: request.workspaceName, server: request.server }).toStrictEqual({ workspace: 'website-redesign', server: 'studio.local' })
    await expect(request.source.start()).resolves.toStrictEqual({ ok: true, folder: '/artifacts' })
    request.resolve('plans/q3')
    await expect(picked).resolves.toBe('plans/q3')
  })

  it('a second ask while one is open cancels the first: it changes nothing', async () => {
    const first = pickJoinedFolder('joined', 'root')
    await vi.waitFor(() => expect(useKeepFolderRequest.getState().request).not.toBeNull())
    const second = pickJoinedFolder('joined', 'root')
    await expect(first).resolves.toBeNull()
    await vi.waitFor(() => expect(useKeepFolderRequest.getState().request?.resolve).toBeDefined())
    useKeepFolderRequest.getState().request!.resolve(null)
    await expect(second).resolves.toBeNull()
  })

  it('Open board / map from folder: elsewhere main\'s dialog asks; on a joined screen the browser chooses, at the workspace\'s top', async () => {
    await expect(folderToOpen('local')).resolves.toStrictEqual({})
    expect(useKeepFolderRequest.getState().request).toBeNull()
    const chosen = folderToOpen('joined')
    await vi.waitFor(() => expect(useKeepFolderRequest.getState().request).not.toBeNull())
    await expect(useKeepFolderRequest.getState().request!.source.start()).resolves.toStrictEqual({ ok: true, folder: '/' })
    useKeepFolderRequest.getState().request!.resolve('plans/q3')
    await expect(chosen).resolves.toStrictEqual({ path: 'plans/q3' })
  })

  it('Open board / map from folder: cancelling the browser opens nothing', async () => {
    const chosen = folderToOpen('joined')
    await vi.waitFor(() => expect(useKeepFolderRequest.getState().request).not.toBeNull())
    useKeepFolderRequest.getState().request!.resolve(null)
    await expect(chosen).resolves.toBeNull()
  })
})
