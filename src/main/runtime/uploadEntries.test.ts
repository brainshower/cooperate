// Real-fs coverage for uploadEntriesToRuntime against a Runtime backed by the
// electron-free file leaf ops (the same ones every daemon hosts). The file ops
// are plain fs against real paths, so we point sources/dest at temp dirs under
// os.tmpdir() and assert the bytes and tree that actually land on disk. The stub
// skips path validation (the real daemon validates against its allowed root; here
// the leaf ops are exercised directly).

import { writeFile, readFile, mkdir, symlink, rm, access } from 'node:fs/promises'
import path from 'node:path'
import posix from 'node:path/posix'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { uploadEntriesToRuntime } from './uploadEntries'
import * as fileLeaf from '../../runtime/capabilities/file'
import type { Runtime, FileHost } from './types'
import { makeTestTemp } from '../../test/testTempFolder'

// A Runtime whose file ops are the unvalidated leaf fs functions (what the
// daemon wraps with path validation). uploadEntriesToRuntime only touches
// file.stat / file.mkdir / file.writeBinary.
const localRuntime = {
  file: {
    stat: (p: string) => fileLeaf.statEntry(p),
    mkdir: (p: string) => fileLeaf.mkdirEntry(p),
    writeBinary: (p: string, data: Buffer) => fileLeaf.writeBinary(p, data),
  } as unknown as FileHost,
} as unknown as Runtime

let srcDir = ''
let destDir = ''

beforeEach(async () => {
  srcDir = makeTestTemp('upload-src-')
  destDir = makeTestTemp('upload-dest-')
})

afterEach(async () => {
  await rm(srcDir, { recursive: true, force: true }).catch(() => {})
  await rm(destDir, { recursive: true, force: true }).catch(() => {})
})

async function exists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

describe(uploadEntriesToRuntime, () => {
  it('copies a flat file byte-for-byte (binary safe)', async () => {
    const bytes = Buffer.from([0, 1, 2, 255])
    const src = path.join(srcDir, 'a.txt')
    await writeFile(src, bytes)

    const result = await uploadEntriesToRuntime(localRuntime, [src], destDir, 'copy')

    // uploadEntriesToRuntime targets a remote (POSIX) host, so created paths
    // are posix-joined even when localRuntime stands in on Windows.
    expect(result).toStrictEqual({ created: [posix.join(destDir, 'a.txt')], failed: 0 })
    await expect(readFile(path.join(destDir, 'a.txt'))).resolves.toStrictEqual(bytes)
    // copy leaves the source in place
    await expect(exists(src)).resolves.toBe(true)
  })

  it('auto-names on collision without clobbering the existing file', async () => {
    const original = Buffer.from('original')
    await writeFile(path.join(destDir, 'a.txt'), original)

    const incoming = Buffer.from('incoming')
    const src = path.join(srcDir, 'a.txt')
    await writeFile(src, incoming)

    const result = await uploadEntriesToRuntime(localRuntime, [src], destDir, 'copy')

    expect(result.failed).toBe(0)
    expect(result.created).toHaveLength(1)
    expect(path.basename(result.created[0])).toBe('a (2).txt')
    // original is untouched, the new copy carries the incoming bytes
    await expect(readFile(path.join(destDir, 'a.txt'))).resolves.toStrictEqual(original)
    await expect(readFile(result.created[0])).resolves.toStrictEqual(incoming)
  })

  it('move mode deletes the local source after upload', async () => {
    const src = path.join(srcDir, 'a.txt')
    await writeFile(src, Buffer.from('move me'))

    const result = await uploadEntriesToRuntime(localRuntime, [src], destDir, 'move')

    expect(result).toStrictEqual({ created: [posix.join(destDir, 'a.txt')], failed: 0 })
    await expect(exists(path.join(destDir, 'a.txt'))).resolves.toBe(true)
    await expect(access(src)).rejects.toBeTruthy()
  })

  it('uploads a directory tree recursively', async () => {
    const dir = path.join(srcDir, 'dir')
    await mkdir(path.join(dir, 'sub'), { recursive: true })
    await writeFile(path.join(dir, 'x.txt'), Buffer.from('x-contents'))
    await writeFile(path.join(dir, 'sub', 'y.txt'), Buffer.from('y-contents'))

    const result = await uploadEntriesToRuntime(localRuntime, [dir], destDir, 'copy')

    expect(result.failed).toBe(0)
    expect(result.created).toStrictEqual([posix.join(destDir, 'dir')])

    const x = path.join(destDir, 'dir', 'x.txt')
    const y = path.join(destDir, 'dir', 'sub', 'y.txt')
    await expect(readFile(x)).resolves.toStrictEqual(Buffer.from('x-contents'))
    await expect(readFile(y)).resolves.toStrictEqual(Buffer.from('y-contents'))
  })

  it('a top-level symlink resolves via realpath and uploads its target', async () => {
    // realpath is applied to the dragged path FIRST, so a top-level symlink is
    // followed to its target and DOES get uploaded (under the target's name).
    const real = path.join(srcDir, 'real.txt')
    const link = path.join(srcDir, 'link.txt')
    await writeFile(real, Buffer.from('real-bytes'))
    await symlink(real, link)

    const result = await uploadEntriesToRuntime(localRuntime, [link], destDir, 'copy')

    expect(result.failed).toBe(0)
    expect(result.created).toHaveLength(1)
    // named after the resolved target (real.txt), not the link
    expect(path.basename(result.created[0])).toBe('real.txt')
    await expect(readFile(result.created[0])).resolves.toStrictEqual(Buffer.from('real-bytes'))
  })

  it('inner symlinks inside an uploaded directory are skipped', async () => {
    const d = path.join(srcDir, 'd')
    await mkdir(d, { recursive: true })
    await writeFile(path.join(d, 'f.txt'), Buffer.from('f-bytes'))
    await symlink(path.join(d, 'f.txt'), path.join(d, 'inner-link'))

    const result = await uploadEntriesToRuntime(localRuntime, [d], destDir, 'copy')

    expect(result.failed).toBe(0)
    expect(result.created).toStrictEqual([posix.join(destDir, 'd')])

    // the regular file lands, the inner symlink is skipped by uploadOne
    await expect(readFile(path.join(destDir, 'd', 'f.txt'))).resolves.toStrictEqual(Buffer.from('f-bytes'))
    await expect(exists(path.join(destDir, 'd', 'inner-link'))).resolves.toBe(false)
  })

  it('counts a nonexistent source as failed and creates nothing', async () => {
    const missing = path.join(srcDir, 'does-not-exist.txt')

    const result = await uploadEntriesToRuntime(localRuntime, [missing], destDir, 'copy')

    expect(result).toStrictEqual({ created: [], failed: 1 })
  })
})
