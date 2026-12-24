import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { startPi } from '../../test/piHarness/harness'
import { runtimes } from '../../main/runtime/runtimeManager'
import type { Runtime } from '../../main/runtime/types'
import { formatLocator } from '../../shared/runtimeLocator'
import { appendChatEvent } from './chatEvents'
import { loadSessionTranscript } from './sessionFiles'

test('ASSUMPTION-01: external live append is not ingested; offline custom entries survive reload and never enter provider context', async () => {
  const pi = await startPi([{ type: 'message', text: 'first' }, { type: 'message', text: 'second' }], { keepDir: true })
  let stopped = false
  const runtimeId = 'chat-event-harness'
  runtimes.register({ id: runtimeId, file: {
    readFile: (file: string) => readFile(file, 'utf8'),
    writeFile: async (file: string, text: string) => { await writeFile(file, text); return file },
  } } as unknown as Runtime)
  try {
    await pi.client.prompt('first prompt')
    await pi.waitFor('agent_end')
    const { sessionFile } = await pi.client.getState() as { sessionFile: string }
    const marker = 'CATE_DISPLAY_ONLY_SECRET_93817'
    const liveId = SessionManager.open(sessionFile).appendCustomEntry('cate.chatEvent', { marker, source: 'live' })
    await expect(readFile(sessionFile, 'utf8')).resolves.toContain(liveId)
    pi.client.writeRaw({ type: 'get_entries', id: 'live-entries' })
    const response = await pi.waitFor('response', event => event.id === 'live-entries')
    expect(JSON.stringify(response)).not.toContain(liveId)
    const locator = formatLocator({ runtimeId, path: sessionFile })
    const sidecar = await appendChatEvent(locator, { kind: 'goal', at: new Date().toISOString(), actorId: 'a', from: null, to: marker, by: { kind: 'human', name: 'you' } }, { scopeId: 'test' })
    await pi.client.prompt('second prompt')
    await pi.waitFor('message_end', event => JSON.stringify(event).includes('second'))
    await pi.client.getState()
    await expect(readFile(path.join(pi.dir, 'faux-model-context.json'), 'utf8')).resolves.not.toContain(marker)
    await expect(loadSessionTranscript(locator, { scopeId: 'test' })).resolves.toContainEqual(sidecar)
    await pi.stop()
    stopped = true
    const offlineSidecar = await appendChatEvent(locator, { ...sidecar.event, at: new Date().toISOString() }, { scopeId: 'test' })
    await expect(loadSessionTranscript(locator, { scopeId: 'test' })).resolves.toStrictEqual(expect.arrayContaining([sidecar, offlineSidecar]))
    const offlineId = SessionManager.open(sessionFile).appendCustomEntry('cate.chatEvent', { marker, source: 'offline' })
    const reopened = SessionManager.open(sessionFile)
    expect(reopened.getEntries().map(entry => entry.id)).toStrictEqual(expect.arrayContaining([liveId, offlineId]))
    expect(JSON.stringify(reopened.buildSessionContext())).not.toContain(marker)
    const resumed = await startPi([{ type: 'message', text: 'resumed' }], { args: ['--session', sessionFile] })
    try {
      resumed.client.writeRaw({ type: 'get_entries', id: 'reloaded-entries' })
      const entries = await resumed.waitFor('response', event => event.id === 'reloaded-entries')
      expect(JSON.stringify(entries)).toContain(offlineId)
      await resumed.client.prompt('resume prompt')
      await resumed.waitFor('agent_end')
      const context = await readFile(path.join(resumed.dir, 'faux-model-context.json'), 'utf8')
      expect(context).toContain('resume prompt')
      expect(context).not.toContain(marker)
    } finally { await resumed.stop() }
  } finally {
    if (!stopped) await pi.stop()
    await rm(pi.dir, { recursive: true, force: true })
    runtimes.unregister(runtimeId)
  }
}, 30_000)


test('ASSUMPTION-04 real Pi persists provider, model and per-assistant usage cost', async () => {
  const pi = await startPi([{ type: 'message', text: 'Metered answer' }])
  try {
    await pi.client.prompt('Check usage metadata')
    await pi.waitFor('agent_end')
    const state = await pi.client.getState() as { sessionFile: string }
    const rows = (await readFile(state.sessionFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const message = rows.find(row => row.type === 'message' && row.message.role === 'assistant').message
    expect(message).toMatchObject({ provider: 'faux', model: 'faux-1', usage: { input: expect.any(Number), output: expect.any(Number), cacheRead: expect.any(Number), cacheWrite: expect.any(Number), cost: { total: expect.any(Number) } } })
    expect(rows.some(row => row.type === 'model_change' && row.provider === 'faux')).toBe(true)
  } finally { await pi.stop() }
})
