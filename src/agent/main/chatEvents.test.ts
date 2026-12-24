// Test Plans: pi-agent-panel §4.3.1, video-support §4.6.7
import { expect, vi, test } from 'vitest'
import type { Runtime } from '../../main/runtime/types'
import type { ChatEvent } from '../../shared/chatEvents'
const h = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: h.resolve } }))
import { appendChatEvent, readChatEvents } from './chatEvents'
import { loadSessionTranscript } from './sessionFiles'

test('T-U-082 serializes concurrent sidecar writes and restores events between messages, preserving native entry order', async () => {
  const session = '/work/.cooperate/agent/sessions/chat.jsonl'
  const files = new Map([[session, [
    { type: 'message', id: 'u', timestamp: '2026-09-27T10:00:00Z', message: { role: 'user', content: 'hello' } },
    { type: 'message', id: 'a', timestamp: '2026-09-27T10:02:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } },
  ].map(value => JSON.stringify(value)).join('\n')]])
  h.resolve.mockReturnValue({ file: {
    readFile: async (file: string) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file)! },
    writeFile: async (file: string, text: string) => { files.set(file, text); return file },
  } } as unknown as Runtime)
  const event: ChatEvent = { kind: 'goal', at: '2026-09-27T10:01:00Z', actorId: 'a', from: null, to: 'display only', by: { kind: 'human', name: 'you' } }
  const written = await Promise.all([appendChatEvent(session, event, { scopeId: 'test' }), appendChatEvent(session, { ...event, to: 'second' }, { scopeId: 'test' })])
  const rows = await loadSessionTranscript(session, { scopeId: 'test' })
  expect(rows.map(row => row.type)).toStrictEqual(['user', 'event', 'event', 'assistant'])
  expect(rows.slice(1, 3)).toStrictEqual(written)
  expect((await readChatEvents(session, { scopeId: 'test' })).trim().split('\n')).toHaveLength(2)
  expect(files.get(session)).not.toContain('display only')
  files.delete(session) // An early termination can leave only main's sidecar.
  await expect(loadSessionTranscript(session, { scopeId: 'test' })).resolves.toStrictEqual(written)
})

test('does not hide sidecar access errors as an empty history', async () => {
  h.resolve.mockReturnValue({ file: { readFile: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) } } })
  await expect(readChatEvents('/x', { scopeId: 'test' })).rejects.toThrow('denied')
})

test('accepts only ENOENT when runtime RPC preserves the message but drops the error code', async () => {
  h.resolve.mockReturnValue({ file: { readFile: async () => { throw new Error("ENOENT: no such file or directory, open '/session.events.jsonl'") } } })
  await expect(readChatEvents('/session', { scopeId: 'test' })).resolves.toBe('')
  h.resolve.mockReturnValue({ file: { readFile: async () => { throw new Error('Runtime connection is closed') } } })
  await expect(readChatEvents('/session', { scopeId: 'test' })).rejects.toThrow('Runtime connection is closed')
})

// Video Support Test Plan §4.6.5 (REQ-028 AC6): a reopened chat shows the images it sent.
test('T-I-031 a reopened chat restores sent images, image-only messages included, with the frame file each came from, even when Pi stored them resized', async () => {
  const session = '/work/.cooperate/agent/sessions/frames.jsonl'
  // What Pi stored: the frame resized (so not the bytes the app sent), with a size note added to the text.
  const resized = Buffer.from('frame resized by Pi').toString('base64'), pasted = Buffer.from('pasted').toString('base64'), second = Buffer.from('second').toString('base64')
  const files = new Map([[session, [
    { type: 'message', id: 'u1', timestamp: '2026-11-16T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'What is this?\n\n[Image: original 2696x1754, displayed at 2000x1301.]' }, { type: 'image', data: resized, mimeType: 'image/jpeg' }, { type: 'image', data: pasted, mimeType: 'image/png' }] } },
    { type: 'message', id: 'u2', timestamp: '2026-11-16T10:01:00Z', message: { role: 'user', content: [{ type: 'image', data: second, mimeType: 'image/png' }] } },
    { type: 'message', id: 'u3', timestamp: '2026-11-16T10:02:00Z', message: { role: 'user', content: [{ type: 'image', data: pasted, mimeType: 'image/png' }] } },
  ].map(value => JSON.stringify(value)).join('\n')]])
  h.resolve.mockReturnValue({ file: {
    readFile: async (file: string) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file)! },
    writeFile: async (file: string, text: string) => { files.set(file, text); return file },
  } } as unknown as Runtime)
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:00:01Z', text: 'What is this?', paths: ['/work/rec/call 0-05-03.png', null] }, { scopeId: 'test' })
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:01:01Z', text: '', paths: ['/work/rec/call 0-06-00.png'] }, { scopeId: 'test' })
  const rows = await loadSessionTranscript(session, { scopeId: 'test' }) as Array<{ type: string; text?: string; images?: Array<{ data: string; path?: string }> }>
  // The paths records are never rows of their own.
  expect(rows.map(row => row.type)).toStrictEqual(['user', 'user', 'user'])
  expect(rows[0].images!.map(image => [image.data, image.path])).toStrictEqual([[resized, '/work/rec/call 0-05-03.png'], [pasted, undefined]])
  expect(rows[1]).toMatchObject({ text: '', images: [{ data: second, path: '/work/rec/call 0-06-00.png' }] })
  // Each record is used once: a later image-only message with no record has no file.
  expect(rows[2].images![0].path).toBeUndefined()
})

