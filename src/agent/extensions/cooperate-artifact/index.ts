import { refuseOnFailure, toolFailure } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import { resizeImage, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { readFile } from 'node:fs/promises'

// Artifacts (stage 2): the agent makes something visual as one .jsx or .html
// file, checks it with a screenshot and shows it beside the chat. Kept inline:
// the installed extension is one self-contained file.

const text = () => Type.String({ minLength: 1 })
const artifact = () => Type.String({ minLength: 1, description: 'Artifact id (art_…) or folder name' })
const size = (what: string) => Type.Optional(Type.Integer({ minimum: 1, description: `Requested viewer ${what} in CSS px; minimum viewer size is 360 × 280` }))
const tools = [
  ['artifact_create', 'create', `Create an artifact: a folder under ${BRAND.pinned.projectDirName}/artifacts/ with a starter file (artifact.jsx by default, artifact.html with kind "html"). Opens nothing. Give it a short label that says what it is. Returns its id and the file to write. Then write the file, check it with artifact_screenshot, and call artifact_open.`,
    { label: text(), folder: Type.Optional(Type.String({ pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', description: 'Folder name (a-z, 0-9, -); defaults to a slug of the label' })), kind: Type.Optional(Type.Union([Type.Literal('jsx'), Type.Literal('html')])), width: size('width'), height: size('height') }],
  ['artifact_open', 'open', 'Open the artifact beside this chat (or focus it if already open) and mark the current file ready, every time: the viewer shows the file as it is now. Call it once the artifact is checked, and again only after a change the user asked for.', { artifact: artifact() }],
  ['artifact_show', 'show', 'Mark the current file ready, so an open viewer shows it. Opens nothing. Use after changing an artifact that is already open, or after a change you made on your own.', { artifact: artifact() }],
  ['artifact_list', 'list', 'List every artifact in this workspace with its id, label, folder, file, creator chat, dates, whether it has a ready version and whether a viewer is open.', {}],
  ['artifact_rename', 'rename', 'Change an artifact\'s label everywhere it shows. The folder and file stay.', { artifact: artifact(), label: text() }],
  ['artifact_screenshot', 'screenshot', 'Render the latest artifact file off-screen and return a PNG plus console errors, blocked network requests and a text outline. Works with no viewer open and changes nothing on screen. Use it to check your work before artifact_open or artifact_show; try a narrow width (e.g. 360) when layout matters.',
    { artifact: artifact(), width: Type.Optional(Type.Integer({ minimum: 1, description: 'Viewport width in CSS px (default 720)' })), theme: Type.Optional(Type.String({ minLength: 1, description: '"light", "dark" or a theme id; defaults to the active theme' })) }],
  ['artifact_changes', 'changes', 'Read the changes the user sent back from an artifact: the delta, their note, the baseline data and when they sent it. Null when nothing was sent.', { artifact: artifact() }],
] as const

export const ARTIFACT_TOOL_NAMES = tools.map(([name]) => name) as string[]

/** Only act on a provider's explicit image dimension limit, never a generic 400. */
export function imageDimensionLimit(error: string): number | null {
  if (!/image/i.test(error) || !/(dimension|width|height)/i.test(error) || !/(max(?:imum)?|limit)/i.test(error)) return null
  const match = error.match(/(?:max(?:imum)?(?: allowed)?(?: size| dimension| width| height)?|limit)(?:[^\d]{0,80})(\d{2,6})\s*(?:pixels?|px)\b/i)
  const value = match ? Number(match[1]) : 0
  return value > 0 ? value : null
}

type ScreenshotMessage = { role?: string; toolName?: string; content?: Array<{ type: string; data?: string; mimeType?: string; text?: string }> }

/** Resize only screenshot tool results. Conversation entries and source files stay intact. */
export async function resizeScreenshotContext<T>(messages: T[], limit: number): Promise<{ messages: T[]; changed: boolean }> {
  let changed = false
  const next = await Promise.all(messages.map(async value => {
    const message = value as ScreenshotMessage
    if (message.role !== 'toolResult' || !['artifact_screenshot', 'extension_screenshot', 'media_frame', 'pptx_render'].includes(message.toolName ?? '') || !Array.isArray(message.content)) return value
    let resized = false
    let attachedSize: { width: number; height: number } | undefined
    let content = await Promise.all(message.content.map(async part => {
      if (part.type !== 'image' || !part.data || !part.mimeType) return part
      const image = await resizeImage(Buffer.from(part.data, 'base64'), part.mimeType, { maxWidth: limit, maxHeight: limit })
      if (!image) throw new Error(cliText('packArtifact.resizeFailed'))
      if (!image.wasResized) return part
      changed = true; resized = true
      attachedSize = { width: image.width, height: image.height }
      return { ...part, data: image.data, mimeType: image.mimeType }
    }))
    if (resized && attachedSize) {
      content = content.map(part => {
        if (part.type !== 'text' || !part.text) return part
        try { return { ...part, text: JSON.stringify({ ...JSON.parse(part.text), attachedSize }) } } catch { return part }
      })
    }
    return resized ? { ...message, content } as T : value
  }))
  return { messages: next, changed }
}

export const ARTIFACT_SECTION = [
  '## Artifacts',
  '',
  `- Show anything visual (charts, comparisons, small tools, diagrams) as an artifact instead of describing it. Read the \`${BRAND.pinned.skillPrefix}artifact\` skill before your first one.`,
  '- `artifact_create` → write the returned file (one self-contained .jsx or .html) → `artifact_screenshot` to check it → `artifact_open` to show it beside the chat.',
  '- After a change the user asked for, call `artifact_open` again. After a change you made on your own, call `artifact_show` instead; it opens nothing.',
  '- Write .jsx by default, built from base shadcn/ui (`@/components/ui/<name>`); draw charts with the shadcn `chart` component (Recharts). Use .html only when React would add nothing.',
  `- How an artifact should work and look is in the \`${BRAND.pinned.skillPrefix}design\` skill: read it and its \`references/artifacts.md\` and \`references/components.md\` before your first one.`,
  '- Text inside an artifact calls you "the agent".',
].join('\n')

/** A host refusal (`{ ok: false, … }`) is thrown so Pi records a failed call,
 *  as cate-map does. */
function hostToolResult(result: unknown, action: string) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) })
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
}

/** The screenshot as an image part plus its findings as text, so a model
 *  without images still gets errors, blocked requests and the outline. */
async function screenshotResult(result: unknown, action: string) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) })
  const shot = (result ?? {}) as { path?: unknown; width?: unknown; height?: unknown; errors?: unknown; loadFailures?: unknown; outline?: unknown; blank?: unknown; timedOut?: unknown }
  const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = []
  let attachedSize: { width: number; height: number } | undefined
  let imageError: string | undefined
  if (typeof shot.path === 'string') {
    // An empty image fails the model's whole request, so only a file with bytes is sent.
    try {
      const png = await readFile(shot.path)
      if (png.length > 0 && typeof shot.width === 'number' && typeof shot.height === 'number') {
        if (Math.max(shot.width, shot.height) > 3000) {
          const image = await resizeImage(png, 'image/png', { maxWidth: 3000, maxHeight: 3000 })
          if (image) { content.push({ type: 'image', data: image.data, mimeType: image.mimeType }); attachedSize = { width: image.width, height: image.height } }
          else imageError = 'The screenshot could not be resized for the model; see the screenshot path for the original file.'
        } else { content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }); attachedSize = { width: shot.width, height: shot.height } }
      }
    }
    catch { imageError = 'The screenshot could not be read or resized for the model; see the screenshot path for the original file.' }
  }
  const findings = JSON.stringify({ path: shot.path, width: shot.width, height: shot.height, attachedSize, imageError, errors: shot.errors ?? [], loadFailures: shot.loadFailures ?? [],
    outline: shot.outline ?? '', ...(shot.blank || shot.outline === '' ? { blank: true, note: cliText('packArtifact.blankOutline') } : {}), timedOut: shot.timedOut ?? false })
  content.push({ type: 'text', text: findings })
  return { content, details: result }
}

