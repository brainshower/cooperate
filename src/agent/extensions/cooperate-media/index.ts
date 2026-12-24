import { completeToolFailure, throwToolFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { readFile } from 'node:fs/promises'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import { resizeImage, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

// Video Support REQ-021: the agent's tools for video and audio files. Each
// tool is one cate.media.* app method (REQ-017); media is read-only data, so
// every first-party agent has them.

export const MEDIA_TOOL_NAMES = ['media_open', 'media_control', 'media_play_range', 'media_state', 'media_transcript', 'media_frame']

/** The media part of the system prompt, appended only when a media tool is active. */
export const MEDIA_SECTION = [
  '## Video and audio',
  '',
  'To find a moment in a recording: read or search its transcript with `media_transcript` (`query` finds the best ~30 s windows), then show it or look at it. To show the user a moment, use `show_target` with `kind: \'file\'`, the recording\'s path and `at`: it brings the player into view, paused at that time; to play it, call `media_play_range` after. To see what was on screen yourself, use `media_frame`.',
  '',
  '- `media_transcript` reads the transcript that belongs to a recording: pages of cues (`cursor`), a time window (`from`/`to`), or a search (`query`, optionally one `speaker`). Each cue carries its time and the line in the transcript file. With no transcript it lists the files it considered and why each was not used.',
  '- `media_open` opens a video or audio file from the workspace in a player panel, optionally at a time (`at`). It never starts playback.',
  '- `media_play_range` plays `from`–`to` (optionally looping) so the user sees and hears that moment; it returns once playback starts. `media_control` plays, pauses, seeks, or sets speed, volume or mute.',
  '- `media_frame` captures 1–10 frames (`at`) without opening the video or disturbing the user\'s player, and returns each as an image with its real time and the line spoken then. Frames are saved in the chat\'s own frames folder unless you give `savePath` (a folder, or a `.png` name) inside the workspace; nothing is ever overwritten.',
  '- `media_state` reports where the player is, the duration, whether it is playing, and the transcript in use. It never opens a panel or brings one into view.',
  '- Times are seconds (`90`, `90.5`) or `h:mm:ss` / `mm:ss`. A time past the end is clamped and the result says `clamped: true`.',
  '- Address a file by `path` (relative to the workspace) or an open player by `panelId`. Pass `transcriptPath` when you already know which transcript belongs to the recording.',
  "- If the user seeks, pauses or plays while a range is playing, the range ends: the user is in control. Don't restart it unless they ask.",
  '- A pasted moment context names the media file, the time, and the transcript path with the exact line of what was being said.',
].join('\n')

const Time = Type.Union([Type.Number({ minimum: 0 }), Type.String()], { description: 'Seconds, or h:mm:ss / mm:ss.' })
const Target = {
  path: Type.Optional(Type.String({ description: 'The video or audio file, relative to the workspace.' })),
  panelId: Type.Optional(Type.String({ description: 'An open player panel.' })),
  transcriptPath: Type.Optional(Type.String({ description: 'The transcript to use for this recording, when known.' })),
}

export const MEDIA_TOOLS = [
  {
    name: 'media_open',
    method: 'cate.media.open',
    description: 'Open a video or audio file in a player panel (or reuse the one already showing it), optionally seeking to `at`. Does not start playback.',
    parameters: Type.Object({ path: Type.String({ description: 'The video or audio file, relative to the workspace.' }), at: Type.Optional(Time), transcriptPath: Target.transcriptPath }),
  },
  {
    name: 'media_control',
    method: 'cate.media.control',
    description: 'Play, pause, seek, or set speed (0.25–4), volume (0–1) or mute on a player. Opens the file first when no panel shows it.',
    parameters: Type.Object({
      ...Target,
      action: Type.Union(['play', 'pause', 'seek', 'speed', 'volume', 'mute'].map(a => Type.Literal(a))),
      value: Type.Optional(Type.Union([Type.Number(), Type.String(), Type.Boolean()], { description: 'The time for seek, the rate for speed, 0–1 for volume, true/false for mute.' })),
    }),
  },
  {
    name: 'media_play_range',
    method: 'cate.media.playRange',
    description: 'Play from `from` to `to` and pause there (or loop). Returns once playback starts. A user seek, pause or play ends the range.',
    parameters: Type.Object({ ...Target, from: Time, to: Time, loop: Type.Optional(Type.Boolean()) }),
  },
  {
    name: 'media_state',
    method: 'cate.media.state',
    description: 'Report the player: time, duration, playing, speed, volume, the range playing and the transcript in use. For a file with no open player, reports its duration without opening one.',
    parameters: Type.Object({ ...Target }),
  },
  {
    name: 'media_transcript',
    method: 'cate.media.transcript',
    description: 'Read or search the transcript of a video or audio file. Without `query`: cues in order, 200 per page (`cursor` for the next page), or only those starting between `from` and `to`. With `query`: the best ~30 s windows (BM25, stemmed), each with its time, speakers, snippet, first cue and line. Never opens a panel.',
    parameters: Type.Object({
      ...Target,
      query: Type.Optional(Type.String({ description: 'Words to search for; any of them may match.' })),
      speaker: Type.Optional(Type.String({ description: 'Only this speaker\'s words.' })),
      from: Type.Optional(Time),
      to: Type.Optional(Time),
      cursor: Type.Optional(Type.String({ description: 'The `nextCursor` of the previous page.' })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: 'Search: windows to return (default 5, at most 20). Reading: cues per page (at most 200).' })),
    }),
  },
  {
    name: 'media_frame',
    method: 'cate.media.frame',
    description: 'See frames of a video: capture 1–10 frames at the given times and get each as an image, with its real time, its saved path and the transcript line spoken then. Never opens the video or touches the user\'s player.',
    parameters: Type.Object({
      ...Target,
      at: Type.Union([Time, Type.Array(Time, { minItems: 1, maxItems: 10 })], { description: 'One time or up to 10 times.' }),
      savePath: Type.Optional(Type.String({ description: 'A folder (ending in /) or a .png file name inside the workspace. Default: this chat\'s frames folder.' })),
    }),
  },
] as const

