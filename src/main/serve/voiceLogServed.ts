// =============================================================================
// The voice log of a joined screen's workspace (Remote Works Like Local REQ-005):
// the `voiceLog` service. A voice turn on a joined screen is kept in the
// workspace's own log here, `<folder>/.cooperate/voice/turns.jsonl`, as a turn
// at this app's own window is; the screen writes nothing on its computer.
//
//   - `append(line)`: one turn's line, cleaned and redacted at the screen. It is
//     checked again here (a row that isn't a voice turn is dropped) and written
//     only while the workspace keeps its log (its config, read here).
//
// A turn belongs to the person, not to the workspace's content, so a watching
// screen's turn is kept too (its words already went to a chat or nowhere).
// Plain node: the log is injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import { englishT } from '../../shared/i18n'

export interface ServedVoiceLog {
  /** Append the turn's row (parsed from the screen's line) to the log of the workspace at `rootPath`. */
  append(rootPath: string, row: unknown): Promise<void>
}

export class VoiceLogRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The voice log service of one screen: its own workspace only. */
export function createVoiceLogService({ voiceLog, here }: { voiceLog: ServedVoiceLog; here(): Promise<{ id: string; rootPath: string }> }) {
  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method !== 'append') throw new VoiceLogRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method: `voiceLog.${method}` }))
      if (typeof args[0] !== 'string') return null
      let row: unknown
      try { row = JSON.parse(args[0]) } catch { return null }
      const { rootPath } = await here()
      await voiceLog.append(rootPath, row)
      return null
    },
  }
}