test('T-I-031 an earlier pasted screenshot does not take a later frame\'s file: every image message has its own record', async () => {
  const session = '/work/.cooperate/agent/sessions/order.jsonl'
  const shot = Buffer.from('screenshot').toString('base64'), frame = Buffer.from('frame').toString('base64')
  const files = new Map([[session, [
    { type: 'message', id: 'u1', timestamp: '2026-11-16T10:00:00Z', message: { role: 'user', content: [{ type: 'image', data: shot, mimeType: 'image/png' }] } },
    { type: 'message', id: 'u2', timestamp: '2026-11-16T10:01:00Z', message: { role: 'user', content: [{ type: 'image', data: frame, mimeType: 'image/png' }] } },
  ].map(value => JSON.stringify(value)).join('\n')]])
  h.resolve.mockReturnValue({ file: {
    readFile: async (file: string) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file)! },
    writeFile: async (file: string, text: string) => { files.set(file, text); return file },
  } } as unknown as Runtime)
  // What recordImagePaths writes for the two sends: the screenshot has no file.
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:00:01Z', text: '', paths: [null] }, { scopeId: 'test' })
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:01:01Z', text: '', paths: ['/work/rec/call 0-05-03.png'] }, { scopeId: 'test' })
  const rows = await loadSessionTranscript(session, { scopeId: 'test' }) as Array<{ images?: Array<{ path?: string }> }>
  expect(rows.map(row => row.images![0].path)).toStrictEqual([undefined, '/work/rec/call 0-05-03.png'])
})

test('T-I-031 a frame Pi dropped uses up its record, so a later screenshot does not open that frame', async () => {
  const session = '/work/.cooperate/agent/sessions/dropped.jsonl'
  const shot = Buffer.from('screenshot').toString('base64')
  const files = new Map([[session, [
    // A frame sent alone that Pi could not keep: no image block, only its note.
    { type: 'message', id: 'u1', timestamp: '2026-11-16T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: '\n\n[Image omitted: could not be resized below the inline image size limit.]\n[Image omitted: could not be converted to a supported inline image format.]' }] } },
    { type: 'message', id: 'u2', timestamp: '2026-11-16T10:01:00Z', message: { role: 'user', content: [{ type: 'image', data: shot, mimeType: 'image/png' }] } },
  ].map(value => JSON.stringify(value)).join('\n')]])
  h.resolve.mockReturnValue({ file: {
    readFile: async (file: string) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file)! },
    writeFile: async (file: string, text: string) => { files.set(file, text); return file },
  } } as unknown as Runtime)
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:00:01Z', text: '', paths: ['/work/rec/call 0-05-03.png'] }, { scopeId: 'test' })
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:01:01Z', text: '', paths: [null] }, { scopeId: 'test' })
  const rows = await loadSessionTranscript(session, { scopeId: 'test' }) as Array<{ text: string; images?: Array<{ path?: string }> }>
  expect(rows[0].images).toBeUndefined()
  expect(rows[1].images![0].path).toBeUndefined()
})

test('T-I-031 a typed message that only quotes Pi\'s "[Image omitted" note does not take a frame\'s record', async () => {
  const session = '/work/.cooperate/agent/sessions/quoted.jsonl'
  const frame = Buffer.from('frame').toString('base64')
  const files = new Map([[session, [
    { type: 'message', id: 'u1', timestamp: '2026-11-16T10:00:00Z', message: { role: 'user', content: 'Why did it say [Image omitted: could not be resized] earlier?' } },
    { type: 'message', id: 'u2', timestamp: '2026-11-16T10:01:00Z', message: { role: 'user', content: [{ type: 'image', data: frame, mimeType: 'image/png' }] } },
  ].map(value => JSON.stringify(value)).join('\n')]])
  h.resolve.mockReturnValue({ file: {
    readFile: async (file: string) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file)! },
    writeFile: async (file: string, text: string) => { files.set(file, text); return file },
  } } as unknown as Runtime)
  await appendChatEvent(session, { kind: 'image-paths', at: '2026-11-16T10:01:01Z', text: '', paths: ['/work/rec/call 0-05-03.png'] }, { scopeId: 'test' })
  const rows = await loadSessionTranscript(session, { scopeId: 'test' }) as Array<{ images?: Array<{ path?: string }> }>
  expect(rows[1].images![0].path).toBe('/work/rec/call 0-05-03.png')
})
