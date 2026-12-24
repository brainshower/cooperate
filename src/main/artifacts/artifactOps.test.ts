import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { createArtifactStore, type ArtifactStore } from './artifactStore'
import { requestedSize, runArtifactOperation, type ArtifactCaller, type ArtifactOpsDeps } from './artifactOps'
import { makeTestTemp } from '../../test/testTempFolder'

let workspace: string
let store: ArtifactStore
let deps: ArtifactOpsDeps & { opened: string[]; open: Set<string> }
const chat: ArtifactCaller = { actorId: 'actor-chat-1', chat: true }
const cli: ArtifactCaller = { actorId: 'actor-terminal', chat: false }
const theme = { type: 'dark' as const, vars: { '--background': '#000000' } }

beforeEach(async () => {
  workspace = makeTestTemp('artifact-ops-')
  store = createArtifactStore({ workspacePath: workspace, logger: { error: () => undefined, warn: () => undefined } })
  store.load()
  const opened: string[] = []
  const open = new Set<string>()
  deps = {
    opened, open,
    isOpen: id => open.has(id),
    openViewer: id => { opened.push(id) },
    frameTheme: value => value === undefined || value === 'light' || value === 'dark' || value === 'nord' ? theme : null,
    screenshot: vi.fn(async ({ width, outPath }) => ({ path: outPath, width, height: 300, errors: [], loadFailures: [], outline: 'h1 Hello', timedOut: false })),
    screenshotPath: id => path.join(workspace, 'shots', `${id}.png`),
    touched: vi.fn(),
  }
})
afterEach(async () => { await store.close(); await fs.rm(workspace, { recursive: true, force: true }) })

const run = (caller: ArtifactCaller, op: string, args: unknown) => runArtifactOperation(store, caller, op, args, deps)
async function created(label = 'Vendor comparison', caller = chat) {
  const result = await run(caller, 'create', { label }) as { id: string }
  return result.id
}

