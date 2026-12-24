// Test Plans: phase-3-attribution §4.1, phase-2-actors-and-ownership §4.1, phase-2-actors-and-ownership §4.5, phase-5-multi-agent-research §4.2
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, test } from 'vitest'
import { AGENTS } from '../shared/agents'
import { cateAgentEndpointKey } from '../shared/actorIds'
import { ACCENT_COLORS, HUMAN_ACTOR_COLOR } from '../shared/colors'
import type { Actor } from '../shared/types'
import { createActorCapabilityStore } from './actorCapabilityStore'
import { actorActivity } from './actorActivity'
import { createActorStore, isActor } from './actorStore'
import { messageText } from '../shared/i18n'
import { refOf } from '../shared/i18n/messageError'
import { makeTestTemp } from '../test/testTempFolder'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = makeTestTemp('actors-')
  tempDirs.push(dir)
  return dir
}

function storesAt(dir = tempDir()) {
  let sequence = 0
  const capabilityStore = createActorCapabilityStore({ dir })
  const actorStore = createActorStore({
    dir,
    now: () => '2026-08-26T12:00:00.000Z',
    uuid: () => `uuid-${++sequence}`,
    capabilityStore,
  })
  return { actorStore, capabilityStore }
}

function storeAt(dir = tempDir()) {
  return storesAt(dir).actorStore
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Phase 2.1 actor store', () => {
  it('T-U-3.1.01 requires Actor.color in the shared in-memory type', () => {
    // If Actor.color ever becomes optional, typecheck fails on the now-unused
    // expectation instead of letting this runtime test silently keep passing.
    // @ts-expect-error Phase 3.1 requires every Actor literal to carry colour.
    const actorWithoutColor: Actor = {
      id: 'agent:missing-color', displayName: 'Missing', kind: 'agent', createdAt: 'now',
    }
    expect(actorWithoutColor).not.toHaveProperty('color')
  })

  it('T-U-2.1.01 stores the Actor identity shape', () => {
    const actor = storeAt().registerTerminalAgent('codex', 'client-1')
    expect(actor).toEqual({
      id: 'agent:codex:client-1',
      displayName: 'Codex',
      kind: 'agent',
      color: ACCENT_COLORS[1],
      createdAt: '2026-08-26T12:00:00.000Z',
    })
  })

  it('T-U-2.5.12 terminal actor registration accepts a unique creation display name', () => {
    const store = storeAt()
    expect(store.registerTerminalAgent('codex', 'named-session', 'Researcher').displayName)
      .toBe('Researcher')
    expect(() => store.registerTerminalAgent('claude-code', 'other-session', 'researcher'))
      .toThrow(/already taken/)
  })

  it('T-U-2.5.22 pi creation applies the same case-insensitive actor-name uniqueness check', () => {
    const store = storeAt()
    expect(store.registerPi('workspace', 'panel-a', 'Planner').displayName).toBe('Planner')
    expect(() => store.registerPi('workspace', 'panel-b', 'planner')).toThrow(/already taken/)
  })

  it('T-U-2.5.26 endActor terminates every binding for the target actor id', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'primary-session')
    store.bind('primary-session', actor.id)
    store.bind('secondary-session', actor.id)

    store.endActor(actor.id)

    expect(store.getActor(actor.id)?.endedAt).toBe('2026-08-26T12:00:00.000Z')
    expect(store.actorForSession('primary-session')).toBeUndefined()
    expect(store.actorForSession('secondary-session')).toBeUndefined()
  })

  it('T-U-2.1.02 round-trips an actor through a restarted store', () => {
    const dir = tempDir()
    const first = storeAt(dir)
    const actor = first.registerTerminalAgent('codex', 'client-1')
    first.flushSync()

    const restarted = storeAt(dir)
    expect(restarted.getActor(actor.id)).toEqual(actor)
  })

  it('T-U-2.1.28 creates self-describing ids for every Phase 2 actor kind', () => {
    const store = storeAt()
    const human = store.bootstrapHuman('matt')
    const terminal = store.registerTerminalAgent('claude-code', 'client-1')
    const pi = store.registerPi('workspace-1', 'panel-1')

    expect(human.id).toMatch(/^human:[a-zA-Z0-9-]+$/)
    expect(terminal.id).toMatch(/^agent:claude-code:[a-zA-Z0-9-]+$/)
    expect(pi.id).toMatch(/^cate-agent:.+:.+$/)
    expect(AGENTS.some((agent) => terminal.id.startsWith(`agent:${agent.id}:`))).toBe(true)
  })

  it('T-U-2.1.03 keeps an actor id stable across rename', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    store.renameSelf('client-1', 'Researcher')
    expect(store.getActor(actor.id)?.id).toBe('agent:codex:client-1')
  })

  it('T-U-2.1.04 mutates displayName without changing id', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    expect(store.renameSelf('client-1', 'Researcher')).toMatchObject({
      id: actor.id,
      displayName: 'Researcher',
    })
  })

  it('T-U-2.1.05 admits multiple agents and humans', () => {
    const store = storeAt()
    store.register({ id: 'human:a', displayName: 'Matt', kind: 'human' })
    store.register({ id: 'human:b', displayName: 'Alex', kind: 'human' })
    store.registerTerminalAgent('claude-code', 'a')
    store.registerTerminalAgent('codex', 'b')
    store.registerPi('workspace', 'panel')
    expect(store.listActors()).toHaveLength(5)
    expect(store.listActors().filter((actor) => actor.kind === 'human')).toHaveLength(2)
  })

  it('T-U-2.1.06 does not put an agentId field on Actor', () => {
    const typesSource = fs.readFileSync(path.join(__dirname, '..', 'shared', 'types.ts'), 'utf8')
    const actorDeclaration = /export interface Actor\s*\{([\s\S]*?)\n\}/.exec(typesSource)?.[1]
    expect(actorDeclaration).toBeDefined()
    expect(actorDeclaration).not.toMatch(/\bagentId\s*:/)
  })

  it('T-U-2.1.07 resolves default agent display names', () => {
    const store = storeAt()
    expect(store.registerTerminalAgent('claude-code', 'a').displayName).toBe('Claude Code')
    expect(store.registerTerminalAgent('codex', 'b').displayName).toBe('Codex')
    expect(store.registerPi('workspace', 'panel').displayName).toBe('Agent')
  })

  it('T-U-2.1.08 defaults the first human display name to the OS username', () => {
    expect(storeAt().bootstrapHuman().displayName).toBe(os.userInfo().username)
  })

  it('T-U-2.1.09 silently auto-numbers colliding default names', () => {
    const store = storeAt()
    const first = store.registerTerminalAgent('claude-code', 'a')
    store.bind('a', first.id)
    expect(first.displayName).toBe('Claude Code')
    expect(store.registerTerminalAgent('claude-code', 'b').displayName).toBe('Claude Code 2')
    store.endSession('a')
    expect(store.listActiveActors().map((actor) => actor.id)).not.toContain(first.id)
    expect(store.registerTerminalAgent('claude-code', 'c').displayName).toBe('Claude Code')
  })

  it('T-U-2.1.10 rejects explicit names case-insensitively', () => {
    const store = storeAt()
    store.register({ id: 'human:a', displayName: 'researcher', kind: 'human' })
    expect(() => store.register({ id: 'agent:codex:b', displayName: 'Researcher', kind: 'agent' }))
      .toThrow(expect.objectContaining({ code: 'name-taken' }))
  })

  it('T-U-2.1.11 applies name uniqueness across human and agent kinds', () => {
    const store = storeAt()
    store.register({ id: 'human:a', displayName: 'Matt', kind: 'human' })
    expect(() => store.register({ id: 'agent:codex:b', displayName: 'matt', kind: 'agent' }))
      .toThrow(expect.objectContaining({ code: 'name-taken' }))
  })

  it('T-U-2.1.12 bootstraps exactly one human and preserves it', () => {
    const store = storeAt()
    const first = store.bootstrapHuman('matt')
    const second = store.bootstrapHuman('someone-else')
    expect(second).toEqual(first)
    expect(store.listActors().filter((actor) => actor.kind === 'human')).toHaveLength(1)
  })

  it('T-U-2.1.13 persists the bootstrapped human across restart', () => {
    const dir = tempDir()
    const first = storeAt(dir)
    const human = first.bootstrapHuman('matt')
    first.flushSync()
    expect(storeAt(dir).bootstrapHuman('ignored')).toEqual(human)
  })

  it('AUX-2.1.01 starts each Cate process with only the persistent human actor rebound', () => {
    const store = storeAt()
    const human = store.bootstrapHuman('Matt')
    const agent = store.registerTerminalAgent('codex', 'old-client')
    store.bind('old-client', agent.id)

    const ended: Actor[] = []
    store.onActorEnded(actor => ended.push(actor))
    expect(store.initializeProcess('Ignored')).toEqual(human)
    expect(ended).toEqual([]) // Restart reconciliation must not publish chat events.
    expect(store.actorForSession('old-client')).toBeUndefined()
    expect(store.actorForSession('human:process')).toEqual(human)
  })

  it('AUX-2.1.14 keys a terminal binding on COOPERATE_CLI_SESSION_ID', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'cli-session')
    store.bind('cli-session', actor.id)
    expect(store.actorForSession('cli-session')).toEqual(actor)
  })

  it('AUX-2.1.02 authenticates terminal bindings with revocable transient credentials', () => {
    const store = storeAt()
    const credential = store.issueCredential('cli-session')
    expect(store.sessionForCredential(credential)).toBe('cli-session')
    store.revokeCredentialsForSession('cli-session')
    expect(store.sessionForCredential(credential)).toBeUndefined()
  })

  it('T-U-2.1.18 keys pi binding on its endpoint id without a CLI session id', () => {
    const store = storeAt()
    const pi = store.registerPi('workspace', 'panel')
    store.bind(pi.id, pi.id)
    expect(store.actorForSession('cate-agent:workspace:panel')).toEqual(pi)
  })

  it('T-U-2.1.15 gives pi an actor id equal to its endpoint key', () => {
    expect(storeAt().registerPi('workspace-1', 'panel-1').id)
      .toBe(cateAgentEndpointKey('workspace-1', 'panel-1'))
  })

  it('T-U-2.1.16 keeps the same pi actor across a process restart in one panel', () => {
    const dir = tempDir()
    const first = storeAt(dir)
    const before = first.registerPi('workspace-1', 'panel-1')
    first.flushSync()

    const restarted = storeAt(dir)
    restarted.initializeProcess('matt')
    const after = restarted.registerPi('workspace-1', 'panel-1')
    expect(after).toEqual(before)
    expect(restarted.listActors().filter((actor) => actor.id === before.id)).toHaveLength(1)
  })

  it('AUX-2.1.13 returns the whoami actor shape with persisted capabilities', () => {
    const store = storeAt()
    const human = store.initializeProcess('Matt')
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    expect(store.whoami('client-1')).toEqual({
      ...actor,
      capabilities: [{ capability: 'observe', targetActorId: human.id }],
    })
  })

  it('AUX-2.3.03 actorStore delegates whoami capability lookup to the capability store', () => {
    const { actorStore: store, capabilityStore } = storesAt()
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    capabilityStore.grantCapability(actor.id, 'task', 'agent:target')
    expect(store.whoami('client-1').capabilities).toEqual([
      { capability: 'task', targetActorId: 'agent:target' },
    ])
  })

  it('AUX-2.3.04 process initialization does not restore a revoked first-run grant', () => {
    const { actorStore: store, capabilityStore } = storesAt()
    const human = store.initializeProcess('Matt')
    const actor = store.registerTerminalAgent('codex', 'client-1')
    expect(capabilityStore.hasCapability(human.id, 'observe', actor.id)).toBe(true)
    capabilityStore.revokeCapability(human.id, 'observe', actor.id)
    store.initializeProcess('Ignored')
    expect(capabilityStore.hasCapability(human.id, 'observe', actor.id)).toBe(false)
  })

  it('AUX-2.3.05 actor reactivation does not restore a revoked creation grant', () => {
    const { actorStore: store, capabilityStore } = storesAt()
    store.initializeProcess('Matt')
    const existing = store.registerTerminalAgent('claude-code', 'existing')
    const created = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', created.id)
    actorActivity.arm(created.id, 'active')
    expect(capabilityStore.hasCapability(existing.id, 'observe', created.id)).toBe(true)
    capabilityStore.revokeCapability(existing.id, 'observe', created.id)
    store.endSession('client-1')
    expect(actorActivity.signal(created.id)).toBeUndefined()
    store.registerTerminalAgent('codex', 'client-1')
    expect(capabilityStore.hasCapability(existing.id, 'observe', created.id)).toBe(false)
  })

  it('AUX-2.1.21 distinguishes an unbound terminal from an unknown actor', () => {
    const store = storeAt()
    const unboundError = expect.objectContaining({
      code: 'no-actor-binding',
      message: 'This terminal has no actor identity yet; a detected agent acquires one',
    })
    expect(() => store.whoami('unbound-terminal')).toThrow(unboundError)
    expect(() => store.renameSelf('unbound-terminal', 'Researcher')).toThrow(unboundError)
  })

  it('T-U-2.1.20 resolves whoami displayName at query time', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    store.renameSelf('client-1', 'Researcher')
    expect(store.whoami('client-1').displayName).toBe('Researcher')
  })

  it('T-U-2.1.21 returns stable actor error codes for invalid registration and rename requests', () => {
    const store = storeAt()
    store.register({ id: 'human:a', displayName: 'Matt', kind: 'human' })
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    expect(() => store.renameSelf('client-1', 'matt'))
      .toThrow(expect.objectContaining({ code: 'name-taken' }))
    expect(() => store.renameSelf('client-1', '   '))
      .toThrow(expect.objectContaining({ code: 'invalid-name' }))
    expect(() => store.registerTerminalAgent('unknown-agent' as never, 'client-2'))
      .toThrow(expect.objectContaining({ code: 'invalid-actor-id' }))
  })

  it('T-U-2.1.22 records self-rename as an actor write keyed by ids', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('client-1', actor.id)
    store.renameSelf('client-1', 'Researcher')
    expect(store.readHistory(actor.id)).toEqual([{
      actorId: actor.id,
      delegatedFrom: null,
      action: 'rename',
      targetId: actor.id,
      targetKind: 'actor',
      timestamp: '2026-08-26T12:00:00.000Z',
    }])
  })

  it('T-U-2.1.23 reserves override rename for Cate own human process session', () => {
    const store = storeAt()
    const human = store.bootstrapHuman('Matt')
    const actor = store.registerTerminalAgent('codex', 'client-1')
    store.bind('human:process', human.id)
    store.bind('plain-terminal', human.id)
    store.bind('client-1', actor.id)
    expect(() => store.renameAsHuman('client-1', actor.id, 'Nope'))
      .toThrow(expect.objectContaining({ code: 'first-party-only' }))
    expect(() => store.renameAsHuman('plain-terminal', actor.id, 'Still nope'))
      .toThrow(expect.objectContaining({ code: 'first-party-only' }))
    expect(store.renameAsHuman('human:process', actor.id, 'Researcher').displayName).toBe('Researcher')
  })

  it('T-U-2.1.24 confines name resolution to CLI and the Phase 9 overview service', () => {
    const sourceRoot = path.join(__dirname, '..')
    const files = fs.readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') || file.endsWith('.tsx'))
      .filter((file) => !file.endsWith('.test.ts') && !file.endsWith('.test.tsx'))
      .filter((file) => file !== path.join('cli', 'workspaceCli.ts'))
      .filter((file) => file !== path.join('main', 'actorStore.ts'))
      .filter((file) => file !== path.join('main', 'agents', 'agentOverview.ts'))
      // OOXML tables have a displayName attribute independent of CoOperate actors.
      .filter((file) => file !== path.join('main', 'sources', 'engines', 'spreadsheet', 'spreadsheetConnector.ts'))
      // Chat migration compares names to preserve legacy worker identity.
      .filter((file) => file !== path.join('main', 'projectChatsStore.ts'))
      .filter((file) => file !== path.join('renderer', 'lib', 'agent', 'teamWorkerPanel.ts'))
    const prohibited = /(?:\.find|\.filter)\s*\([\s\S]{0,200}?\.displayName\s*(?:===|==)|\.displayName\s*(?:===|==)/
    expect(files.filter((file) => prohibited.test(fs.readFileSync(path.join(sourceRoot, file), 'utf8'))))
      .toEqual([])
  })
})

