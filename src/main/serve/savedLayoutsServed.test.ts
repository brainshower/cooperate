// The server's saved layouts through the served screens (Always-On Server Phase B,
// REQ-022 AC1, Parked 27 option A). Test Plan §4.6, T-U-23.2.20 (saved layouts part):
// always-on-server
//
// Each screen's services (createScreenServices) with the REAL control and a list
// standing in for the server's layouts.json: one list every screen sees and changes
// (in control or not); every screen is told of a change, its own and the server
// window's; a bad name or snapshot is refused and nothing saved; a screen that left
// hears nothing more.

import { describe, expect, it } from 'vitest'
import { createWorkspaceControl } from '../workspaceModel/control'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { SERVE_SAVED_LAYOUTS_EVENT, type ServedSavedLayouts } from './savedLayoutsServed'
import type { ServeEvent } from '../runtime/types'

const FOLDER = '/tmp/saved-layouts-served-folder'
type Answer = { ok: boolean; value?: unknown; error?: { code?: string } }

function harness() {
  const layouts: Record<string, unknown> = { Review: { version: 1, canvas: {}, panels: {} } }
  const listeners = new Set<() => void>()
  const tell = () => { for (const listener of listeners) listener() }
  const served: ServedSavedLayouts = {
    list: () => Object.keys(layouts),
    load: name => layouts[name] ?? null,
    save: (name, layout) => { layouts[name] = layout; tell() },
    delete: name => { delete layouts[name]; tell() },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
  const deps = {
    chats: { callerForPanel: () => undefined },
    control,
    savedLayouts: served,
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  let slot = 0
  const join = (screenId: string) => {
    const services = createScreenServices({ screenId, slot: ++slot, name: screenId, kind: 'computer', folder: FOLDER }, deps)
    const events: ServeEvent[] = []
    void services.subscribe(event => events.push(event))
    const call = (method: string, ...args: unknown[]) => services.call('savedLayouts', method, args) as Promise<Answer>
    return { services, events, call }
  }
  return { join, layouts, served, control }
}

const told = (events: ServeEvent[]) => events.filter(event => event.channel === SERVE_SAVED_LAYOUTS_EVENT).length

describe('T-U-23.2.20 saved layouts are the server\'s one list', () => {
  it('a layout saved from one screen is listed and loaded on another, and deleted from it; every screen is told', async () => {
    const { join, layouts } = harness()
    const laptop = join('laptop')
    const desk = join('desk')
    expect(laptop.services.savedLayouts).toBe(true)
    const snapshot = { version: 1, canvas: { nodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }, panels: {} }
    expect((await laptop.call('save', 'Focus', snapshot)).value).toStrictEqual(['Review', 'Focus'])
    expect(layouts.Focus).toStrictEqual(snapshot)
    expect((await desk.call('list')).value).toStrictEqual(['Review', 'Focus'])
    expect((await desk.call('load', 'Focus')).value).toStrictEqual(snapshot)
    expect((await desk.call('load', 'Missing')).value).toBeNull()
    expect(told(laptop.events)).toBe(1)
    expect(told(desk.events)).toBe(1)
    expect((await desk.call('delete', 'Focus')).value).toStrictEqual(['Review'])
    expect((await laptop.call('list')).value).toStrictEqual(['Review'])
    expect(told(laptop.events)).toBe(2)
  })

  it('a screen not in control still saves and deletes (the list is not the workspace\'s layout)', async () => {
    const { join, layouts } = harness()
    const laptop = join('laptop')
    // The desk joins last and takes control (rule 1); the laptop no longer has it.
    join('desk')
    expect(laptop.services.mayChange?.()).toBe(false)
    expect((await laptop.call('save', 'Laptop', { version: 1 })).ok).toBe(true)
    expect((await laptop.call('delete', 'Review')).ok).toBe(true)
    expect(Object.keys(layouts)).toStrictEqual(['Laptop'])
  })

  it('the server window\'s own change reaches every screen; a screen that left hears nothing more', async () => {
    const { join, served } = harness()
    const laptop = join('laptop')
    const desk = join('desk')
    served.save('From the server window', { version: 1 })
    expect(told(laptop.events)).toBe(1)
    desk.services.release()
    served.delete('From the server window')
    expect(told(laptop.events)).toBe(2)
    expect(told(desk.events)).toBe(1)
  })

  it('a missing name, a snapshot that isn\'t an object or an unknown method is refused and nothing is saved', async () => {
    const { join, layouts } = harness()
    const laptop = join('laptop')
    for (const answer of [await laptop.call('save', '', { version: 1 }), await laptop.call('save', 'X', 'text'), await laptop.call('save', 'X', [1]), await laptop.call('delete', 7), await laptop.call('rename', 'Review', 'Y')]) {
      expect(answer.ok).toBe(false)
    }
    expect(Object.keys(layouts)).toStrictEqual(['Review'])
    expect(told(laptop.events)).toBe(0)
  })

  it('a server app without saved layouts offers no such service', async () => {
    const deps = { chats: { callerForPanel: () => undefined }, workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }) } as unknown as ServedDeps
    const services = createScreenServices({ screenId: 's', slot: 1, name: 's', kind: 'computer', folder: FOLDER }, deps)
    expect(services.savedLayouts).toBeUndefined()
    expect(((await services.call('savedLayouts', 'list', [])) as Answer).ok).toBe(false)
  })
})
