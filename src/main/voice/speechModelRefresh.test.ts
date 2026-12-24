// Voice Models Test Plan T-U-023: each speech server's model list is read fresh in the main
// process, so new models show and gone ones are skipped without saving the endpoint again
// (Build Spec C-07, "Speech models stay current"). Endpoints live in a temporary models.json;
// the servers are neutral fakes.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'

let userData = ''
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
const adopt = vi.fn(async (_setUp?: unknown) => {})
vi.mock('../serviceChoice', () => ({ adoptFirstSpeechService: (setUp?: unknown) => adopt(setUp) }))

import { startSpeechServerFake } from '../../../e2e/fixtures/voiceFakes'
import { onCustomProvidersChanged, readCustomOpenAIProviders, saveCustomOpenAIProvider } from '../../agent/main/customModels'
import { refreshAllSpeechModels, refreshSpeechModels } from './speechModelRefresh'
import { readSpeechEndpoints } from './speechEndpoints'
import { makeTestTemp } from '../../test/testTempFolder'

const servers: Awaited<ReturnType<typeof startSpeechServerFake>>[] = []
beforeEach(() => { userData = makeTestTemp('speech-refresh-'); adopt.mockClear() })
afterEach(async () => { for (const server of servers.splice(0)) await server.close(); fs.rmSync(userData, { recursive: true, force: true }) })
async function serve(script: Parameters<typeof startSpeechServerFake>[0]) {
  const server = await startSpeechServerFake(script); servers.push(server); return server
}
const box = (baseUrl: string, more: Partial<Parameters<typeof saveCustomOpenAIProvider>[0]> = {}) =>
  saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl, apiKey: '', models: [], ...more })
const saved = async () => (await readCustomOpenAIProviders())[0]

test('T-U-023 an endpoint saved before it had speech models gets them on an opening, which sets nothing up (T-U-025)', async () => {
  const server = await serve({ key: 'speech-box-key', models: [{ id: 'chat-model-a', model_type: 'llm' }, { id: 'speech-model-small', model_type: 'audio_stt' }] })
  await box(server.address, { apiKey: 'speech-box-key', models: ['chat-model-a'] })
  const changed = vi.fn()
  const off = onCustomProvidersChanged(changed)
  await refreshAllSpeechModels()
  off()
  await expect(saved()).resolves.toMatchObject({ models: ['chat-model-a'], speechModels: ['speech-model-small'] })
  expect(server.requests.filter(request => request.path === '/v1/models').map(request => request.authorization)).toStrictEqual(['Bearer speech-box-key'])
  expect(changed).toHaveBeenCalledTimes(1)
  // Opening Voice, Connections or the Edit form is no save: the chain is left alone (Decision 8).
  expect(adopt).not.toHaveBeenCalled()
})

test('T-U-025 a refresh that follows the person\'s save counts first speech models as a service set up', async () => {
  const server = await serve({ models: [{ id: 'speech-model-small', model_type: 'audio_stt' }] })
  await box(server.address, { models: ['chat-model-a'] })
  await refreshSpeechModels('custom-openai-speech-box', { adopt: true })
  expect(adopt).toHaveBeenCalledWith([{ endpointId: 'custom-openai-speech-box' }])
  // Models it already had: not a first set-up, even after a save.
  adopt.mockClear()
  await refreshSpeechModels('custom-openai-speech-box', { adopt: true })
  expect(adopt).not.toHaveBeenCalled()
})

test('T-U-023 a model the server dropped is gone from the list; a new one appears; nothing is written when nothing changed', async () => {
  const server = await serve({ models: [{ id: 'speech-model-small', model_type: 'audio_stt' }, { id: 'speech-model-large', model_type: 'audio_stt' }] })
  await box(server.address, { speechModels: ['speech-model-small', 'speech-model-old'] })
  await refreshSpeechModels('custom-openai-speech-box')
  expect((await saved()).speechModels).toStrictEqual(['speech-model-small', 'speech-model-large'])
  // It already had speech models: not a first set-up.
  expect(adopt).not.toHaveBeenCalled()
  const changed = vi.fn()
  const off = onCustomProvidersChanged(changed)
  await refreshSpeechModels()
  off()
  expect(changed).not.toHaveBeenCalled()
})

test('T-U-023 a server that can\'t be reached or refuses the key keeps the saved list; one that answers with an empty list clears the listed models and keeps the typed names', async () => {
  const keyed = await serve({ key: 'speech-box-key', models: [{ id: 'speech-model-small' }] })
  await box(keyed.address, { apiKey: 'not-the-key', speechModels: ['speech-model-small'] })
  await refreshSpeechModels()
  expect((await saved()).speechModels).toStrictEqual(['speech-model-small'])

  const empty = await serve({ models: [] })
  await box(empty.address, { apiKey: '', speechModels: ['speech-model-small'], typedSpeechModels: ['speech-model-typed'] })
  await refreshSpeechModels()
  await expect(saved()).resolves.toMatchObject({ speechModels: [], typedSpeechModels: ['speech-model-typed'] })
  // Voice gets the listed models and the typed names together.
  expect((await readSpeechEndpoints())[0].speechModels).toStrictEqual(['speech-model-typed'])

  const address = empty.address
  await empty.close()
  await box(address, { speechModels: ['speech-model-small'] })
  await refreshSpeechModels()
  await expect(saved()).resolves.toMatchObject({ speechModels: ['speech-model-small'], typedSpeechModels: ['speech-model-typed'] })
  expect(adopt).not.toHaveBeenCalled()
})

test('T-U-023 two windows opening Voice together share one lookup per server', async () => {
  const server = await serve({ models: [{ id: 'speech-model-small', model_type: 'audio_stt' }] })
  await box(server.address)
  await Promise.all([refreshAllSpeechModels(), refreshAllSpeechModels()])
  expect(server.requests.filter(request => request.path === '/v1/models')).toHaveLength(1)
})
