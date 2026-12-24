// Test Plan: map-panel §4.3
import fs from 'fs/promises'
import { readFileSync } from 'fs'
import { parse } from 'yaml'
import { operationFixture, human, agent } from '../maps/operationFixtures'
import { mapOps } from '../maps/mapOps'
import { boardOps } from '../boards/boardOps'
import { createWorkspaceBoardStore } from './registry'
import { createLockStore } from '../locks/lockStore'
import path from 'path'
import { beforeEach, afterEach, describe, expect, it, vi, test } from 'vitest'
import { appendHistory } from './history'
import { actorChanges, handoffState } from './changes'
import { composeBrief, releaseHandoff, type ReleaseDependencies } from './release'
import { makeTestTemp } from '../../test/testTempFolder'

describe('handoff release', () => {
  let folder: string
  const config = { id: 'brd_7fa31c', name: 'orchestration-frameworks', owner: 'agent:owner' }
  const actor = 'human:matt'
  let deps: ReleaseDependencies
  beforeEach(async () => {
    folder = makeTestTemp('release-')
    deps = { actor: id => ({ id, endedAt: null, kind: 'agent' }), spawn: vi.fn(async () => 'agent:fresh'), wakeActor: vi.fn(async () => {}) }
  })
  afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }) })
  const append = (action: string, fields = {}) => appendHistory(folder, { actor, action, ...fields })
  const input = () => ({ kind: 'board' as const, folder, config, actor, records: [], append: (event: { actor: string; action: 'handoff-released'; marker: string; to: string }) => appendHistory(folder, event) })
  it('T-U-5B.3.27 T-U-5B.3.28 T-U-5B.3.32 T-U-5B.3.33 T-U-5B.3.34 seven-card brief is the exact labelled form', () => {
    expect(composeBrief({ kind: 'board', config, actor, at: '2026-09-17T14:22:04Z', cursor: '2026-09-17:412', note: 'Focus on the Auth column — the rest can wait.',
      items: ['crd_8ad73e', 'crd_1f0c22', 'crd_44be91', 'crd_9d2e07', 'crd_02aa15', 'crd_7c3390', 'crd_5e18bb'].map((id, i) => ({ id, title: id, verb: i < 4 ? 'commented' as const : i === 4 ? 'moved' as const : 'added' as const })) })).toBe(`review-released
board:   brd_7fa31c  (orchestration-frameworks)
by:      human:matt
at:      2026-09-17T14:22:04Z
changes: 4 commented, 1 moved, 2 added
cards:   crd_8ad73e, crd_1f0c22, crd_44be91, crd_9d2e07,
         crd_02aa15, crd_7c3390, crd_5e18bb
cursor:  2026-09-17:412   (this release's start — your own marker may be older)
note:    Focus on the Auth column — the rest can wait.
next:    board_changes({ board: "brd_7fa31c" })`)
  })
  it.each(['map', 'board'] as const)('T-U-5B.3.29 T-U-5B.3.30 T-U-5B.3.31 %s lists 25 ids, collapses 26, omits empty note', kind => {
    const brief = (n: number) => composeBrief({ kind, config: { ...config, id: `${kind}_abc123` }, actor, at: '2026-09-16T12:00:00Z', cursor: '2026-09-16:9', note: '', items: Array.from({ length: n }, (_, i) => ({ id: `id${i}`, title: '', verb: 'edited' as const })) })
    expect(brief(25)).toContain('id24')
    expect(brief(25)).not.toContain('omitted')
    expect(brief(26)).toContain(`26 — omitted, call ${kind}_changes`)
    expect(brief(26)).not.toContain('note:')
  })
  it('T-U-5B.3.12 T-U-5B.3.38 T-U-5B.3.41 T-U-5B.3.48 wakes only the owner once, never creates an interrupt or stored message', async () => {
    await append('comment-added', { card: 'crd_one' })
    await append('card-moved', { card: 'crd_two' })
    const result = await releaseHandoff(input(), deps)
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
    expect(deps.wakeActor).toHaveBeenCalledWith(config.owner, expect.stringContaining('board_changes'))
    // Artifacts REQ-029.8 (T-U-062): one marker line keeps the brief out of the chat; the brief after it is the same text as before.
    const [marker, ...brief] = (vi.mocked(deps.wakeActor).mock.calls[0][1]).split('\n')
    expect(marker).toBe(`<cate-release-brief kind="board" id="${config.id}"/>`)
    expect(brief[0]).toBe('review-released')
    expect(brief.slice(0, 3).join('\n')).toBe(composeBrief({ kind: 'board', config, actor, at: brief[3].slice(9), cursor: '', items: [] }).split('\n').slice(0, 3).join('\n'))
    expect(brief[brief.length - 1]).toBe(`next:    board_changes({ board: ${JSON.stringify(config.id)} })`)
    expect(deps.spawn).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
    expect((await actorChanges(folder, config.owner)).events).toHaveLength(2)
    await expect(fs.readdir(folder)).resolves.toStrictEqual(['.history'])
  })
  it('T-U-5B.3.39 spawns silently from recorded role/model and gives the fresh actor its start marker before wake', async () => {
    deps.actor = id => ({ id, endedAt: 123, kind: 'agent' })
    await append('comment-added', { card: 'crd_one' })
    vi.spyOn(deps, 'wakeActor').mockImplementation(async id => { expect((await actorChanges(folder, id)).events).toHaveLength(1) })
    const result = await releaseHandoff({ ...input(), config: { ...config, owner_role: 'researcher', owner_model: 'provider/model' } }, deps)
    expect(deps.spawn).toHaveBeenCalledWith('researcher', 'provider/model', 'board')
    expect(result.to).toBe('agent:fresh')
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
  })
  it('T-U-5B.3.40 asks for missing owner configuration without consuming the pending release', async () => {
    deps.actor = () => undefined
    await append('comment-added', { card: 'crd_one' })
    await expect(releaseHandoff(input(), deps)).rejects.toMatchObject({ code: 'owner-required' })
    expect(deps.wakeActor).not.toHaveBeenCalled()
    expect(deps.spawn).not.toHaveBeenCalled()
  })
  it('T-U-5B.3.23 T-U-5B.3.33 a second release never replaces the older recipient marker', async () => {
    await append('comment-added', { card: 'first' }); await releaseHandoff(input(), deps)
    await append('comment-added', { card: 'second' }); await releaseHandoff(input(), deps)
    expect((await actorChanges(folder, config.owner)).events.map(e => e.card)).toStrictEqual(['first', 'second'])
  })
  it('a failed wake leaves the batch pending for retry', async () => {
    await append('comment-added', { card: 'first' })
    vi.spyOn(deps, 'wakeActor').mockImplementation(async () => { throw new Error('Session closed') })
    await expect(releaseHandoff(input(), deps)).rejects.toThrow('Session closed')
    expect((await handoffState(folder, config.owner, actor, [])).outgoing?.count).toBe(1)
  })

})

