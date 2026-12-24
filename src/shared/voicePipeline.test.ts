// Test Plan: voice-interface §4.3.3
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { VOICE_PIPELINE_STAGES, voicePipeline } from './voicePipeline'

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) sources(file, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(file)
  }
  return out
}

test("T-U-073 the pipeline's replies stage is 'text' and no TTS stage exists", () => {
  const config = voicePipeline({ voiceInputDeviceId: null, voiceSpeechChain: [{ service: 'deepgram' }] },
    { provider: 'google', id: 'gemini-3.6-flash', thinkingLevel: 'low' })
  expect(config.replies).toBe('text')
  expect(Object.keys(config).sort()).toStrictEqual([...VOICE_PIPELINE_STAGES].sort())
  expect(VOICE_PIPELINE_STAGES).toStrictEqual(['mic', 'speech', 'brain', 'replies'])
  expect(config.speech).toStrictEqual({ service: 'deepgram', model: 'nova-3' })

  // No speech-synthesis implementation anywhere in the voice code (§3.2 item 1, INV-10).
  const roots = ['src/shared/voice.ts', 'src/shared/voicePipeline.ts', 'src/main/voice', 'src/renderer/voice',
    'src/agent/renderer/voice', 'src/agent/extensions/cooperate-voice']
  const files = roots.flatMap(root => statSync(root).isDirectory() ? sources(root) : [root])
  expect(files.length).toBeGreaterThan(10)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    expect(text, file).not.toMatch(/speechSynthesis|SpeechSynthesisUtterance|cartesia|elevenlabs|text-to-speech|\/v1\/speak\b|audio\/speech/i)
  }
})
