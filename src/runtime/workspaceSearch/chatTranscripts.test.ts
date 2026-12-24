import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
import { chatParts, openableTranscript, readTranscriptFrom, transcriptPathAllowed } from './chatTranscripts'
import { braveSearch, cliJsonSearch, cliSearch, compaction, lines, reply, system, thinking, toolCall, toolResult, user } from './chatTranscripts.test-support'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

describe('chat parts', () => {
  it('T-U-007: user messages, replies (text blocks joined) and web results become parts with entry id, time and tool call', () => {
    const entries = [
      user('Compare the vendor quotes', '2026-11-01T10:00:00.000Z', 'u0000001'),
      reply('Acme holds the price.', '2026-11-01T10:01:00.000Z', 'a0000001', [{ type: 'text', text: 'The others do not.' }]),
      ...braveSearch('call_1', 'acme pricing', [{ title: 'Acme pricing', url: 'https://acme.com/pricing', description: 'Plans and prices' }]),
    ]
    const parts = chatParts(lines(entries), [])
    expect(parts).toStrictEqual([
      { part: 'user', entryId: 'u0000001', at: '2026-11-01T10:00:00.000Z', text: 'Compare the vendor quotes' },
      { part: 'reply', entryId: 'a0000001', at: '2026-11-01T10:01:00.000Z', text: 'Acme holds the price.\n\nThe others do not.' },
      expect.objectContaining({ part: 'webResult', toolCallId: 'call_1', text: 'Acme pricing https://acme.com/pricing' }),
    ])
  })

  it('T-U-007: a web search answered in a later read is still paired with its call', () => {
    const pending: string[] = []
    const [call, result] = braveSearch('call_9', 'q', [{ title: 'Later result', url: 'https://later.example/' }])
    expect(chatParts(lines([call]), pending)).toStrictEqual([])
    expect(pending).toStrictEqual(['call_9'])
    expect(chatParts(lines([result]), pending)).toStrictEqual([expect.objectContaining({ part: 'webResult', text: 'Later result https://later.example/' })])
    expect(pending).toStrictEqual([])
  })

  it('T-U-008 (index side): cooperate search text and --json results give titles and addresses', () => {
    const text = chatParts(lines(cliSearch('c1', 'fly', [{ title: 'Fly.io pricing', url: 'https://fly.io/docs/about/pricing', snippet: 'cheap' }])), [])
    expect(text).toStrictEqual([expect.objectContaining({ part: 'webResult', text: 'Fly.io pricing https://fly.io/docs/about/pricing' })])
    const json = chatParts(lines(cliJsonSearch('c2', 'fly', [{ title: 'Render pricing', url: 'https://render.com/pricing', snippet: 'also cheap' }])), [])
    expect(json).toStrictEqual([expect.objectContaining({ part: 'webResult', text: 'Render pricing https://render.com/pricing' })])
  })

  it('T-U-009: thinking, tool arguments, other tool results, snippets, system messages, compaction and failed searches give no text', () => {
    const entries = [
      system('SYSTEMWORD prompt'),
      thinking('THINKWORD reasoning'),
      toolCall('b1', 'bash', { command: 'echo ARGWORD' }),
      toolResult('b1', 'bash', 'BASHWORD output'),
      toolCall('r1', 'browser_read', { panelId: 'x' }),
      toolResult('r1', 'browser_read', JSON.stringify({ markdown: 'PAGEWORD body' })),
      ...braveSearch('w1', 'q', [{ title: 'Kept title', url: 'https://kept.example/', description: 'SNIPPETWORD here' }]),
      toolCall('w2', 'brave_web_search', { query: 'x' }),
      toolResult('w2', 'brave_web_search', JSON.stringify({ web: { results: [{ title: 'ERRWORD', url: 'https://err.example/' }] } }), undefined, undefined, true),
      compaction('COMPACTWORD summary'),
    ]
    const text = chatParts(lines(entries), []).map(part => part.text).join('\n')
    for (const word of ['SYSTEMWORD', 'THINKWORD', 'ARGWORD', 'BASHWORD', 'PAGEWORD', 'SNIPPETWORD', 'ERRWORD', 'COMPACTWORD']) expect(text).not.toContain(word)
    expect(text).toContain('Kept title')
  })

  it('T-U-062: a marked release brief (artifact, board or map) is not a searchable part; the messages around it are', () => {
    const brief = (kind: 'artifact' | 'board' | 'map') => withReleaseBriefMarker(kind, `${kind}_1a2b3c`, `review-released\n${kind}:  ${kind}_1a2b3c  (Launch checklist)\nnote:     BRIEFNOTE ${kind}`)
    const entries = [user('before'), user(brief('artifact')), user(brief('board')), user(brief('map')), reply('after')]
    const parts = chatParts(lines(entries), [])
    expect(parts.map(part => part.text)).toStrictEqual(['before', 'after'])
  })

  it('T-U-062: a user message that only mentions review-released or the marker later on is still searched', () => {
    const marker = withReleaseBriefMarker('artifact', 'art_1a2b3c', 'x').split('\n')[0]
    const typed = ['What does review-released mean?', `I pasted ${marker}\nby hand`, ` ${marker}\nwith a space first`]
    expect(chatParts(lines(typed.map(text => user(text))), []).map(part => part.text)).toStrictEqual(typed.map(text => text.trim()))
  })

  it('T-U-010: a malformed line is skipped and the entries around it are kept', () => {
    const text = `${JSON.stringify(user('before'))}\n{not json\n${JSON.stringify(reply('after'))}\n`
    expect(chatParts(text, []).map(part => part.text)).toStrictEqual(['before', 'after'])
  })
})

