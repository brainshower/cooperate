import { describe, expect, it } from 'vitest'
import { EXTENSION_LOG_KEPT, createExtensionLogs, serverStateWord } from './extensionLogs'

function clock(start = Date.parse('2026-11-12T16:10:00Z')) {
  let at = start
  return () => new Date((at += 1000))
}

describe('extension logs', () => {
  it('T-U-074 merges panel records and server output lines, newest last, with the server\'s state', () => {
    const logs = createExtensionLogs(clock())
    logs.record('notes', { source: { kind: 'panel', panelId: 'pnl_1' }, level: 'error', message: 'TypeError: x is undefined', file: 'index.js', line: 212 })
    logs.recordServerOutput('notes', 'listening on 4000\n\nready\n')
    logs.record('notes', { source: { kind: 'panel', panelId: 'pnl_1' }, level: 'load', message: 'failed: ./fonts/caveat.woff2 (404)' })
    logs.recordServerExit('notes', 1, null)
    logs.record('other', { source: { kind: 'panel', panelId: 'pnl_9' }, level: 'warning', message: 'not mine' })

    expect(logs.logs('notes', {}, 'stopped')).toStrictEqual({
      entries: [
        { at: '2026-11-12T16:10:01.000Z', source: { kind: 'panel', panelId: 'pnl_1' }, level: 'error', message: 'TypeError: x is undefined', file: 'index.js', line: 212 },
        { at: '2026-11-12T16:10:02.000Z', source: { kind: 'server' }, level: 'output', message: 'listening on 4000' },
        { at: '2026-11-12T16:10:03.000Z', source: { kind: 'server' }, level: 'output', message: 'ready' },
        { at: '2026-11-12T16:10:04.000Z', source: { kind: 'panel', panelId: 'pnl_1' }, level: 'load', message: 'failed: ./fonts/caveat.woff2 (404)' },
        { at: '2026-11-12T16:10:05.000Z', source: { kind: 'server' }, level: 'exit', message: 'code 1' },
      ],
      server: { state: 'stopped', exitCode: 1 },
    })
    expect(logs.logs('notes', {}, 'running')).toMatchObject({ server: { state: 'running' } })
  })

  it('T-U-074 limit defaults to 50 and stops at 200; since leaves out what came before', () => {
    const logs = createExtensionLogs(clock())
    for (let index = 1; index <= 260; index++) logs.record('notes', { source: { kind: 'panel', panelId: 'p' }, level: 'warning', message: `w${index}` })
    const fifty = logs.logs('notes', {}, null) as { entries: Array<{ message: string }> }
    expect(fifty.entries).toHaveLength(50)
    expect(fifty.entries[0]!.message).toBe('w211')
    expect(fifty.entries.at(-1)!.message).toBe('w260')
    expect((logs.logs('notes', { limit: 200 }, null) as { entries: unknown[] }).entries).toHaveLength(200)
    expect((logs.logs('notes', { limit: 3, since: '2026-11-12T16:14:18Z' }, null) as { entries: Array<{ message: string }> }).entries.map(entry => entry.message)).toStrictEqual(['w259', 'w260'])
    for (const limit of [0, -1, 1.5, '10']) expect(logs.logs('notes', { limit }, null)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(logs.logs('notes', { since: 'yesterday' }, null)).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-074 keeps the last 500 entries per extension, dropping the oldest first', () => {
    // The number is the requirement's (REQ-027.3: "at least the last 500"), not whatever the constant says.
    expect(EXTENSION_LOG_KEPT).toBeGreaterThanOrEqual(500)
    const logs = createExtensionLogs(clock())
    for (let index = 1; index <= 520; index++) logs.record('chatty', { source: { kind: 'panel', panelId: 'p' }, level: 'error', message: `e${index}` })
    logs.record('quiet', { source: { kind: 'panel', panelId: 'q' }, level: 'error', message: 'still here' })
    // 520 went in: at least the last 500 are there, in order, ending with the newest.
    const kept = logs.kept('chatty').map(entry => entry.message)
    expect(kept.length).toBeGreaterThanOrEqual(500)
    expect(kept.slice(-500)).toStrictEqual(Array.from({ length: 500 }, (_, index) => `e${index + 21}`))
    // Exactly the kept number, the oldest gone first.
    expect(kept).toHaveLength(Math.min(520, EXTENSION_LOG_KEPT))
    expect(kept[0]).toBe(`e${520 - kept.length + 1}`)
    // Without since, the command reads the newest part of it.
    const newest = logs.logs('chatty', { limit: 200 }, null) as { entries: Array<{ message: string }> }
    expect(newest.entries.map(entry => entry.message)).toStrictEqual(kept.slice(-200))
    // Reloading the panel changes nothing: more entries than are kept push out exactly as many.
    for (let index = 521; index <= EXTENSION_LOG_KEPT + 21; index++) logs.record('chatty', { source: { kind: 'panel', panelId: 'p2' }, level: 'error', message: `e${index}` })
    expect(logs.kept('chatty')).toHaveLength(EXTENSION_LOG_KEPT)
    expect(logs.kept('chatty')[0]!.message).toBe('e22')
    expect((logs.logs('quiet', {}, null) as { entries: unknown[] }).entries).toHaveLength(1)
  })

  it('T-U-074 with since, the command reads on from that time, so all 500 kept entries can be read 200 at a time', () => {
    const logs = createExtensionLogs(clock())
    for (let index = 1; index <= 520; index++) logs.record('chatty', { source: { kind: 'panel', panelId: 'p' }, level: 'error', message: `e${index}` })
    const read: string[] = []
    const pages: number[] = []
    let since = '2026-11-12T16:00:00Z'
    for (;;) {
      const page = logs.logs('chatty', { limit: 200, since }, null) as { entries: Array<{ at: string; message: string }> }
      if (page.entries.length === 0) break
      pages.push(page.entries.length)
      read.push(...page.entries.map(entry => entry.message))
      since = page.entries.at(-1)!.at
    }
    // e21 – e220, e221 – e420, e421 – e520: every kept entry once, oldest first, and nothing from before the 21st.
    expect(pages).toStrictEqual([200, 200, 100])
    expect(read).toStrictEqual(Array.from({ length: 500 }, (_, index) => `e${index + 21}`))
    expect(read).not.toContain('e20')
    // A since after the newest entry reads nothing; within a page the order is still newest last.
    expect((logs.logs('chatty', { since }, null) as { entries: unknown[] }).entries).toStrictEqual([])
    const first = logs.logs('chatty', { limit: 3, since: '2026-11-12T16:00:00Z' }, null) as { entries: Array<{ message: string }> }
    expect(first.entries.map(entry => entry.message)).toStrictEqual(['e21', 'e22', 'e23'])
  })

  it('T-U-074 entries recorded in the same instant, or with a clock that went back, are not skipped or repeated when reading on', () => {
    const frozen = createExtensionLogs(() => new Date('2026-11-12T16:10:00Z'))
    frozen.recordServerOutput('notes', 'one\ntwo\nthree\n')
    frozen.record('notes', { source: { kind: 'panel', panelId: 'p' }, level: 'error', message: 'earlier by its own clock', at: '2026-11-12T16:09:00Z' })
    frozen.record('notes', { source: { kind: 'panel', panelId: 'p' }, level: 'error', message: 'no time it can read', at: 'not a time' })
    const all = frozen.kept('notes')
    expect(all.map(entry => entry.at)).toStrictEqual(['2026-11-12T16:10:00.000Z', '2026-11-12T16:10:00.001Z', '2026-11-12T16:10:00.002Z', '2026-11-12T16:10:00.003Z', '2026-11-12T16:10:00.004Z'])
    const read: string[] = []
    let since = '2026-11-12T16:00:00Z'
    for (let page = 0; page < 10; page++) {
      const { entries } = frozen.logs('notes', { limit: 2, since }, null) as { entries: Array<{ at: string; message: string }> }
      if (entries.length === 0) break
      read.push(...entries.map(entry => entry.message))
      since = entries.at(-1)!.at
    }
    expect(read).toStrictEqual(['one', 'two', 'three', 'earlier by its own clock', 'no time it can read'])
  })

  it('T-U-074 a limit over 200 is read as 200, as the data commands read theirs', () => {
    const logs = createExtensionLogs(clock())
    for (let index = 1; index <= 260; index++) logs.record('notes', { source: { kind: 'panel', panelId: 'p' }, level: 'warning', message: `w${index}` })
    for (const limit of [201, 5000]) {
      const most = logs.logs('notes', { limit }, null) as { entries: Array<{ message: string }> }
      expect(most.entries).toHaveLength(200)
      expect(most.entries[0]!.message).toBe('w61')
    }
  })

  it('T-U-074 an extension with no panels and no server has no entries and no server', () => {
    expect(createExtensionLogs().logs('nothing', {}, null)).toStrictEqual({ entries: [], server: null })
  })

  it('T-U-074 the server\'s state is told in plain words', () => {
    expect([null, 'IDLE', 'SPAWNING', 'READY', 'GRACE', 'STOPPING', 'CRASHED', 'ERROR'].map(serverStateWord)).toStrictEqual([null, 'stopped', 'starting', 'running', 'running', 'stopped', 'crashed', 'crashed'])
  })
})
