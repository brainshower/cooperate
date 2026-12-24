import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => testUserData) },
}))

import path from 'path'
import fs from 'fs'
import fsp from 'fs/promises'
import {
  deleteCustomOpenAIProvider,
  readCustomOpenAIProviders,
  saveCustomOpenAIProvider,
  sharedModelsPath,
  mirrorModelsToWorkspace,
} from './customModels'
import { codingDirFor } from './codingDir'
import type { Runtime } from '../../main/runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'

// A minimal local runtime: hostCodingDir uses 'local' (native paths) and the
// file ops go straight to real fs — exactly what mirrorModelsToWorkspace needs.
const fakeRuntime = {
  id: 'local',
  file: {
    mkdir: (p: string) => fsp.mkdir(p, { recursive: true }),
    writeFile: (p: string, c: string) => fsp.writeFile(p, c, 'utf-8'),
  },
} as unknown as Runtime

let testUserData: string

beforeEach(() => {
  testUserData = makeTestTemp('models-')
})

afterEach(() => {
  fs.rmSync(testUserData, { recursive: true, force: true })
})

describe('customModels', () => {
  it('returns an empty list when no models.json exists', async () => {
    await expect(readCustomOpenAIProviders()).resolves.toStrictEqual([])
  })

  it('saves and reads back multiple managed providers', async () => {
    await saveCustomOpenAIProvider({
      id: 'custom-openai-ollama',
      name: 'Local Ollama',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: 'secret',
      models: ['llama3.1:8b'],
    })
    await saveCustomOpenAIProvider({
      id: 'custom-openai-proxy',
      name: 'Team Proxy',
      baseUrl: 'https://proxy.example/v1',
      apiKey: 'proxy-secret',
      models: ['qwen2.5-coder:7b'],
    })

    await expect(readCustomOpenAIProviders()).resolves.toStrictEqual([
      {
        id: 'custom-openai-ollama',
        name: 'Local Ollama',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: 'secret',
        models: ['llama3.1:8b'],
        speechModels: [],
      },
      {
        id: 'custom-openai-proxy',
        name: 'Team Proxy',
        baseUrl: 'https://proxy.example/v1',
        apiKey: 'proxy-secret',
        models: ['qwen2.5-coder:7b'],
        speechModels: [],
      },
    ])
  })

  it('writes pi-shaped models.json (openai-completions, models as {id})', async () => {
    await saveCustomOpenAIProvider({
      id: 'custom-openai-local',
      name: 'Local',
      baseUrl: 'http://x/v1',
      apiKey: '',
      models: ['m1'],
    })
    const raw = JSON.parse(await fsp.readFile(sharedModelsPath(), 'utf-8'))
    expect(raw.providers['custom-openai-local']).toStrictEqual({
      name: 'Local',
      baseUrl: 'http://x/v1',
      api: 'openai-completions',
      apiKey: 'none', // placeholder when blank, since pi requires a non-empty key
      models: [{ id: 'm1' }],
      speechModels: [],
    })
  })

  it('updates and deletes one provider without changing managed siblings or unmanaged data', async () => {
    await fsp.mkdir(path.dirname(sharedModelsPath()), { recursive: true })
    await fsp.writeFile(
      sharedModelsPath(),
      JSON.stringify({
        providers: {
          mine: {
            baseUrl: 'http://mine/v1',
            api: 'openai-completions',
            apiKey: 'k',
            headers: { 'X-Unmanaged': 'keep' },
            models: [{ id: 'foo', contextWindow: 1234 }],
          },
          'custom-openai-one': {
            name: 'One',
            baseUrl: 'http://old/v1',
            api: 'openai-completions',
            apiKey: 'old',
            headers: { 'X-Managed-Advanced': 'keep' },
            models: [{ id: 'm1', contextWindow: 8192 }],
          },
          'custom-openai-two': {
            name: 'Two',
            baseUrl: 'http://two/v1',
            api: 'openai-completions',
            apiKey: 'two',
            models: [{ id: 'm2' }],
          },
        },
      }),
      'utf-8',
    )

    await saveCustomOpenAIProvider({
      id: 'custom-openai-one',
      name: 'One updated',
      baseUrl: 'http://new/v1',
      apiKey: 'new',
      models: ['m1', 'm3'],
    })
    await deleteCustomOpenAIProvider('custom-openai-two')

    const raw = JSON.parse(await fsp.readFile(sharedModelsPath(), 'utf-8'))
    expect(raw.providers.mine).toStrictEqual({
      baseUrl: 'http://mine/v1',
      api: 'openai-completions',
      apiKey: 'k',
      headers: { 'X-Unmanaged': 'keep' },
      models: [{ id: 'foo', contextWindow: 1234 }],
    })
    expect(raw.providers['custom-openai-one']).toMatchObject({
      name: 'One updated',
      baseUrl: 'http://new/v1',
      apiKey: 'new',
      headers: { 'X-Managed-Advanced': 'keep' },
      models: [{ id: 'm1', contextWindow: 8192 }, { id: 'm3' }],
    })
    expect(raw.providers['custom-openai-two']).toBeUndefined()
  })

  it('phase17 T-I-141 saving ticked ids keeps every other field of each kept model', async () => {
    const tuned = {
      id: 'tuned', name: 'Tuned model', reasoning: true, input: ['text', 'image'],
      contextWindow: 131072, maxTokens: 8192,
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    }
    const small = { id: 'small', contextWindow: 4096, compat: { supportsDeveloperRole: false } }
    await fsp.mkdir(path.dirname(sharedModelsPath()), { recursive: true })
    await fsp.writeFile(sharedModelsPath(), JSON.stringify({ providers: {
      'custom-openai-lab': {
        name: 'Lab', baseUrl: 'http://lab.local/v1', api: 'openai-completions', apiKey: 'lab-key',
        models: [tuned, small, { id: 'dropped', contextWindow: 2048 }],
      },
    } }), 'utf-8')

    // The person ticks two of the saved models, in a new order, plus one the server added.
    await saveCustomOpenAIProvider({
      id: 'custom-openai-lab', name: 'Lab', baseUrl: 'http://lab.local/v1', apiKey: 'lab-key',
      models: ['small', 'new-model', 'tuned'],
    })

    const raw = JSON.parse(await fsp.readFile(sharedModelsPath(), 'utf-8'))
    expect(raw.providers['custom-openai-lab'].models).toStrictEqual([small, { id: 'new-model' }, tuned])
  })

  it('loads the legacy custom-openai provider without changing its id', async () => {
    await fsp.mkdir(path.dirname(sharedModelsPath()), { recursive: true })
    await fsp.writeFile(
      sharedModelsPath(),
      JSON.stringify({
        providers: {
          'custom-openai': {
            baseUrl: 'http://legacy/v1',
            api: 'openai-completions',
            apiKey: 'legacy-key',
            models: [{ id: 'legacy-model' }],
          },
          mine: {
            name: 'Hand-authored',
            baseUrl: 'http://mine/v1',
            api: 'openai-completions',
            apiKey: 'mine',
            models: [{ id: 'mine-model' }],
          },
        },
      }),
      'utf-8',
    )

    await expect(readCustomOpenAIProviders()).resolves.toStrictEqual([{
      id: 'custom-openai',
      name: 'Custom OpenAI endpoint',
      baseUrl: 'http://legacy/v1',
      apiKey: 'legacy-key',
      models: ['legacy-model'],
      speechModels: [],
    }])
  })

  it('T-U-009 saves a speech-only endpoint: no chat models, its speech models kept beside them', async () => {
    const { onCustomProvidersChanged } = await import('./customModels')
    const changed = vi.fn()
    const off = onCustomProvidersChanged(changed)
    await saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: '', models: [], speechModels: [' speech-model-small ', 'speech-model-large', 'speech-model-small'] })
    const raw = JSON.parse(await fsp.readFile(sharedModelsPath(), 'utf-8'))
    // The agent's model list stays chat-only.
    expect(raw.providers['custom-openai-speech-box']).toMatchObject({ models: [], speechModels: ['speech-model-small', 'speech-model-large'] })
    await expect(readCustomOpenAIProviders()).resolves.toStrictEqual([{ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'none', models: [], speechModels: ['speech-model-small', 'speech-model-large'] }])
    // A save that doesn't mention speech models (an older form) keeps them.
    await saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', models: ['chat-model'] })
    expect((await readCustomOpenAIProviders())[0]).toMatchObject({ models: ['chat-model'], speechModels: ['speech-model-small', 'speech-model-large'] })
    await deleteCustomOpenAIProvider('custom-openai-speech-box')
    expect(changed).toHaveBeenCalledTimes(3)
    off()
  })

  it('T-U-009 a server that lists no models: typed speech model names are saved, kept by a save that leaves them out, and cleared', async () => {
    const cfg = { id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', models: [] }
    await saveCustomOpenAIProvider({ ...cfg, typedSpeechModels: [' speech-model-typed ', 'speech-model-typed', 'bad\u0007name', 'x'.repeat(257)] })
    expect((await readCustomOpenAIProviders())[0]).toMatchObject({ speechModels: [], typedSpeechModels: ['speech-model-typed'] })
    await saveCustomOpenAIProvider({ ...cfg, speechModels: [] })
    expect((await readCustomOpenAIProviders())[0].typedSpeechModels).toStrictEqual(['speech-model-typed'])
    await saveCustomOpenAIProvider({ ...cfg, typedSpeechModels: [] })
    expect((await readCustomOpenAIProviders())[0]).not.toHaveProperty('typedSpeechModels')
    const raw = JSON.parse(await fsp.readFile(sharedModelsPath(), 'utf-8'))
    expect(raw.providers['custom-openai-speech-box']).not.toHaveProperty('typedSpeechModels')
  })

  it('T-U-008 saves the address as its API base, with or without /v1 and a trailing slash', async () => {
    for (const [typed, saved] of [['http://127.0.0.1:9', 'http://127.0.0.1:9/v1'], ['http://127.0.0.1:9/v1/', 'http://127.0.0.1:9/v1'],
      ['https://speech.example/api/v1//', 'https://speech.example/api/v1']]) {
      await saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: typed, apiKey: '', models: [] })
      expect((await readCustomOpenAIProviders())[0].baseUrl).toBe(saved)
    }
    await expect(saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'ftp://speech.example', apiKey: '', models: [] }))
      .rejects.toThrow()
  })

  it('mirrors the shared file into a workspace dir', async () => {
    const cwd = makeTestTemp('ws-')
    try {
      await saveCustomOpenAIProvider({
        id: 'custom-openai-local',
        name: 'Local',
        baseUrl: 'http://x/v1',
        apiKey: '',
        models: ['m1'],
      })
      await mirrorModelsToWorkspace(fakeRuntime, cwd)
      const dest = path.join(codingDirFor(cwd), 'models.json')
      const raw = JSON.parse(await fsp.readFile(dest, 'utf-8'))
      expect(raw.providers['custom-openai-local'].baseUrl).toBe('http://x/v1')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('mirror is a no-op when no shared file exists (never clobbers workspace)', async () => {
    const cwd = makeTestTemp('ws-')
    try {
      await mirrorModelsToWorkspace(fakeRuntime, cwd)
      const dest = path.join(codingDirFor(cwd), 'models.json')
      expect(fs.existsSync(dest)).toBe(false)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})
