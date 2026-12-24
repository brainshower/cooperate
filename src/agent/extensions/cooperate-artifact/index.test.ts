import { afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Value } from 'typebox/value'
import sharp from 'sharp'
import register, { ARTIFACT_SECTION, ARTIFACT_TOOL_NAMES, imageDimensionLimit, resizeScreenshotContext } from './index'

function registered() { const tools: any[] = []; register({ registerTool: (tool: unknown) => tools.push(tool), on: () => {} } as never); return tools }
const tool = (name: string) => registered().find(item => item.name === name)
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

test('T-U-030 seven artifact tools, each posting to its cate.artifact method', async () => {
  const tools = registered()
  expect(tools.map(item => item.name)).toStrictEqual(['artifact_create', 'artifact_open', 'artifact_show', 'artifact_list', 'artifact_rename', 'artifact_screenshot', 'artifact_changes'])
  expect(ARTIFACT_TOOL_NAMES).toHaveLength(7)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  const result = { ok: true, id: 'art_1a2b3c' }
  const fetcher = vi.fn(async () => ({ json: async () => ({ result }) })); vi.stubGlobal('fetch', fetcher)
  for (const item of tools) {
    const args = { artifact: 'art_1a2b3c' }; const signal = new AbortController().signal
    expect((await item.execute('call', args, signal)).details).toStrictEqual(result)
    expect(fetcher).toHaveBeenLastCalledWith('http://localhost/invoke', expect.objectContaining({
      headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: `cate.artifact.${item.name.slice('artifact_'.length)}`, args }), signal }))
  }
})

test('T-U-030 there is no delete tool and no tool posts a delete', () => {
  const tools = registered()
  expect(tools.some(item => /delete|remove/.test(item.name))).toBe(false)
  expect(JSON.stringify(tools.map(item => item.description))).not.toMatch(/cate\.artifact\.delete/)
})

test('T-U-030 schemas require an artifact and validate create arguments', () => {
  expect(Value.Check(tool('artifact_create').parameters, { label: 'Vendor comparison' })).toBe(true)
  expect(Value.Check(tool('artifact_create').parameters, { label: 'Tips', folder: 'tip-calc', kind: 'html', width: 420, height: 600 })).toBe(true)
  for (const args of [{}, { label: '' }, { label: 'X', kind: 'tsx' }, { label: 'X', folder: 'Bad Name' }, { label: 'X', width: 0 }, { label: 'X', extra: 1 }]) {
    expect(Value.Check(tool('artifact_create').parameters, args)).toBe(false)
  }
  for (const name of ['artifact_open', 'artifact_show', 'artifact_screenshot', 'artifact_changes']) {
    expect(Value.Check(tool(name).parameters, {})).toBe(false)
    expect(Value.Check(tool(name).parameters, { artifact: 'vendor-comparison' })).toBe(true)
  }
  expect(Value.Check(tool('artifact_rename').parameters, { artifact: 'a', label: '' })).toBe(false)
  expect(Value.Check(tool('artifact_list').parameters, {})).toBe(true)
})

test('T-U-030 a refused call reaches Pi as a failed call; no host is a failure too', async () => {
  const refusal = { ok: false, code: 'not-found', message: 'No such artifact' }
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: refusal }) })))
  await expect(tool('artifact_open').execute('c1', { artifact: 'x' }, new AbortController().signal)).rejects.toThrow(JSON.stringify({ ...refusal, action: 'artifact_open' }))
  await expect(tool('artifact_screenshot').execute('c2', { artifact: 'x' }, new AbortController().signal)).rejects.toThrow('not-found')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
  await expect(tool('artifact_show').execute('c3', { artifact: 'x' }, new AbortController().signal)).rejects.toThrow('host-unavailable')
  vi.unstubAllEnvs()
  await expect(tool('artifact_list').execute('c4', {}, new AbortController().signal)).rejects.toThrow('no-actor')
})