test('T-U-5B.3.35 no stored release template or default message in schemas or config round-trips', async () => {
  const forbidden = /release_?template|default_?(?:message|note)|release_?(?:message|note)\s*[?:]/i
  for (const file of ['./release.ts', '../../shared/handoff.ts', '../../shared/maps.ts', '../../shared/boards.ts']) {
    expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).not.toMatch(forbidden)
  }
  const f = await operationFixture()
  const handoff = { actor: (id: string) => ({ id, kind: 'agent' }), spawn: vi.fn(async () => agent.actor.id), wakeActor: vi.fn(async () => {}) }
  const boards = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: f.root, locks: createLockStore(), handoff })
  try {
    await boards.load()
    const board = (await boardOps.create(agent, boards, { name: 'Review' })).board.id
    const card = (await boardOps.add(agent, boards, { board, title: 'Evidence' })).card!
    await mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id })
    const mapPath = path.join(f.found.folder, 'map.yaml')
    const boardPath = path.join(boards.resolveBoard(board).folder, 'board.yaml')
    const before = await Promise.all([mapPath, boardPath].map(async file => parse(await fs.readFile(file, 'utf8'))))
    const note = 'Ephemeral release note, never a default'
    await mapOps.comment(human, f.store, { id: f.a, text: 'Review' })
    await boardOps.comment(human, boards, { card: card.id, text: 'Review' })
    await mapOps.release(human, { ...f.store, handoff }, { map: f.map, to: agent.actor.id, note })
    await boardOps.release(human, boards, { board, note })
    for (const [index, file] of [mapPath, boardPath].entries()) {
      const after = parse(await fs.readFile(file, 'utf8'))
      expect(after).toStrictEqual(before[index])
      expect(JSON.stringify(after)).not.toContain(note)
      expect(Object.keys(after).join(' ')).not.toMatch(/note|message|template/i)
    }
    expect(handoff.wakeActor).toHaveBeenCalledTimes(2)
  } finally { await boards.close(); await f.close() }
})
