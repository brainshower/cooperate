// PPTX Presentations REQ-011: the cooperate-pptx agent extension — tools, their method
// mapping and parameters, the forward to COOPERATE_API, image results and the prompt section.
// Test Plan: pptx-presentations §4.2.8
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import register, { PPTX_SECTION, PPTX_TOOL_NAMES, refusalText, slideImagesResult } from './index'

type Tool = { name: string; parameters: { properties: Record<string, unknown>; required?: string[] }; execute: (...args: unknown[]) => Promise<{ content: Array<{ type: string; text?: string; data?: string }>; details: unknown }> }

function setup(active: string[] = PPTX_TOOL_NAMES) {
  const list: Tool[] = []
  let beforeStart: ((event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>) | undefined
  register({
    registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => list.push(tool as unknown as Tool),
    on: (event: string, handler: never) => { if (event === 'before_agent_start') beforeStart = handler },
    getActiveTools: () => active,
  } as unknown as ExtensionAPI)
  return { list, beforeStart: beforeStart! }
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('cooperate-pptx extension (REQ-011)', () => {
  it('T-U-058 registers the four deck tools with their parameters', () => {
    const { list } = setup()
    expect(list.map(tool => tool.name)).toStrictEqual(['pptx_outline', 'pptx_run', 'pptx_render', 'pptx_pdf'])
    expect(PPTX_TOOL_NAMES).toStrictEqual(list.map(tool => tool.name))
    const byName = Object.fromEntries(list.map(tool => [tool.name, tool]))
    expect(Object.keys(byName.pptx_outline!.parameters.properties)).toStrictEqual(['path', 'cursor'])
    expect(Object.keys(byName.pptx_run!.parameters.properties)).toStrictEqual(['path', 'script', 'from', 'strict', 'keepSlides'])
    expect(byName.pptx_run!.parameters.required).toStrictEqual(['path', 'script'])
    expect(Object.keys(byName.pptx_render!.parameters.properties)).toStrictEqual(['path', 'slides'])
    expect(Object.keys(byName.pptx_pdf!.parameters.properties)).toStrictEqual(['path', 'out', 'hidden', 'open'])
  })

  it('T-U-058 posts { method, args } with the token, and a refusal throws as <code>: <message>', async () => {
    vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:1/api')
    vi.stubEnv('COOPERATE_TOKEN', 'tok')
    const fetch = vi.fn(async () => new Response(JSON.stringify({ result: { ok: true, deck: 'a.pptx', changedSlides: [2] } })))
    vi.stubGlobal('fetch', fetch)
    const run = setup().list.find(tool => tool.name === 'pptx_run')!
    const result = await run.execute('id', { path: 'a.pptx', script: 'x' }, undefined)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:1/api')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(init.body))).toStrictEqual({ method: 'cate.pptx.run', args: { path: 'a.pptx', script: 'x' } })
    expect(JSON.parse(result.content[0]!.text!)).toMatchObject({ changedSlides: [2] })
    fetch.mockImplementation(async () => new Response(JSON.stringify({ result: { ok: false, code: 'pptx/open-in-powerpoint', message: 'a.pptx is open in PowerPoint' } })))
    await expect(run.execute('id', { path: 'a.pptx', script: 'x' }, undefined)).rejects.toThrow(JSON.stringify({ ok: false, code: 'pptx-open-in-powerpoint', message: 'a.pptx is open in PowerPoint', action: 'pptx_run' }))
    expect(JSON.parse(refusalText({ error: 'timeout' }, 'pptx_run'))).toStrictEqual({ ok: false, code: 'timeout', message: 'The pptx_run call failed.', action: 'pptx_run' })
  })

  it('returns validation details with a failed agent tool result', async () => {
    vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:1/api')
    vi.stubEnv('COOPERATE_TOKEN', 'tok')
    const failure = { ok: false, code: 'pptx/invalid-output', wrote: false, valid: false, warnings: [{ code: 'pptx/xfrm-incomplete' }] }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result: failure }))))
    const run = setup().list.find(tool => tool.name === 'pptx_run')!
    const result = await run.execute('id', { path: 'a.pptx', script: 'x' }, undefined)
    expect(result).toMatchObject({ isError: true, details: failure })
    expect(JSON.parse(result.content[0]!.text!)).toStrictEqual(failure)
  })

  it('T-U-059 adds the deck section only when a deck tool is active, with its four rules', async () => {
    const on = await setup().beforeStart({ systemPrompt: 'BASE' })
    expect(on?.systemPrompt).toBe(`BASE\n\n${PPTX_SECTION}`)
    expect(PPTX_SECTION).toContain('cooperate-pptx')
    expect(PPTX_SECTION).toMatch(/never edited/)
    expect(PPTX_SECTION).toMatch(/render the slides it changed/)
    expect(PPTX_SECTION).toMatch(/Never open a deck with `cooperate editor open` or `show_target`/)
    expect(PPTX_SECTION).toMatch(/Never file, post or send a report/)
    await expect(setup(['read', 'write']).beforeStart({ systemPrompt: 'BASE' })).resolves.toBeUndefined()
  })

  it('T-U-060 a render returns one image per drawn slide, then the JSON without host paths', async () => {
    const read = vi.fn(async (path: string) => Buffer.from(`png:${path}`))
    const out = await slideImagesResult({
      deck: 'a.pptx',
      slides: [
        { slide: 1, path: '.cooperate/slides/c/a slide 1.png', file: '/ws/.cooperate/slides/c/a slide 1.png', locator: '/ws/.cooperate/slides/c/a slide 1.png', width: 1600, height: 900 },
        { slide: 2, error: 'not drawn' },
      ],
    }, read)
    expect(out.content.map(part => part.type)).toStrictEqual(['image', 'text'])
    expect(Buffer.from((out.content[0] as { data: string }).data, 'base64').toString()).toBe('png:/ws/.cooperate/slides/c/a slide 1.png')
    const json = JSON.parse((out.content[1] as { text: string }).text) as { slides: Array<Record<string, unknown>> }
    expect(json.slides).toStrictEqual([{ slide: 1, path: '.cooperate/slides/c/a slide 1.png', width: 1600, height: 900 }, { slide: 2, error: 'not drawn' }])
  })
})
