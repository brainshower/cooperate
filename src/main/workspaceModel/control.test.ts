// T-U-23.2.19 — the control rules of Spec §7.4 (Always-On Server REQ-020, REQ-021):
// joining takes control, take control moves it at once, a gone holder hands it on
// (the server's window, else the latest screen, else nobody), and changes from a
// screen not in control are refused.
// Test Plans: always-on-server §4.5.2, always-on-server-fixes §4.6.7

import { describe, expect, it } from 'vitest'
import { createWorkspaceControl, SERVER_SCREEN } from './control'
import { screenList } from '../../shared/screenNames'

const FOLDER = '/tmp/control-test-folder'

function setup(serverShows = true) {
  const shows = { value: serverShows }
  const control = createWorkspaceControl({ serverShows: () => shows.value, serverName: () => 'home-mac' })
  const changes: string[] = []
  control.subscribe(folder => changes.push(folder))
  return { control, shows, changes }
}

describe('T-U-23.2.19 workspace control', () => {
  it('one screen only: in control, nothing shows, its changes go through (REQ-020 AC5)', () => {
    const { control } = setup()
    expect(control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(control.allows(FOLDER, SERVER_SCREEN)).toBe(true)
  })

  it('rule 1: a screen that joins takes control; the server window watches, named by the laptop (AC1)', () => {
    const { control, changes } = setup()
    control.joined(FOLDER, 'laptop-1', 'Matt’s laptop')
    expect(control.holder(FOLDER)).toBe('laptop-1')
    expect(control.view(FOLDER, 'laptop-1')).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: false, holderName: 'Matt’s laptop', lost: false })
    expect(changes).toHaveLength(1)
  })

  it('rule 2: take control moves it at once; the screen that had it is told it lost it (AC3)', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    expect(control.take(FOLDER, SERVER_SCREEN)).toBe(true)
    expect(control.view(FOLDER, SERVER_SCREEN).inControl).toBe(true)
    expect(control.view(FOLDER, 'laptop-1')).toStrictEqual({ inControl: false, holderName: 'home-mac', holderIsServer: true, lost: true })
    // Taken back: the laptop is in control and no longer lost; the server window watches (not lost: it was taken by a take).
    control.take(FOLDER, 'laptop-1')
    expect(control.view(FOLDER, 'laptop-1')).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(control.view(FOLDER, SERVER_SCREEN).lost).toBe(true)
  })

  it('rule 4: changes from a screen not in control are refused, the holder’s go through', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    expect(control.allows(FOLDER, SERVER_SCREEN)).toBe(false)
    expect(control.allows(FOLDER, 'laptop-1')).toBe(true)
    expect(control.allows(FOLDER, 'someone-else')).toBe(false)
  })

  it('take control by a screen that is not there is refused and changes nothing', () => {
    const { control, shows } = setup(false)
    control.joined(FOLDER, 'laptop-1', 'laptop')
    expect(control.take(FOLDER, 'ghost')).toBe(false)
    // The server app shows no window on the folder: it can't take control either.
    expect(control.take(FOLDER, SERVER_SCREEN)).toBe(false)
    shows.value = true
    expect(control.holder(FOLDER)).toBe('laptop-1')
  })

  it('rule 3: the holder gone, the server window gets control and the notice goes (REQ-021 AC1)', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.left('laptop-1')
    expect(control.holder(FOLDER)).toBe(SERVER_SCREEN)
    expect(control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })
  })

  it('rule 3: no server window: the most recently joined screen gets it; then nobody (REQ-021 AC2)', () => {
    const { control } = setup(false)
    control.joined(FOLDER, 'a', 'first')
    control.joined(FOLDER, 'b', 'second')
    control.joined(FOLDER, 'c', 'third')
    control.take(FOLDER, 'a')
    control.left('a')
    expect(control.holder(FOLDER)).toBe('c')
    control.left('c')
    expect(control.holder(FOLDER)).toBe('b')
    control.left('b')
    expect(control.holder(FOLDER)).toBeNull()
  })

  it('a screen that leaves without control changes nothing (a rejoin may come before the old one is gone)', () => {
    const { control } = setup()
    control.joined(FOLDER, 'old', 'laptop')
    control.joined(FOLDER, 'new', 'laptop')
    control.left('old')
    expect(control.holder(FOLDER)).toBe('new')
    expect(control.view(FOLDER, SERVER_SCREEN).holderName).toBe('laptop')
  })

  it('rule 3: the server window closes while it holds control: the latest screen gets it', () => {
    const { control, shows } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.take(FOLDER, SERVER_SCREEN)
    shows.value = false
    control.serverWindowsChanged()
    expect(control.holder(FOLDER)).toBe('laptop-1')
    expect(control.view(FOLDER, 'laptop-1')).toStrictEqual({ inControl: true, holderName: null, lost: false })
  })

  it('a reconnecting screen takes control again (REQ-021 AC3)', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.left('laptop-1')
    control.joined(FOLDER, 'laptop-2', 'laptop')
    expect(control.holder(FOLDER)).toBe('laptop-2')
    expect(control.view(FOLDER, SERVER_SCREEN).inControl).toBe(false)
  })

  it('a folder is the same folder however it is spelled (trailing slash)', () => {
    const { control } = setup()
    control.joined(`${FOLDER}/`, 'laptop-1', 'laptop')
    expect(control.allows(FOLDER, 'laptop-1')).toBe(true)
  })

  it('rule 3, window closed: a joined screen whose window closed (its app running) hands control to the server window; showing it again takes it back (REQ-021)', () => {
    const { control } = setup(true)
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.away(FOLDER, 'laptop-1')
    expect(control.holder(FOLDER)).toBe(SERVER_SCREEN)
    expect(control.view(FOLDER, SERVER_SCREEN)).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(control.take(FOLDER, 'laptop-1')).toBe(true)
    expect(control.holder(FOLDER)).toBe('laptop-1')
  })

  it('rule 3, window closed with no server window: the latest screen with a window, never the away one; with none, nobody', () => {
    const { control } = setup(false)
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.joined(FOLDER, 'tablet-1', 'tablet')
    control.away(FOLDER, 'tablet-1')
    expect(control.holder(FOLDER)).toBe('laptop-1')
    control.away(FOLDER, 'laptop-1')
    expect(control.holder(FOLDER)).toBeNull()
    // Nobody in control: nothing about control shows.
    expect(control.view(FOLDER, 'laptop-1').inControl).toBe(true)
  })

  it('rule 5: a screen whose control another took (a take or a join) hands over once; the holder, a screen that never held it and a second handover are refused; holding it again allows a new one', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.joined(FOLDER, 'laptop-2', 'other laptop')
    expect(control.handOver(FOLDER, 'laptop-2'), 'the holder hands nothing over').toBe(false)
    // laptop-1 lost control to laptop-2 joining: it hands over too.
    expect(control.handOver(FOLDER, 'laptop-1')).toBe(true)
    expect(control.handOver(FOLDER, SERVER_SCREEN), 'the server window never held it').toBe(false)
    control.take(FOLDER, SERVER_SCREEN)
    expect(control.handOver(FOLDER, 'laptop-2')).toBe(true)
    expect(control.handOver(FOLDER, 'laptop-2'), 'once').toBe(false)
    expect(control.allows(FOLDER, 'laptop-2'), 'a handover is no control').toBe(false)
    control.take(FOLDER, 'laptop-2')
    expect(control.handOver(FOLDER, 'laptop-2'), 'in control again: nothing to hand over').toBe(false)
    control.take(FOLDER, SERVER_SCREEN)
    expect(control.handOver(FOLDER, 'laptop-2'), 'lost again: one more').toBe(true)
    expect(control.handOver(FOLDER, '/tmp/elsewhere'), 'another folder').toBe(false)
  })

  it('rule 5: a screen gone or away hands nothing over', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.take(FOLDER, SERVER_SCREEN)
    control.away(FOLDER, 'laptop-1')
    expect(control.handOver(FOLDER, 'laptop-1')).toBe(false)
    control.joined(FOLDER, 'laptop-2', 'other laptop')
    control.take(FOLDER, SERVER_SCREEN)
    control.left('laptop-2')
    expect(control.handOver(FOLDER, 'laptop-2')).toBe(false)
  })

  it('a screen not holding control going away changes who holds it not at all', () => {
    const { control, changes } = setup(true)
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.take(FOLDER, SERVER_SCREEN)
    const before = changes.length
    control.away(FOLDER, 'laptop-1')
    expect(control.holder(FOLDER)).toBe(SERVER_SCREEN)
    // Told once (its Lost notice goes); a second away is nothing.
    control.away(FOLDER, 'laptop-1')
    expect(changes).toHaveLength(before + 1)
  })
})