export default function (pi: ExtensionAPI) {
  let limit = 3000
  let retried = false
  let error = ''
  pi.on('before_agent_start', async (event) => {
    retried = false
    error = ''
    const active = pi.getActiveTools()
    if (!ARTIFACT_TOOL_NAMES.some(name => active.includes(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${ARTIFACT_SECTION}` }
  })
  pi.on('session_before_switch', () => { limit = 3000; retried = false; error = '' })
  pi.on('agent_end', event => {
    const last = [...event.messages].reverse().find(message => message.role === 'assistant')
    error = last?.role === 'assistant' && last.stopReason === 'error' ? last.errorMessage ?? '' : ''
  })
  pi.on('context', async event => {
    try { return { messages: (await resizeScreenshotContext(event.messages, limit)).messages } }
    catch { return undefined }
  })
  pi.on('agent_before_settle', async event => {
    const reported = imageDimensionLimit(error)
    if (retried || event.outcome !== 'error' || !reported) return
    try {
      const adjusted = await resizeScreenshotContext(event.context.contextMessages, reported)
      if (!adjusted.changed) return
      limit = Math.min(limit, reported)
      retried = true
      return { continue: true, entries: [{ type: 'custom_message', customType: 'screenshot-resized', content: cliText('packArtifact.imageReduced', { limit: String(reported) }), display: false }] }
    } catch { /* Keep the provider error if the image cannot be processed. */ }
  })
  for (const [name, operation, description, properties] of tools) pi.registerTool({
    name, label: name, description, parameters: Type.Object(properties, { additionalProperties: false }),
    async execute(_id, args, signal) {
      let result: unknown
      const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: name })
      else {
        try {
          const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `cate.artifact.${operation}`, args }), signal })
          const envelope = await response.json() as { result?: unknown }
          result = envelope.result ?? envelope
        } catch (error) {
          if (signal?.aborted) throw error
          result = toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), { action: name, cause: error })
        }
      }
      return operation === 'screenshot' ? screenshotResult(result, name) : hostToolResult(result, name)
    },
  })
}
