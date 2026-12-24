// Always-On Server REQ-026 AC3 (GAP-034): a cold start with a joined workspace
// in front paints the server's theme last shown for it, never this computer's
// first; a theme shown for a joined workspace never becomes this computer's own.
// Test Plan: always-on-server §4.5.4
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true } }))

import { bootSnapshotChange, bootThemeFields, type BootThemeCache } from './themeBootCache'

const local = { theme: 'cooperate-light', backgroundColor: '#ffffff', appearance: 'light' as const }
const server = { theme: 'cooperate-dark', backgroundColor: '#111111', appearance: 'dark' as const }
const joined = 'cooperate-runtime://srv_1/home/me/project'

describe('the boot theme with a joined workspace in front (GAP-034, T-I-23.2.26)', () => {
  it('a theme shown with a joined workspace in front is kept as its own; this computer\'s stays', () => {
    const after = { ...local, ...bootSnapshotChange<BootThemeCache>(local, { ...server, front: joined }) }
    expect(after).toMatchObject({ ...local, front: joined, joinedThemes: { [joined]: server } })
    expect(bootThemeFields(after)).toStrictEqual({ ...server, joined: true })
  })

  it('a workspace of this computer in front again: its theme is the boot theme, the joined one\'s is kept', () => {
    const joinedFront: BootThemeCache = { ...local, front: joined, joinedThemes: { [joined]: server } }
    const after = { ...joinedFront, ...bootSnapshotChange<BootThemeCache>(joinedFront, { ...local, front: null }) }
    expect(bootThemeFields(after)).toStrictEqual(local)
    expect(after.joinedThemes).toStrictEqual({ [joined]: server })
  })

  it('a dock window\'s write (no front) goes with the front last sent', () => {
    const joinedFront: BootThemeCache = { ...local, front: joined, joinedThemes: { [joined]: server } }
    const darker = { ...server, backgroundColor: '#000000' }
    const after = { ...joinedFront, ...bootSnapshotChange<BootThemeCache>(joinedFront, darker) }
    expect(after.theme).toBe(local.theme)
    expect(after.joinedThemes?.[joined]).toStrictEqual(darker)
  })

  it('no joined theme known for the front: this computer\'s', () => {
    expect(bootThemeFields({ ...local, front: joined })).toStrictEqual(local)
  })
})

// Always-On Server REQ-022 AC2 (GAP-029): how the main window sits on the monitors is
// each screen's, kept on that computer (boot.json in its own userData, written by
// windowFactory's move/resize capture), whatever workspace is in front. A joined
// workspace in front neither changes it nor keeps a copy of it as the server's.
describe('T-U-23.2.20 the main window\'s placement with a joined workspace in front', () => {
  const here = { x: 40, y: 60, width: 1400, height: 900 }
  type WithGeometry = BootThemeCache & { geometry?: typeof here }
  const write = (current: WithGeometry, partial: Parameters<typeof bootSnapshotChange<WithGeometry>>[1]): WithGeometry =>
    ({ ...current, ...bootSnapshotChange<WithGeometry>(current, partial) })

  it('the window\'s theme write with a joined workspace in front leaves this computer\'s placement as it was', () => {
    const after = write({ ...local, geometry: here }, { ...server, front: joined })
    expect(after.geometry).toStrictEqual(here)
    expect(JSON.stringify(after.joinedThemes)).not.toContain('"x"')
  })

  it('moved while joined: kept here as this computer\'s placement, not as the joined workspace\'s', () => {
    const moved = { x: 2000, y: 0, width: 1200, height: 800 }
    const joinedFront: WithGeometry = { ...local, geometry: here, front: joined, joinedThemes: { [joined]: server } }
    const after = write(joinedFront, { geometry: moved })
    expect(after.geometry).toStrictEqual(moved)
    expect(after.joinedThemes).toStrictEqual({ [joined]: server })
    // Back to a workspace of this computer: the placement is still the one this screen last had.
    expect(write(after, { ...local, front: null }).geometry).toStrictEqual(moved)
  })
})
