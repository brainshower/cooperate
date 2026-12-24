// Live check of the custom endpoint model lookup against a real local OpenAI-compatible server
// (Ollama or LM Studio at its default address). It sends no key and saves nothing.
//
// Opt-in and never part of `npm test`: start Ollama (`ollama serve`) or LM Studio's local
// server with at least one model, then run
//
//   CATE_LIVE_CUSTOM_ENDPOINT=1 npx vitest run --config config/vitest.live.config.ts customModelsRemote
//
// CATE_LIVE_CUSTOM_ENDPOINT_URL=<address> uses another server (the address ends in /v1).
import { describe, it, expect } from 'vitest'
import { listRemoteModels } from '../../main/remoteModels'

const live = process.env.CATE_LIVE_CUSTOM_ENDPOINT === '1'
const DEFAULT_ADDRESSES = ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:1234/v1']

/** The first candidate address whose lookup answers `ok`. */
async function localServer(): Promise<string | undefined> {
  const candidates = process.env.CATE_LIVE_CUSTOM_ENDPOINT_URL
    ? [process.env.CATE_LIVE_CUSTOM_ENDPOINT_URL]
    : DEFAULT_ADDRESSES
  for (const address of candidates) {
    if ((await listRemoteModels(address)).result === 'ok') return address
  }
  return undefined
}

describe.skipIf(!live)('custom endpoint lookup against a real local server', () => {
  it('phase17 T-A-003 lists the server\'s models; a wrong path is unlisted or unreachable, '
    + 'never a crash', async () => {
    const address = await localServer()
    expect(address, 'no local OpenAI-compatible server answered; start Ollama or LM Studio').toBe(true)
    const found = await listRemoteModels(address!)
    expect(found.result).toBe('ok')
    if (found.result !== 'ok') return
    expect(found.models.length).toBeGreaterThan(0)
    expect(found.models.every(model => typeof model === 'string' && model.length > 0)).toBe(true)
    const wrong = await listRemoteModels(`${new URL(address!).origin}/not-an-api-path`)
    expect(['unlisted', 'unreachable']).toContain(wrong.result)
  })
})
