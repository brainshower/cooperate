// Workspace ownership and copied lock records
// Test Plan: workspace-portability §2
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  acquireProjectLock,
  releaseProjectLock,
  releaseAllProjectLocks,
  holdsProjectLock,
} from './projectLock'
import { BRAND } from '../shared/brand'
import { makeTestTemp } from '../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

describe('projectLock', () => {
  let root: string
  const lockFile = () => path.join(root, TEST_PROJECT_DIR, 'workspace.lock')
  const writeOwner = (pid: number) => {
    fs.mkdirSync(path.dirname(lockFile()), { recursive: true })
    fs.writeFileSync(lockFile(), JSON.stringify({ pid }))
  }

  beforeEach(() => {
    root = makeTestTemp('lock-')
  })
  afterEach(() => {
    releaseAllProjectLocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('acquires a free lock and records our pid', () => {
    expect(acquireProjectLock(root)).toBe(true)
    expect(holdsProjectLock(root)).toBe(true)
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf-8')).pid).toBe(process.pid)
  })

  it('reclaims a lock left by a dead pid', () => {
    writeOwner(999999) // overwhelmingly unlikely to be alive
    expect(acquireProjectLock(root)).toBe(true)
  })

  it('refuses a lock held by a live pid', () => {
    // The parent process is alive for the test and isn't our own pid.
    writeOwner(process.ppid)
    expect(acquireProjectLock(root)).toBe(false)
    expect(holdsProjectLock(root)).toBe(false)
  })

  it('release deletes our lock file', () => {
    acquireProjectLock(root)
    releaseProjectLock(root)
    expect(fs.existsSync(lockFile())).toBe(false)
  })

  it('release leaves a lock owned by someone else', () => {
    acquireProjectLock(root)
    writeOwner(process.ppid)
    releaseProjectLock(root)
    expect(fs.existsSync(lockFile())).toBe(true)
  })
})

// Requirement: REQ-002: A copied lock shall identify its original location even when its PID is alive.
it('T-I-956 permits a transferred lock but protects the other live workspace', () => {
  const base = makeTestTemp('copied-lock-')
  const a = path.join(base, 'a')
  const b = path.join(base, 'b')
  const file = path.join(a, TEST_PROJECT_DIR, 'workspace.lock')
  try {
    expect(acquireProjectLock(a)).toBe(true)
    const owner = { ...JSON.parse(fs.readFileSync(file, 'utf8')), pid: process.ppid }
    fs.writeFileSync(file, JSON.stringify(owner))
    releaseProjectLock(a)
    fs.cpSync(a, b, { recursive: true })
    expect(acquireProjectLock(a)).toBe(false)
    expect(acquireProjectLock(b)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toStrictEqual(owner)
  } finally { releaseProjectLock(b); fs.rmSync(base, { recursive: true, force: true }) }
})

// Requirement: REQ-010: Where exclusive write ownership cannot be established, the app shall not act as owner.
it('T-I-957 refuses a blocked lock path', () => {
  const base = makeTestTemp('failed-lock-')
  try {
    fs.writeFileSync(path.join(base, TEST_PROJECT_DIR), 'occupied')
    expect(acquireProjectLock(base)).toBe(false)
    expect(holdsProjectLock(base)).toBe(false)
  } finally { releaseProjectLock(base); fs.rmSync(base, { recursive: true, force: true }) }
})

// Requirement: REQ-003: A symbolic link shall not supply the owner record for an exclusive workspace lock.
it.skipIf(process.platform === 'win32')('T-I-963 refuses a lock link impersonating this process', () => {
  const base = makeTestTemp('linked-lock-')
  const root = path.join(base, 'workspace')
  const outside = path.join(base, 'outside')
  try {
    const original = JSON.stringify({ pid: process.pid })
    fs.writeFileSync(outside, original)
    fs.mkdirSync(path.join(root, TEST_PROJECT_DIR), { recursive: true })
    fs.symlinkSync(outside, path.join(root, TEST_PROJECT_DIR, 'workspace.lock'))
    expect(acquireProjectLock(root)).toBe(false)
    expect(fs.readFileSync(outside, 'utf8')).toBe(original)
  } finally { releaseProjectLock(root); fs.rmSync(base, { recursive: true, force: true }) }
})
