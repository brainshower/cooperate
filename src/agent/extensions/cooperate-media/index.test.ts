// Video Support REQ-021: the cooperate-media agent extension — tools, their method
// mapping and parameters, the forward to COOPERATE_API, and the prompt section.
// Test Plan: video-support §4.5.5, video-support §4.6.3
import { BRAND } from '../../../shared/brand'
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import sharp from 'sharp'
import register, { frameResult, MEDIA_SECTION, MEDIA_TOOL_NAMES, runtimePath } from './index'
import { readFileSync } from 'node:fs'
import { formatLocator } from '../../../shared/runtimeLocator'
import { inlineBrand } from '../../main/inlineBrand'
import { inlineCliText } from '../../main/inlineCliText'
import { inlineToolFailure } from '../../main/inlineToolFailure'

type Tool = { name: string; description: string; parameters: { properties: Record<string, unknown>; required?: string[] }; execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: unknown }> }

function tools(): Tool[] {
  const list: Tool[] = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => list.push(tool as unknown as Tool), on: () => {} } as unknown as ExtensionAPI)
  return list
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('cooperate-media extension (REQ-021)', () => {
  it('T-U-045 registers the media tools with their parameters', () => {
    const list = tools()
    expect(list.map(tool => tool.name)).toStrictEqual(['media_open', 'media_control', 'media_play_range', 'media_state', 'media_transcript', 'media_frame'])
    expect(MEDIA_TOOL_NAMES).toStrictEqual(list.map(tool => tool.name))
    const byName = Object.fromEntries(list.map(tool => [tool.name, tool]))
    expect(Object.keys(byName.media_open.parameters.properties)).toStrictEqual(['path', 'at', 'transcriptPath'])
    expect(byName.media_open.parameters.required).toStrictEqual(['path'])
    expect(Object.keys(byName.media_control.parameters.properties)).toStrictEqual(['path', 'panelId', 'transcriptPath', 'action', 'value'])
    expect(byName.media_control.parameters.required).toStrictEqual(['action'])
    expect(Object.keys(byName.media_play_range.parameters.properties)).toStrictEqual(['path', 'panelId', 'transcriptPath', 'from', 'to', 'loop'])
    expect(byName.media_play_range.parameters.required).toStrictEqual(['from', 'to'])
    expect(Object.keys(byName.media_state.parameters.properties)).toStrictEqual(['path', 'panelId', 'transcriptPath'])
    expect(Object.keys(byName.media_transcript.parameters.properties)).toStrictEqual(['path', 'panelId', 'transcriptPath', 'query', 'speaker', 'from', 'to', 'cursor', 'limit'])
    expect(byName.media_transcript.parameters.required ?? []).toStrictEqual([])
    expect(Object.keys(byName.media_frame.parameters.properties)).toStrictEqual(['path', 'panelId', 'transcriptPath', 'at', 'savePath'])
    expect(byName.media_frame.parameters.required).toStrictEqual(['at'])
  })

  it('T-U-045 each tool posts its method to COOPERATE_API with the arguments as given', async () => {
    vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ json: async () => ({ result: { state: { time: 1 } } }) }))
    vi.stubGlobal('fetch', fetch)
    const list = tools()
    const calls: Array<[string, Record<string, unknown>, string]> = [
      ['media_open', { path: 'rec/call.mp4', at: '14:32' }, 'cate.media.open'],
      ['media_control', { panelId: 'p', action: 'speed', value: 2 }, 'cate.media.control'],
      ['media_play_range', { path: 'rec/call.mp4', from: 830, to: '0:15:10', loop: true, transcriptPath: 'rec/call.vtt' }, 'cate.media.playRange'],
      ['media_state', { path: 'rec/call.mp4' }, 'cate.media.state'],
      ['media_transcript', { path: 'rec/call.mp4', query: 'export', speaker: 'Sam', limit: 3 }, 'cate.media.transcript'],
    ]
    for (const [index, [name, args, method]] of calls.entries()) {
      const result = await list.find(tool => tool.name === name)!.execute('call', args)
      const [, options] = fetch.mock.calls[index]
      expect(JSON.parse(String(options.body)), name).toStrictEqual({ method, args })
      expect((options.headers as Record<string, string>).Authorization).toBe('Bearer test')
      expect(result).toStrictEqual({ content: [{ type: 'text', text: '{"state":{"time":1}}' }], details: { state: { time: 1 } } })
    }
  })

  it('T-U-045 a host refusal is a failed call carrying the refusal; no host connection fails clearly', async () => {
    vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { error: 'bad-range' } }) })))
    const playRange = tools().find(tool => tool.name === 'media_play_range')!
    await expect(playRange.execute('call', { path: 'a.mp4', from: 2, to: 1 })).rejects.toThrow('"code":"bad-range"')
    vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '')
    await expect(playRange.execute('call', { path: 'a.mp4', from: 1, to: 2 })).rejects.toThrow(`${BRAND.name} host connection unavailable`)
  })

  it('T-U-045 appends the media prompt section only when a media tool is active', async () => {
    const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
    let active: string[] = ['read', 'browser_open']
    register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as unknown as ExtensionAPI)
    await expect(hooks.get('before_agent_start')!({ systemPrompt: 'Base' })).resolves.toBeUndefined()
    active = ['media_state']
    const prompt = (await hooks.get('before_agent_start')!({ systemPrompt: 'Base' }))!.systemPrompt
    expect(prompt).toBe(`Base\n\n${MEDIA_SECTION}`)
    for (const text of ['`media_play_range`', '`media_transcript`', '`media_frame`', '`savePath`', '`query`', '`transcriptPath`', 'the range ends', 'moment context', 'transcript path with the exact line']) expect(prompt).toContain(text)
    // T-U-058 (REQ-030 AC7): a moment is shown with show_target at a time, then played.
    expect(prompt).toContain('To show the user a moment, use `show_target` with `kind: \'file\'`, the recording\'s path and `at`')
    expect(prompt).toContain('to play it, call `media_play_range` after')
    expect(prompt).not.toMatch(/\bPi\b/)
  })
})