describe('transcript paths and reads', () => {
  let root: string
  const validate = async (file: string) => fs.realpath(file)
  beforeEach(async () => { root = await fs.realpath(makeTestTemp('chat-transcripts-')) })
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

  it('T-U-011: only .cooperate/agent/sessions/<folder>/<file>.jsonl is allowed', () => {
    expect(transcriptPathAllowed(`${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--/2026_abc.jsonl`)).toBe(true)
    for (const bad of [
      `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/mcp.json`, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/settings.json`, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/models.json`,
      `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--/a.jsonl.events.jsonl`, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/a.jsonl`,
      `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/y/a.jsonl`, '../outside.jsonl', `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/../mcp.jsonl`,
      `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/x/a.txt`, 'notes/a.jsonl',
    ]) expect(transcriptPathAllowed(bad), bad).toBe(false)
  })

  it('T-U-011: a symlinked transcript or sessions folder is not openable', async () => {
    const dir = path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/w`)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'real.jsonl'), '{}\n')
    expect(await openableTranscript(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/w/real.jsonl`, validate)).toBe(path.join(dir, 'real.jsonl'))
    await fs.symlink(path.join(dir, 'real.jsonl'), path.join(dir, 'link.jsonl'))
    expect(await openableTranscript(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/w/link.jsonl`, validate)).toBeUndefined()
    await fs.symlink(dir, path.join(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/linked`))
    expect(await openableTranscript(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/linked/real.jsonl`, validate)).toBeUndefined()
    expect(await openableTranscript(root, `${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/w/missing.jsonl`, validate)).toBeUndefined()
  })

  it('reads up to the last complete line and leaves a partial one for later', async () => {
    const file = path.join(root, 't.jsonl')
    await fs.writeFile(file, 'one\ntwo\nthr')
    const first = await readTranscriptFrom(file, 0, 11)
    expect(first).toStrictEqual({ text: 'one\ntwo\n', end: 8 })
    await fs.appendFile(file, 'ee\n')
    expect(await readTranscriptFrom(file, first.end, 14)).toStrictEqual({ text: 'three\n', end: 14 })
  })
})

import { pageRead } from './chatTranscripts.test-support'
import { makeTestTemp } from '../../test/testTempFolder'
it.each(['browser_read','browser_search'])('T-U-25.1.12 indexes only page identity for %s', name => {
  expect(chatParts(lines(pageRead(name)),[])).toMatchObject([{part:'pageRead', entryId:'result1',toolCallId:'mooncall',text:'Berylmoon https://orbit.test/heliotrope'}])
  expect(chatParts(lines(pageRead(name,true)),[])).toStrictEqual([])
})