/** A frame's path on this runtime. A remote workspace's paths come back as
 *  `<runtime locator scheme>://<runtime>/<percent-encoded path>`; this tool runs on that
 *  runtime. Kept inline: the installed extension is one self-contained file. */
export function runtimePath(raw: string): string {
  const scheme = `${BRAND.pinned.runtimeLocatorScheme}://`
  if (!raw.startsWith(scheme)) return raw
  const rest = raw.slice(scheme.length)
  const slash = rest.indexOf('/')
  if (slash === -1) return ''
  try { return decodeURIComponent(rest.slice(slash)) } catch { return rest.slice(slash) }
}

/** Images larger than this on their longer side are resized for the model (REQ-024 AC1). */
const MAX_IMAGE_SIDE = 3000

interface FrameOut { time: number; timeLabel: string; requested: number; path: string; width: number; height: number; cue: unknown }

/** The frames as image parts in time order, then one JSON part (REQ-024). All failing throws. */
export async function frameResult(result: unknown, read: (path: string) => Promise<Buffer> = path => readFile(path)) {
  const r = (result ?? {}) as { path?: string; frames?: FrameOut[]; failed?: Array<{ requested: number; error: string }>; transcriptPath?: string | null }
  const frames = Array.isArray(r.frames) ? r.frames : []
  if (frames.length === 0) throwToolFailure(toolFailure('no-frames', cliText('toolFailure.codes.no-frames'), { action: 'media_frame', failed: r.failed ?? [] }))
  const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = []
  const failed = [...(r.failed ?? [])]
  const shown: FrameOut[] = []
  for (const frame of frames) {
    try {
      // A remote workspace's path is a runtime locator; this tool runs on that runtime.
      const png = await read(runtimePath(frame.path))
      if (png.length === 0) throw new Error('empty')
      if (Math.max(frame.width, frame.height) > MAX_IMAGE_SIDE) {
        const image = await resizeImage(png, 'image/png', { maxWidth: MAX_IMAGE_SIDE, maxHeight: MAX_IMAGE_SIDE })
        if (!image) throw new Error('resize-failed')
        content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
      } else {
        content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' })
      }
      shown.push(frame)
    } catch {
      failed.push({ requested: frame.requested, error: 'unreadable' })
    }
  }
  if (shown.length === 0) throwToolFailure(toolFailure('no-frames', cliText('toolFailure.codes.no-frames'), { action: 'media_frame', failed }))
  content.push({ type: 'text', text: JSON.stringify({ ...(r.path ? { path: r.path } : {}), frames: shown, transcriptPath: r.transcriptPath ?? null, ...(failed.length ? { failed } : {}) }) })
  return { content, details: { ...r, frames: shown, ...(failed.length ? { failed } : {}) } }
}

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = new Set(pi.getActiveTools())
    if (!MEDIA_TOOL_NAMES.some(name => active.has(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${MEDIA_SECTION}` }
  })
  for (const tool of MEDIA_TOOLS) pi.registerTool({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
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
      // A refusal is thrown so the call is recorded as failed, in the one shape (24c REQ-071).
      if (result && typeof result === 'object' && ((result as { ok?: unknown }).ok === false || 'error' in result)) {
        throwToolFailure(completeToolFailure(result, { action: tool.name, fallbackMessage: cliText('toolFailure.failed', { action: tool.name }) }))
      }
      if (tool.name === 'media_frame') return frameResult(result)
      return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }], details: result }
    },
  })
}