// Video Support Test Plan §4.6.3 (REQ-024): the media_frame result.
describe('media_frame result (REQ-024)', () => {
  const frame = (requested: number, path: string, width = 320, height = 180) => ({ time: requested + 0.01, timeLabel: '0:01', requested, path, width, height, cue: null })

  it('T-U-050 returns each frame as an image part in order, then one JSON part with the frames and transcript', async () => {
    const files: Record<string, Buffer> = { '/ws/a.png': Buffer.from('A'), '/home/me/b.png': Buffer.from('B') }
    const read = vi.fn(async (path: string) => files[path])
    const result = await frameResult({ path: '/ws/a.mp4', frames: [frame(1, '/ws/a.png'), frame(2, 'cooperate-runtime://srv-1/home/me/b.png')], transcriptPath: '/ws/a.vtt' }, read)
    expect(read).toHaveBeenNthCalledWith(2, '/home/me/b.png')
    expect(result.content.map(part => part.type)).toStrictEqual(['image', 'image', 'text'])
    expect(result.content[0]).toStrictEqual({ type: 'image', data: Buffer.from('A').toString('base64'), mimeType: 'image/png' })
    expect(JSON.parse((result.content[2] as { text: string }).text)).toStrictEqual({ path: '/ws/a.mp4', frames: [frame(1, '/ws/a.png'), frame(2, 'cooperate-runtime://srv-1/home/me/b.png')], transcriptPath: '/ws/a.vtt' })
  })

  it('T-U-050 a frame over 3000 px is resized for the model', async () => {
    const big = await sharp({ create: { width: 4000, height: 2000, channels: 3, background: 'red' } }).png().toBuffer()
    const result = await frameResult({ frames: [frame(1, '/ws/big.png', 4000, 2000)], transcriptPath: null }, async () => big)
    const image = result.content[0] as { data: string }
    await expect(sharp(Buffer.from(image.data, 'base64')).metadata()).resolves.toMatchObject({ width: 3000, height: 1500 })
  })

  it('T-U-050 a frame that failed is reported per frame; when all fail, the call fails with the reasons', async () => {
    const partial = await frameResult({ frames: [frame(1, '/ws/a.png'), frame(2, '/ws/gone.png')], failed: [{ requested: 9, error: 'seeked-timeout' }] },
      async path => { if (path === '/ws/a.png') return Buffer.from('A'); throw new Error('ENOENT') })
    expect(partial.content.map(part => part.type)).toStrictEqual(['image', 'text'])
    expect(JSON.parse((partial.content[1] as { text: string }).text).failed).toStrictEqual([{ requested: 9, error: 'seeked-timeout' }, { requested: 2, error: 'unreadable' }])
    await expect(frameResult({ frames: [], failed: [{ requested: 1, error: 'seeked-timeout' }] })).rejects.toThrow('seeked-timeout')
    await expect(frameResult({ frames: [frame(1, '/ws/gone.png')] }, async () => { throw new Error('ENOENT') })).rejects.toThrow('unreadable')
  })
})

// The installed extension may import its activity table from its own folder.
test('T-U-045 the installed extension imports no files outside its own folder', () => {
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  const installed = inlineToolFailure(inlineCliText(inlineBrand(source)))
  const relative = [...installed.matchAll(/from ['"](\.[^'"]+)['"]/g)].map(match => match[1])
  expect(relative).toStrictEqual(['./activity'])
})

test('T-U-050 a runtime locator becomes the path on that runtime, as the app encodes it', () => {
  const remote = formatLocator({ runtimeId: 'srv-1', path: '/home/me/.cooperate/frames/c 1/Q&A 0-05-08.png' })
  expect(runtimePath(remote)).toBe('/home/me/.cooperate/frames/c 1/Q&A 0-05-08.png')
  expect(runtimePath('/ws/a.png')).toBe('/ws/a.png')
})
