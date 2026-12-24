import { completeToolFailure, throwToolFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { readFile } from 'node:fs/promises'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import { resizeImage, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

// PPTX Presentations REQ-011: the agent's deck tools. Each tool is one
// cate.pptx.* app method (REQ-004), run in the app's main process. This file is
// installed on its own, so it imports nothing else from the app but the brand.

export const PPTX_TOOL_NAMES = ['pptx_outline', 'pptx_run', 'pptx_render', 'pptx_pdf']

/** The deck part of the system prompt, appended only when a deck tool is active (REQ-011 AC3). */
export const PPTX_SECTION = [
  '## PowerPoint decks',
  '',
  `To build or change a .pptx deck, follow the \`${BRAND.pinned.skillPrefix}pptx\` skill: outline → run a pptx-ts script → render the changed slides and check them → report.`,
  '',
  '- A starting file (`from`: a template or another deck) is never edited: `pptx_run` with `from` always writes a new deck.',
  '- Resolve warnings from `pptx_run`. Then render the slides it changed with `pptx_render` and look at them before saying the deck is done.',
  `- Never open a deck with \`${BRAND.pinned.cliCommand} editor open\` or \`show_target\`: that would launch an app and lock the file. To show a deck, save it as a PDF with \`pptx_pdf\`.`,
  '- If pptx-ts misbehaves, tell the user what happened. Never file, post or send a report about it anywhere.',
].join('\n')

const Path = Type.String({ description: 'A file relative to the workspace (or an absolute path inside it).' })

export const PPTX_TOOLS = [
  {
    name: 'pptx_outline',
    method: 'cate.pptx.outline',
    description: 'The structure of a .pptx or .potx deck: slide size, theme colours and fonts, layouts with their placeholder positions, and each slide\'s layout, hidden flag, notes and shapes (id, name, kind, placeholder, text, position in inches). 20 slides per page; pass `cursor` for more. Given a PDF made by pptx_pdf, it returns that deck\'s outline plus the page → slide map.',
    parameters: Type.Object({ path: Path, cursor: Type.Optional(Type.String({ description: 'nextCursor from the previous page.' })) }),
  },
  {
    name: 'pptx_run',
    method: 'cate.pptx.run',
    description: 'Run a TypeScript script against a deck and save it. The script default-exports an async function given { deck, PptxTs, Presentation, readImage, log }: `deck` is a pptx-ts/read Presentation. Await every async call. No imports or require. With `from`, `path` must be new: the deck starts from that file\'s layouts (or its slides too with keepSlides). With neither and a new path, the deck starts blank (16:9). Parts the script does not change keep their original bytes. Validates the output before writing and returns the changed slides and any warnings.',
    parameters: Type.Object({
      path: Type.String({ description: 'The deck to edit or create, ending in .pptx, relative to the workspace.' }),
      script: Type.String({ description: 'The module source: export default async function ({ deck, PptxTs, Presentation, readImage, log }) { … }' }),
      from: Type.Optional(Type.String({ description: 'A .potx or .pptx to start a new deck from. Never changed.' })),
      strict: Type.Optional(Type.Boolean({ description: 'Defaults to true. Refuses to save invalid output and reports the findings.' })),
      keepSlides: Type.Optional(Type.Boolean({ description: 'With from: keep the starting file\'s slides instead of only its layouts.' })),
    }),
  },
  {
    name: 'pptx_render',
    method: 'cate.pptx.render',
    description: 'Render 1–10 slides of a deck to images (1600 px on the long side) so you can see them. Opens nothing. The drawing is pptx-html\'s with the installed fonts, not PowerPoint\'s.',
    parameters: Type.Object({ path: Path, slides: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1, maxItems: 10, description: '1-based slide numbers.' }) }),
  },
  {
    name: 'pptx_pdf',
    method: 'cate.pptx.pdf',
    description: 'Save a deck as a PDF (one page per slide; hidden slides left out unless `hidden`) and open it in the PDF viewer, or reload it if it is already open. Defaults to <deck>.pdf next to the deck; never overwrites a file it did not make. Later pptx_run edits to the deck refresh this PDF. Returns the page → slide map.',
    parameters: Type.Object({
      path: Path,
      out: Type.Optional(Type.String({ description: 'Where to write the PDF (inside the workspace, ending .pdf).' })),
      hidden: Type.Optional(Type.Boolean({ description: 'Include hidden slides.' })),
      open: Type.Optional(Type.Boolean({ description: 'false to write without opening.' })),
    }),
  },
]

