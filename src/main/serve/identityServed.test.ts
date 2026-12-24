// "Your name and colour" through the served screens (Always-On Server Phase B;
// configuration-ownership.md Q-23: the server's). Test Plan §4.7.1, T-I-23.2.42:
// always-on-server
//
// Each screen's services (createScreenServices) with the REAL control and an actor
// standing in for the server's own human actor: every screen reads the server's name
// and colour and changes them (in control or not); every screen is told of a change;
// an empty name or a refused colour changes nothing.

import { describe, expect, it } from 'vitest'
import { createWorkspaceControl } from '../workspaceModel/control'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { SERVE_IDENTITY_EVENT, type ServedIdentity } from './identityServed'
import type { ServeEvent } from '../runtime/types'

const FOLDER = '/tmp/identity-served-folder'
type Answer = { ok: boolean; value?: unknown }

function harness() {
  const self = { displayName: 'Matt', color: '#123456' }
  const listeners = new Set<() => void>()
  const tell = () => { for (const listener of listeners) listener() }
  const identity: ServedIdentity = {
    get: () => ({ ...self }),
    rename: name => { self.displayName = name; tell() },
    setColor: color => { if (!color.startsWith('#')) return false; self.color = color; tell(); return true },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const deps = {
    chats: { callerForPanel: () => undefined },
    control: createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' }),
    identity,
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  let slot = 0
  const join = (screenId: string) => {
    const services = createScreenServices({ screenId, slot: ++slot, name: screenId, kind: 'computer', folder: FOLDER }, deps)
    const events: ServeEvent[] = []
    void services.subscribe(event => events.push(event))
    const call = (method: string, ...args: unknown[]) => services.call('identity', method, args) as Promise<Answer>
    return { services, events, call }
  }
  return { join, self, identity }
}

const told = (events: ServeEvent[]) => events.filter(event => event.channel === SERVE_IDENTITY_EVENT).length

describe('T-I-23.2.42 your name and colour are the server\'s', () => {
  it('a screen reads the server\'s name and colour and changes them there, in control or not; every screen is told', async () => {
    const { join, self } = harness()
    const laptop = join('laptop')
    const desk = join('desk')
    expect(laptop.services.identity).toBe(true)
    expect(laptop.services.mayChange?.()).toBe(false)
    expect((await laptop.call('get')).value).toStrictEqual({ displayName: 'Matt', color: '#123456' })
    expect((await laptop.call('rename', '  Matthew ')).value).toStrictEqual({ displayName: 'Matthew', color: '#123456' })
    expect((await desk.call('setColor', '#654321')).value).toStrictEqual({ displayName: 'Matthew', color: '#654321' })
    expect(self).toStrictEqual({ displayName: 'Matthew', color: '#654321' })
    expect(told(laptop.events)).toBe(2)
    expect(told(desk.events)).toBe(2)
  })

  it('an empty name, a refused colour or an unknown method changes nothing; a screen that left hears nothing more', async () => {
    const { join, self, identity } = harness()
    const laptop = join('laptop')
    for (const answer of [await laptop.call('rename', '  '), await laptop.call('rename', 7), await laptop.call('setColor', 'red'), await laptop.call('delete')]) expect(answer.ok).toBe(false)
    expect(self).toStrictEqual({ displayName: 'Matt', color: '#123456' })
    laptop.services.release()
    identity.rename('From the server window')
    expect(told(laptop.events)).toBe(0)
  })
})
