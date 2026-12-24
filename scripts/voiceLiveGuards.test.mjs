import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
// Configuration census required by REQ-009, plus a real run of the live speech
// suite without the flag to prove it skips instead of contacting a provider.
describe('voice live isolation', () => {
  it('T-U-040 isolates live tests from the default commands', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.scripts['test:voice-live']).toBe('CATE_LIVE_VOICE=1 vitest run --config config/vitest.live.config.ts voice')
    for (const name of ['test', 'test:e2e', 'test:e2e:ci']) expect(pkg.scripts[name]).not.toContain('CATE_LIVE_VOICE=1')
    expect(readFileSync('vitest.config.ts', 'utf8')).not.toMatch(/include:.*itest/)
    expect(readFileSync('e2e/voice-live.spec.ts', 'utf8')).toContain("test.skip(process.env.CATE_LIVE_VOICE !== '1'")
  })
  it('T-U-039 the live E2E budget is counted on one ledger per command: made once in the global setup, never per worker, never retried', async () => {
    const spec = readFileSync('e2e/voice-live.spec.ts', 'utf8')
    // Nothing at module scope makes a ledger: a worker replaced after a failure would start a fresh one.
    expect(spec).not.toMatch(/mkdtemp/)
    expect(spec).toMatch(/const LEDGER=process\.env\.CATE_LIVE_VOICE_LEDGER \?\? ''/)
    expect(spec).toContain("if(!LEDGER) throw")
    expect(spec).toContain('test.describe.configure({retries:0})')
    expect(readFileSync('playwright.config.ts', 'utf8')).toMatch(/globalSetup:\s*\[[^\]]*'\.\/e2e\/voice-live\.setup\.ts'/)
    // The setup makes one ledger for a live command, and nothing otherwise.
    const { default: setup } = await import('../e2e/voice-live.setup.ts')
    const saved = { live: process.env.CATE_LIVE_VOICE, ledger: process.env.CATE_LIVE_VOICE_LEDGER }
    try {
      delete process.env.CATE_LIVE_VOICE; delete process.env.CATE_LIVE_VOICE_LEDGER
      setup(); expect(process.env.CATE_LIVE_VOICE_LEDGER).toBeUndefined()
      process.env.CATE_LIVE_VOICE = '1'
      setup(); const first = process.env.CATE_LIVE_VOICE_LEDGER
      expect(first).toMatch(/voice-live-[^/]+[/\\]ledger\.jsonl$/)
      setup(); expect(process.env.CATE_LIVE_VOICE_LEDGER).toBe(first)
    } finally {
      for (const [name, value] of [['CATE_LIVE_VOICE', saved.live], ['CATE_LIVE_VOICE_LEDGER', saved.ledger]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    }
  })
  it('T-U-040 speech.itest.ts skips every live test when CATE_LIVE_VOICE is not set', () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^(VITEST|CATE_LIVE_VOICE$|DEEPGRAM_API_KEY$|GROQ_API_KEY$|GOOGLE_API_KEY$)/.test(name)))
    const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'config/vitest.live.config.ts',
      'src/main/voice/speech.itest.ts', '--reporter=json'], { env, encoding: 'utf8' })
    const report = JSON.parse(run.stdout.slice(run.stdout.indexOf('{')))
    const tests = report.testResults.flatMap((file) => file.assertionResults)
    expect(report.testResults.map((file) => file.name.replaceAll('\\', '/'))).toStrictEqual([expect.stringMatching(/src\/main\/voice\/speech\.itest\.ts$/)])
    expect(tests.map((test) => [test.title.slice(0, 7), test.status])).toStrictEqual([['T-A-001', 'skipped'], ['T-A-002', 'skipped']])
    expect(run.status).toBe(0)
  }, 60_000)
})
