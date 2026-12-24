// T-U-23.2.07 — the join contract (Always-On Server REQ-005 AC1, AC4, AC5):
// a server older but within the contract is joined with an update note; outside
// it the join is refused; no outcome falls back to a back end of the joining
// app's own; the contract is versioned apart from the release and the back end's
// contract. Test Plan §4.1.5.
import { describe, expect, it } from 'vitest'
import {
  JOIN_CONTRACT_RANGE,
  JOIN_CONTRACT_VERSION,
  JOIN_FEATURES,
  JOIN_REQUIRED_FEATURES,
  joinContractFit,
  screenContractFits,
  type JoinFit,
} from './joinContract'
import { RUNTIME_PROTOCOL_VERSION } from '../../runtime/protocol'

// This app speaks 2 to 4 in these cases, so "older", "within" and "newer" all exist.
const own = { range: { oldest: 2, newest: 4 }, required: ['backend', 'liveness'] }
const features = ['backend', 'liveness']

describe('join contract fit (the joining app reads the server hello)', () => {
  it('T-U-23.2.07 same contract: join, no note', () => {
    expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features }, own)).toStrictEqual({ kind: 'join' })
  })

  it('T-U-23.2.07 a newer server that still speaks this app\'s newest: join, no note', () => {
    expect(joinContractFit({ contract: { oldest: 3, newest: 6 }, features }, own)).toStrictEqual({ kind: 'join' })
  })

  it('T-U-23.2.07 server older but within the contract: join with the update note (AC1)', () => {
    expect(joinContractFit({ contract: { oldest: 1, newest: 3 }, features }, own)).toStrictEqual({ kind: 'join-with-update-note' })
    expect(joinContractFit({ contract: { oldest: 2, newest: 2 }, features }, own)).toStrictEqual({ kind: 'join-with-update-note' })
  })

  it('T-U-23.2.07 an older release speaking the same contract: join with the update note (AC1)', () => {
    const terms = { ...own, release: '0.2.0' }
    expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features, release: '0.1.9' }, terms)).toStrictEqual({ kind: 'join-with-update-note' })
    expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features, release: '0.2.0-dev.3' }, terms)).toStrictEqual({ kind: 'join-with-update-note' })
  })

  it('T-U-23.2.07 the same or a newer release, or one not known, joins with no note', () => {
    const terms = { ...own, release: '0.2.0-dev.3' }
    for (const release of ['0.2.0-dev.3', '0.2.0-dev.4', '0.2.0', '1.0.0', undefined]) {
      expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features, release }, terms)).toStrictEqual({ kind: 'join' })
    }
    // This app's own release not given: the release isn't compared.
    expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features, release: '0.0.1' }, own)).toStrictEqual({ kind: 'join' })
  })

  it('T-U-23.2.07 an older release never makes a join of an outside contract (the release doesn\'t decide, AC5)', () => {
    const terms = { ...own, release: '0.2.0' }
    expect(joinContractFit({ contract: { oldest: 5, newest: 7 }, features, release: '0.1.0' }, terms)).toStrictEqual({ kind: 'refuse', reason: 'server-newer' })
    expect(joinContractFit({ contract: { oldest: 1, newest: 1 }, features, release: '9.0.0' }, terms)).toStrictEqual({ kind: 'refuse', reason: 'server-older' })
  })

  it('T-U-23.2.07 server outside the contract, older: refused (AC4)', () => {
    expect(joinContractFit({ contract: { oldest: 1, newest: 1 }, features }, own)).toStrictEqual({ kind: 'refuse', reason: 'server-older' })
  })

  it('T-U-23.2.07 server outside the contract, newer: refused (AC4)', () => {
    expect(joinContractFit({ contract: { oldest: 5, newest: 7 }, features }, own)).toStrictEqual({ kind: 'refuse', reason: 'server-newer' })
  })

  it('T-U-23.2.07 a server missing a needed feature is refused, naming the feature', () => {
    expect(joinContractFit({ contract: { oldest: 2, newest: 4 }, features: ['backend'] }, own))
      .toStrictEqual({ kind: 'refuse', reason: 'missing-feature', feature: 'liveness' })
  })

  it('T-U-23.2.07 a broken range in the hello is refused, never joined', () => {
    for (const contract of [{ oldest: 3, newest: 2 }, { oldest: 0, newest: 3 }, { oldest: 2.5, newest: 3 }]) {
      expect(joinContractFit({ contract, features }, own).kind).toBe('refuse')
    }
  })

  it('T-U-23.2.07 no outcome starts a back end of the joining app\'s own (AC4, INV-01)', () => {
    const kinds = new Set<JoinFit['kind']>()
    for (let oldest = 1; oldest <= 7; oldest += 1) {
      for (let newest = oldest; newest <= 7; newest += 1) {
        kinds.add(joinContractFit({ contract: { oldest, newest }, features }, own).kind)
        kinds.add(joinContractFit({ contract: { oldest, newest }, features: [] }, own).kind)
      }
    }
    expect([...kinds].sort()).toStrictEqual(['join', 'join-with-update-note', 'refuse'])
  })

  it('T-U-23.2.07 this release joins a server of the same release', () => {
    expect(joinContractFit({ contract: JOIN_CONTRACT_RANGE, features: [...JOIN_FEATURES] })).toStrictEqual({ kind: 'join' })
    for (const feature of JOIN_REQUIRED_FEATURES) expect(JOIN_FEATURES).toContain(feature)
  })
})

describe('join contract on the server side', () => {
  it('T-U-23.2.07 accepts a screen whose range overlaps, refuses one that doesn\'t', () => {
    const server = { oldest: 2, newest: 4 }
    expect(screenContractFits({ oldest: 4, newest: 9 }, server)).toBe(true)
    expect(screenContractFits({ oldest: 1, newest: 2 }, server)).toBe(true)
    expect(screenContractFits({ oldest: 5, newest: 9 }, server)).toBe(false)
    expect(screenContractFits({ oldest: 1, newest: 1 }, server)).toBe(false)
    expect(screenContractFits(undefined, server)).toBe(false)
    expect(screenContractFits({ oldest: 3, newest: 2 }, server)).toBe(false)
  })
})

describe('join contract versioning (AC5)', () => {
  it('T-U-23.2.07 is its own number: not the release, not the back end\'s contract', async () => {
    const source = await import('node:fs').then(fs => fs.readFileSync(new URL('./joinContract.ts', import.meta.url), 'utf8'))
    // Nothing imported from the release number or the back end's protocol.
    expect(source).not.toMatch(/^import .*(runtime\/version|runtime\/protocol|package\.json)/m)
    expect(Number.isInteger(JOIN_CONTRACT_VERSION)).toBe(true)
    expect(JOIN_CONTRACT_RANGE.newest).toBe(JOIN_CONTRACT_VERSION)
    // Changing the back end's contract leaves the join contract where it is.
    expect(RUNTIME_PROTOCOL_VERSION).toBeTypeOf('number')
  })
})
