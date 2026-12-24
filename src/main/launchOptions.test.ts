// How a launch starts: the chooser, or a test copy's start without it — Phase 23.4 (REQ-020, REQ-021)
// Test Plan: remote-works-like-local §4.4.1
import { describe, expect, it } from 'vitest'
import { launchStart, START_OPTION_ENV } from './launchOptions'

describe(launchStart, () => {
  it('T-U-23.4.25 a test copy starts without the chooser by default, and with it on CATE_E2E_START=chooser', () => {
    expect(launchStart({ CATE_E2E: '1' }, false)).toStrictEqual({ kind: 'folder', folder: null })
    expect(launchStart({ CATE_E2E: '1', [START_OPTION_ENV]: 'chooser' }, false)).toStrictEqual({ kind: 'chooser' })
    expect(launchStart({ CATE_E2E: '1', [START_OPTION_ENV]: '/tmp/website-redesign' }, false)).toStrictEqual({ kind: 'folder', folder: '/tmp/website-redesign' })
  })

  it('T-U-23.4.25 the start option is ignored outside a test copy and in a release build', () => {
    // A real launch (no CATE_E2E) starts at the chooser, whatever the option says.
    expect(launchStart({}, false)).toStrictEqual({ kind: 'chooser' })
    expect(launchStart({ [START_OPTION_ENV]: '/tmp/website-redesign' }, false)).toStrictEqual({ kind: 'chooser' })
    expect(launchStart({ CATE_E2E: '0', [START_OPTION_ENV]: '/tmp/website-redesign' }, false)).toStrictEqual({ kind: 'chooser' })
    // A packaged release build ignores the test copies' switches altogether.
    expect(launchStart({ CATE_E2E: '1' }, true)).toStrictEqual({ kind: 'chooser' })
    expect(launchStart({ CATE_E2E: '1', [START_OPTION_ENV]: '/tmp/website-redesign' }, true)).toStrictEqual({ kind: 'chooser' })
  })

  it('T-U-23.4.25 a relative or unknown start option falls back to a fresh folder, never to a folder it names', () => {
    expect(launchStart({ CATE_E2E: '1', [START_OPTION_ENV]: 'relative/folder' }, false)).toStrictEqual({ kind: 'folder', folder: null })
    expect(launchStart({ CATE_E2E: '1', [START_OPTION_ENV]: '  ' }, false)).toStrictEqual({ kind: 'folder', folder: null })
  })
})