describe('create', () => {
  it('returns id, label and workspace-relative folder and file', async () => {
    const result = await run(chat, 'create', { label: 'Vendor comparison', kind: 'html' })
    expect(result).toMatchObject({ ok: true, label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', file: '.cooperate/artifacts/vendor-comparison/artifact.html' })
    expect((result as { id: string }).id).toMatch(/^art_[0-9a-f]{6}$/)
  })

  it('T-U-028 records the creator chat from a chat caller and null from a CLI caller', async () => {
    const fromChat = await created('One', chat)
    const fromCli = await created('Two', cli)
    expect(store.get(fromChat).creatorChat).toBe('actor-chat-1')
    expect(store.get(fromCli).creatorChat).toBeNull()
  })

  it('T-U-019 stores a requested size, clamps an out-of-range one and ignores an invalid one with a warning', async () => {
    const sized = await run(chat, 'create', { label: 'Sized', width: 500, height: 400 }) as { id: string; warnings?: string[] }
    expect(store.get(sized.id).size).toStrictEqual({ width: 500, height: 400 })
    expect(sized.warnings).toBeUndefined()
    const large = await run(chat, 'create', { label: 'Large', width: 2100, height: 1500 }) as { id: string; warnings?: string[] }
    expect(store.get(large.id).size).toStrictEqual({ width: 2100, height: 1500 })
    expect(large.warnings).toBeUndefined()
    const clamped = await run(chat, 'create', { label: 'Huge', width: 5000, height: 100 }) as { id: string; warnings?: string[] }
    expect(store.get(clamped.id).size).toStrictEqual({ width: 5000, height: 280 })
    expect(clamped.warnings?.[0]).toMatch(/Clamped/)
    const invalid = await run(chat, 'create', { label: 'Odd', width: 'wide', height: 400 }) as { id: string; warnings?: string[] }
    expect(store.get(invalid.id).size).toBeNull()
    expect(invalid.warnings?.[0]).toMatch(/Ignored/)
  })

  it('T-U-019 requestedSize treats a missing half as invalid', () => {
    expect(requestedSize({ width: 600 })).toMatchObject({ size: null })
    expect(requestedSize({ width: Infinity, height: 500 })).toMatchObject({ size: null })
    expect(requestedSize({})).toStrictEqual({ size: null, warnings: [] })
  })

  it('fails with invalid-label, invalid-folder or invalid-kind', async () => {
    await expect(run(chat, 'create', { label: ' ' })).resolves.toMatchObject({ ok: false, code: 'invalid-label' })
    await expect(run(chat, 'create', { label: 'A', folder: 'A B' })).resolves.toMatchObject({ ok: false, code: 'invalid-folder' })
    await expect(run(chat, 'create', { label: 'A', kind: 'svg' })).resolves.toMatchObject({ ok: false, code: 'invalid-kind' })
  })
})

describe('opening rules', () => {
  it('T-U-024 create opens nothing', async () => {
    await created()
    expect(deps.opened).toStrictEqual([])
  })

  it('T-U-024 open with no ready version marks the file ready and opens the viewer', async () => {
    const id = await created()
    expect(store.get(id).readyHash).toBeNull()
    await expect(run(chat, 'open', { artifact: id })).resolves.toStrictEqual({ ok: true, id, label: 'Vendor comparison', opened: true })
    expect(store.get(id).readyHash).not.toBeNull()
    expect(deps.opened).toStrictEqual([id])
  })

  it('T-U-024 open on an artifact whose file changed after its ready version marks the new file ready', async () => {
    const id = await created()
    await fs.writeFile(store.filePath(id), 'ready A')
    await run(chat, 'show', { artifact: id })
    await fs.writeFile(store.filePath(id), 'unready B')
    expect((await store.readyText(id))?.text).toBe('ready A')
    await expect(run(chat, 'open', { artifact: id })).resolves.toStrictEqual({ ok: true, id, label: 'Vendor comparison', opened: true })
    expect((await store.readyText(id))?.text).toBe('unready B')
    expect(deps.opened).toStrictEqual([id])
  })

  it('T-U-024 open on an unchanged artifact keeps its ready version and writes nothing', async () => {
    const id = await created()
    await fs.writeFile(store.filePath(id), 'ready A')
    await run(chat, 'show', { artifact: id })
    const before = store.get(id)
    const changes = vi.fn()
    store.subscribe(changes)
    await run(chat, 'open', { artifact: id })
    expect(store.get(id)).toMatchObject({ readyHash: before.readyHash, readyAt: before.readyAt })
    expect(changes).not.toHaveBeenCalled()
    expect(deps.opened).toStrictEqual([id])
  })

  it('T-U-024 open by a CLI caller marks the changed file ready too', async () => {
    const id = await created()
    await run(chat, 'show', { artifact: id })
    await fs.writeFile(store.filePath(id), 'edited by hand')
    await run(cli, 'open', { artifact: id })
    expect((await store.readyText(id))?.text).toBe('edited by hand')
  })

  it('T-U-024 show on a closed artifact marks it ready and opens nothing', async () => {
    const id = await created()
    const result = await run(chat, 'show', { artifact: id })
    expect(result).toStrictEqual({ ok: true, id, label: 'Vendor comparison', readyAt: expect.any(String) })
    expect(store.get(id).readyHash).not.toBeNull()
    expect(deps.opened).toStrictEqual([])
  })

  it('T-U-024 open, show and rename on an unknown artifact fail with not-found', async () => {
    for (const op of ['open', 'show', 'rename', 'screenshot', 'changes']) {
      await expect(run(chat, op, { artifact: 'missing-one', label: 'x' })).resolves.toMatchObject({ ok: false, code: 'not-found' })
    }
    expect(deps.opened).toStrictEqual([])
  })

  it('open on an artifact whose folder is gone fails with not-found', async () => {
    const id = await created()
    await fs.rm(path.dirname(store.filePath(id)), { recursive: true })
    await expect(run(chat, 'open', { artifact: id })).resolves.toMatchObject({ ok: false, code: 'not-found' })
  })

  it('records that the caller worked with the artifact', async () => {
    const id = await created()
    await run(chat, 'show', { artifact: id })
    expect(deps.touched).toHaveBeenCalledWith(id)
  })
})

describe('list and addressing', () => {
  it('T-U-031 list returns every artifact with the summary fields, including open', async () => {
    const a = await created('First')
    const b = await created('Second', cli)
    deps.open.add(b)
    await run(chat, 'show', { artifact: a })
    const result = await run(chat, 'list', {}) as { artifacts: Array<Record<string, unknown>> }
    expect(result.artifacts).toHaveLength(2)
    const first = result.artifacts.find(item => item.id === a)!
    expect(Object.keys(first).sort()).toStrictEqual(['createdAt', 'creatorChat', 'file', 'folder', 'id', 'kept', 'kind', 'label', 'open', 'ready', 'updatedAt'].sort())
    expect(first).toMatchObject({ label: 'First', ready: true, open: false })
    expect(result.artifacts.find(item => item.id === b)).toMatchObject({ ready: false, open: true, creatorChat: null })
  })

  it('T-U-031 every operation takes an id or a folder name', async () => {
    const id = await created('Tip calculator')
    await expect(run(chat, 'rename', { artifact: 'tip-calculator', label: 'Tips' })).resolves.toStrictEqual({ ok: true, id, label: 'Tips' })
    await expect(run(chat, 'show', { artifact: 'tip-calculator' })).resolves.toMatchObject({ ok: true, id })
  })

  it('rename refuses an empty label and keeps the old one', async () => {
    const id = await created('Keep me')
    await expect(run(chat, 'rename', { artifact: id, label: '  ' })).resolves.toMatchObject({ ok: false, code: 'invalid-label' })
    expect(store.get(id).label).toBe('Keep me')
  })

  it('rejects unknown operations, including delete (agents cannot delete)', async () => {
    await expect(run(chat, 'delete', { artifact: 'x' })).resolves.toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-I-012 changes returns null until the user has sent something, then what they sent', async () => {
    const id = await created()
    await expect(run(chat, 'changes', { artifact: id })).resolves.toStrictEqual({ ok: true, changes: null })
    const sent = { sentAt: '2026-11-11T14:02:00.000Z', note: 'Ravi confirmed the review', baseline: { tasks: [{ done: false }] }, delta: [{ op: 'replace', path: '/tasks/0/done', value: true }] }
    await fs.writeFile(path.join(path.dirname(store.filePath(id)), 'changes.json'), JSON.stringify(sent))
    await expect(run(chat, 'changes', { artifact: id })).resolves.toStrictEqual({ ok: true, changes: sent })
    // By folder name too, and for any caller.
    await expect(run(cli, 'changes', { artifact: 'vendor-comparison' })).resolves.toStrictEqual({ ok: true, changes: sent })
  })

  it('T-I-012 changes is null for a file that is not what Send writes, and not-found for an unknown artifact', async () => {
    const id = await created()
    await fs.writeFile(path.join(path.dirname(store.filePath(id)), 'changes.json'), '{"note":"x"')
    await expect(run(chat, 'changes', { artifact: id })).resolves.toStrictEqual({ ok: true, changes: null })
    await expect(run(chat, 'changes', { artifact: 'art_000000' })).resolves.toMatchObject({ ok: false, code: 'not-found' })
  })
})

describe('the creator chat (REQ-024)', () => {
  const other: ArtifactCaller = { actorId: 'actor-chat-2', chat: true }

  it('T-U-051 creatorChat does not change when another chat opens, shows, renames, screenshots or lists the artifact', async () => {
    const id = await created('Vendor comparison', chat)
    await fs.writeFile(store.filePath(id), 'export default () => <p>changed by another chat</p>')
    for (const [operation, args] of [
      ['open', { artifact: id }], ['show', { artifact: id }], ['rename', { artifact: id, label: 'Renamed by another chat' }],
      ['screenshot', { artifact: id }], ['changes', { artifact: id }], ['list', {}],
    ] as const) {
      await expect(run(other, operation, args), operation).resolves.toMatchObject({ ok: true })
      expect(store.get(id).creatorChat, operation).toBe('actor-chat-1')
    }
    // A CLI caller (no chat) changes nothing either.
    await fs.writeFile(store.filePath(id), 'export default () => <p>changed from a terminal</p>')
    await run(cli, 'show', { artifact: id })
    expect(store.get(id).creatorChat).toBe('actor-chat-1')
    expect((await run(other, 'list', {}) as { artifacts: Array<{ creatorChat: string | null }> }).artifacts[0].creatorChat).toBe('actor-chat-1')
  })

  it('T-U-051 an artifact made from a terminal has no creator chat, and a chat working with it does not become one', async () => {
    const id = await created('From a terminal', cli)
    await run(chat, 'open', { artifact: id })
    await run(chat, 'show', { artifact: id })
    expect(store.get(id).creatorChat).toBeNull()
  })

  it('T-U-051 no host operation sets the creator chat', async () => {
    const id = await created()
    for (const operation of ['setCreatorChat', 'relocate', 'keep', 'move', 'remove', 'delete', 'export']) {
      await expect(run(other, operation, { artifact: id, actorId: 'actor-chat-2' }), operation).resolves.toMatchObject({ ok: false, code: 'bad-args' })
    }
    expect(store.get(id).creatorChat).toBe('actor-chat-1')
    expect(store.has(id)).toBe(true)
  })
})

describe('screenshot', () => {
  it('renders the latest file at the default width in the active theme', async () => {
    const id = await created()
    await fs.writeFile(store.filePath(id), 'export default () => <h1>Hello</h1>')
    const result = await run(chat, 'screenshot', { artifact: id }) as { path: string; width: number }
    expect(deps.screenshot).toHaveBeenCalledWith(expect.objectContaining({ text: 'export default () => <h1>Hello</h1>', width: 720, theme, kind: 'jsx' }))
    expect(result).toMatchObject({ ok: true, width: 720, path: path.join(workspace, 'shots', `${id}.png`) })
    expect(deps.opened).toStrictEqual([])
    expect(store.get(id).readyHash).toBeNull()
  })

  it('passes a chosen width, theme and output path', async () => {
    const id = await created()
    await run(chat, 'screenshot', { artifact: id, width: 420, theme: 'light', out: 'out/shot.png' })
    expect(deps.screenshot).toHaveBeenCalledWith(expect.objectContaining({ width: 420, outPath: path.join(workspace, 'out/shot.png') }))
  })

  it('refuses an invalid width or an unknown theme', async () => {
    const id = await created()
    for (const width of [10, 99999, 1.5, '420']) await expect(run(chat, 'screenshot', { artifact: id, width })).resolves.toMatchObject({ ok: false, code: 'invalid-width' })
    await expect(run(chat, 'screenshot', { artifact: id, theme: 'no-such-theme' })).resolves.toMatchObject({ ok: false, code: 'invalid-theme' })
    expect(deps.screenshot).not.toHaveBeenCalled()
  })
})
