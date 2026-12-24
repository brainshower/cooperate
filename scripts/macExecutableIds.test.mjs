// T-U-23.3.34 — the Mac app's programs get a Mach-O UUID of their own, the same from build
// to build, so macOS's Local Network privacy tells the app apart from Electron
// (Always-On Server Fixes REQ-007, GAP-049).
// Test Plan: always-on-server-fixes §4.6.2
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { setMachOUuids, uuidFromSeed } = require('./macExecutableIds.cjs')

const ELECTRON_UUID = Buffer.from('4c4c444255553144a18e45a58c7b8415', 'hex')

/** A minimal 64-bit Mach-O: header, one LC_SEGMENT_64-sized filler command, LC_UUID. */
function thinMachO(cpuType, uuid = ELECTRON_UUID) {
  const filler = 72
  const buffer = Buffer.alloc(32 + filler + 24 + 16)
  buffer.writeUInt32LE(0xfeedfacf, 0)
  buffer.writeInt32LE(cpuType, 4)
  buffer.writeUInt32LE(2, 16)
  buffer.writeUInt32LE(filler + 24, 20)
  buffer.writeUInt32LE(0x19, 32)
  buffer.writeUInt32LE(filler, 36)
  buffer.writeUInt32LE(0x1b, 32 + filler)
  buffer.writeUInt32LE(24, 32 + filler + 4)
  uuid.copy(buffer, 32 + filler + 8)
  buffer.fill(0xab, 32 + filler + 24)
  return buffer
}
const uuidOf = (buffer, sliceAt = 0) => buffer.subarray(sliceAt + 32 + 72 + 8, sliceAt + 32 + 72 + 24)

/** A universal (fat) file with the two slices at 4 KiB boundaries. */
function fatMachO(a, b) {
  const header = Buffer.alloc(4096)
  header.writeUInt32BE(0xcafebabe, 0)
  header.writeUInt32BE(2, 4)
  header.writeInt32BE(0x01000007, 8); header.writeUInt32BE(4096, 16); header.writeUInt32BE(a.length, 20)
  header.writeInt32BE(0x0100000c, 28); header.writeUInt32BE(8192, 36); header.writeUInt32BE(b.length, 40)
  const pad = (slice) => Buffer.concat([slice, Buffer.alloc(4096 - slice.length)])
  return Buffer.concat([header, pad(a), pad(b)])
}

describe('T-U-23.3.34 the Mac app\'s programs get a UUID of their own', () => {
  it('T-U-23.3.34 a thin program\'s Electron UUID is replaced, and nothing else changes', () => {
    const original = thinMachO(0x01000007)
    const buffer = Buffer.from(original)
    const [uuid] = setMachOUuids(buffer, 'design.example.app:Example')
    expect(uuidOf(buffer).equals(ELECTRON_UUID)).toBe(false)
    expect(uuidOf(buffer).equals(uuid)).toBe(true)
    const differing = [...buffer].filter((byte, i) => byte !== original[i]).length
    expect(differing).toBeLessThanOrEqual(16)
    expect(buffer).toHaveLength(original.length)
  })

  it('T-U-23.3.34 the same app and program get the same UUID in every build; another program a different one', () => {
    const first = thinMachO(0x01000007)
    const again = thinMachO(0x01000007)
    const helper = thinMachO(0x01000007)
    setMachOUuids(first, 'design.example.app:Example')
    setMachOUuids(again, 'design.example.app:Example')
    setMachOUuids(helper, 'design.example.app:Example Helper')
    expect(uuidOf(first).equals(uuidOf(again))).toBe(true)
    expect(uuidOf(first).equals(uuidOf(helper))).toBe(false)
  })

  it('T-U-23.3.34 each slice of a universal program gets its own UUID', () => {
    const buffer = fatMachO(thinMachO(0x01000007), thinMachO(0x0100000c))
    const uuids = setMachOUuids(buffer, 'design.example.app:Example')
    expect(uuids).toHaveLength(2)
    expect(uuidOf(buffer, 4096).equals(uuids[0])).toBe(true)
    expect(uuidOf(buffer, 8192).equals(uuids[1])).toBe(true)
    expect(uuids[0].equals(uuids[1])).toBe(false)
  })

  it('T-U-23.3.34 a file that isn\'t a 64-bit Mach-O, or has no UUID, is refused unchanged', () => {
    const text = Buffer.from('#!/bin/sh\necho hi\n'.padEnd(64, ' '))
    expect(() => setMachOUuids(Buffer.from(text), 'seed')).toThrow()
    const noUuid = thinMachO(0x01000007)
    noUuid.writeUInt32LE(0x2, 32 + 72)
    expect(() => setMachOUuids(noUuid, 'seed')).toThrow(/no LC_UUID/)
  })

  it('T-U-23.3.34 the UUID is a well-formed version-4 UUID', () => {
    const uuid = uuidFromSeed('design.example.app:Example:16777223')
    expect(uuid[6] >> 4).toBe(4)
    expect(uuid[8] >> 6).toBe(2)
  })
})
