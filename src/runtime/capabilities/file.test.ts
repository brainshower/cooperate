// File capability — directory metadata, file I/O, and range reads
// Test Plans: file-date-time §1, video-support §4.1.1, map-board-nav-open §1
// NO-TRACE: Other cases cover existing standalone file capability behavior.
// Atomic write behavior of the daemon file capability: tmp+rename (no stray
// tmp left behind), existing-mode preservation across the inode swap, symlink
// refusal, and parent-dir creation. Same code serves local and remote hosts.

import { describe, it, expect, beforeEach, afterEach, test, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { writeFile, writeBinary, readFile, readEditorFile, readDir, EDITOR_MAX_BYTES, readRange, READ_RANGE_MAX_BYTES } from './file'
import { buildDaemonRuntime } from './index'
import { addAllowedRoot, removeAllowedRoot } from '../../main/ipc/pathValidation'
import { makeTestTemp } from '../../test/testTempFolder'

const posixIt = process.platform === 'win32' ? it.skip : it

let dir: string
beforeEach(async () => {
  dir = makeTestTemp('file-cap-')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

// Requirement (draft): REQ-002: When resource detection is requested, the listing shall identify unambiguous resource folders by kind and title.
test('T-U-0.129.01 shows titles for map and board folders with one descriptor', async () => {
  for (const folder of ['map', 'board', 'both']) await fs.mkdir(path.join(dir, folder))
  await fs.writeFile(path.join(dir, 'map', 'map.yaml'), 'name: Research\n')
  await fs.writeFile(path.join(dir, 'board', 'board.yaml'), 'name: Launch\n')
  await fs.writeFile(path.join(dir, 'both', 'map.yaml'), 'name: Research\n')
  await fs.writeFile(path.join(dir, 'both', 'board.yaml'), 'name: Launch\n')

  const rows = await readDir(dir, new Set(), true)

  expect(rows).toMatchObject([
    { name: 'board', folderTool: { kind: 'board', name: 'Launch' } },
    { name: 'both' },
    { name: 'map', folderTool: { kind: 'map', name: 'Research' } },
  ])
  expect(rows[1]).not.toHaveProperty('folderTool')
})

describe('writeFile (atomic)', () => {
  it('writes content and leaves no tmp file behind', async () => {
    const target = path.join(dir, 'a.json')
    await writeFile(target, '{"ok":true}')
    await expect(readFile(target)).resolves.toBe('{"ok":true}')
    await expect(fs.readdir(dir)).resolves.toStrictEqual(['a.json'])
  })

  it('creates missing parent directories', async () => {
    const target = path.join(dir, 'nested', 'deep', 'b.txt')
    await writeFile(target, 'x')
    await expect(readFile(target)).resolves.toBe('x')
  })

  it('overwrites an existing file completely', async () => {
    const target = path.join(dir, 'c.txt')
    await writeFile(target, 'long original content')
    await writeFile(target, 'short')
    await expect(readFile(target)).resolves.toBe('short')
    await expect(fs.readdir(dir)).resolves.toStrictEqual(['c.txt'])
  })

  posixIt('preserves the existing file mode across the rename (executable bit survives a save)', async () => {
    const target = path.join(dir, 'script.sh')
    await writeFile(target, '#!/bin/sh\necho one\n')
    await fs.chmod(target, 0o755)
    await writeFile(target, '#!/bin/sh\necho two\n')
    const mode = (await fs.stat(target)).mode & 0o7777
    expect(mode).toBe(0o755)
  })

  posixIt('refuses to write through a symlink', async () => {
    const real = path.join(dir, 'real.txt')
    const link = path.join(dir, 'link.txt')
    await fs.writeFile(real, 'original')
    await fs.symlink(real, link)
    await expect(writeFile(link, 'clobber')).rejects.toThrow(/symbolic link/)
    await expect(fs.readFile(real, 'utf-8')).resolves.toBe('original')
  })
})

describe('writeBinary (atomic)', () => {
  it('round-trips bytes and leaves no tmp file behind', async () => {
    const target = path.join(dir, 'blob.bin')
    const bytes = Buffer.from([0, 1, 2, 255, 254, 128])
    await writeBinary(target, bytes)
    await expect(fs.readFile(target)).resolves.toStrictEqual(bytes)
    await expect(fs.readdir(dir)).resolves.toStrictEqual(['blob.bin'])
  })
})


describe('editor file reads', () => {
  it('opens extensionless text and rejects binary data', async () => {
    const target = path.join(dir, 'file')
    await fs.writeFile(target, 'hello world\n')
    await expect(readEditorFile(target)).resolves.toBe('hello world\n')
    await fs.writeFile(target, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]))
    await expect(readEditorFile(target)).rejects.toMatchObject({ code: 'CATE_BINARY_FILE' })
  })

  it('rejects oversized text before decoding', async () => {
    const target = path.join(dir, 'large.txt')
    await fs.writeFile(target, Buffer.alloc(EDITOR_MAX_BYTES + 1, 97))
    await expect(readEditorFile(target)).rejects.toMatchObject({ code: 'CATE_FILE_TOO_LARGE' })
  })
})

describe('readRange (REQ-001)', () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i))

  it('T-U-001 returns exactly [offset, offset+length) and the total size, without a whole-file read', async () => {
    const target = path.join(dir, 'clip.bin')
    await fs.writeFile(target, bytes)
    const whole = vi.spyOn(fs, 'readFile')
    // Record every read on the file handle: only the requested span is read.
    const reads: Array<{ length: number; position: number }> = []
    const realOpen = fs.open.bind(fs)
    const open = vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args)
      const realRead = handle.read.bind(handle) as (buffer: Buffer, offset: number, length: number, position: number) => ReturnType<typeof handle.read>
      ;(handle as unknown as { read: typeof realRead }).read = (buffer, offset, length, position) => {
        reads.push({ length, position })
        return realRead(buffer, offset, length, position)
      }
      return handle
    })
    const result = await readRange(target, 10, 20)
    open.mockRestore()
    expect(result.size).toBe(256)
    expect([...result.data]).toStrictEqual([...bytes.subarray(10, 30)])
    expect(whole).not.toHaveBeenCalled()
    expect(reads.length).toBeGreaterThan(0)
    for (const read of reads) {
      expect(read.position).toBeGreaterThanOrEqual(10)
      expect(read.position + read.length).toBeLessThanOrEqual(30)
    }
  })

  it('T-U-001 a span that runs past the end returns only the bytes that exist', async () => {
    const target = path.join(dir, 'clip.bin')
    await fs.writeFile(target, bytes)
    const result = await readRange(target, 250, 100)
    expect([...result.data]).toStrictEqual([...bytes.subarray(250)])
  })

  it('T-U-002 a request over 4 MiB returns 4 MiB', async () => {
    const target = path.join(dir, 'big.bin')
    await fs.writeFile(target, Buffer.alloc(READ_RANGE_MAX_BYTES + 1024, 7))
    const result = await readRange(target, 0, READ_RANGE_MAX_BYTES * 2)
    expect(READ_RANGE_MAX_BYTES).toBe(4_194_304)
    expect(result.data).toHaveLength(READ_RANGE_MAX_BYTES)
    expect(result.size).toBe(READ_RANGE_MAX_BYTES + 1024)
  })

  it('T-U-003 offset at or past the end returns empty data with the correct size', async () => {
    const target = path.join(dir, 'clip.bin')
    await fs.writeFile(target, bytes)
    for (const offset of [256, 9999]) {
      const result = await readRange(target, offset, 10)
      expect(result.data).toHaveLength(0)
      expect(result.size).toBe(256)
    }
  })

  it('T-U-004 a negative or non-integer offset or length rejects', async () => {
    const target = path.join(dir, 'clip.bin')
    await fs.writeFile(target, bytes)
    for (const [offset, length] of [[-1, 10], [1.5, 10], [0, -5], [0, 2.2], [Number.NaN, 1]]) {
      await expect(readRange(target, offset, length)).rejects.toThrow(/non-negative integer/)
    }
  })

  it('T-U-004 a missing file rejects with ENOENT', async () => {
    await expect(readRange(path.join(dir, 'missing.mp4'), 0, 10)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('daemon readRange path validation (REQ-001)', () => {
  let root: string
  beforeEach(async () => {
    root = await fs.realpath(dir)
    addAllowedRoot(root, 'range-test')
  })
  afterEach(() => removeAllowedRoot(root, 'range-test'))

  it('T-U-001 reads inside the allowed root through the daemon FileHost', async () => {
    await fs.writeFile(path.join(root, 'a.bin'), Buffer.from('abcdef'))
    const runtime = buildDaemonRuntime({ id: 'test' }).runtime
    const result = await runtime.file.readRange(path.join(root, 'a.bin'), 2, 3, { scopeId: 'range-test' })
    expect(result.data.toString()).toBe('cde')
    expect(result.size).toBe(6)
  })

  posixIt('T-U-006 a path outside the allowed roots is rejected before any read', async () => {
    const runtime = buildDaemonRuntime({ id: 'test' }).runtime
    const open = vi.spyOn(fs, 'open')
    await expect(runtime.file.readRange('/etc/hosts', 0, 10, { scopeId: 'range-test' })).rejects.toThrow(
      /Access denied|outside allowed directories/,
    )
    expect(open).not.toHaveBeenCalled()
  })
})

// Requirement: REQ-001: A directory listing shall report the modification time for each ordinary file.
test('T-U-0.1.01 returns the file modification time alongside directory entries', async () => {
  const file = path.join(dir, 'notes.md')
  const modified = new Date('2026-12-20T14:35:00Z')
  await fs.writeFile(file, '# Notes')
  await fs.utimes(file, modified, modified)
  await fs.mkdir(path.join(dir, 'drafts'))

  const entries = await readDir(dir, new Set())

  expect(entries[1]).toMatchObject({ name: 'notes.md', mtimeMs: modified.valueOf() })
  expect(entries[0]).toMatchObject({ name: 'drafts', isDirectory: true })
  expect(entries[0]).not.toHaveProperty('mtimeMs')
})

async function addCardSymlink(root: string) {
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(root, 'board', 'board.yaml'), path.join(root, 'board', 'linked.card.md'))
  }
}

// Requirement: REQ-004: The runtime shall prefer backing content modification times and fall back to YAML for empty items.
test('T-U-0.1.07 measures named item content and falls back to the descriptor for empty items', async () => {
  const root = await fs.realpath(dir)
  const content = new Date('2026-12-18T14:35:00Z')
  const attachment = new Date('2026-12-19T14:35:00Z')
  const descriptor = new Date('2026-12-20T14:35:00Z')
  const { runtime } = buildDaemonRuntime({ id: 'test' })
  const fixtures = [
    ['board/board.yaml', descriptor], ['board/archived/one.card.md', content], ['board/.history/log', descriptor],
    ['map/map.yaml', descriptor], ['map/one.node.md', content],
    ['extension/item.yaml', descriptor], ['extension/records/note.md', content], ['extension/files/note/attachment.png', attachment],
    ['empty/item.yaml', descriptor], ['artifact/artifact.html', content],
  ] as const
  for (const [relative, time] of fixtures) {
    const file = path.join(root, relative)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'fixture')
    await fs.utimes(file, time, time)
  }
  await addCardSymlink(root)
  addAllowedRoot(root, 'item-time-test')
  try {
    const result = await runtime.file.itemModifiedTimes?.([
      { path: path.join(root, 'board'), kind: 'board' },
      { path: path.join(root, 'map'), kind: 'map' },
      { path: path.join(root, 'extension'), kind: 'item' },
      { path: path.join(root, 'empty'), kind: 'item' },
      { path: path.join(root, 'artifact', 'artifact.html'), kind: 'artifact' },
      { path: path.join(root, 'missing'), kind: 'board' },
    ], { scopeId: 'item-time-test' })

    expect(result).toStrictEqual([+content, +content, +attachment, +descriptor, +content, null])
  } finally {
    removeAllowedRoot(root, 'item-time-test')
  }
})