// T-U-23.3.22 — each screen's unsaved edits, kept per window beside control (Always-On Server
// Fixes REQ-017, GAP-039): a window's report replaces what it sent before (an empty one, after a
// save, a revert or a close, clears it); a screen's windows add up; the screen asking is left out;
// screens are named as the control strip names them; a window closing, a screen leaving or going
// away takes its reports with it.
describe('T-U-23.3.22 unsaved edits per screen', () => {
  it('a joined screen\'s report is seen by the server window, named by its computer; the screen itself is left out', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'Made-up Laptop')
    control.reportUnsaved(FOLDER, 'laptop-1', 'w1', ['editor-a'])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([{ name: 'Made-up Laptop', panelIds: ['editor-a'] }])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], 'laptop-1')).toStrictEqual([])
    // Only the panels asked about.
    expect(control.unsavedElsewhere(FOLDER, ['editor-b'], SERVER_SCREEN)).toStrictEqual([])
  })

  it('the server window\'s report is seen by a joined screen, named by the server and marked as it', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'Made-up Laptop')
    control.reportUnsaved(FOLDER, SERVER_SCREEN, '7', ['editor-a', 'editor-b'])
    expect(control.unsavedElsewhere(FOLDER, ['editor-b', 'editor-c'], 'laptop-1')).toStrictEqual([{ name: 'home-mac', isServer: true, panelIds: ['editor-b'] }])
  })

  it('a later report replaces the earlier one; an empty one (saved, reverted or closed) clears it', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.reportUnsaved(FOLDER, 'laptop-1', 'w1', ['editor-a', 'editor-b'])
    control.reportUnsaved(FOLDER, 'laptop-1', 'w1', ['editor-b'])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a', 'editor-b'], SERVER_SCREEN)).toStrictEqual([{ name: 'laptop', panelIds: ['editor-b'] }])
    control.reportUnsaved(FOLDER, 'laptop-1', 'w1', [])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a', 'editor-b'], SERVER_SCREEN)).toStrictEqual([])
  })

  it('a screen\'s windows add up; one window closing takes only its own report', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.reportUnsaved(FOLDER, 'laptop-1', 'main', ['editor-a'])
    control.reportUnsaved(FOLDER, 'laptop-1', 'dock', ['editor-b'])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a', 'editor-b'], SERVER_SCREEN)).toStrictEqual([{ name: 'laptop', panelIds: ['editor-a', 'editor-b'] }])
    control.forgetUnsaved('laptop-1', 'dock')
    expect(control.unsavedElsewhere(FOLDER, ['editor-a', 'editor-b'], SERVER_SCREEN)).toStrictEqual([{ name: 'laptop', panelIds: ['editor-a'] }])
  })

  it('several screens with edits in one panel are each named', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.joined(FOLDER, 'studio-1', 'studio')
    control.reportUnsaved(FOLDER, 'laptop-1', 'w', ['editor-a'])
    control.reportUnsaved(FOLDER, SERVER_SCREEN, '1', ['editor-a'])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], 'studio-1')).toStrictEqual([
      { name: 'laptop', panelIds: ['editor-a'] },
      { name: 'home-mac', isServer: true, panelIds: ['editor-a'] },
    ])
  })

  it('a screen that leaves or goes away (its window closed) takes its edits with it, also when it joins again; another folder is untouched', () => {
    const { control } = setup()
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.joined(FOLDER, 'studio-1', 'studio')
    control.joined('/tmp/control-test-other', 'studio-1', 'studio')
    control.reportUnsaved(FOLDER, 'laptop-1', 'w', ['editor-a'])
    control.reportUnsaved(FOLDER, 'studio-1', 'w', ['editor-a'])
    control.reportUnsaved('/tmp/control-test-other', 'studio-1', 'w', ['editor-z'])
    control.left('laptop-1')
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([{ name: 'studio', panelIds: ['editor-a'] }])
    // Joined again (a reconnect): nothing of before is back until it reports again.
    control.joined(FOLDER, 'laptop-1', 'laptop')
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([{ name: 'studio', panelIds: ['editor-a'] }])
    control.away(FOLDER, 'studio-1')
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([])
    expect(control.unsavedElsewhere('/tmp/control-test-other', ['editor-z'], SERVER_SCREEN)).toStrictEqual([{ name: 'studio', panelIds: ['editor-z'] }])
  })

  it('nothing reported (an older screen, or nobody joined): nothing is found; a report of anything but ids keeps none of it', () => {
    const { control } = setup()
    expect(control.unsavedElsewhere(FOLDER, ['editor-a'], SERVER_SCREEN)).toStrictEqual([])
    control.joined(FOLDER, 'laptop-1', 'laptop')
    control.reportUnsaved(FOLDER, 'laptop-1', 'w', ['', 3 as unknown as string])
    expect(control.unsavedElsewhere(FOLDER, ['editor-a', ''], SERVER_SCREEN)).toStrictEqual([])
  })

  it('screens are named in a sentence as a list, each once', () => {
    expect(screenList(['laptop'])).toBe('laptop')
    expect(screenList(['laptop', 'studio', 'laptop'])).toBe('laptop and studio')
    expect(screenList(['a', 'b', 'c'])).toBe('a, b, and c')
    expect(screenList([])).toBe('')
  })
})
