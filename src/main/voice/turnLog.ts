import fs from 'node:fs/promises'
import path from 'node:path'
import type { VoiceTurnRow } from '../../shared/voice'
import { localFolderOf } from '../workspaceFolder'
import { ensureCateGitignore } from '../projectStateGitignore'
import log from '../logger'
import { cleanSpeechDiagnostic, speechName } from './diagnostics'
import { SPEECH_SERVICE_IDS } from '../../shared/voice'
import { PROJECT_DIR } from '../../shared/brandFolders'

const outcomes = new Set(['finished','failed','needs-input','inserted','popup','cancelled','empty','auto-stopped'])
const failures = new Set(['auth','rate-limit','network','timeout','service','mic-blocked','not-set-up','agent'])
/** Whitelist the row schema; renderer extras cannot write credentials or audio. */
export function cleanVoiceTurn(row:VoiceTurnRow): VoiceTurnRow | null {
  if(!row || !['new','continue','dictate'].includes(row.mode) || !SPEECH_SERVICE_IDS.includes(row.service)
    || !outcomes.has(row.outcome) || typeof row.at!=='string' || !Number.isFinite(Date.parse(row.at))
    || typeof row.transcript!=='string' || typeof row.sttModel!=='string' || !row.timings) return null
  const timings:VoiceTurnRow['timings']={audioMs:Number.isFinite(row.timings.audioMs)?Math.max(0,row.timings.audioMs):0}
  for(const key of ['firstWordMs','finalizeMs','sendToFirstActionMs','turnMs'] as const) {
    const value=row.timings[key]
    if(typeof value==='number' && Number.isFinite(value)) timings[key]=Math.max(0,value)
    else if(key==='sendToFirstActionMs' && value===null) timings[key]=null
  }
  const clean:VoiceTurnRow={v:1,at:row.at,mode:row.mode,service:row.service,sttModel:row.sttModel,transcript:row.transcript,
    context:row.mode==='dictate'?null:row.context ?? null,timings,outcome:row.outcome}
  if (Array.isArray(row.attempts)) clean.attempts = row.attempts.slice(0, 20).flatMap(attempt => { const value = cleanSpeechDiagnostic(attempt); return value ? [value] : [] })
  if(row.failure && failures.has(row.failure)) clean.failure=row.failure
  const label=speechName(row.sttServiceLabel)
  if(row.service==='speech-server' && label) clean.sttServiceLabel=label
  if(row.mode!=='dictate') {
    if(typeof row.model==='string') clean.model=row.model
    if(typeof row.thinkingLevel==='string' || row.thinkingLevel===null) clean.thinkingLevel=row.thinkingLevel
    if(typeof row.chatId==='string') clean.chatId=row.chatId
    if(typeof row.contextSent==='boolean') clean.contextSent=row.contextSent
    if(Array.isArray(row.toolCalls)) clean.toolCalls=row.toolCalls.map(({name,args,outcome})=>({name,args,outcome}))
  }
  return clean
}
/** Sends a voice turn's line to the server that keeps a joined workspace's log, for the
 *  workspace root `root`; null when the root's log is this computer's to keep. */
export type VoiceLogSender = (root: string) => ((line: string) => Promise<void>) | null

let joinedSender: VoiceLogSender = () => null
/** Once, at startup (joinedVoiceLog.ts): a joined workspace's turns go to its server. */
export function setJoinedVoiceLogSender(sender: VoiceLogSender): void { joinedSender = sender }

/** The turn's log line: the row cleaned (cleanVoiceTurn) and every secret redacted; null for a row that isn't one. */
export function voiceTurnLine(row: VoiceTurnRow, secrets: readonly string[] = []): string | null {
  const clean = cleanVoiceTurn(row); if (!clean) return null
  let line = JSON.stringify(clean)
  for (const secret of secrets) if (secret) line = line.split(JSON.stringify(secret).slice(1, -1)).join('[REDACTED]')
  return line
}

/** Append a voice turn to the workspace's log, `<folder>/.cooperate/voice/turns.jsonl`. A joined
 *  workspace's log is kept on its server (Remote Works Like Local REQ-005): the line, cleaned and
 *  redacted here, is sent there and nothing is written on this computer; a server that can't be
 *  reached drops the turn, with no error (never queued here). */
export async function appendVoiceTurn(root:string,row:VoiceTurnRow,enabled:boolean,secrets:readonly string[]=[],send:VoiceLogSender=joinedSender):Promise<void> {
  if(!enabled || !root) return
  const served=send(root)
  if(served) {
    const line=voiceTurnLine(row,secrets);if(!line) return
    try { await served(line) } catch { log.warn('[voice] The server could not keep the voice turn; it was dropped') }
    return
  }
  const local=localFolderOf(root)
  if(!local || !path.isAbsolute(local)) return
  const line=voiceTurnLine(row,secrets);if(!line) return
  try {
    const cateDir=path.join(local,PROJECT_DIR)
    await ensureCateGitignore(cateDir)
    const directory=path.join(cateDir,'voice');await fs.mkdir(directory,{recursive:true})
    await fs.appendFile(path.join(directory,'turns.jsonl'),line+'\n',{encoding:'utf8',mode:0o600})
  } catch { log.warn('[voice] Could not append the voice turn log') }
}