describe('Phase 3.1 actor colour persistence and migration', () => {
  function seedFixture(dir: string, fixture: string): void {
    fs.copyFileSync(path.join(__dirname, '__fixtures__', fixture), path.join(dir, 'actors.json'))
  }

  it('T-U-3.1.02 round-trips the identical persisted actor colour', () => {
    const dir = tempDir()
    const first = storeAt(dir)
    const created = first.registerTerminalAgent('codex', 'colour-round-trip')
    first.flushSync()
    expect(storeAt(dir).getActor(created.id)?.color).toBe(created.color)
  })

  it('T-U-3.1.04 creates three concurrent agents with distinct colours', () => {
    const store = storeAt()
    store.bootstrapHuman('Matt')
    const colors = ['a', 'b', 'c'].map((id) => store.registerTerminalAgent('codex', id).color)
    expect(new Set(colors).size).toBe(3)
  })

  it('T-U-3.1.05 exhausts all seven non-reserved slots without repetition', () => {
    const store = storeAt()
    store.bootstrapHuman('Matt')
    const colors = Array.from({ length: 7 }, (_, index) => (
      store.registerTerminalAgent('codex', `agent-${index}`).color
    ))
    expect(new Set(colors).size).toBe(7)
    expect(colors).not.toContain(HUMAN_ACTOR_COLOR)
  })

  it('T-U-3.1.10 termination retains the ended actor colour', () => {
    const store = storeAt()
    const created = store.registerTerminalAgent('codex', 'ended-color')
    store.endActor(created.id)
    expect(store.getActor(created.id)).toMatchObject({ color: created.color, endedAt: expect.any(String) })
  })

  it('T-U-3.1.11 creates the human in the configured reserved slot', () => {
    expect(storeAt().bootstrapHuman('Matt').color).toBe(HUMAN_ACTOR_COLOR)
  })

  it('T-U-3.1.14 accepts a Phase 2 actor with color absent', () => {
    expect(isActor({ id: 'agent:a', displayName: 'A', kind: 'agent', createdAt: 'now' })).toBe(true)
  })

  it('T-U-3.1.15 accepts an otherwise-valid actor with non-string color for healing', () => {
    expect(isActor({ id: 'agent:a', displayName: 'A', kind: 'agent', color: 123, createdAt: 'now' })).toBe(true)
  })

  it('T-U-3.1.16 preserves all four actors from a captured Phase 2 file', () => {
    const dir = tempDir()
    seedFixture(dir, 'phase-2-actors.json')
    expect(storeAt(dir).listActors()).toHaveLength(4)
  })

  it('T-U-3.1.17 heals every Phase 2 actor and reserves the human slot', () => {
    const dir = tempDir()
    seedFixture(dir, 'phase-2-actors.json')
    const actors = storeAt(dir).listActors()
    expect(actors.every((actor) => ACCENT_COLORS.includes(actor.color))).toBe(true)
    expect(actors.find((actor) => actor.kind === 'human')?.color).toBe(HUMAN_ACTOR_COLOR)
  })

  it('T-U-3.1.18 reassigns only invalid colours and preserves valid records', () => {
    const dir = tempDir()
    seedFixture(dir, 'phase-3-malformed-color-actors.json')
    const seeded = JSON.parse(fs.readFileSync(path.join(dir, 'actors.json'), 'utf8')) as {
      actors: Array<Record<string, unknown>>
    }
    const actors = storeAt(dir).listActors()
    for (const persisted of seeded.actors) {
      const healed = actors.find((actor) => actor.id === persisted.id)
      expect(healed).toBeDefined()
      if (typeof persisted.color === 'string' && ACCENT_COLORS.includes(persisted.color)) {
        expect(healed).toEqual(persisted)
      } else {
        const { color: _invalid, ...unchanged } = persisted
        expect(healed).toMatchObject(unchanged)
        expect(ACCENT_COLORS).toContain(healed?.color)
      }
    }
  })

  it('T-U-3.1.19 persists healing so a second load makes no further assignment', () => {
    const dir = tempDir()
    seedFixture(dir, 'phase-2-actors.json')
    const first = storeAt(dir)
    const colors = first.listActors().map((actor) => actor.color)
    const persisted = fs.readFileSync(path.join(dir, 'actors.json'), 'utf8')
    expect((JSON.parse(persisted) as { actors: Actor[] }).actors.map((actor) => actor.color)).toEqual(colors)
    expect(storeAt(dir).listActors().map((actor) => actor.color)).toEqual(colors)
    expect(fs.readFileSync(path.join(dir, 'actors.json'), 'utf8')).toBe(persisted)
  })

  it('T-U-3.1.20 does not quarantine a merely colourless Phase 2 file', () => {
    const dir = tempDir()
    seedFixture(dir, 'phase-2-actors.json')
    storeAt(dir).listActors()
    expect(fs.readdirSync(dir).filter((name) => name.includes('.corrupt-'))).toEqual([])
  })

  it('T-U-3.1.21 keeps colour stable across rename', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'rename-color')
    store.bind('rename-color', actor.id)
    expect(store.renameSelf('rename-color', 'Researcher').color).toBe(actor.color)
  })

  it('T-U-3.1.22 keeps colour stable across session rebind', () => {
    const store = storeAt()
    const actor = store.registerTerminalAgent('codex', 'rebind-color')
    store.bind('old-session', actor.id)
    store.bind('new-session', actor.id)
    expect(store.actorForSession('new-session')?.color).toBe(actor.color)
  })

  it('T-U-3.1.27 rejects a non-configured colour without mutating the actor', () => {
    const store = storeAt()
    store.initializeProcess('Matt')
    const target = store.registerTerminalAgent('codex', 'invalid-color')
    expect(() => store.setColorAsHuman('human:process', target.id, '#abcdef'))
      .toThrow(expect.objectContaining({ code: 'invalid-color' }))
    expect(store.getActor(target.id)?.color).toBe(target.color)
  })

  it('T-U-3.1.28 rejects a non-human bound session', () => {
    const store = storeAt()
    store.initializeProcess('Matt')
    const target = store.registerTerminalAgent('codex', 'non-human-color')
    store.bind('agent-session', target.id)
    expect(() => store.setColorAsHuman('agent-session', target.id, ACCENT_COLORS[2]))
      .toThrow(expect.objectContaining({ code: 'color-not-settable' }))
  })

  it('T-U-3.1.29 persists a valid human override', () => {
    const dir = tempDir()
    const store = storeAt(dir)
    store.initializeProcess('Matt')
    const target = store.registerTerminalAgent('codex', 'persisted-color')
    store.setColorAsHuman('human:process', target.id, ACCENT_COLORS[4])
    store.flushSync()
    expect(storeAt(dir).getActor(target.id)?.color).toBe(ACCENT_COLORS[4])
  })

  it('T-U-3.1.29 persists the human own colour override across process initialization', () => {
    const dir = tempDir()
    const first = storeAt(dir)
    const human = first.initializeProcess('Matt')
    first.setColorAsHuman('human:process', human.id, ACCENT_COLORS[1])
    first.flushSync()

    const restarted = storeAt(dir)
    expect(restarted.initializeProcess('Ignored').color).toBe(ACCENT_COLORS[1])
  })

  it('T-U-3.1.30 preserves a deliberate explicit collision', () => {
    const store = storeAt()
    store.initializeProcess('Matt')
    const first = store.registerTerminalAgent('codex', 'collision-a')
    const second = store.registerTerminalAgent('codex', 'collision-b')
    store.setColorAsHuman('human:process', first.id, ACCENT_COLORS[5])
    store.setColorAsHuman('human:process', second.id, ACCENT_COLORS[5])
    expect([store.getActor(first.id)?.color, store.getActor(second.id)?.color])
      .toEqual([ACCENT_COLORS[5], ACCENT_COLORS[5]])
  })
})


