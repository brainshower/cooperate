import { afterEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {appendVoiceTurn} from './turnLog'
import type {VoiceTurnRow} from '../../shared/voice'
const roots:string[]=[]
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(p=>fs.rm(p,{recursive:true,force:true})))})
async function root(){const p=await fs.mkdtemp(path.join(os.tmpdir(),'voice-log-test-'));roots.push(p);return p}
const row:VoiceTurnRow={v:1,at:'2026-09-29T00:00:00.000Z',mode:'dictate',service:'deepgram',sttModel:'nova-3',transcript:'words',context:null,timings:{audioMs:1000,firstWordMs:30,finalizeMs:2},outcome:'inserted'}
test('T-U-063 appends valid JSONL after creating the ignore file, only in a local workspace',async()=>{
  const p=await root();await appendVoiceTurn(p,row,true);await appendVoiceTurn(p,row,true)
  const lines=(await fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/voice/turns.jsonl`),'utf8')).trim().split('\n')
  expect(lines.map(l=>JSON.parse(l))).toStrictEqual([row,row])
  await expect(fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/.gitignore`),'utf8')).resolves.toContain('*\n')
  const mkdir=vi.spyOn(fs,'mkdir')
  await appendVoiceTurn('cooperate-runtime://server/tmp/project',row,true)
  expect(mkdir).not.toHaveBeenCalled()
})
test('T-U-064 disabled logs do not write and write failures do not throw',async()=>{
  const p=await root();await appendVoiceTurn(p,row,false)
  await expect(fs.readdir(p)).resolves.toStrictEqual([])
  vi.spyOn(fs,'appendFile').mockRejectedValue(new Error('unwritable'))
  await expect(appendVoiceTurn(p,row,true)).resolves.toBeUndefined()
})
test('T-U-064 T-U-065 dictation rows strip extra key/audio/model/tool fields and preserve each outcome',async()=>{
  const p=await root()
  for(const outcome of ['inserted','popup','cancelled','empty','auto-stopped'] as const) {
    await appendVoiceTurn(p,{...row,outcome,model:'brain',toolCalls:[{name:'write',args:{key:'SECRET'},outcome:'ok'}],key:'SECRET',audio:'BYTES'} as VoiceTurnRow,true,['SECRET'])
  }
  const data=await fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/voice/turns.jsonl`),'utf8')
  expect(data).not.toContain('SECRET');expect(data).not.toContain('BYTES')
  for(const value of data.trim().split('\n').map(l=>JSON.parse(l))) {
    expect(value).not.toHaveProperty('model');expect(value).not.toHaveProperty('toolCalls');expect(value).not.toHaveProperty('audio');expect(value).not.toHaveProperty('key')
  }
})

test('T-U-003 a speech-server row keeps the endpoint name and model, and the endpoint key is redacted',async()=>{
  const p=await root()
  await appendVoiceTurn(p,{...row,service:'speech-server',sttServiceLabel:'Speech box',sttModel:'speech-model-small',transcript:'made-up-box-key said hi'} as VoiceTurnRow,true,['made-up-box-key'])
  const [value]=(await fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/voice/turns.jsonl`),'utf8')).trim().split('\n').map(l=>JSON.parse(l))
  expect(value).toMatchObject({service:'speech-server',sttServiceLabel:'Speech box',sttModel:'speech-model-small',transcript:'[REDACTED] said hi'})
  await appendVoiceTurn(p,{...row,service:'whisper-cloud'} as unknown as VoiceTurnRow,true)
  await appendVoiceTurn(p,{...row,service:'groq',sttServiceLabel:'Speech box'} as VoiceTurnRow,true)
  const lines=(await fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/voice/turns.jsonl`),'utf8')).trim().split('\n').map(l=>JSON.parse(l))
  expect(lines).toHaveLength(2)
  expect(lines[1]).not.toHaveProperty('sttServiceLabel')
})

// ---- Stage 11.2-A: voice-mode rows (REQ-033) --------------------------------
import { buildVoiceTurnRow, canonicalValue, type VoiceTurnFacts } from '../../shared/voiceTurn'
import { canonicalArgs } from '../../agent/extensions/cooperate-voice/repeatGuard'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const capture: ContextEnvelope = { capturedAt: '2026-09-29T10:00:00.000Z',
  path: [{ kind: 'workspace', id: 'w', label: 'Q4' }, { kind: 'map', id: 'm', label: 'Plan' }, { kind: 'node', id: 'n1', label: 'Beta feedback triage' }],
  rendering: { panel: { id: 'p', type: 'map' }, location: null } } as ContextEnvelope
const facts = (patch: Partial<VoiceTurnFacts> = {}): VoiceTurnFacts => ({
  mode: 'new', sentAt: Date.parse('2026-09-29T10:00:01.000Z'), service: 'deepgram', sttModel: 'nova-3',
  speech: { audioMs: 2500, firstWordMs: 240, finalizeMs: 180 }, model: 'google/gemini-3.6-flash', thinkingLevel: 'low', chatId: 'chat-1',
  transcript: 'Add a bugs child under this node.', capture, contextSent: true,
  toolCalls: [{ name: 'map_apply', args: { ops: [{ title: 'Bugs', op: 'add', parent: 'n1' }], map: 'm' }, outcome: 'ok' }],
  firstActionAt: Date.parse('2026-09-29T10:00:01.900Z'), settledAt: Date.parse('2026-09-29T10:00:04.400Z'), outcome: 'finished', ...patch,
})
async function written(p: string) { return (await fs.readFile(path.join(p, `${TEST_PROJECT_DIR}/voice/turns.jsonl`), 'utf8')).trim().split('\n').map(l => JSON.parse(l)) }

test('T-U-099 a voice row carries chatId, mode, contextSent, the capture, tool calls, sendToFirstActionMs and turnMs', async () => {
  const p = await root()
  await appendVoiceTurn(p, buildVoiceTurnRow(facts()), true)
  await expect(written(p)).resolves.toStrictEqual([{
    v: 1, at: '2026-09-29T10:00:01.000Z', mode: 'new', service: 'deepgram', sttModel: 'nova-3',
    model: 'google/gemini-3.6-flash', thinkingLevel: 'low', chatId: 'chat-1',
    transcript: 'Add a bugs child under this node.', context: capture, contextSent: true,
    // Arguments are keyed by name: logged with sorted keys, whatever order the model wrote them in.
    toolCalls: [{ name: 'map_apply', args: { map: 'm', ops: [{ op: 'add', parent: 'n1', title: 'Bugs' }] }, outcome: 'ok' }],
    timings: { audioMs: 2500, firstWordMs: 240, finalizeMs: 180, sendToFirstActionMs: 900, turnMs: 3400 },
    outcome: 'finished',
  }])
  const args = { ops: [{ title: 'Bugs', op: 'add', parent: 'n1' }], map: 'm' }
  expect(JSON.stringify(canonicalValue(args))).toBe(canonicalArgs(args))
})

test('T-U-099 a skipped call is logged as skipped; a ⌘⌃X capture that was not included is logged, marked not sent', async () => {
  const p = await root()
  await appendVoiceTurn(p, buildVoiceTurnRow(facts({ mode: 'continue', contextSent: false,
    toolCalls: [{ name: 'map_apply', args: { map: 'm' }, outcome: 'skipped' }, { name: 'map_read', args: {}, outcome: 'error' }] })), true)
  const [row] = await written(p)
  expect(row).toMatchObject({ mode: 'continue', contextSent: false, context: capture })
  expect(row.toolCalls.map((call: { outcome: string }) => call.outcome)).toStrictEqual(['skipped', 'error'])
})

test('T-U-099 every outcome is written: settled, failed, needs you, cancelled and empty — REQ-033 c1\'s set, and no other', async () => {
  const p = await root()
  const turns: VoiceTurnFacts[] = [
    facts(),
    facts({ outcome: 'failed', failure: 'agent', toolCalls: [], firstActionAt: null }),
    facts({ outcome: 'needs-input' }),
    // The speech service failed: the turn never reached the agent.
    facts({ outcome: 'failed', failure: 'auth', transcript: '', speech: undefined, audioMs: 1800, settledAt: undefined, firstActionAt: undefined, toolCalls: undefined, chatId: undefined }),
    facts({ outcome: 'cancelled', transcript: '', speech: undefined, audioMs: 900, settledAt: undefined, firstActionAt: undefined, toolCalls: undefined, chatId: undefined, contextSent: false }),
    facts({ outcome: 'empty', transcript: '', settledAt: undefined, firstActionAt: undefined, toolCalls: undefined, chatId: undefined, contextSent: false }),
  ]
  for (const turn of turns) await appendVoiceTurn(p, buildVoiceTurnRow(turn), true)
  const rows = await written(p)
  expect(rows.map(row => [row.outcome, row.failure])).toStrictEqual([
    ['finished', undefined], ['failed', 'agent'], ['needs-input', undefined], ['failed', 'auth'], ['cancelled', undefined], ['empty', undefined],
  ])
  // A voice row's outcome is one of REQ-033 c1's five; the voice bridge writes no other.
  expect(new Set(rows.map(row => row.outcome))).toStrictEqual(new Set(['finished', 'failed', 'needs-input', 'cancelled', 'empty']))
  const bridge = await fs.readFile(path.resolve('src/agent/renderer/voice/voiceConversations.ts'), 'utf8')
  expect([...bridge.matchAll(/outcome: '([a-z-]+)'/g)].map(match => match[1]).every(outcome => ['finished', 'failed', 'needs-input', 'cancelled', 'empty'].includes(outcome))).toBe(true)
  expect(bridge).not.toContain("'auto-stopped'")
  // A turn with no tool call logs null, not zero; a turn that never reached the agent logs neither timing.
  expect(rows[1].timings).toMatchObject({ sendToFirstActionMs: null, turnMs: 3400 })
  for (const index of [3, 4, 5]) {
    expect(rows[index].timings).not.toHaveProperty('turnMs')
    expect(rows[index].timings).not.toHaveProperty('sendToFirstActionMs')
    expect(rows[index].context).toStrictEqual(capture)
  }
  expect(rows[4].timings).toStrictEqual({ audioMs: 900 })
})

test('T-U-099 a voice row never carries a key or audio', async () => {
  const p = await root()
  await appendVoiceTurn(p, { ...buildVoiceTurnRow(facts({ transcript: 'my key is SECRET-KEY' })), key: 'SECRET-KEY', audio: 'BYTES' } as VoiceTurnRow, true, ['SECRET-KEY'])
  const data = await fs.readFile(path.join(p, `${TEST_PROJECT_DIR}/voice/turns.jsonl`), 'utf8')
  expect(data).not.toContain('SECRET-KEY'); expect(data).not.toContain('BYTES')
  expect(JSON.parse(data)).toMatchObject({ chatId: 'chat-1', transcript: 'my key is [REDACTED]' })
})
test('turn logs whitelist diagnostic fields and reject malformed attempts', async () => {
  const p = await root()
  const attempt = { id: '12345678-1234-1234-1234-123456789012', at: new Date().toISOString(), service: 'deepgram', stage: 'stream',
    durationMs: 10, outcome: 'failed', failure: 'auth', httpStatus: 401, headers: { Authorization: 'SECRET' }, audio: 'BYTES', transcript: 'PRIVATE' }
  await appendVoiceTurn(p, { ...row, attempts: [attempt, { id: 'SECRET' }] } as never, true, ['SECRET'])
  const saved = JSON.parse((await fs.readFile(path.join(p, `${TEST_PROJECT_DIR}/voice/turns.jsonl`), 'utf8')).trim())
  expect(saved.attempts).toHaveLength(1)
  expect(saved.attempts[0]).toMatchObject({ httpStatus: 401, failure: 'auth' })
  expect(JSON.stringify(saved.attempts)).not.toMatch(/SECRET|BYTES|PRIVATE|Authorization|headers|transcript/)
})

// T-U-23.4.08 (Remote Works Like Local Test Plan §4.1.5, REQ-005): a joined workspace's turns
// are kept by its server. The sender stands in for joinedVoiceLog.ts; the server's side is
// the voice log service over this same appendVoiceTurn with its own log setting.
test('T-U-23.4.08 a joined root: the cleaned, redacted turn goes to the server and nothing is written on this computer',async()=>{
  const p=await root();const sent:string[]=[]
  await appendVoiceTurn(p,{...row,key:'SECRET',transcript:'words SECRET'} as VoiceTurnRow,true,['SECRET'],()=>async line=>{sent.push(line)})
  expect(sent.map(line=>JSON.parse(line))).toStrictEqual([{...row,transcript:'words [REDACTED]'}])
  await expect(fs.readdir(p)).resolves.toStrictEqual([])
})
test('T-U-23.4.08 the log off: nothing is sent and nothing written; on the server, its own log setting off writes nothing either',async()=>{
  const p=await root();const send=vi.fn()
  await appendVoiceTurn(p,row,false,[],send)
  expect(send).not.toHaveBeenCalled()
  const {createVoiceLogService}=await import('../serve/voiceLogServed')
  const service=createVoiceLogService({voiceLog:{append:(rootPath,value)=>appendVoiceTurn(rootPath,value as VoiceTurnRow,false)},here:async()=>({id:'ws-server',rootPath:p})})
  await service.call('append',[JSON.stringify(row)])
  await expect(fs.readdir(p)).resolves.toStrictEqual([])
  const kept=createVoiceLogService({voiceLog:{append:(rootPath,value)=>appendVoiceTurn(rootPath,value as VoiceTurnRow,true,[],()=>null)},here:async()=>({id:'ws-server',rootPath:p})})
  await kept.call('append',[JSON.stringify(row)])
  expect((await fs.readFile(path.join(p,`${TEST_PROJECT_DIR}/voice/turns.jsonl`),'utf8')).trim().split('\n').map(l=>JSON.parse(l))).toStrictEqual([row])
})
test('T-U-23.4.08 the server can\'t be reached: the turn is dropped, with no error and nothing kept here',async()=>{
  const p=await root()
  await expect(appendVoiceTurn(p,row,true,[],()=>async()=>{throw new Error('not-reachable')})).resolves.toBeUndefined()
  await expect(fs.readdir(p)).resolves.toStrictEqual([])
})