/** Images larger than this on their longer side are resized for the model. */
const MAX_IMAGE_SIDE = 3000

interface SlideOut { slide: number; path?: string; file?: string; locator?: string; width?: number; height?: number; error?: string }

/** REQ-008 AC5: one image part per rendered slide, then one JSON part. */
export async function slideImagesResult(result: unknown, read: (path: string) => Promise<Buffer> = path => readFile(path)) {
  const r = (result ?? {}) as { deck?: string; slides?: SlideOut[]; warnings?: unknown[] }
  const slides = Array.isArray(r.slides) ? r.slides : []
  const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = []
  const listed: Array<Omit<SlideOut, 'file' | 'locator'>> = []
  for (const slide of slides) {
    const { file, locator: _locator, ...shown } = slide
    if (slide.error || !file) { listed.push(shown); continue }
    try {
      const png = await read(file)
      if (Math.max(slide.width ?? 0, slide.height ?? 0) > MAX_IMAGE_SIDE) {
        const image = await resizeImage(png, 'image/png', { maxWidth: MAX_IMAGE_SIDE, maxHeight: MAX_IMAGE_SIDE })
        if (!image) throw new Error('resize-failed')
        content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
      } else {
        content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' })
      }
      listed.push(shown)
    } catch {
      listed.push({ ...shown, error: cliText('packPptx.imageUnreadable') })
    }
  }
  content.push({ type: 'text', text: JSON.stringify({ deck: r.deck, slides: listed, ...(r.warnings?.length ? { warnings: r.warnings } : {}) }) })
  return { content, details: result }
}

/** A refusal as the model sees it: the one failure shape (24c REQ-071). A deck code such as
 *  `pptx/locked` becomes the token `pptx-locked`, so the journal records it as the code. */
export function refusalText(result: Record<string, unknown>, action = 'pptx'): string {
  const code = typeof result.code === 'string' ? result.code.replace(/\//g, '-') : undefined
  return JSON.stringify(completeToolFailure({ ...result, ...(code ? { code } : {}) }, { action, fallbackMessage: cliText('toolFailure.failed', { action }) }))
}

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = new Set(pi.getActiveTools())
    if (!PPTX_TOOL_NAMES.some(name => active.has(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${PPTX_SECTION}` }
  })
  for (const tool of PPTX_TOOLS) pi.registerTool({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
    async execute(_id, params, signal) {
      const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
      if (!api || !token) throwToolFailure(toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: tool.name }))
      let result: unknown
      try {
        const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: tool.method, args: params }), signal })
        const envelope = await response.json() as { result?: unknown }
        result = envelope.result ?? envelope
      } catch (error) {
        if (signal?.aborted) throw error
        throwToolFailure(toolFailureFromError(error, { action: tool.name, fallbackCode: 'host-unavailable', fallbackMessage: cliText('toolFailure.hostUnreachable') }))
      }
      if (result && typeof result === 'object' && 'code' in result && result.code === 'pptx/invalid-output') {
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
      }
      // A refusal is thrown so the call is recorded as failed, with the same text the model sees.
      if (result && typeof result === 'object' && ((result as { ok?: unknown }).ok === false || 'error' in result)) throw new Error(refusalText(result as Record<string, unknown>, tool.name))
      if (tool.name === 'pptx_render') return slideImagesResult(result)
      return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }], details: result }
    },
  })
}
