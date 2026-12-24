// The test harness's terminal readiness (phase 23 REQ-011 AC7; Test Plan §4.5.1,
// T-U-23.1.26): `terminalStartupState` is what E2E specs wait on before typing
// into a terminal, so a shell that ended because its connection dropped must not
// read as ready, though it keeps its pty id. The harness reports exactly what
// `terminalStartupState` (lib/terminal/terminalStartupState.ts) returns for the
// node's panel; the harness module itself doesn't load under jsdom (the editor
// library), so the rule is tested here directly.

import { describe, expect, it } from 'vitest'
import { terminalStartupState } from './terminal/terminalStartupState'

describe(terminalStartupState, () => {
  it('T-U-23.1.26 reports ready: false for a terminal whose session ended, though it keeps its pty id', () => {
    expect(terminalStartupState('panel-1', { ptyId: 'rpty-7-srv_1', alive: false }, null))
      .toStrictEqual({ ready: false, panelId: 'panel-1', ptyId: 'rpty-7-srv_1', error: null, hasEntry: true })
  })

  it('T-U-23.1.26 reports ready: true for a live terminal, and false before its pty exists or with no terminal', () => {
    expect(terminalStartupState('panel-1', { ptyId: 'rpty-8-srv_1', alive: true }, null)).toMatchObject({ ready: true, ptyId: 'rpty-8-srv_1' })
    expect(terminalStartupState('panel-1', { ptyId: '', alive: true }, null)).toMatchObject({ ready: false, ptyId: null })
    expect(terminalStartupState('panel-1', undefined, 'spawn failed')).toStrictEqual({ ready: false, panelId: 'panel-1', ptyId: null, error: 'spawn failed', hasEntry: false })
  })
})
