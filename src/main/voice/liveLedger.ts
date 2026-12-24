// The live-test ledger (REQ-009 c3). Live runs are budgeted per gate command:
// at most two speech requests per service, four in all, and two brain turns.
//
// The count is taken here, where a request is made, not where a test means to
// make one — so Deepgram's pre-recorded fallback, a second request the test
// never asked for, is counted too. A request that would pass the cap is
// refused before it is sent. Outside a live run this does nothing at all.
import fs from 'node:fs'

export type LiveRequestKind = 'deepgram' | 'groq' | 'brain'
export interface LiveRequest { kind: LiveRequestKind; what: string; at: string }

export const LIVE_CAPS = { deepgram: 2, groq: 2, speech: 4, brain: 2 } as const
/** A live reply is capped lower than a voice reply (REQ-009 c3). */
export const LIVE_MAX_OUTPUT_TOKENS = 256

export class LiveBudgetExceeded extends Error {
  constructor(kind: LiveRequestKind) { super(`Voice live ${kind === 'brain' ? 'brain' : 'speech'} budget exceeded`) }
}

/** The ledger of this gate command, or null outside a live run. */
export function liveLedgerPath(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.CATE_LIVE_VOICE === '1' && env.CATE_LIVE_VOICE_LEDGER ? env.CATE_LIVE_VOICE_LEDGER : null
}

export function readLiveLedger(file: string): LiveRequest[] {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line) as LiveRequest] } catch { return [] } })
}

export function withinLiveCaps(requests: readonly LiveRequest[]): boolean {
  const count = (kind: LiveRequestKind) => requests.filter(request => request.kind === kind).length
  return count('deepgram') <= LIVE_CAPS.deepgram && count('groq') <= LIVE_CAPS.groq
    && count('deepgram') + count('groq') <= LIVE_CAPS.speech && count('brain') <= LIVE_CAPS.brain
}

/** Count one request about to be made. Throws, without counting it, when it
 *  would pass the cap. */
export function recordLiveRequest(kind: LiveRequestKind, what: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = liveLedgerPath(env)
  if (!file) return
  const request: LiveRequest = { kind, what, at: new Date().toISOString() }
  if (!withinLiveCaps([...readLiveLedger(file), request])) throw new LiveBudgetExceeded(kind)
  fs.appendFileSync(file, `${JSON.stringify(request)}\n`)
}
