// Clear data reaches remote servers' stores (REQ-016; Matt's ruling, 2026-12-04).
import { mkdirSync, rmSync } from 'fs'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { remotePartitionFor } from '../../shared/browserPartition'
import { remoteBrowserStoresOnDisk } from './remoteStores'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

let dir: string
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

describe('remote browser stores on disk', () => {
  it('lists each server\'s signed-in and research stores, and nothing local', () => {
    dir = makeTestTemp('partitions-')
    const signedIn = remotePartitionFor('matt@laptop:22', 'authenticated')
    const research = remotePartitionFor('matt@laptop:22', 'research')
    for (const p of [signedIn, research, 'persist:browser-shared', 'persist:browser-research', 'persist:ext-sticky-board']) {
      mkdirSync(path.join(dir, p.replace(/^persist:/, '')))
    }
    expect(remoteBrowserStoresOnDisk(dir)).toStrictEqual({ signedIn: [signedIn], research: [research] })
  })

  it('no Partitions folder yet: nothing to clear', () => {
    dir = ''
    expect(remoteBrowserStoresOnDisk(path.join(testTempFolder(), 'no-such-partitions'))).toStrictEqual({ signedIn: [], research: [] })
  })
})