test('T-U-030 the screenshot comes back as an image plus text findings', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-shot-')), 'shot.png')
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const shot = { ok: true, path: file, width: 720, height: 400, errors: [{ message: 'Boom', line: 4 }], loadFailures: ['https://example.com/'], outline: 'h2 Vendors', timedOut: false }
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: shot }) })))
  const result = await tool('artifact_screenshot').execute('c', { artifact: 'a', width: 420 }, new AbortController().signal)
  expect(result.content[0]).toStrictEqual({ type: 'image', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), mimeType: 'image/png' })
  expect(JSON.parse(result.content[1].text)).toMatchObject({ errors: [{ message: 'Boom', line: 4 }], loadFailures: ['https://example.com/'], outline: 'h2 Vendors', timedOut: false })
  expect(result.details).toStrictEqual(shot)
})

test('scales a tall screenshot for the model and keeps the original file', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-shot-')), 'shot.png')
  const png = await sharp({ create: { width: 400, height: 4000, channels: 3, background: 'white' } }).png().toBuffer()
  fs.writeFileSync(file, png)
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { path: file, width: 400, height: 4000, outline: 'content' } }) })))
  const result = await tool('artifact_screenshot').execute('c', { artifact: 'a' }, new AbortController().signal)
  await expect(sharp(Buffer.from(result.content[0].data, 'base64')).metadata()).resolves.toMatchObject({ width: 300, height: 3000 })
  expect(JSON.parse(result.content[1].text)).toMatchObject({ width: 400, height: 4000, attachedSize: { width: 300, height: 3000 } })
  expect(fs.readFileSync(file)).toStrictEqual(png)
})

test('recovers reported limits for historical screenshot images without changing other content', async () => {
  expect(imageDimensionLimit('messages.45.content.0.image.source.base64.data: At least one of the image dimensions exceed max allowed size for many-image requests: 3000 pixels')).toBe(3000)
  expect(imageDimensionLimit('image width exceeds maximum limit: 1200 pixels')).toBe(1200)
  expect(imageDimensionLimit('request limit is 1200 pixels')).toBeNull()
  const png = await sharp({ create: { width: 400, height: 2000, channels: 3, background: 'white' } }).png().toBuffer()
  const image = { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }
  const messages = [{ role: 'toolResult', toolName: 'artifact_screenshot', content: [image, { type: 'text', text: '{"width":400,"height":2000}' }] },
    { role: 'toolResult', toolName: 'other', content: [image] }]
  const result = await resizeScreenshotContext(messages, 1000)
  expect(result.changed).toBe(true)
  await expect(sharp(Buffer.from((result.messages[0].content[0] as typeof image).data, 'base64')).metadata()).resolves.toMatchObject({ width: 200, height: 1000 })
  expect(JSON.parse((result.messages[0].content[1] as { text: string }).text)).toMatchObject({ attachedSize: { width: 200, height: 1000 } })
  expect(result.messages[1]).toStrictEqual(messages[1])
  expect(messages[0].content[0]).toStrictEqual(image)
})

test('T-U-050 (Video Support) media_frame images are resized for a reported limit like screenshots', async () => {
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'white' } }).png().toBuffer()
  const messages = [{ role: 'toolResult', toolName: 'media_frame', content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: '{"frames":[]}' }] }]
  const result = await resizeScreenshotContext(messages, 1000)
  expect(result.changed).toBe(true)
  await expect(sharp(Buffer.from((result.messages[0].content[0] as { data: string }).data, 'base64')).metadata()).resolves.toMatchObject({ width: 1000, height: 500 })
})

test('T-U-045 (PPTX Presentations) pptx_render slide images are resized for a reported limit like screenshots', async () => {
  const png = await sharp({ create: { width: 1600, height: 900, channels: 3, background: 'red' } }).png().toBuffer()
  const messages = [{ role: 'toolResult', toolName: 'pptx_render', content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: '{"slides":[]}' }] }]
  const result = await resizeScreenshotContext(messages, 800)
  expect(result.changed).toBe(true)
  await expect(sharp(Buffer.from((result.messages[0].content[0] as { data: string }).data, 'base64')).metadata()).resolves.toMatchObject({ width: 800, height: 450 })
})

