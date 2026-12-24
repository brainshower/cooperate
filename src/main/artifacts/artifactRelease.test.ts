// Artifacts REQ-029 (T-I-012): Send writes `changes.json` in the artifact's
// folder and delivers the §7.3 brief to the creator chat, once. Real files on a
// temp folder; the chat is a stand-in for `codingManager.wakeActor`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { ARTIFACT_CHANGES_FILE, composeArtifactBrief, readArtifactChanges, sendArtifactChanges, type ArtifactReleaseInput } from './artifactRelease'
import { isReleaseBrief } from '../../shared/releaseBriefMarker'
import { makeTestTemp } from '../../test/testTempFolder'

const SOURCE = 'export const data = { tasks: [] }\nexport default () => null\n'
const tasks = (done: number[]) => ({ title: 'Launch checklist', tasks: Array.from({ length: 8 }, (_, index) => ({ id: `t${index + 1}`, done: done.includes(index) })) })
let folder: string
let deps: { hasSession: ReturnType<typeof vi.fn<(actorId: string) => boolean>>; wakeActor: ReturnType<typeof vi.fn<(actorId: string, text: string) => Promise<void>>> }
const input = (overrides: Partial<ArtifactReleaseInput> = {}): ArtifactReleaseInput => ({
  folder, id: 'art_1a2b3c', label: 'Launch checklist', creatorChat: 'actor-chat', actor: 'human:process',
  baseline: tasks([0, 1]), data: tasks([0, 1, 4, 6]), note: 'Ravi confirmed the review', clock: () => Date.parse('2026-11-11T14:02:00Z'), ...overrides,
})
const file = () => path.join(folder, ARTIFACT_CHANGES_FILE)
const written = async () => JSON.parse(await fs.readFile(file(), 'utf8'))

beforeEach(async () => {
  folder = makeTestTemp('artifact-release-')
  await fs.writeFile(path.join(folder, 'artifact.jsx'), SOURCE)
  deps = { hasSession: vi.fn(() => true), wakeActor: vi.fn(async () => undefined) }
})
afterEach(async () => { await fs.chmod(folder, 0o755).catch(() => undefined); await fs.rm(folder, { recursive: true, force: true }) })

describe('the release brief', () => {
  it('T-I-012 reads as §7.3 says, line for line', () => {
    expect(composeArtifactBrief({ id: 'art_1a2b3c', label: 'Launch checklist', actor: 'human:process', at: '2026-11-11T14:02:00Z', note: 'Ravi confirmed the review' })).toBe([
      'review-released',
      'artifact: art_1a2b3c  (Launch checklist)',
      'by:       human:process',
      'at:       2026-11-11T14:02:00Z',
      'note:     Ravi confirmed the review',
      'next:     artifact_changes({ artifact: "art_1a2b3c" })',
    ].join('\n'))
  })

  it('T-I-012 has no note line without a note, and keeps a note on one line', () => {
    for (const note of [undefined, null, '', '   ']) expect(composeArtifactBrief({ id: 'art_1a2b3c', label: 'L', actor: 'a', at: 't', note })).not.toContain('note:')
    expect(composeArtifactBrief({ id: 'art_1a2b3c', label: 'L', actor: 'a', at: 't', note: ' first\nsecond\r\nthird ' })).toContain('note:     first second third\n')
  })
})

