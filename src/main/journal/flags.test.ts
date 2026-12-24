// Test Plan: optimization-capture §4.5.3, optimization-capture §4.5.5
import { mkdir, mkdtemp, readFile, readdir, rename, rm, appendFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { flagLocation, flagTranscriptReference, parseFlagReference } from './flagReference'
import { JournalWriter } from './journalWriter'

const build = { build: 'test', version: 'synthetic', commit: 'synthetic', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'fixture', role: 'computer' } as const
const envelope: ContextEnvelope = {
  capturedAt: '2026-12-11T12:00:00.000Z',
  path: [{ kind: 'workspace', id: 'ws-fixture', label: 'Synthetic workspace' }, { kind: 'session', id: 'fixture-chat', label: 'Synthetic chat' }],
  rendering: { windowId: 1, panel: { type: 'cateAgent', id: 'fixture-panel' }, location: null },
}

test('T-U-24.1.42 writes the whole redacted flag and its durable agent references and preserves a hand edit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-whole-flag-'))
  const journal = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, secrets: () => ['synthetic-test-secret'], onFailure: () => {} })
  const transcript = [
    { type: 'session', id: 'fixture-chat' },
    ...Array.from({ length: 13 }, (_, i) => ({ type: 'message', id: 'entry-' + i, message: 'private synthetic message' })),
  ].map(row => JSON.stringify(row)).join('\n') + '\n{"partial":'
  const ref = flagTranscriptReference(transcript)
  try {
    expect(flagLocation(envelope)).toStrictEqual({ chat: 'fixture-chat', panel: 'fixture-panel' })
    expect(ref).toStrictEqual({ session: 'ses_fixture-chat', entries: Array.from({ length: 10 }, (_, i) => 'entry-' + (i + 3)) })
    expect(parseFlagReference({ actor: 'agent-fixture', ref })).toStrictEqual({ actor: 'agent-fixture', ref })
    expect(parseFlagReference({ actor: 'agent-fixture', ref: { session: 'wrong-prefix', entries: [1] } })).toStrictEqual({ actor: 'agent-fixture' })
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal, enabled: true })
    const secret = 'synthetic-test-secret'
    const note = secret + 'x'.repeat(60_000 - secret.length)
    const redacted = note.replace(secret, '[redacted]')
    await expect(writer.saveFlag(note, 'key', envelope, { ws: 'ws-fixture', server: 'server-fixture', actor: 'agent-fixture', ref })).resolves.toBe('written')
    const [day] = await readdir(path.join(journal, 'runs'))
    const [name] = await readdir(path.join(journal, 'runs', day))
    const file = path.join(journal, 'runs', day, name)
    const parsed = (await readFile(file, 'utf8')).trimEnd().split('\n').map(row => JSON.parse(row))
    expect(parsed).toHaveLength(2)
    expect(parsed[1]).toMatchObject({
      kind: 'user.flag', actor: 'agent-fixture', panel: 'fixture-panel', ws: 'ws-fixture', ref,
      data: { agent: 'agent-fixture', server: 'server-fixture', note: redacted, via: 'key', envelope },
    })
    const markdown = path.join(journal, 'flags', day + '.md')
    const first = await readFile(markdown, 'utf8')
    expect(first).toContain(redacted)
    expect(first).toContain(parsed[1].id)
    expect(first).toContain('Synthetic workspace')
    expect(first).toContain('Synthetic chat')
    await appendFile(markdown, '\nHand-edited synthetic annotation.\n')
    await expect(writer.saveFlag('Next synthetic flag', 'key', envelope)).resolves.toBe('written')
    const second = await readFile(markdown, 'utf8')
    expect(second.startsWith(first + '\nHand-edited synthetic annotation.\n')).toBe(true)
    expect(second).toContain('Next synthetic flag')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.53 leaves no flag in the journal or profile while paused, including after resume', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-paused-flag-'))
  const journal = path.join(root, 'journal')
  const detached = path.join(root, 'detached')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal, enabled: true })
    await rename(journal, detached)
    await writer.checkFolder()
    expect(writer.status).toBe('paused')
    await expect(writer.saveFlag('Never persist this synthetic note', 'key', envelope)).resolves.toBe('unavailable')
    await writer.flush()
    const state = JSON.parse(await readFile(path.join(root, 'optimization-capture-state.json'), 'utf8'))
    expect(Object.keys(state).sort()).toStrictEqual(['collected', 'folderKey', 'pause'])
    expect(state.pause).toStrictEqual({ from: expect.any(String), missed: 0 })
    await expect(readdir(path.join(detached, 'flags'))).resolves.toStrictEqual([])
    await expect(readdir(journal)).rejects.toMatchObject({ code: 'ENOENT' })
    await rename(detached, journal)
    await writer.checkFolder()
    expect(writer.status).toBe('recording')
    await expect(readdir(path.join(journal, 'flags'))).resolves.toStrictEqual([])
    const [day] = await readdir(path.join(journal, 'runs'))
    const [name] = await readdir(path.join(journal, 'runs', day))
    await expect(readFile(path.join(journal, 'runs', day, name), 'utf8')).resolves.not.toContain('"user.flag"')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.42 keeps appending after a hand edit at the top of the flags file and leaves a file with no flag alone', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-flag-top-edit-'))
  const journal = path.join(root, 'journal')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: journal, enabled: true })
    await expect(writer.saveFlag('First synthetic flag', 'key', envelope)).resolves.toBe('written')
    const [day] = await readdir(path.join(journal, 'runs'))
    const markdown = path.join(journal, 'flags', day + '.md')
    const first = await readFile(markdown, 'utf8')
    await writeFile(markdown, '# Synthetic title added by hand\n\nA synthetic remark.\n\n' + first)
    const edited = await readFile(markdown, 'utf8')
    await expect(writer.saveFlag('Second synthetic flag', 'key', envelope)).resolves.toBe('written')
    const second = await readFile(markdown, 'utf8')
    expect(second.startsWith(edited)).toBe(true)
    expect(second.slice(edited.length)).toMatch(/^## \S+ · evt_[0-9A-Z]{26}\n[\s\S]*> Second synthetic flag\n/)

    await writeFile(markdown, '# Synthetic notes with no flag in them\n')
    await expect(writer.saveFlag('Third synthetic flag', 'key', envelope)).resolves.toBe('written')
    await expect(readFile(markdown, 'utf8')).resolves.toBe('# Synthetic notes with no flag in them\n')
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