test('T-U-5.2.24 notifies once when an agent ends through either actor or session teardown', () => {
  const store = storeAt()
  const ended: string[] = []
  store.onActorEnded(actor => ended.push(actor.id))
  const direct = store.registerTerminalAgent('codex', 'direct')
  const bound = store.registerPi('ws', 'bound')
  store.bind('bound-session', bound.id)
  store.endActor(direct.id)
  store.endActor(direct.id)
  store.endSession('bound-session')
  expect(ended).toEqual([direct.id, bound.id])
})


describe('automatic agent naming', () => {
  const naming = {source:'default' as const,status:'ready' as const}
  it('claims only an eligible new actor once and persists the generated unique identity', () => {
    const dir=tempDir(),store=storeAt(dir)
    const a=store.registerPi('ws','first',undefined,{naming})
    store.registerPi('other','taken','Cate Investigation')
    store.registerPi('other','taken2','Cate Investigation 2')
    expect(store.beginAutoName(a.id)).toBe(true)
    expect(store.beginAutoName(a.id)).toBe(false)
    store.finishAutoName(a.id,'  Cate Investigation  ')
    expect(store.getActor(a.id)).toMatchObject({id:a.id,displayName:'Cate Investigation 3',naming:{source:'generated',status:'complete'}})
    store.flushSync()
    expect(storeAt(dir).getActor(a.id)).toMatchObject({displayName:'Cate Investigation 3',naming:{source:'generated',status:'complete'}})
  })
  it('a human rename wins even when it chooses the temporary name again', () => {
    const store=storeAt();store.initializeProcess('Matt')
    const a=store.registerPi('ws','first',undefined,{naming})
    expect(store.beginAutoName(a.id)).toBe(true)
    store.renameAsHuman('human:process',a.id,a.displayName)
    store.finishAutoName(a.id,'Unexpected overwrite')
    expect(store.getActor(a.id)).toMatchObject({displayName:a.displayName,naming:{source:'user'}})
  })
  it('fails without retry, excludes legacy/custom actors and rejects a result for a reopened session', () => {
    const store=storeAt()
    const legacy=store.registerPi('ws','legacy')
    expect(store.beginAutoName(legacy.id)).toBe(false)
    const a=store.registerPi('ws','new',undefined,{naming})
    store.beginAutoName(a.id);store.finishAutoName(a.id)
    expect(store.beginAutoName(a.id)).toBe(false)
    const b=store.registerPi('ws','reopen',undefined,{naming})
    store.beginAutoName(b.id);store.endActor(b.id);store.registerPi('ws','reopen')
    store.finishAutoName(b.id,'Stale generated name')
    expect(store.getActor(b.id)?.displayName).toBe(b.displayName)
    expect(store.getActor(b.id)?.naming?.status).toBe('failed')
  })
})