test('retries an image limit error once and leaves unrelated errors alone', async () => {
  const hooks = new Map<string, any>()
  register({ registerTool: () => {}, on: (name: string, fn: unknown) => hooks.set(name, fn), getActiveTools: () => [] } as never)
  const png = await sharp({ create: { width: 300, height: 1600, channels: 3, background: 'white' } }).png().toBuffer()
  const messages = [{ role: 'toolResult', toolName: 'extension_screenshot', content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }] }]
  const boundary = { outcome: 'error', context: { contextMessages: messages } }
  await hooks.get('before_agent_start')({ systemPrompt: '' })
  hooks.get('agent_end')({ messages: [{ role: 'assistant', stopReason: 'error', errorMessage: 'image dimensions exceed max allowed size: 1000 pixels' }] })
  await expect(hooks.get('agent_before_settle')(boundary)).resolves.toMatchObject({ continue: true })
  const transformed = await hooks.get('context')({ messages })
  await expect(sharp(Buffer.from(transformed.messages[0].content[0].data, 'base64')).metadata()).resolves.toMatchObject({ width: 188, height: 1000 })
  await expect(hooks.get('agent_before_settle')(boundary)).resolves.toBeUndefined()
  await hooks.get('before_agent_start')({ systemPrompt: '' })
  hooks.get('agent_end')({ messages: [{ role: 'assistant', stopReason: 'error', errorMessage: 'network error' }] })
  await expect(hooks.get('agent_before_settle')(boundary)).resolves.toBeUndefined()
})

test('T-U-030 a missing PNG or blank render still returns the text findings', async () => {
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, path: '/nonexistent/shot.png', width: 720, height: 0, errors: [], loadFailures: [], outline: '', timedOut: true } }) })))
  const result = await tool('artifact_screenshot').execute('c', { artifact: 'a' }, new AbortController().signal)
  expect(result.content).toHaveLength(1)
  expect(JSON.parse(result.content[0].text)).toMatchObject({ blank: true, timedOut: true })
})

test('T-U-030 an empty PNG is never sent as an image; the text findings still are', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-shot-')), 'shot.png')
  fs.writeFileSync(file, Buffer.alloc(0))
  vi.stubEnv('COOPERATE_API', 'http://localhost/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'secret')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, path: file, width: 1000, height: 1133, errors: [], loadFailures: [], outline: 'h2 Vendors', timedOut: false } }) })))
  const result = await tool('artifact_screenshot').execute('c', { artifact: 'a', width: 1000 }, new AbortController().signal)
  expect(result.content.some((part: { type: string }) => part.type === 'image')).toBe(false)
  expect(result.content).toHaveLength(1)
  expect(JSON.parse(result.content[0].text)).toMatchObject({ path: file, width: 1000, outline: 'h2 Vendors' })
})

test('T-U-030 the Artifacts section is added only when an artifact tool is active', async () => {
  const hooks = new Map<string, any>()
  const hook = (active: string[]) => { register({ registerTool: () => {}, on: (name: string, fn: unknown) => hooks.set(name, fn), getActiveTools: () => active } as never); return hooks.get('before_agent_start') }
  await expect(hook(['read', 'map_read'])({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  expect((await hook(['artifact_create'])({ systemPrompt: 'Base' })).systemPrompt).toBe(`Base\n\n${ARTIFACT_SECTION}`)
  for (const text of ['cooperate-artifact', '`artifact_screenshot`', '`artifact_open`', '`artifact_show`', 'the agent']) expect(ARTIFACT_SECTION).toContain(text)
  expect(ARTIFACT_SECTION).not.toMatch(/\bPi\b/)
})
