// T-U-23.2.01 — the join channel's opening frames (Always-On Server REQ-001,
// REQ-005, Spec §7.2 "Hello"): the server's hello carries its identity, release,
// join contract and features; a malformed hello, join or answer is rejected.
// Test Plans: always-on-server §4.1.1, always-on-server §4.5.2, remote-works-like-local §4.3.8
import { describe, expect, it } from 'vitest'
import { SCREEN_NAME_MAX, cleanScreenName, joinHello, parseJoin, parseJoinAnswer, parseJoinAsk, parseJoinHello } from './joinHello'
import { JOIN_CONTRACT_RANGE, JOIN_FEATURES } from './joinContract'

const SERVER_ID = '0123456789abcdef0123'
const hello = joinHello({ serverId: SERVER_ID, release: '1.7.0', contract: JOIN_CONTRACT_RANGE, features: [...JOIN_FEATURES] })

/** Through the wire and back, as the joining app reads it. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

describe('join-hello', () => {
  it('T-U-23.2.01 carries the server identity, release, join contract and features', () => {
    expect(parseJoinHello(wire(hello))).toStrictEqual({
      t: 'join-hello',
      serverId: SERVER_ID,
      release: '1.7.0',
      contract: JOIN_CONTRACT_RANGE,
      features: [...JOIN_FEATURES],
    })
  })

  it('T-U-23.2.01 rejects a malformed hello', () => {
    const bad: unknown[] = [
      null,
      'join-hello',
      { ...hello, t: 'hello' },
      { ...hello, serverId: undefined },
      { ...hello, serverId: '../etc' },
      { ...hello, serverId: 'srv_0123456789' },
      { ...hello, release: '' },
      { ...hello, release: 7 },
      { ...hello, contract: undefined },
      { ...hello, contract: { oldest: 2, newest: 1 } },
      { ...hello, contract: { oldest: 0, newest: 1 } },
      { ...hello, contract: { oldest: '1', newest: 1 } },
      { ...hello, features: 'backend' },
      { ...hello, features: ['backend', 3] },
    ]
    for (const frame of bad) expect(parseJoinHello(wire(frame)), JSON.stringify(frame)).toBeNull()
  })

  it('keeps its own copy of the features', () => {
    const features = ['backend']
    const frame = joinHello({ serverId: SERVER_ID, release: '1', contract: JOIN_CONTRACT_RANGE, features })
    features.push('later')
    expect(frame.features).toStrictEqual(['backend'])
  })
})

describe('join (the screen\'s first frame)', () => {
  const join = { t: 'join', contract: JOIN_CONTRACT_RANGE, folder: '/Users/me/project', screen: { name: 'the laptop', kind: 'computer' } }

  it('T-U-23.2.01 is read with its folder, screen name and kind, and the optional runtime id', () => {
    expect(parseJoin(wire(join))).toStrictEqual(join)
    expect(parseJoin(wire({ ...join, runtimeId: 'srv_abc' }))).toStrictEqual({ ...join, runtimeId: 'srv_abc' })
  })

  it('T-U-23.2.01 rejects a malformed join', () => {
    const bad: unknown[] = [
      { ...join, t: 'joins' },
      { ...join, contract: undefined },
      { ...join, folder: '' },
      { ...join, folder: 42 },
      { ...join, folder: '/a\0b' },
      { ...join, screen: undefined },
      { ...join, screen: { name: 'x', kind: 'watch' } },
      { ...join, screen: { name: '   ', kind: 'computer' } },
      { ...join, screen: { name: 3, kind: 'computer' } },
      { ...join, runtimeId: '' },
      { ...join, runtimeId: 9 },
    ]
    for (const frame of bad) expect(parseJoin(wire(frame)), JSON.stringify(frame)).toBeNull()
  })

  it('cleans the screen name for showing: no control characters, trimmed, capped', () => {
    expect(cleanScreenName('  the\u0007 laptop\n ')).toBe('the laptop')
    expect(cleanScreenName('x'.repeat(SCREEN_NAME_MAX + 50))).toHaveLength(SCREEN_NAME_MAX)
    expect(parseJoin(wire({ ...join, screen: { name: '\tMac\u0000Book ', kind: 'phone' } }))?.screen).toStrictEqual({ name: 'MacBook', kind: 'phone' })
  })
})

describe('join answers', () => {
  it('T-U-23.2.01 reads join-ok and every refusal code', () => {
    expect(parseJoinAnswer(wire({ t: 'join-ok', screenId: 's1', folder: '/p' }))).toStrictEqual({ t: 'join-ok', screenId: 's1', folder: '/p' })
    for (const reason of ['contract', 'folder', 'malformed', 'unavailable']) {
      expect(parseJoinAnswer(wire({ t: 'join-refused', reason }))).toStrictEqual({ t: 'join-refused', reason })
    }
  })

  it('T-U-23.2.01 rejects anything else', () => {
    for (const frame of [
      { t: 'join-ok' },
      { t: 'join-ok', screenId: '', folder: '/p' },
      { t: 'join-ok', screenId: 's1' },
      { t: 'join-refused', reason: 'socket /tmp/x.sock refused' },
      { t: 'hello' },
      null,
    ]) {
      expect(parseJoinAnswer(wire(frame)), JSON.stringify(frame)).toBeNull()
    }
  })
})

describe('T-U-23.2.32 the server\'s computer name in join-ok (Matt, 2026-12-08)', () => {
  it('is kept, cleaned; absent or empty means none (an older server)', () => {
    expect(parseJoinAnswer({ t: 'join-ok', screenId: 's', folder: '/f', serverName: ' Home\u0007 Mac ' })).toStrictEqual({ t: 'join-ok', screenId: 's', folder: '/f', serverName: 'Home Mac' })
    expect(parseJoinAnswer({ t: 'join-ok', screenId: 's', folder: '/f' })).toStrictEqual({ t: 'join-ok', screenId: 's', folder: '/f' })
    expect(parseJoinAnswer({ t: 'join-ok', screenId: 's', folder: '/f', serverName: 42 })).toStrictEqual({ t: 'join-ok', screenId: 's', folder: '/f' })
  })
})

describe('T-U-23.4.22 Forget\'s key removal ask (REQ-018 AC1)', () => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIE5vdC1hLXJlYWwta2V5LW9mLWEtdGVzdC0wMDAwMDE='
  it('carries the public key (type and key only)', () => {
    expect(parseJoinAsk({ t: 'join-ask', id: 3, ask: 'forget-key', key })).toStrictEqual({ t: 'join-ask', id: 3, ask: 'forget-key', key })
  })
  it('refuses a key with a comment, options, a line break, or too long', () => {
    for (const bad of [`${key} cooperate: Studio, added 2026-11-02`, `restrict ${key}`, `${key}\nssh-ed25519 AAAA`, `ssh-ed25519 ${'A'.repeat(8200)}`, 42]) {
      expect(parseJoinAsk({ t: 'join-ask', id: 3, ask: 'forget-key', key: bad })).toBeNull()
    }
  })
})