describe('actor refusals a person can reach (i18n boundary)', () => {
  it('name-taken keeps its code and English message and carries a ref with the same text', () => {
    const store = storeAt()
    const first = store.registerPi('workspace', 'panel-a', 'planner')
    const second = store.registerPi('workspace', 'panel-b', 'builder')
    store.bind('human', store.bootstrapHuman('matt').id)
    const caught = (run: () => unknown): Error & { code?: string } => {
      try { run() } catch (error) { return error as Error & { code?: string } }
      throw new Error('expected a refusal')
    }
    for (const error of [
      caught(() => store.registerPi('workspace', 'panel-c', 'Planner')),
      caught(() => store.renameSelf('human', 'planner')),
      caught(() => store.register({ id: `${second.id}:x`, kind: 'agent', displayName: 'planner' })),
    ]) {
      expect(error.code).toBe('name-taken')
      expect(error.message).toMatch(/^Name '[Pp]lanner' is already taken by /)
      expect(error.message.endsWith(first.id)).toBe(true)
      expect(refOf(error)).toEqual({ key: 'main:actors.errors.nameTaken', params: { name: expect.any(String), owner: first.id } })
      expect(messageText(refOf(error)!)).toBe(error.message)
    }
  })

  it('an empty name carries its ref; internal refusals stay plain English', () => {
    const store = storeAt()
    let empty: unknown
    try { store.registerPi('workspace', 'panel-a', '   ') } catch (error) { empty = error }
    expect(empty).toMatchObject({ code: 'invalid-name', message: 'Actor name must not be empty', ref: { key: 'main:actors.errors.nameEmpty' } })
    let unbound: unknown
    try { store.whoami('nobody') } catch (error) { unbound = error }
    expect(unbound).toMatchObject({ code: 'no-actor-binding', message: 'This terminal has no actor identity yet; a detected agent acquires one' })
    expect(refOf(unbound)).toBeUndefined()
  })
})