describe('Send', () => {
  it('T-I-012 writes { sentAt, note, baseline, delta } and delivers the marked brief to the creator chat', async () => {
    await expect(sendArtifactChanges(input(), deps)).resolves.toStrictEqual({ ok: true, sentAt: '2026-11-11T14:02:00.000Z' })
    const changes = {
      sentAt: '2026-11-11T14:02:00.000Z', note: 'Ravi confirmed the review', baseline: tasks([0, 1]),
      delta: [{ op: 'replace', path: '/tasks/4/done', value: true }, { op: 'replace', path: '/tasks/6/done', value: true }],
    }
    await expect(written()).resolves.toStrictEqual(changes)
    await expect(readArtifactChanges(folder)).resolves.toStrictEqual(changes)
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
    const [actor, text] = deps.wakeActor.mock.calls[0]
    expect(actor).toBe('actor-chat')
    expect(isReleaseBrief(text)).toBe(true)
    expect(text.slice(text.indexOf('\n') + 1)).toBe(composeArtifactBrief({ id: 'art_1a2b3c', label: 'Launch checklist', actor: 'human:process', at: '2026-11-11T14:02:00.000Z', note: 'Ravi confirmed the review' }))
    // INV-02: Send never rewrites the artifact; the folder gains only changes.json.
    await expect(fs.readFile(path.join(folder, 'artifact.jsx'), 'utf8')).resolves.toBe(SOURCE)
    expect((await fs.readdir(folder)).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
  })

  it('T-I-012 a send without a note stores null and briefs without a note line', async () => {
    await sendArtifactChanges(input({ note: '  ' }), deps)
    expect((await written()).note).toBeNull()
    expect(deps.wakeActor.mock.calls[0][1]).not.toContain('note:')
  })

  it('T-I-012 the changes are on disk, marked pending, before the chat is woken', async () => {
    deps.wakeActor.mockImplementation(async () => { await expect(written()).resolves.toMatchObject({ delivery: 'pending', note: 'Ravi confirmed the review' }) })
    await expect(sendArtifactChanges(input(), deps)).resolves.toMatchObject({ ok: true })
    await expect(written()).resolves.not.toHaveProperty('delivery')
  })

  it('T-I-012 Send pressed twice delivers once', async () => {
    let release: () => void = () => {}
    deps.wakeActor.mockReturnValue(new Promise<void>(resolve => { release = resolve }))
    const first = sendArtifactChanges(input(), deps)
    const second = sendArtifactChanges(input(), deps)
    await vi.waitFor(() => expect(deps.wakeActor).toHaveBeenCalledTimes(1))
    release()
    await expect(first).resolves.toStrictEqual(await second)
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
  })

  it('T-I-012 a later send, once the first is through, is its own delivery with only the new changes', async () => {
    await sendArtifactChanges(input(), deps)
    await sendArtifactChanges(input({ baseline: tasks([0, 1, 4, 6]), data: tasks([0, 1, 4, 6, 7]), note: null, clock: () => Date.parse('2026-11-11T15:00:00Z') }), deps)
    expect(deps.wakeActor).toHaveBeenCalledTimes(2)
    await expect(written()).resolves.toStrictEqual({ sentAt: '2026-11-11T15:00:00.000Z', note: null, baseline: tasks([0, 1, 4, 6]), delta: [{ op: 'replace', path: '/tasks/7/done', value: true }] })
  })

  it('T-I-012 a write failure sends nothing and says so, so the strip stays', async () => {
    await fs.rm(folder, { recursive: true, force: true })
    const result = await sendArtifactChanges(input(), deps)
    expect(result).toMatchObject({ ok: false, code: 'write-failed' })
    expect(deps.wakeActor).not.toHaveBeenCalled()
    await expect(readArtifactChanges(folder)).resolves.toBeNull()
  })

  it('T-I-012 a write failure leaves what was sent before as it was', async () => {
    await sendArtifactChanges(input(), deps)
    const before = await fs.readFile(file(), 'utf8')
    await fs.chmod(folder, 0o555)
    await expect(sendArtifactChanges(input({ baseline: tasks([0, 1, 4, 6]), data: tasks([]) }), deps)).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    await fs.chmod(folder, 0o755)
    await expect(fs.readFile(file(), 'utf8')).resolves.toBe(before)
    expect((await fs.readdir(folder)).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
    expect(deps.wakeActor).toHaveBeenCalledTimes(1)
  })

  it('T-I-012 a delivery failure leaves the changes marked pending, and the next Send carries them again', async () => {
    deps.wakeActor.mockRejectedValueOnce(new Error('Session closed'))
    await expect(sendArtifactChanges(input(), deps)).resolves.toStrictEqual({ ok: false, code: 'delivery-failed', message: 'Session closed' })
    await expect(written()).resolves.toMatchObject({ delivery: 'pending', delta: [{ path: '/tasks/4/done' }, { path: '/tasks/6/done' }] })
    // The viewer's baseline did not move, so the same press sends the same changes.
    await expect(sendArtifactChanges(input(), deps)).resolves.toMatchObject({ ok: true })
    expect(deps.wakeActor).toHaveBeenCalledTimes(2)
    await expect(written()).resolves.not.toHaveProperty('delivery')
  })

  it('T-I-012 with no creator chat, or one whose session is not running, nothing is delivered and the changes stay pending', async () => {
    await expect(sendArtifactChanges(input({ creatorChat: null }), deps)).resolves.toMatchObject({ ok: false, code: 'no-chat' })
    deps.hasSession.mockReturnValue(false)
    await expect(sendArtifactChanges(input(), deps)).resolves.toMatchObject({ ok: false, code: 'no-chat' })
    expect(deps.wakeActor).not.toHaveBeenCalled()
    await expect(written()).resolves.toMatchObject({ delivery: 'pending' })
  })

  it('T-I-012 changes whose Send never reached the chat are not returned as sent, and are not, once discarded', async () => {
    deps.hasSession.mockReturnValue(false)
    await expect(sendArtifactChanges(input(), deps)).resolves.toMatchObject({ ok: false, code: 'no-chat' })
    // The user then chooses Discard in the viewer: the agent asking later is told nothing was sent.
    await expect(readArtifactChanges(folder)).resolves.toBeNull()
  })

  it('T-I-012 when the second Send fails, the agent still gets the first, which did arrive; a later delivery replaces it', async () => {
    await sendArtifactChanges(input(), deps)
    const first = await readArtifactChanges(folder)
    expect(first).toMatchObject({ note: 'Ravi confirmed the review', delta: [{ path: '/tasks/4/done' }, { path: '/tasks/6/done' }] })
    deps.wakeActor.mockRejectedValueOnce(new Error('Session closed'))
    const second = input({ baseline: tasks([0, 1, 4, 6]), data: tasks([0, 1, 4, 6, 7]), note: 'one more', clock: () => Date.parse('2026-11-11T15:00:00Z') })
    await expect(sendArtifactChanges(second, deps)).resolves.toMatchObject({ ok: false, code: 'delivery-failed' })
    await expect(readArtifactChanges(folder)).resolves.toStrictEqual(first)
    // Failing again keeps the first as the delivered one, not the failed second.
    deps.hasSession.mockReturnValueOnce(false)
    await expect(sendArtifactChanges(second, deps)).resolves.toMatchObject({ ok: false, code: 'no-chat' })
    await expect(readArtifactChanges(folder)).resolves.toStrictEqual(first)
    // Delivered at last: now it is what the user sent.
    await expect(sendArtifactChanges(second, deps)).resolves.toMatchObject({ ok: true })
    await expect(readArtifactChanges(folder)).resolves.toMatchObject({ sentAt: '2026-11-11T15:00:00.000Z', note: 'one more' })
    await expect(written()).resolves.not.toHaveProperty('delivered')
  })

  it('T-I-012 the agent woken by a Send that is still finishing gets that Send\'s changes', async () => {
    let seen: unknown = 'not asked'
    deps.wakeActor.mockImplementation(async () => { seen = await readArtifactChanges(folder) })
    await sendArtifactChanges(input(), deps)
    expect(seen).toMatchObject({ note: 'Ravi confirmed the review' })
  })

  it('T-I-012 data equal to the baseline (key order aside) is nothing to send', async () => {
    const reordered = { tasks: tasks([0, 1]).tasks.map(task => ({ done: task.done, id: task.id })), title: 'Launch checklist' }
    await expect(sendArtifactChanges(input({ data: reordered }), deps)).resolves.toMatchObject({ ok: false, code: 'no-changes' })
    expect(deps.wakeActor).not.toHaveBeenCalled()
    await expect(fs.access(file())).rejects.toThrow()
  })
})

describe('reading what was sent', () => {
  it('T-I-012 null when nothing was sent, or the file is not what Send writes', async () => {
    await expect(readArtifactChanges(folder)).resolves.toBeNull()
    for (const content of ['', 'not json', '[]', 'null', '{"note":"x"}', '{"sentAt":1,"baseline":{},"delta":[]}', '{"sentAt":"t","delta":[]}', '{"sentAt":"t","baseline":{},"delta":{}}']) {
      await fs.writeFile(file(), content)
      await expect(readArtifactChanges(folder), content).resolves.toBeNull()
    }
  })

  it('T-I-012 returns exactly the four fields, whatever else the file holds', async () => {
    await fs.writeFile(file(), JSON.stringify({ sentAt: 't', note: 'n', baseline: null, delta: [], extra: 1 }))
    await expect(readArtifactChanges(folder)).resolves.toStrictEqual({ sentAt: 't', note: 'n', baseline: null, delta: [] })
    // A pending file left by a Send that did not arrive gives what was delivered before it, in the same four fields.
    await fs.writeFile(file(), JSON.stringify({ sentAt: 't2', note: null, baseline: 1, delta: [], delivery: 'pending', delivered: { sentAt: 't', note: 'n', baseline: null, delta: [], extra: 1 } }))
    await expect(readArtifactChanges(folder)).resolves.toStrictEqual({ sentAt: 't', note: 'n', baseline: null, delta: [] })
  })
})
